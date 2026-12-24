// Matrix threads (m.thread), grouped by hand rather than by the SDK: with its
// threadSupport on, replies leave the live timeline and take unread counts,
// receipts and previews with them. Here they stay in it, so all of that works
// as it always did, and only what is drawn changes.
//
// Not to be confused with com.construct.threads, the collapsible blocks inside
// one message.

/** A bot's short conclusion, on a reply: shown on the root's row as plain text. */
export const VERDICT_KEY = 'com.construct.thread_verdict'
export const VERDICT_MAX = 80

/** Room account data: { seen: { [rootId]: ts of the newest reply you have seen } }.
 *  Not a receipt: the main chat's receipts cover every thread in the room, and
 *  opening the room must not count as having read them. */
export const THREADS_SEEN_TYPE = 'com.construct.threads_seen'
const MAX_SEEN = 200

type Json = Record<string, any>

/** The part of the SDK's MatrixEvent used here. */
export interface ThreadEvent {
  getId(): string | undefined
  getType(): string
  getSender(): string | undefined
  getTs(): number
  getContent(): Json
  getRelation(): Json | null
  isRedacted?(): boolean
}

/** What the server says about a thread, on its root (unsigned m.relations). */
export interface ThreadBundle {
  count: number
  latestId: string
  latestTs: number
}

export interface ThreadSummary {
  rootId: string
  count: number
  lastTs: number
  unread: boolean
  verdict?: string
}

export function parseVerdict(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  // One line of text: newlines, control characters and direction overrides have
  // no place in the row.
  const text = value.replace(/[\s\p{Cc}\p{Bidi_Control}]+/gu, ' ').trim()
  if (!text) return undefined
  const chars = [...text]
  return chars.length > VERDICT_MAX ? `${chars.slice(0, VERDICT_MAX - 1).join('').trimEnd()}…` : text
}

export function parseBundle(unsigned: Json | undefined): (ThreadBundle & { latest: Json }) | undefined {
  const raw = unsigned?.['m.relations']?.['m.thread']
  const latest = raw?.latest_event
  if (typeof raw?.count !== 'number' || typeof latest?.event_id !== 'string' || typeof latest?.origin_server_ts !== 'number') return undefined
  return { count: raw.count, latestId: latest.event_id, latestTs: latest.origin_server_ts, latest }
}

const relatesTo = (rel: Json | null | undefined, type: string): string | undefined =>
  rel?.rel_type === type && typeof rel.event_id === 'string' && rel.event_id ? rel.event_id : undefined

/** The relation everything sent from inside a thread carries. Without an
 *  explicit reply, m.in_reply_to names the newest message in it, for clients
 *  that don't know threads. */
export function threadRelation(rootId: string, latestId?: string, replyToId?: string): Json {
  return {
    rel_type: 'm.thread',
    event_id: rootId,
    is_falling_back: !replyToId,
    'm.in_reply_to': { event_id: replyToId ?? latestId ?? rootId },
  }
}

/** The thread a message's content belongs to, if any. */
export function threadRootOf(content: Json | undefined): string | undefined {
  return relatesTo(content?.['m.relates_to'], 'm.thread')
}

/** The seen marks from account data, dropping anything that isn't one. */
export function parseSeen(content: Json | undefined): Record<string, number> {
  const out: Record<string, number> = {}
  const raw = content?.seen
  if (!raw || typeof raw !== 'object') return out
  for (const [id, ts] of Object.entries(raw)) if (typeof ts === 'number' && ts > 0) out[id] = ts
  return out
}

/** Those marks with one moved forward, never back, keeping the newest few. */
export function withSeen(seen: Record<string, number>, rootId: string, ts: number): Record<string, number> {
  const next = { ...seen, [rootId]: Math.max(ts, seen[rootId] ?? 0) }
  const entries = Object.entries(next)
  if (entries.length <= MAX_SEEN) return next
  return Object.fromEntries(entries.sort((a, b) => b[1] - a[1]).slice(0, MAX_SEEN))
}

const isMessage = (e: ThreadEvent) => {
  const type = e.getType()
  return type === 'm.room.message' || type === 'm.room.encrypted'
}

/** A step of the bot's work rather than something it said. */
const isStep = (content: Json) => Array.isArray(content['com.construct.tool_progress']) || content['com.construct.interim'] === true

/**
 * Every thread known in one room. Events can arrive in any order (scrollback
 * brings an edit before its target), more than once, and still encrypted: the
 * relation is always readable, the content is read when asked for.
 */
export class ThreadIndex<E extends ThreadEvent = ThreadEvent> {
  /** The thread each known event belongs to. Outlives the event: a deleted reply
   *  has lost its relation and must not turn up in the main chat. */
  private rootOf = new Map<string, string>()
  private threads = new Map<string, Map<string, E>>()
  /** Edits and reactions, by the event they are about, and the reverse. */
  private about = new Map<string, Map<string, E>>()
  private targetOf = new Map<string, string>()
  private bundles = new Map<string, ThreadBundle>()
  /** Threads whose every reply is in here. */
  private complete = new Set<string>()

  /** The thread an event belongs to. An edit or reaction belongs where its
   *  target does. */
  rootFor(id: string): string | undefined {
    const target = this.targetOf.get(id)
    return this.rootOf.get(id) ?? (target ? this.rootOf.get(target) : undefined)
  }

  /** Files an event; whether it was news. */
  add(event: E): boolean {
    const id = event.getId()
    if (!id || event.isRedacted?.()) return false
    const rel = event.getRelation()
    const root = relatesTo(rel, 'm.thread')
    if (root) {
      this.rootOf.set(id, root)
      let replies = this.threads.get(root)
      if (!replies) this.threads.set(root, replies = new Map())
      if (replies.has(id)) return false
      replies.set(id, event)
      return true
    }
    const target = relatesTo(rel, 'm.replace') ?? relatesTo(rel, 'm.annotation')
    if (!target) return false
    this.targetOf.set(id, target)
    // Some senders repeat the thread in an edit's new content.
    const named = threadRootOf(event.getContent()['m.new_content'])
    if (named && !this.rootOf.has(target)) this.rootOf.set(target, named)
    let about = this.about.get(target)
    if (!about) this.about.set(target, about = new Map())
    if (about.has(id)) return false
    about.set(id, event)
    return true
  }

  /** A sent message got its real id in place of the local one. */
  rename(oldId: string, event: E): void {
    this.remove(oldId)
    this.rootOf.delete(oldId)
    this.targetOf.delete(oldId)
    this.add(event)
  }

  /** An event was deleted, or never got sent. */
  remove(id: string): void {
    const root = this.rootOf.get(id)
    const reply = root && this.threads.get(root)?.get(id)
    if (root && reply) {
      this.threads.get(root)!.delete(id)
      const bundle = this.bundles.get(root)
      if (bundle && !id.startsWith('~') && reply.getTs() <= bundle.latestTs) bundle.count--
    }
    const target = this.targetOf.get(id)
    if (target) this.about.get(target)?.delete(id)
  }

  /** Takes the server's word about a thread; whether it was news. */
  setBundle(rootId: string, bundle: ThreadBundle): boolean {
    if (this.complete.has(rootId)) {
      if (this.rootOf.has(bundle.latestId)) return false
      // One we never saw, after a gap in the sync: there may be more.
      this.complete.delete(rootId)
    }
    const had = this.bundles.get(rootId)
    // The copy on a root that has sat in the timeline can be older than ours.
    if (had && (bundle.latestTs < had.latestTs || bundle.latestId === had.latestId)) return false
    this.bundles.set(rootId, { count: bundle.count, latestId: bundle.latestId, latestTs: bundle.latestTs })
    return true
  }

  /** All of a thread's replies are in here now: count them, not the server's. */
  setComplete(rootId: string): void {
    this.bundles.delete(rootId)
    this.complete.add(rootId)
  }

  /** The server has replies we don't. */
  isPartial(rootId: string): boolean {
    return (this.bundles.get(rootId)?.count ?? 0) > (this.threads.get(rootId)?.size ?? 0)
  }

  /** Whether there is any thread here at all: rooms without one skip the rest. */
  get any(): boolean {
    return this.rootOf.size > 0 || this.bundles.size > 0
  }

  rootIds(): string[] {
    return [...new Set([...this.threads.keys(), ...this.bundles.keys()])]
  }

  replies(rootId: string): E[] {
    return [...(this.threads.get(rootId)?.values() ?? [])].sort((a, b) => a.getTs() - b.getTs())
  }

  /** The edits of and reactions to an event, oldest first. */
  relatedTo(id: string): E[] {
    return [...(this.about.get(id)?.values() ?? [])].sort((a, b) => a.getTs() - b.getTs())
  }

  /** The replies with everything about them, in order: what a thread is drawn from. */
  eventsIn(rootId: string): E[] {
    return this.replies(rootId)
      .flatMap((e) => [e, ...this.relatedTo(e.getId()!)])
      .sort((a, b) => a.getTs() - b.getTs())
  }

  /** What a reply was last edited to, if it was. */
  private editOf(event: E): Json | undefined {
    return this.relatedTo(event.getId()!)
      .findLast((e) => e.getRelation()?.rel_type === 'm.replace' && e.getSender() === event.getSender())
      ?.getContent()['m.new_content']
  }

  /** The row under a root, or undefined when nothing was said in the thread. */
  summary(rootId: string, userId: string, seenTs = 0): ThreadSummary | undefined {
    const all = this.replies(rootId).filter(isMessage)
    const said = all.filter((e) => !isStep(this.editOf(e) ?? e.getContent()))
    const bundle = this.bundles.get(rootId)
    const onServer = bundle
      ? bundle.count + all.filter((e) => e.getTs() > bundle.latestTs && e.getId() !== bundle.latestId).length
      : 0
    const count = Math.max(onServer, all.length) - (all.length - said.length)
    if (count <= 0) return undefined
    let verdict: string | undefined
    for (let i = said.length - 1; i >= 0 && !verdict; i--) {
      // An edit that says nothing about the verdict leaves it standing.
      verdict = parseVerdict(this.editOf(said[i])?.[VERDICT_KEY]) ?? parseVerdict(said[i].getContent()[VERDICT_KEY])
    }
    // Answering in the thread means you have seen what came before.
    const seen = Math.max(seenTs, ...said.filter((e) => e.getSender() === userId).map((e) => e.getTs()))
    return {
      rootId,
      count,
      lastTs: said.at(-1)?.getTs() ?? bundle?.latestTs ?? 0,
      unread: said.some((e) => e.getSender() !== userId && e.getTs() > seen),
      verdict,
    }
  }
}

/** "now", "5m", "3h", then the day: the time on a thread's row. */
export function shortAgo(ts: number, now: number): string {
  const min = Math.floor((now - ts) / 60_000)
  if (min < 1) return 'now'
  if (min < 60) return `${min}m ago`
  if (min < 24 * 60) return `${Math.floor(min / 60)}h ago`
  if (min < 7 * 24 * 60) return `${Math.floor(min / 1440)}d ago`
  return new Date(ts).toLocaleDateString([], { day: 'numeric', month: 'short' })
}
