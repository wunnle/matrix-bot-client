import * as sdk from 'matrix-js-sdk'
import type { AuthState } from '../types'
import { loadAuth } from './auth'
import { deviceToken } from './deviceToken'
import { AGENT_ROOM_TYPE, ARCHIVED_EVENT, SCOPE_EVENT, isHiddenRoom, seedAgentPills } from './roomMeta'
import { isBotAgentInvite } from './agentInvite'
import { logConnection, loggingFetch, startConnectionLog } from './connectionLog'
import { withSendRetry } from './sendRetry'
import { withBodyDeadline, type SyncStage } from './bodyDeadline'
import { createSyncWatchdog, runSyncWatchdog, type SyncWatchdog } from './syncWatchdog'
import { reloadHeld } from './reloadHold'
import { startHangRecorder } from './hangRecorder'
import { mark, note, syncLanded } from './perf'
import { withSavedVersions } from './serverVersions'
import { clearDrafts } from './drafts'
import { isChoiceList, parseActions } from './actions'
import { extractFormBlock } from './form'
import { extractLogRequest } from './logRequest'
import { getRoomOwners } from './roomOwners'
import { NOTICE_KEY, parseNotice, pressingNotice, roomNotice, type NoticeMessage, type RoomNotice } from './roomNotice'

// The Claude Code bot, whose agent-room invites are accepted without asking.
// Pinned rather than inferred from rooms already joined: one manual Accept of a
// look-alike room would otherwise make its creator trusted from then on.
// Keep in sync with USER_ID_B in the bot's environment.
const AGENT_BOT_ID: string = import.meta.env.VITE_AGENT_BOT_ID ?? '@bender-2:matrix.org'

let client: sdk.MatrixClient | null = null
let initPromise: Promise<RoomSummary[]> | null = null
let stopWatchdog: (() => void) | null = null

export function getClient(): sdk.MatrixClient {
  if (!client) throw new Error('Matrix client not initialized')
  return client
}

/**
 * Credential for Construct's own /api intent endpoints, sent as the
 * `x-intent-secret` header. On a homeserver Vercel can't reach (kafagoz.com),
 * that's the device token the Pi minted (see deviceToken.ts). Otherwise it's
 * the signed-in user's Matrix access token, which the server checks with the
 * homeserver (api/_auth.js). null when signed out.
 */
export function intentCredential(): string | null {
  return deviceToken() ?? matrixAccessToken()
}

/** The signed-in user's Matrix access token. Falls back to the stored login,
    since some callers run on launch before the client is initialized. */
export function matrixAccessToken(): string | null {
  try {
    return getClient().getAccessToken()
  } catch {
    return loadAuth()?.accessToken ?? null
  }
}

/**
 * Force an immediate sync catch-up — call on app foreground. iOS suspends the
 * WebView, killing the in-flight /sync long-poll; without this the SDK waits out
 * a timeout + backoff before recovering, so the UI shows stale (cached) state
 * for seconds after opening. retryImmediately() short-circuits that wait. No-op
 * (returns false) if the client isn't started or the sync is already healthy.
 */
export function resyncNow(): boolean {
  try {
    return client?.retryImmediately() ?? false
  } catch {
    return false
  }
}

export function destroyClient() {
  stopWatchdog?.()
  stopWatchdog = null
  if (client) {
    client.stopClient()
    client = null
  }
  initPromise = null
}

export interface RoomSummary {
  roomId: string
  name: string
  lastMessage?: string
  lastTs?: number
  /** Newest event of any kind, so rooms whose recent history has no previewable
   *  message (only tool progress, edits, state) still sort by when they were used. */
  activeTs?: number
  /** A Claude Code / Codex agent room: listed as a chat row, not an app tile. */
  agent?: boolean
  /** Archived with !end: listed under "Archived" until a message brings it back. */
  archived?: boolean
  /** The isolated scope an agent room works in ("colonist"); absent for personal. */
  scope?: string
  parentAgentRoomId?: string
  parentAgentName?: string
  agentTreeDepth?: number
  agentTreeLast?: boolean
  agentTreeHasChildren?: boolean
  agentTreeRails?: boolean[]
  unreadCount: number
  /** What a Hermes room's agent left you, in place of the plain unread dot. */
  notice?: RoomNotice
  avatarMxc?: string
  // Absent in caches written before invites were supported — treat as 'join'.
  membership?: 'join' | 'invite'
  // Who sent the invite, for 'invite' rooms only.
  invitedBy?: string
}

export function isInvite(room: RoomSummary): boolean {
  return room.membership === 'invite'
}

// Joins in flight. The spawn tile accepts the invite it waited for while the
// auto-accept below is already joining it; both get the one request.
const joining = new Map<string, Promise<unknown>>()

export async function acceptInvite(roomId: string): Promise<void> {
  let join = joining.get(roomId)
  if (!join) {
    join = getClient().joinRoom(roomId).finally(() => joining.delete(roomId))
    joining.set(roomId, join)
  }
  await join
}

/**
 * Joins agent rooms the bot invites us to, so a spawned room (from `!spawn`,
 * the home-screen tile, or another agent's agent_rooms tools) is just there.
 * Checked on every sync, which covers invites pending at startup and ones
 * arriving live, and catches an invite whose stripped state lands late.
 */
function autoAcceptAgentInvites(c: sdk.MatrixClient, userId: string) {
  // Once per app start: a failed join leaves the invite for the manual Accept
  // instead of being retried on every sync.
  const tried = new Set<string>()
  c.on(sdk.ClientEvent.Sync, (state: string) => {
    if (state !== 'PREPARED' && state !== 'SYNCING') return
    for (const room of c.getRooms()) {
      if (room.getMyMembership() !== 'invite' || tried.has(room.roomId)) continue
      // An invite carries the create event in its stripped state, sender included.
      const create = room.currentState.getStateEvents('m.room.create', '')
      const trusted = isBotAgentInvite({
        createType: create?.getContent()?.type,
        createSender: create?.getSender(),
        inviter: room.currentState.getStateEvents('m.room.member', userId)?.getSender(),
      }, { botId: AGENT_BOT_ID, roomType: AGENT_ROOM_TYPE })
      if (!trusted) continue
      tried.add(room.roomId)
      acceptInvite(room.roomId)
        .then(() => seedAgentPills(c, room.roomId))
        .catch((e) => console.warn(`Auto-accepting ${room.roomId} failed:`, e))
    }
  })
}

export async function declineInvite(roomId: string): Promise<void> {
  await getClient().leave(roomId)
}

// The SDK never trims a room's live timeline: every event since the app
// started stays in it, and agent rooms add hundreds an hour (each streamed
// edit is one). Badges, previews and tile states are recomputed on incoming
// events, so scanning whole timelines made each event cost more the longer
// the app ran, until it stopped responding. Those scans only need the tail.
export const SCAN_WINDOW = 1000

export function recentEvents(room: sdk.Room): sdk.MatrixEvent[] {
  const events = room.getLiveTimeline().getEvents()
  return events.length > SCAN_WINDOW ? events.slice(-SCAN_WINDOW) : events
}

// A single tool-progress line, e.g. `⏺ Read: "src/App.tsx"` — agent rooms emit
// streams of these and they are not something you need to come back and read.
const TOOL_PROGRESS_LINE = /^(?:\*\s*)?\S\S?\s+\w[\w./-]*(?::\s+".{0,80}"(?:\s+\(×\d+\))?|\.\.\.)\s*$/u

export function isThinkingMessage(body: string): boolean {
  return body.split('\n').filter(l => l.trim()).every(l => TOOL_PROGRESS_LINE.test(l.trim()))
}

// Does this event deserve a badge? Agent rooms churn out events that are not
// someone talking to you: streamed `m.replace` edits of a bubble you already
// saw, machine plumbing, tool-progress lines, your own messages. Counting those
// is what produced badges that nothing in the room could explain and that came
// straight back after being cleared.
function countsAsUnread(event: sdk.MatrixEvent, userId: string): boolean {
  const type = event.getType()
  if (type !== 'm.room.message' && type !== 'm.room.encrypted') return false
  if (event.getSender() === userId) return false
  if (event.isRedacted()) return false
  if (event.getRelation()?.rel_type === 'm.replace') return false
  // Encrypted and not yet decrypted — can't inspect content, assume it counts.
  if (type === 'm.room.encrypted' && !event.getClearContent()) return true
  const content = event.getContent()
  if (content?.['com.construct.machine']) return false
  const body = content?.body as string | undefined
  if (!body) return false
  if (isThinkingMessage(body)) return false
  return true
}

// Count unread messages using the local read receipt position rather than
// the server-side notification count, which can stay stale across restarts.
export function getRoomUnreadCount(room: sdk.Room, userId: string): number {
  return unreadEvents(room, userId)?.length ?? room.getUnreadNotificationCount()
}

// Undefined when there is nothing local to count from.
function unreadEvents(room: sdk.Room, userId: string): sdk.MatrixEvent[] | undefined {
  const timeline = recentEvents(room)
  const readUpTo = room.getEventReadUpTo(userId)
  if (!readUpTo) {
    return timeline.filter(e => countsAsUnread(e, userId))
  }
  const readIdx = timeline.findIndex(e => e.getId() === readUpTo)
  if (readIdx === -1) {
    // The receipt points at an event that isn't in the local timeline — usually
    // because it targets an edit or a message that has since scrolled out.
    // Fall back to its timestamp so we still count from the right place instead
    // of trusting the server notification count, which counts the same noise.
    const readTs = room.getReadReceiptForUserId(userId)?.data?.ts
    if (!readTs) return undefined
    return timeline.filter(e => e.getTs() > readTs && countsAsUnread(e, userId))
  }
  return timeline.slice(readIdx + 1).filter(e => countsAsUnread(e, userId))
}

export function isAgentRoom(room: sdk.Room): boolean {
  return room.currentState.getStateEvents('m.room.create', '')?.getContent()?.type === AGENT_ROOM_TYPE
}

/** The unread half of a RoomSummary. A room on screen counts as read. */
export function roomUnread(room: sdk.Room, userId: string, onScreen = false): Pick<RoomSummary, 'unreadCount' | 'notice'> {
  return {
    unreadCount: onScreen ? 0 : getRoomUnreadCount(room, userId),
    // Agent rooms have their own badges (roomAgentState).
    notice: isAgentRoom(room) ? undefined : getRoomNotice(room, userId, onScreen),
  }
}

function getRoomNotice(room: sdk.Room, userId: string, onScreen: boolean): RoomNotice | undefined {
  return roomNotice(noticeMessages(room, userId, onScreen))
}

/** The message behind a room's badge, for the home-screen widget. */
export function pressingMessage(room: sdk.Room, userId: string, onScreen: boolean): { body: string; ts: number; open: boolean } | undefined {
  const messages = noticeMessages(room, userId, onScreen)
  const notice = pressingNotice(messages)
  if (!notice) return undefined
  const { body = '', ts } = messages[notice.index]
  return { body, ts, open: notice.open }
}

function noticeMessages(room: sdk.Room, userId: string, onScreen: boolean): (NoticeMessage & { body?: string })[] {
  const unread = new Set(onScreen ? [] : unreadEvents(room, userId))
  const owners = getRoomOwners(room)
  const messages: (NoticeMessage & { body?: string })[] = []
  for (const e of recentEvents(room)) {
    if (e.getType() !== 'm.room.message' || e.isRedacted()) continue
    const sender = e.getSender() ?? ''
    if (sender === userId) {
      if (e.getRelation()?.rel_type !== 'm.replace') messages.push({ own: true, ts: e.getTs(), unread: false })
      continue
    }
    if (!countsAsUnread(e, userId)) continue
    const content = e.replacingEvent()?.getContent()?.['m.new_content'] ?? e.getContent()
    if (content['com.construct.tool_progress'] || content['com.construct.interim']) continue
    const body = typeof content.body === 'string' ? content.body : ''
    messages.push({
      own: false,
      ts: e.getTs(),
      body,
      unread: unread.has(e),
      tag: parseNotice(content[NOTICE_KEY]),
      form: !!extractFormBlock(body).form || !!extractLogRequest(body).reason,
      // Only counts while unread, so read history is spared the parse.
      choices: unread.has(e) && isChoiceList(parseActions(body).actions),
      peer: owners.size > 0 && !owners.has(sender),
    })
  }
  return messages
}

function listedRooms(c: sdk.MatrixClient): sdk.Room[] {
  return c.getRooms().filter((room) => {
    const createEvent = room.currentState.getStateEvents('m.room.create', '')
    if (createEvent?.getContent()?.type === 'm.space') return false
    if (isHiddenRoom(room)) return false
    const membership = room.getMyMembership()
    return membership === 'join' || membership === 'invite'
  })
}

function getRooms(c: sdk.MatrixClient, userId: string): RoomSummary[] {
  return listedRooms(c)
    .map((room) => toRoomSummary(room, userId))
    .sort((a, b) => a.name.localeCompare(b.name))
}

// The room list as it stands right now, for callers that need to re-derive it
// rather than trust a snapshot taken at startup.
export function toRoomSummaries(c: sdk.MatrixClient, userId: string): RoomSummary[] {
  return getRooms(c, userId)
}

/** Which rooms the list holds and your membership in each, as one cheap string
    that changes only when that does. No timeline is read. */
export function listedRoomsKey(c: sdk.MatrixClient): string {
  return listedRooms(c).map((r) => `${r.roomId}|${r.getMyMembership()}`).sort().join('\n')
}

// The newest message worth previewing: its latest edit, and not an agent's
// tool-progress line or an edit event standing alone.
export function lastPreviewMessage(room: sdk.Room): { body: string; ts: number } | undefined {
  const timeline = recentEvents(room)
  for (let i = timeline.length - 1; i >= 0; i--) {
    const e = timeline[i]
    if (e.getType() !== 'm.room.message') continue
    const content = e.getContent()
    if (content['m.relates_to']?.rel_type === 'm.replace') continue
    const edited = e.replacingEvent()?.getContent()?.['m.new_content'] ?? content
    if (edited['com.construct.tool_progress']) continue
    if (typeof edited.body !== 'string' || !edited.body.trim()) continue
    return { body: edited.body, ts: e.getTs() }
  }
  return undefined
}

export function lastActivityTs(room: sdk.Room): number | undefined {
  const ts = room.getLastActiveTimestamp()
  return ts > 0 ? ts : undefined
}

// Last used first. Falls back to the preview message's time for rooms that
// have no live timeline loaded yet.
export function byRecentActivity(a: RoomSummary, b: RoomSummary): number {
  return (b.activeTs ?? b.lastTs ?? 0) - (a.activeTs ?? a.lastTs ?? 0)
}

export function toRoomSummary(room: sdk.Room, userId: string): RoomSummary {
  const invited = room.getMyMembership() === 'invite'
  const last = invited ? undefined : lastPreviewMessage(room)
  const avatarEvent = room.currentState.getStateEvents('m.room.avatar', '')
  const avatarMxc = avatarEvent?.getContent()?.url ?? undefined
  return {
    roomId: room.roomId,
    name: room.name,
    parentAgentRoomId: room.currentState.getStateEvents('com.construct.agent.lineage', '')?.getContent()?.parent_room_id ?? undefined,
    lastMessage: last?.body,
    lastTs: last?.ts,
    activeTs: invited ? undefined : lastActivityTs(room),
    agent: isAgentRoom(room),
    // The bot sets it on !end and empties it when the room is used again.
    archived: room.currentState.getStateEvents(ARCHIVED_EVENT, '')?.getContent()?.archived_at != null,
    scope: room.currentState.getStateEvents(SCOPE_EVENT, '')?.getContent()?.scope || undefined,
    // An unjoined room has no readable timeline, so a count would be meaningless.
    ...(invited ? { unreadCount: 0 } : roomUnread(room, userId)),
    avatarMxc,
    membership: invited ? 'invite' : 'join',
    invitedBy: invited
      ? room.currentState.getStateEvents('m.room.member', userId)?.getSender()
      : undefined,
  }
}

// Derive a stable 32-byte key deterministically from userId+deviceId.
// Simple hash instead of crypto.subtle (which requires HTTPS).
function getCryptoStorageKey(userId: string, deviceId: string): Uint8Array {
  const input = `matrix-pwa:${userId}:${deviceId}`
  const key = new Uint8Array(32)
  for (let i = 0; i < input.length; i++) {
    key[i % 32] = (key[i % 32]! * 31 + input.charCodeAt(i)) & 0xff
  }
  return key
}

async function wipeIndexedDbs(filter: (name: string) => boolean) {
  const dbs = await indexedDB.databases()
  await Promise.all(
    dbs
      .filter((db) => db.name && filter(db.name))
      .map((db) => new Promise<void>((res) => {
        const req = indexedDB.deleteDatabase(db.name!)
        req.onsuccess = () => res()
        req.onerror = () => res()
        req.onblocked = () => res()
      })),
  )
}

async function wipeCryptoStores() {
  await wipeIndexedDbs((name) => name.includes('crypto'))
}

// Which session (user|device) the crypto store was last opened for. Absent on
// installs from before this existed, which then keep their store untouched.
const CRYPTO_OWNER_KEY = 'construct:crypto-owner'
const CRYPTO_RELOAD_KEY = 'construct:crypto-reload'

function readCryptoOwner(): string | null {
  try { return localStorage.getItem(CRYPTO_OWNER_KEY) } catch { return null }
}

function writeCryptoOwner(owner: string): boolean {
  try { localStorage.setItem(CRYPTO_OWNER_KEY, owner); return true } catch { return false }
}

/** Reloads the page at most once a minute; false when it just did. */
function reloadOnceForCrypto(): boolean {
  try {
    const last = Number(sessionStorage.getItem(CRYPTO_RELOAD_KEY) ?? 0)
    if (Date.now() - last < 60_000) return false
    sessionStorage.setItem(CRYPTO_RELOAD_KEY, String(Date.now()))
  } catch { return false }
  window.location.reload()
  return true
}

export async function destroyAndWipeStores(userId: string) {
  destroyClient()
  // The delete below can be blocked by the stopped client's open connection;
  // this makes the next sign-in wipe it again before opening it.
  writeCryptoOwner('stale')
  await wipeIndexedDbs((name) => name.includes('crypto') || name.startsWith(`construct:store:${userId}`))
  localStorage.removeItem(`construct:rooms:${userId}`)
  clearDrafts(userId)
}

// iOS WebKit drops every IndexedDB connection the page holds when it kills its
// storage process, which it does to apps left in the background. Nothing
// reconnects: the Rust crypto store keeps the dead handle, and every encrypt or
// decrypt after that (sending, spawning) fails with "The database connection is
// closing" until the page is reloaded.
const LOST_STORAGE = /database connection is closing|Indexed Database server lost/i

export function isStorageLostError(e: unknown): boolean {
  return LOST_STORAGE.test(String((e as Error)?.message ?? e))
}

/**
 * Shown in place of the raw DomException when a send hits the dead store.
 * Not reloaded for you there: that would throw away the text you just typed.
 */
export function sendErrorMessage(e: unknown, fallback: string): string {
  if (isStorageLostError(e)) return 'The app lost its local storage in the background. Reload it (Settings → Reload app) and try again.'
  // The SDK's bare "fetch failed", after sendRetry.ts has used up its attempts.
  if (e instanceof sdk.ConnectionError) return "Couldn't reach the server, so this wasn't confirmed as sent. Try again."
  return (e as Error)?.message ?? fallback
}

const RELOAD_GUARD_KEY = 'construct:storage-lost-reload'

/**
 * Reloads the page to reopen the stores: right away when it is on screen,
 * otherwise as it comes back, before anything is typed into it. At most once
 * a minute, so a store that dies again on startup can't loop.
 */
export function recoverFromLostStorage() {
  try {
    const last = Number(sessionStorage.getItem(RELOAD_GUARD_KEY) ?? 0)
    if (Date.now() - last < 60_000) return
    sessionStorage.setItem(RELOAD_GUARD_KEY, String(Date.now()))
  } catch { /* no sessionStorage — reload anyway */ }
  if (document.visibilityState === 'visible') {
    window.location.reload()
    return
  }
  const onVisible = () => {
    if (document.visibilityState !== 'visible') return
    document.removeEventListener('visibilitychange', onVisible)
    window.location.reload()
  }
  document.addEventListener('visibilitychange', onVisible)
}

const STALL_RELOAD_KEY = 'construct:sync-stall-reload'

/** Does the homeserver answer this session? A signed-out one counts as no: reloading can't fix that. */
async function serverAnswers(auth: AuthState): Promise<boolean> {
  const giveUp = new AbortController()
  const timer = setTimeout(() => giveUp.abort(), 8_000)
  try {
    const res = await fetch(`${auth.homeserver.replace(/\/$/, '')}/_matrix/client/v3/account/whoami`, {
      headers: { Authorization: `Bearer ${auth.accessToken}` },
      cache: 'no-store',
      signal: giveUp.signal,
    })
    return res.ok
  } catch {
    return false
  } finally {
    clearTimeout(timer)
  }
}

function syncWatchdogFor(c: sdk.MatrixClient, auth: AuthState, stage: () => string): SyncWatchdog {
  // Also kept here, so a device that can't store the time still waits between reloads.
  let reloadedAt = 0
  return createSyncWatchdog({
    now: () => Date.now(),
    visible: () => document.visibilityState === 'visible',
    probe: () => serverAnswers(auth),
    retry: () => c.retryImmediately(),
    held: reloadHeld,
    stage,
    lastReload: () => {
      try { return Math.max(reloadedAt, Number(localStorage.getItem(STALL_RELOAD_KEY) ?? 0)) } catch { return Date.now() }
    },
    reload: () => {
      reloadedAt = Date.now()
      try { localStorage.setItem(STALL_RELOAD_KEY, String(reloadedAt)) } catch { return }
      window.location.reload()
    },
    log: logConnection,
  })
}

async function doInit(auth: AuthState): Promise<RoomSummary[]> {
  mark('init')
  // Persist room timeline to IndexedDB so subsequent loads skip the full sync wait
  let s: sdk.IndexedDBStore | null = null
  try {
    s = new sdk.IndexedDBStore({
      indexedDB: window.indexedDB,
      dbName: `construct:store:${auth.userId}`,
      localStorage: window.localStorage,
    })
  } catch (e) {
    console.warn('IndexedDB store unavailable, falling back to in-memory:', e)
    s = null
  }
  // Where the sync loop is, for the log line when it stalls.
  let syncStage: SyncStage | 'starting up' | 'processed, saving it' = 'starting up'
  let watchdog: SyncWatchdog | null = null
  const deadlineFetch = withBodyDeadline(loggingFetch, {
    log: logConnection,
    onSync: (stage) => {
      syncStage = stage
      // A big reply on a slow network is progress, although nothing has landed yet.
      if (stage === 'reading the reply') watchdog?.progress()
    },
  })
  client = sdk.createClient({
    baseUrl: auth.homeserver,
    accessToken: auth.accessToken,
    userId: auth.userId,
    deviceId: auth.deviceId,
    // Required for getEventTimeline (/context); defaults to false otherwise.
    timelineSupport: true,
    fetchFn: withSavedVersions(withSendRetry(deadlineFetch, { log: logConnection }), auth, () => note('versionsSaved', 1)),
    ...(s ? { store: s } : {}),
  })
  const c = client
  startConnectionLog(c)
  startHangRecorder(c)

  // startClient waits on /versions before it replays the cached sync, so on a
  // slow network the rooms couldn't open until that round trip finished. The
  // answer saved by the last launch comes back at once (withSavedVersions); on
  // a first launch, asking now at least overlaps with the stores opening. The
  // SDK keeps the answer and reuses it.
  c.getVersions().then(() => mark('versions'), () => {})

  // Opening the sync store (which reads the whole saved sync back) and
  // starting the crypto WASM don't depend on each other: run them together
  // instead of one after the other.
  const storeReady = (async () => {
    if (!s) return
    try {
      await s.startup()
      // The sync store's connection dies at the same moment the crypto store's
      // does, and unlike that one it says so.
      s.on('closed', () => {
        console.warn('IndexedDB connection lost, reloading')
        recoverFromLostStorage()
      })
    } catch (e) {
      console.warn('IndexedDB store init failed, falling back to in-memory:', e)
      c.store = new sdk.MemoryStore({ localStorage: window.localStorage })
    }
    mark('store')
  })()

  const storageKey = getCryptoStorageKey(auth.userId, auth.deviceId)

  // The Rust crypto store is one IndexedDB database whatever the account, so
  // signing in as someone else (e.g. moving from matrix.org to the Pi server)
  // finds the old account's keys in it and initRustCrypto refuses. Wiping it
  // after that failure doesn't work: the failed attempt (or the signed-out
  // client) still holds a connection, the delete is blocked, and the retry
  // throws again, so the rooms never load. Wipe it before anything opens it,
  // whenever the store belongs to a different session than this one.
  const owner = `${auth.userId}|${auth.deviceId}`
  const storedOwner = readCryptoOwner()
  if (storedOwner && storedOwner !== owner) await wipeCryptoStores()

  try {
    await c.initRustCrypto({ storageKey })
  } catch (e) {
    console.warn('E2EE init failed, wiping crypto stores and retrying:', e)
    await wipeCryptoStores()
    try {
      // Reuse the same client — creating a new one would overwrite the
      // module-level `client` and leave consumers holding a stale reference
      await c.initRustCrypto({ storageKey })
    } catch (e2) {
      // Most likely the wipe was blocked by this page's own open connection
      // to a store from before the owner was recorded. Mark the store stale
      // and reload once: on a fresh page the wipe above runs before anything
      // opens the database.
      if (writeCryptoOwner('stale') && reloadOnceForCrypto()) return new Promise<RoomSummary[]>(() => {})
      throw e2
    }
  }
  writeCryptoOwner(owner)
  mark('crypto')
  await storeReady

  // The first network sync after launch, and after every resume, for the
  // field timings (perf.ts). Cheap: a flag check per sync.
  c.on(sdk.ClientEvent.Sync, (state: string, _prev: string | null, data?: { fromCache?: boolean }) => {
    if (state === 'SYNCING' && !data?.fromCache) {
      syncLanded()
      syncStage = 'processed, saving it'
      watchdog?.progress()
    }
    // Not before the rooms are in: a first sign-in's sync can take minutes.
    if (state === 'PREPARED' && !watchdog && client === c) {
      watchdog = syncWatchdogFor(c, auth, () => syncStage)
      stopWatchdog?.()
      stopWatchdog = runSyncWatchdog(watchdog)
    }
  })

  return new Promise<RoomSummary[]>((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('Sync timed out')), 30000)

    const onSync = (state: string) => {
      if (state === 'PREPARED' || state === 'SYNCING') {
        mark('prepared')
        note('rooms', c.getRooms().length)
        clearTimeout(timeout)
        c.off(sdk.ClientEvent.Sync, onSync)
        c.getCrypto()?.checkKeyBackupAndEnable().catch(() => {})
        const rooms = getRooms(c, auth.userId)
        setCachedRooms(auth.userId, rooms)
        resolve(rooms)
      } else if (state === 'ERROR') {
        clearTimeout(timeout)
        c.off(sdk.ClientEvent.Sync, onSync)
        reject(new Error('Sync failed'))
      }
    }

    c.on(sdk.ClientEvent.Sync, onSync)
    autoAcceptAgentInvites(c, auth.userId)
    c.startClient({ lazyLoadMembers: true })
  })
}

const ROOM_ORDER_KEY = (userId: string) => `construct:room-order:${userId}`

// The order lives in Matrix account data so it follows the account to every
// device. localStorage stays as a mirror: it is the only thing available for
// the first paint, before the client exists and the initial sync has landed.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const ROOM_ORDER_EVENT = 'com.construct.room_order' as any

export function getRoomOrder(userId: string): string[] | null {
  try {
    const raw = localStorage.getItem(ROOM_ORDER_KEY(userId))
    return raw ? (JSON.parse(raw) as string[]) : null
  } catch {
    return null
  }
}

// The server-side order, once a client exists. Returns null when this account
// has never saved one — callers should then keep whatever they already have
// rather than falling back to alphabetical.
export function getRemoteRoomOrder(c: sdk.MatrixClient): string[] | null {
  const content = c.getAccountData(ROOM_ORDER_EVENT)?.getContent() as { order?: unknown } | undefined
  const order = content?.order
  if (!Array.isArray(order)) return null
  return order.filter((id): id is string => typeof id === 'string')
}

// Local mirror only — for writing back an order that came *from* the server,
// which must not be echoed straight back to it.
export function cacheRoomOrder(userId: string, order: string[]) {
  try {
    localStorage.setItem(ROOM_ORDER_KEY(userId), JSON.stringify(order))
  } catch {}
}

export function setRoomOrder(userId: string, order: string[]) {
  cacheRoomOrder(userId, order)
  // Fire-and-forget: a failed write must not undo the local reorder the user
  // just made, and the next drag re-sends the whole list anyway.
  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    client?.setAccountData(ROOM_ORDER_EVENT, { order } as any)?.catch?.(() => {})
  } catch { /* no client yet — the local mirror still holds the order */ }
}

export function applyRoomOrder(rooms: RoomSummary[], order: string[]): RoomSummary[] {
  const orderMap = new Map(order.map((id, i) => [id, i]))
  return [...rooms].sort((a, b) => {
    const ai = orderMap.get(a.roomId) ?? Infinity
    const bi = orderMap.get(b.roomId) ?? Infinity
    if (ai !== bi) return ai - bi
    // Rooms with no saved position all land after the ordered ones, oldest
    // first — so a freshly spawned agent room shows up at the bottom instead
    // of wherever its name happens to sort.
    return (a.lastTs ?? 0) - (b.lastTs ?? 0)
  })
}

const ROOMS_CACHE_KEY = (userId: string) => `construct:rooms:${userId}`

export function getCachedRooms(userId: string): RoomSummary[] | null {
  try {
    const raw = localStorage.getItem(ROOMS_CACHE_KEY(userId))
    return raw ? (JSON.parse(raw) as RoomSummary[]) : null
  } catch {
    return null
  }
}

/** Keep the cold-start snapshot current. Without this the cache only ever held
    the list as it looked at the previous launch's PREPARED — which comes from
    the persisted store, so invites and rooms created on another device stayed
    invisible on first paint until a sync landed. */
// The live list changes on every streamed edit (the row preview follows the
// reply), and writing the whole list to localStorage is synchronous on the
// main thread. Keep the latest and write it at most every 2 s, and straight
// away when the app goes to the background, which is what the next launch reads.
let pendingRooms: { userId: string; rooms: RoomSummary[] } | null = null
let pendingRoomsTimer: ReturnType<typeof setTimeout> | undefined
function flushCachedRooms() {
  clearTimeout(pendingRoomsTimer)
  pendingRoomsTimer = undefined
  if (!pendingRooms) return
  setCachedRooms(pendingRooms.userId, pendingRooms.rooms)
  pendingRooms = null
}
if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flushCachedRooms() })
  window.addEventListener('pagehide', flushCachedRooms)
}

export function cacheRooms(userId: string, rooms: RoomSummary[]) {
  pendingRooms = { userId, rooms }
  pendingRoomsTimer ??= setTimeout(flushCachedRooms, 2000)
}

function setCachedRooms(userId: string, rooms: RoomSummary[]) {
  try {
    localStorage.setItem(ROOMS_CACHE_KEY(userId), JSON.stringify(rooms))
  } catch {}
}

export function fetchJoinedRooms(auth: AuthState): Promise<RoomSummary[]> {
  // Dedupe: React Strict Mode double-invokes effects in dev. Reusing the same
  // promise prevents a second call from overwriting the module-level client
  // mid-crypto-init and racing on the shared IndexedDB stores.
  //
  // But only the *initialisation* is deduped, not its result: that resolved to
  // the room list as it was at startup, so a later remount (navigating back
  // from a chat) re-rendered a stale snapshot and any invite that had arrived
  // since stayed invisible until a full reload. Recompute from the live client.
  if (initPromise) {
    return initPromise.then((initial) => {
      if (!client) return initial
      const rooms = getRooms(client, auth.userId)
      setCachedRooms(auth.userId, rooms)
      return rooms
    })
  }
  initPromise = doInit(auth).catch((e) => {
    initPromise = null
    throw e
  })
  return initPromise
}
