import { Capacitor, registerPlugin } from '@capacitor/core'
import type { RoomNotice } from './roomNotice'
import { getClient, matrixAccessToken } from './matrix'
import { deviceToken } from './deviceToken'
import { resolveMediaBase64 } from './mediaUrl'
import { API_ORIGIN, piApiBase } from './apiUrl'
import { loadAuth } from './auth'

/**
 * Live Activity (Dynamic Island / lock screen) bridge — native iOS only.
 * Implemented by LiveActivityPlugin in ios/App/App/AppDelegate.swift.
 *
 * Real activities are started by the server; start/update/end
 * here exist for the debug overlay to exercise the widget locally.
 */

export type LiveActivityTone = 'neutral' | 'success' | 'warning' | 'error'

export interface LiveActivityAction {
  label: string
  /** Text posted to roomId when the button is tapped. */
  send: string
}

/** Mirrors ConstructActivityAttributes.ContentState. */
export interface LiveActivityState {
  title?: string
  body?: string
  tone?: LiveActivityTone
  /** 0...1 */
  progress?: number
  /** e.g. "3/5" */
  step?: string
  /** At most 3; extras are dropped. */
  actions?: LiveActivityAction[]
  roomId?: string
  roomName?: string
  /** Unix seconds. */
  endsAt?: number
  /** Unix seconds. Sleep card: counts up from here. */
  startedAt?: number
}

interface LiveActivityPlugin {
  isSupported(): Promise<{ supported: boolean }>
  // No activityId → a fresh one. An id already on screen is updated instead.
  start(options: LiveActivityState & { activityId?: string }): Promise<{ activityId: string }>
  // Merges into the activity's current state; omitted fields keep their value.
  update(options: LiveActivityState & { activityId: string }): Promise<void>
  // No activityId → ends every activity.
  end(options?: { activityId?: string }): Promise<void>
  // homeserver/userId: native builds before BEN-376 ignore them. matrixToken:
  // builds before BEN-378 ignore it and resolve with nothing.
  saveIntentConfig(options: {
    secret: string; apiBase: string; room: string; homeserver?: string; userId?: string; matrixToken?: string
  }): Promise<{ matrixToken?: boolean } | undefined>
  donateShareTargets(options: { rooms: { roomId: string; name: string; avatar?: string }[]; remove?: string[] }): Promise<void>
  // Separate from the donation above: the Live Activity needs an avatar on disk
  // for *every* room, not just the ones enabled for sharing.
  cacheRoomAvatars(options: { rooms: { roomId: string; avatar: string }[] }): Promise<void>
  // Native builds before the "What's new" widget don't have it.
  setInbox(options: { items?: InboxItem[] }): Promise<void>
  // Native builds before rooms were in the system search don't have it.
  indexRooms(options: { rooms: SearchableRoom[] }): Promise<void>
  // Native builds before the visit log don't have these two.
  visitLog(options: { enabled?: boolean }): Promise<VisitLogStatus>
  openAppSettings(): Promise<void>
  isMacApp(): Promise<{ value: boolean }>
  macZoom(options: { step?: number }): Promise<{ zoom: number }>
  appIcon(): Promise<{ supported: boolean; name: string | null }>
  setAppIcon(options: { name: string | null }): Promise<void>
  copyText(options: { text: string }): Promise<void>
  // Native builds before the Lobby voice overlay don't have these.
  lobbyVoices(): Promise<{ languages: LobbyVoiceLanguage[] }>
  setLobbyVoice(options: { language: string; id: string | null }): Promise<void>
  previewLobbyVoice(options: { language: string; id?: string | null }): Promise<void>
}

/** The visit log on this device (VisitLog.swift). */
export interface VisitLogStatus {
  enabled: boolean
  /** The two weeks are over and it switched itself off. */
  finished: boolean
  permission: 'always' | 'whenInUse' | 'notAsked' | 'denied'
  precise: boolean
  /** Visits not delivered to the Pi yet. */
  waiting: number
}

/** One room as the iPad/iPhone system search shows it. */
export interface SearchableRoom {
  roomId: string
  name: string
  /** Second line of the result. */
  detail?: string
}

/** One room on the "What's new" widget (InboxStore.swift). */
export interface InboxItem {
  roomId: string
  name: string
  kind: RoomNotice | 'unread'
  text: string
  /** Milliseconds. */
  ts: number
  open: boolean
}

export interface LobbyVoice {
  id: string
  name: string
  quality: 'premium' | 'enhanced' | 'default'
}

/** One language the Lobby overlay reads answers in (LobbyVoice.swift). */
export interface LobbyVoiceLanguage {
  language: 'en' | 'tr'
  /** The saved pick; null = automatic (the best installed). */
  chosen: string | null
  /** The voice it reads with right now. */
  using: string | null
  /** Installed voices, best first. */
  voices: LobbyVoice[]
}

// The installed app loads the deployed site, so this web code can be newer than
// the native plugin it calls: every wrapper below must cope with a method that
// doesn't exist yet (see CLAUDE.md).
const plugin = registerPlugin<LiveActivityPlugin>('LiveActivity')

/** Set once the native side has said it keeps the Matrix token separately
    (BEN-378), so later launches hand it the device token in one call. */
const NATIVE_SPLIT_KEY = 'construct:native-matrix-token'
const nativeSplit = (): boolean => {
  try { return localStorage.getItem(NATIVE_SPLIT_KEY) === '1' } catch { return false }
}

/**
 * Hand the native side what its background code needs (it runs without the
 * webview): the API credential, API base, and default room. The native side
 * and its extensions send `secret` as `x-intent-secret` to Construct's /api
 * routes unchanged. Call once on launch, after login. No-op off native or
 * before login.
 *
 * The homeserver, user id and Matrix token let a reply to a room on the
 * signed-in account's own server go straight to that homeserver instead of
 * through Vercel, which can't reach a tailnet-only server (BEN-376).
 *
 * `secret` is the Pi-minted device token when there is one (BEN-378), but only
 * for a native build that keeps `matrixToken` separately and says so in its
 * reply. Older builds send `secret` to the homeserver for those replies too,
 * so they keep getting the Matrix token: handing them the device token would
 * break taps in kafagoz.com rooms.
 */
export async function saveIntentConfig(room: string): Promise<void> {
  if (!Capacitor.isNativePlatform()) return
  const matrixToken = matrixAccessToken()
  if (!matrixToken) return
  const device = deviceToken()
  const auth = loadAuth()
  const base = {
    matrixToken,
    apiBase: piApiBase() ?? API_ORIGIN,
    room,
    ...(auth?.homeserver && auth.userId ? { homeserver: auth.homeserver, userId: auth.userId } : {}),
  }
  const split = nativeSplit()
  const r = await plugin.saveIntentConfig({ ...base, secret: device && split ? device : matrixToken }).catch(() => undefined)
  if (!split && r?.matrixToken === true) {
    try { localStorage.setItem(NATIVE_SPLIT_KEY, '1') } catch { /* storage unavailable */ }
    if (device) await plugin.saveIntentConfig({ ...base, secret: device }).catch(() => {})
  }
}

/** Hand the "What's new" widget its list; null forgets it (signed out). */
export async function setInbox(items: InboxItem[] | null): Promise<void> {
  if (!Capacitor.isNativePlatform()) return
  await plugin.setInbox(items ? { items } : {}).catch(() => {})
}

/** Read the visit log, or switch it on or off on this device. Null where the
 *  native build doesn't have it, or the account has no Pi to send visits to. */
export async function visitLog(enabled?: boolean): Promise<VisitLogStatus | null> {
  if (!Capacitor.isNativePlatform()) return null
  if (enabled !== false && !piApiBase()) return null
  return plugin.visitLog(enabled === undefined ? {} : { enabled }).catch(() => null)
}

export async function openAppSettings(): Promise<void> {
  await plugin.openAppSettings().catch(() => {})
}

/** Make the system search find exactly these rooms; an empty list clears it
 *  (signed out). Names only, never message text. */
export async function indexRooms(rooms: SearchableRoom[]): Promise<void> {
  if (!Capacitor.isNativePlatform()) return
  await plugin.indexRooms({ rooms }).catch(() => {})
}

/**
 * Donate the user's rooms as direct-share targets so they appear (with names)
 * in the share sheet's suggestions row. The Share Extension reads the picked
 * room from the intent. No-op off native.
 */
export async function donateShareTargets(
  rooms: { roomId: string; name: string; avatarMxc?: string }[],
  removeRoomIds: string[] = [],
): Promise<void> {
  if (!Capacitor.isNativePlatform()) return
  let client: ReturnType<typeof getClient> | null
  try { client = getClient() } catch { client = null }
  const payload = await Promise.all(rooms.slice(0, 12).map(async r => ({
    roomId: r.roomId,
    name: r.name,
    avatar: client && r.avatarMxc
      ? (await resolveMediaBase64(client, r.avatarMxc, 96, 96, 'crop')) ?? undefined
      : undefined,
  })))
  await plugin.donateShareTargets({ rooms: payload, remove: removeRoomIds }).catch(() => {})
}

/**
 * Cache every room's avatar where the Live Activity can read it. It renders
 * without network access, so the image has to be on disk before a message
 * arrives — and unlike donateShareTargets this covers all rooms, since what the
 * lock screen can draw shouldn't depend on the share-sheet settings.
 */
export async function cacheRoomAvatars(
  rooms: { roomId: string; avatarMxc?: string }[],
): Promise<void> {
  if (!Capacitor.isNativePlatform()) return
  let client: ReturnType<typeof getClient> | null
  try { client = getClient() } catch { return }
  if (!client) return
  const withAvatars = rooms.filter(r => r.avatarMxc).slice(0, 50)
  if (withAvatars.length === 0) return
  const resolved = await Promise.all(withAvatars.map(async r => {
    const avatar = await resolveMediaBase64(client!, r.avatarMxc!, 96, 96, 'crop')
    return avatar ? { roomId: r.roomId, avatar } : null
  }))
  // Explicit guard: filter(Boolean) doesn't narrow away the nulls for tsc.
  const payload = resolved.filter((r): r is { roomId: string; avatar: string } => r !== null)
  if (payload.length === 0) return
  await plugin.cacheRoomAvatars({ rooms: payload }).catch(() => {})
}

/** True when running as an iPad app on a Mac (Designed for iPad). */
export async function isMacApp(): Promise<boolean> {
  if (!Capacitor.isNativePlatform()) return false
  try {
    return (await plugin.isMacApp()).value
  } catch {
    return false
  }
}

/** On the Mac: zoom the page one step in (1), out (-1) or back to standard
 *  (0); with no step, just read it. Resolves to the zoom now in effect. */
export async function macZoom(step?: 1 | -1 | 0): Promise<number | null> {
  try {
    return (await plugin.macZoom(step === undefined ? {} : { step })).zoom
  } catch {
    return null
  }
}

/** The home-screen icon: null when it can't be changed here (web, or a
 *  device without alternate icons); otherwise the alternate's name, or null
 *  for the default. */
export async function getAppIcon(): Promise<{ name: string | null } | null> {
  if (!Capacitor.isNativePlatform()) return null
  try {
    const { supported, name } = await plugin.appIcon()
    return supported ? { name: name ?? null } : null
  } catch {
    return null
  }
}

/** Switch the home-screen icon; null goes back to the default. iOS confirms
 *  with its own alert. */
export async function setAppIcon(name: string | null): Promise<void> {
  await plugin.setAppIcon({ name })
}

/** The Lobby overlay's voices, or null where the native build has no overlay. */
export async function getLobbyVoices(): Promise<LobbyVoiceLanguage[] | null> {
  if (!Capacitor.isNativePlatform()) return null
  try {
    const { languages } = await plugin.lobbyVoices()
    return Array.isArray(languages) ? languages : null
  } catch {
    return null
  }
}

/** id null goes back to automatic. */
export async function setLobbyVoice(language: string, id: string | null): Promise<void> {
  await plugin.setLobbyVoice({ language, id })
}

/** Says a sample line in that voice; quiet where the build can't. */
export async function previewLobbyVoice(language: string, id: string | null): Promise<void> {
  try { await plugin.previewLobbyVoice({ language, id }) } catch { /* older build */ }
}

/** Write to the system pasteboard natively. See lib/clipboard.ts for why. */
export async function copyTextNative(text: string): Promise<void> {
  await plugin.copyText({ text })
}

/** Raw plugin access — errors propagate. For diagnostics/tests. */
export const liveActivityPlugin = plugin

/** Whether Live Activities can run — native platform, iOS 16.2+, and enabled in Settings. */
export async function liveActivitySupported(): Promise<boolean> {
  if (!Capacitor.isNativePlatform()) return false
  try {
    const { supported } = await plugin.isSupported()
    return supported
  } catch {
    return false
  }
}
