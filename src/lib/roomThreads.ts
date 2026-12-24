import * as sdk from 'matrix-js-sdk'
import type { Message } from '../types'
import { parseBundle, parseSeen, ThreadIndex, THREADS_SEEN_TYPE, withSeen, type ThreadSummary } from './threads'

const LIST_LIMIT = 50
const PAGE = 100
const MAX_PAGES = 20
// Replies older than this never count as unread: threads from before anyone
// kept track of what was seen would otherwise all ask for attention at once.
const UNREAD_MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000

/**
 * The threads of one room: what the timeline brings, completed from the server
 * where the timeline doesn't reach (see lib/threads.ts for why the SDK's own
 * thread support is off).
 *
 * A store for useSyncExternalStore: `version` moves when anything about a
 * thread changed, and stays at 0 in a room that has none.
 */
export class RoomThreads {
  readonly index = new ThreadIndex<sdk.MatrixEvent>()
  version = 0
  private client: sdk.MatrixClient
  private roomId: string
  private userId: string
  private subs = new Set<() => void>()
  /** Roots the server sent along, for threads older than the loaded timeline. */
  private roots = new Map<string, sdk.MatrixEvent>()
  private seen: Record<string, number> = {}
  private listed = false
  /** Loads under way or done, by root and the newest reply they were for. */
  private loads = new Map<string, Promise<void>>()
  private queue: Promise<void> = Promise.resolve()
  private traced = new Set<string>()

  constructor(client: sdk.MatrixClient, roomId: string, userId: string) {
    this.client = client
    this.roomId = roomId
    this.userId = userId
  }

  /** Follows the room until the returned function is called. */
  start(): () => void {
    const { client } = this
    const mine = (room: sdk.Room | undefined) => room?.roomId === this.roomId
    const onTimeline = (event: sdk.MatrixEvent, room: sdk.Room | undefined) => { if (mine(room)) this.ingest([event]) }
    const onDecrypted = (event: sdk.MatrixEvent) => {
      if (event.getRoomId() === this.roomId && this.index.rootFor(event.getId() ?? '')) this.bump()
    }
    const onEcho = (event: sdk.MatrixEvent, room: sdk.Room, oldId?: string) => {
      const id = event.getId()
      if (!mine(room) || !id) return
      if (event.status === sdk.EventStatus.CANCELLED) this.index.remove(id)
      else if (oldId && oldId !== id && this.index.rootFor(oldId)) this.index.rename(oldId, event)
      else return
      this.bump()
    }
    const onRedaction = (event: sdk.MatrixEvent, room: sdk.Room) => {
      if (!mine(room)) return
      const id = event.getAssociatedId()
      if (!id || !this.index.any) return
      this.index.remove(id)
      this.bump()
    }
    const onAccountData = (event: sdk.MatrixEvent, room: sdk.Room) => {
      if (mine(room) && event.getType() === THREADS_SEEN_TYPE) this.readSeen()
    }
    // A gap in the sync: the timeline starts over, and replies may be missing.
    const onReset = (room: sdk.Room | undefined) => {
      if (!mine(room) || !this.listed) return
      this.listed = false
      this.list()
    }
    this.readSeen()
    client.on(sdk.RoomEvent.Timeline, onTimeline)
    client.on(sdk.MatrixEventEvent.Decrypted, onDecrypted)
    client.on(sdk.RoomEvent.LocalEchoUpdated, onEcho)
    client.on(sdk.RoomEvent.Redaction, onRedaction)
    client.on(sdk.RoomEvent.AccountData, onAccountData)
    client.on(sdk.RoomEvent.TimelineReset, onReset)
    return () => {
      client.off(sdk.RoomEvent.Timeline, onTimeline)
      client.off(sdk.MatrixEventEvent.Decrypted, onDecrypted)
      client.off(sdk.RoomEvent.LocalEchoUpdated, onEcho)
      client.off(sdk.RoomEvent.Redaction, onRedaction)
      client.off(sdk.RoomEvent.AccountData, onAccountData)
      client.off(sdk.RoomEvent.TimelineReset, onReset)
    }
  }

  subscribe = (onChange: () => void): (() => void) => {
    this.subs.add(onChange)
    return () => { this.subs.delete(onChange) }
  }

  getVersion = (): number => this.version

  private bump() {
    this.version++
    for (const f of this.subs) f()
  }

  private get room() { return this.client.getRoom(this.roomId) }

  private map(raw: object): sdk.MatrixEvent {
    return this.client.getEventMapper()({ room_id: this.roomId, ...raw } as sdk.IEvent)
  }

  private file(event: sdk.MatrixEvent): boolean {
    let news = this.index.add(event)
    const id = event.getId()
    const bundle = parseBundle(event.getUnsigned())
    if (id && bundle && this.index.setBundle(id, bundle)) {
      news = true
      if (!this.index.rootFor(bundle.latestId)) this.index.add(this.map(bundle.latest))
    }
    return news
  }

  ingest(events: sdk.MatrixEvent[]): void {
    let news = false
    for (const e of events) if (this.file(e)) news = true
    if (news && this.index.any) this.bump()
  }

  /** The events that belong in the main chat. */
  mainOnly(events: sdk.MatrixEvent[]): sdk.MatrixEvent[] {
    this.ingest(events)
    if (!this.index.any) return events
    for (const e of events) this.traceEdit(e)
    return events.filter((e) => !this.index.rootFor(e.getId() ?? ''))
  }

  /** Whether an event just in belongs to a thread. */
  claims(event: sdk.MatrixEvent): boolean {
    this.ingest([event])
    if (!this.index.any) return false
    this.traceEdit(event)
    return !!this.index.rootFor(event.getId() ?? '')
  }

  /** The messages that belong in the main chat; the same array when all do. */
  strip(messages: Message[]): Message[] {
    if (!this.index.any) return messages
    const main = messages.filter((m) => !this.index.rootFor(m.eventId))
    return main.length === messages.length ? messages : main
  }

  /** An edit doesn't say which thread its message is in. When that message
   *  isn't loaded, ask the server, or the edit would show up in the main chat. */
  private traceEdit(event: sdk.MatrixEvent) {
    const rel = event.getRelation()
    const target = rel?.rel_type === 'm.replace' ? rel.event_id : undefined
    if (!target || this.traced.has(target) || this.index.rootFor(target) || this.room?.findEventById(target)) return
    this.traced.add(target)
    this.client.fetchRoomEvent(this.roomId, target)
      .then((raw) => this.ingest([this.map(raw)]))
      .catch(() => { this.traced.delete(target) })
  }

  /** The room's latest threads, once: their roots can be far above the loaded timeline. */
  list(): void {
    if (this.listed) return
    this.listed = true
    const path = `/rooms/${encodeURIComponent(this.roomId)}/threads`
    this.client.http.authedRequest<{ chunk?: object[] }>(sdk.Method.Get, path, { limit: String(LIST_LIMIT) }, undefined, { prefix: '/_matrix/client/v1' })
      .then(({ chunk }) => {
        if (!chunk?.length) return
        const roots = chunk.map((raw) => this.map(raw))
        for (const root of roots) this.roots.set(root.getId()!, root)
        this.ingest(roots)
        for (const e of this.room?.getLiveTimeline().getEvents() ?? []) this.traceEdit(e)
      })
      // No network, or a server without the endpoint: the timeline's own
      // threads still work. Another opening of the room asks again.
      .catch(() => { this.listed = false })
  }

  /** Fetches every reply of a thread, unless they are here already. */
  load(rootId: string, always = false): Promise<void> {
    if (!always && !this.index.isPartial(rootId)) return Promise.resolve()
    const key = `${rootId} ${this.index.replies(rootId).at(-1)?.getId() ?? ''}`
    const running = this.loads.get(key)
    if (running) return running
    const run = this.fetchAll(rootId).catch((err) => {
      this.loads.delete(key)
      throw err
    })
    this.loads.set(key, run)
    return run
  }

  /** The same for several, one at a time, in the background. */
  loadPartial(rootIds: string[]): void {
    for (const id of rootIds) {
      if (!this.index.isPartial(id)) continue
      this.queue = this.queue.then(() => this.load(id)).catch(() => {})
    }
  }

  private async fetchAll(rootId: string): Promise<void> {
    let from: string | undefined
    for (let page = 0; page < MAX_PAGES; page++) {
      // recurse: the edits of and reactions to the replies come along.
      const { chunk, next_batch } = await this.client.fetchRelations(this.roomId, rootId, null, null, {
        dir: sdk.Direction.Backward, limit: PAGE, recurse: true, ...(from ? { from } : {}),
      })
      this.ingest(chunk.map((raw) => this.map(raw)))
      from = next_batch ?? undefined
      if (!from || chunk.length === 0) {
        this.index.setComplete(rootId)
        break
      }
    }
    this.bump()
  }

  /** A thread's root, from wherever it is known. */
  root(rootId: string): sdk.MatrixEvent | undefined {
    return this.room?.findEventById(rootId) ?? this.roots.get(rootId)
  }

  /** A root or reply fetched for its thread, which the room's timeline may not hold. */
  find(id: string): sdk.MatrixEvent | undefined {
    return this.roots.get(id) ?? this.index.replies(this.index.rootFor(id) ?? '').find((e) => e.getId() === id)
  }

  async loadRoot(rootId: string): Promise<void> {
    if (this.root(rootId)) return
    const event = this.map(await this.client.fetchRoomEvent(this.roomId, rootId))
    this.roots.set(rootId, event)
    this.ingest([event])
    this.bump()
  }

  summary(rootId: string): ThreadSummary | undefined {
    const seen = Math.max(this.seen[rootId] ?? 0, Date.now() - UNREAD_MAX_AGE_MS)
    return this.index.summary(rootId, this.userId, seen)
  }

  private readSeen() {
    const stored = parseSeen(this.room?.getAccountData(THREADS_SEEN_TYPE)?.getContent())
    let changed = false
    for (const [id, ts] of Object.entries(stored)) {
      if (ts <= (this.seen[id] ?? 0)) continue
      this.seen[id] = ts
      changed = true
    }
    if (changed && this.index.any) this.bump()
  }

  /** You have the thread open: everything in it counts as seen, on every device. */
  markSeen(rootId: string): void {
    const summary = this.summary(rootId)
    if (!summary?.unread) return
    this.seen = withSeen(this.seen, rootId, summary.lastTs)
    this.bump()
    this.client.setRoomAccountData(this.roomId, THREADS_SEEN_TYPE as any, { seen: this.seen } as any).catch(() => {})
  }
}
