/**
 * Triage cards (com.construct.triage): one Linear issue at a time, with what
 * was checked and what to do about it. Colonist's triage
 * (~/projects/colonist-copilot/src/triage.mjs) sends it next to a plain-text
 * body, which is what shows when the content isn't exactly this:
 *
 *   { proposal?: "0123456789abcdef",   the change stored on the Pi, by id
 *     issue: "ENG-2353", title: "…", url: "https://linear.app/…",
 *     facts?: [{ label: "Filed by", text: "Dang, 18 Dec" }],
 *     problem: "…",
 *     checks: [{ label: "Sentry", state: "ok" | "warn" | "unknown", text: "…" }],
 *     recommendation: "…",
 *     change?: ["Todo", "Low", "+Development"],
 *     adds?: "text added to the description",
 *     draft?: "a comment Sinan may post themself" }
 *
 * Everything is plain text from elsewhere, never HTML or Markdown. One bad or
 * overlong field drops the whole card rather than being cut or left out: the
 * card is what Sinan agrees to, so it must not show less than it was sent.
 */
export type TriageCheckState = 'ok' | 'warn' | 'unknown'

export interface TriageCheck {
  label: string
  state: TriageCheckState
  text: string
}

export interface TriageFact {
  label: string
  text: string
}

export interface ConstructTriage {
  proposal?: string
  issue: string
  title: string
  url: string
  facts?: TriageFact[]
  problem: string
  checks: TriageCheck[]
  recommendation: string
  change?: string[]
  adds?: string
  draft?: string
}

const STATES: TriageCheckState[] = ['ok', 'warn', 'unknown']
const MAX_CHECKS = 20
const MAX_CHANGES = 20
const MAX_FACTS = 12
const LONG = 10_000

// Characters that reorder the text around them, so a change could read as
// something other than what it is.
const BIDI = /[‪-‮⁦-⁩]/

class Invalid extends Error {}

function text(v: unknown, max: number): string {
  if (typeof v !== 'string' || !v.trim() || v.length > max || BIDI.test(v)) throw new Invalid()
  return v.trim()
}

/** Absent (or null) is fine; present and wrong is not. */
const optional = <T>(v: unknown, read: (v: unknown) => T): T | undefined => (v == null ? undefined : read(v))

function list<T>(v: unknown, max: number, read: (v: unknown) => T): T[] {
  if (!Array.isArray(v) || v.length > max) throw new Invalid()
  return v.map(read)
}

function matching(v: unknown, pattern: RegExp): string {
  if (typeof v !== 'string' || !pattern.test(v)) throw new Invalid()
  return v
}

/** An https://linear.app/ address, or undefined. */
export function linearUrl(v: unknown): string | undefined {
  if (typeof v !== 'string' || v.length > 2000 || !v.startsWith('https://linear.app/')) return undefined
  try {
    const u = new URL(v)
    return u.origin === 'https://linear.app' ? u.href : undefined
  } catch { return undefined }
}

function check(v: unknown): TriageCheck {
  if (!v || typeof v !== 'object') throw new Invalid()
  const r = v as Record<string, unknown>
  if (!STATES.includes(r.state as TriageCheckState)) throw new Invalid()
  return { label: text(r.label, 80), state: r.state as TriageCheckState, text: text(r.text, 2000) }
}

function fact(v: unknown): TriageFact {
  if (!v || typeof v !== 'object') throw new Invalid()
  const r = v as Record<string, unknown>
  return { label: text(r.label, 80), text: text(r.text, 1000) }
}

/** com.construct.triage from message content; undefined unless all of it is valid. */
export function parseTriage(value: unknown): ConstructTriage | undefined {
  if (!value || typeof value !== 'object') return undefined
  const r = value as Record<string, unknown>
  try {
    const url = linearUrl(r.url)
    if (!url) return undefined
    const change = optional(r.change, (v) => list(v, MAX_CHANGES, (c) => text(c, 200)))
    return {
      proposal: optional(r.proposal, (v) => matching(v, /^[0-9a-f]{16}$/)),
      issue: matching(r.issue, /^[A-Z][A-Z0-9]{0,9}-\d{1,7}$/),
      title: text(r.title, 500),
      url,
      facts: optional(r.facts, (v) => list(v, MAX_FACTS, fact)),
      problem: text(r.problem, LONG),
      checks: list(r.checks, MAX_CHECKS, check),
      recommendation: text(r.recommendation, LONG),
      change: change?.length ? change : undefined,
      adds: optional(r.adds, (v) => text(v, LONG)),
      draft: optional(r.draft, (v) => text(v, LONG)),
    }
  } catch (err) {
    if (err instanceof Invalid) return undefined
    throw err
  }
}

// ── applying ───────────────────────────────────────────────────────────────

export type TriageApplyState =
  | { step: 'idle' }
  | { step: 'working' }
  | { step: 'applied'; what?: string }
  | { step: 'failed'; error: string }

interface ApplyResult { ok: boolean; what?: string; error?: string }
type Store = Pick<Storage, 'getItem' | 'setItem'>

const APPLIED_KEY = 'construct:triage-applied'
const APPLIED_KEEP = 200
const IDLE: TriageApplyState = { step: 'idle' }

/**
 * Where each proposal's Apply stands, outside the card: it survives the row
 * leaving the screen mid-request. Applied ones are remembered on this device;
 * on another one the button is back, and the Pi answers "already", which is
 * applied too.
 */
export class TriageApplies {
  private states = new Map<string, TriageApplyState>()
  private listeners = new Set<() => void>()
  private post: (proposal: string) => Promise<ApplyResult>
  private store: () => Store

  constructor(post: (proposal: string) => Promise<ApplyResult>, store: () => Store) {
    this.post = post
    this.store = store
    for (const [id, what] of this.stored()) this.states.set(id, { step: 'applied', what: what || undefined })
  }

  subscribe = (fn: () => void) => {
    this.listeners.add(fn)
    return () => { this.listeners.delete(fn) }
  }

  get = (proposal: string | undefined): TriageApplyState => (proposal && this.states.get(proposal)) || IDLE

  async apply(proposal: string): Promise<void> {
    const { step } = this.get(proposal)
    if (step === 'working' || step === 'applied') return
    this.set(proposal, { step: 'working' })
    let r: ApplyResult
    try { r = await this.post(proposal) } catch (err) { r = { ok: false, error: String((err as Error)?.message ?? err) } }
    if (!r.ok) { this.set(proposal, { step: 'failed', error: r.error || 'It failed without saying why.' }); return }
    this.set(proposal, { step: 'applied', what: r.what })
    const kept = [...this.stored().filter(([id]) => id !== proposal), [proposal, r.what ?? '']].slice(-APPLIED_KEEP)
    try { this.store().setItem(APPLIED_KEY, JSON.stringify(kept)) } catch { /* lasts until reload */ }
  }

  private set(proposal: string, state: TriageApplyState) {
    this.states.set(proposal, state)
    for (const fn of this.listeners) fn()
  }

  private stored(): [string, string][] {
    try {
      const raw: unknown = JSON.parse(this.store().getItem(APPLIED_KEY) ?? '[]')
      return Array.isArray(raw)
        ? raw.filter((e): e is [string, string] => Array.isArray(e) && typeof e[0] === 'string' && typeof e[1] === 'string')
        : []
    } catch { return [] }
  }
}

// ── following along ────────────────────────────────────────────────────────

/** As much of a Matrix event as following along looks at. */
export interface FollowEvent {
  getId(): string | undefined
  getSender(): string | undefined
  getType(): string
  getRelation(): { rel_type?: string } | null
  getContent(): Record<string, unknown>
  isDecryptionFailure(): boolean
  /** When it was sent, on this device's clock. */
  localTimestamp: number
}

export interface FollowView {
  /** This device's switch. */
  on: boolean
  userId: string
  /** Since when the room has been open with the app in front; null when it isn't. */
  watchingSince: number | null
}

// Slack for the sent time, which the server works out in whole trips.
const SENT_SLACK_MS = 2_000
// A late decryption or a slow sync is fine; Linear jumping long after isn't.
const FOLLOW_MAX_AGE_MS = 60_000

/**
 * Which arriving events open their issue: a new triage card, sent while this
 * room was being looked at, once. A card sent while the app was away comes in
 * as "live" too when it syncs again, hence the time it was sent.
 */
export class TriageFollower {
  private waiting = new Set<string>()
  private handled = new Set<string>()

  /** A live event of the open room arrived. The URL to open, if any. */
  arrived(event: FollowEvent, view: FollowView, now = Date.now()): string | undefined {
    const id = event.getId()
    if (!id || this.handled.has(id)) return undefined
    if (event.getSender() === view.userId || event.getRelation()?.rel_type === 'm.replace') return undefined
    if (!this.watching(event, view, now)) return undefined
    if (event.getType() === 'm.room.encrypted' || event.isDecryptionFailure()) {
      this.waiting.add(id)
      return undefined
    }
    return this.open(id, event)
  }

  /** An event became readable; only one that arrived live counts. */
  decrypted(event: FollowEvent, view: FollowView, now = Date.now()): string | undefined {
    const id = event.getId()
    if (!id || !this.waiting.has(id) || event.isDecryptionFailure()) return undefined
    this.waiting.delete(id)
    if (this.handled.has(id) || !this.watching(event, view, now)) return undefined
    return this.open(id, event)
  }

  private watching(event: FollowEvent, view: FollowView, now: number): boolean {
    return view.on && view.watchingSince !== null
      && event.localTimestamp >= view.watchingSince - SENT_SLACK_MS
      && now - event.localTimestamp < FOLLOW_MAX_AGE_MS
  }

  private open(id: string, event: FollowEvent): string | undefined {
    if (event.getType() !== 'm.room.message') return undefined
    const content = event.getContent()
    if (content['m.new_content']) return undefined
    const url = parseTriage(content['com.construct.triage'])?.url
    if (url) this.handled.add(id)
    return url
  }
}
