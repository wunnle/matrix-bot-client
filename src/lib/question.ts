/**
 * Question cards (com.construct.question): somebody asked Sinan something, and
 * the Colonist bot looked into it first. Sent by colonist-copilot's
 * src/checks.mjs next to a plain-text body, which stays the fallback.
 *
 * One rule draws it: inside the card is what people wrote in Linear, a pull
 * request or Discord; outside it is the bot. So neither needs a name. The room
 * shows the question and a one-line answer; the thread has the whole comment,
 * the reasons and the quick actions (QuestionCard.tsx).
 *
 * The actions run on the Pi without an LLM (POST /voice-action, kind
 * "question", then colonist-copilot src/question-reply.mjs; questionActs.ts). It
 * edits the card, so `sent`, `liked` and `reminded` show on every device.
 */
import { webUrl } from './alerts.ts'

/** Copied from where it was asked to the Matrix server. */
export interface QuestionPicture { mxc: string; w?: number; h?: number }
/** Linear's state types; a pull request has only a name. */
export interface QuestionState { name: string; type?: string; color?: string }

export interface ConstructQuestion {
  id: string
  source: string
  who: string
  /** The question alone, for the room. */
  asked: string
  /** The bot's answer in one line. */
  take: string
  kind: 'replied' | 'mentioned' | 'asked'
  /** When it was written. */
  at?: number
  /** The issue, document, pull request, thread or channel it is in. */
  title: string
  ref?: string
  /** The line of a pull request it is about. */
  place?: string
  state?: QuestionState
  /** The issue or pull request is Sinan's own. */
  yours: boolean
  /** The whole comment, markdown, without its pictures. */
  full: string
  /** How Sinan is mentioned there, like "@sinan". */
  me?: string
  url?: string
  avatar?: string
  initials: string
  avatarColor?: string
  /** The message it follows on from, Sinan's own when there is one. */
  before?: { who: string; text: string; clip?: string }
  pictures: QuestionPicture[]
  /** Markdown. */
  why?: string
  /** The one reply it suggests. */
  reply?: string
  /** What the reminder will say. */
  remind?: string
  /** What Sinan may want to ask the bot about it: pills above the thread's composer (openAsks). */
  ask: string[]
  canSend: boolean
  canReact: boolean
  sent?: string
  liked: boolean
  reminded: boolean
}

const str = (v: unknown, max: number): string | undefined =>
  typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined
const hex = (v: unknown) => (typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v) ? v : undefined)
const mxc = (v: unknown) => (typeof v === 'string' && v.startsWith('mxc://') ? v : undefined)

export function parseQuestion(value: unknown): ConstructQuestion | undefined {
  if (!value || typeof value !== 'object') return undefined
  const r = value as Record<string, unknown>
  const id = str(r.id, 200), who = str(r.who, 80), asked = str(r.asked, 600), take = str(r.take, 300)
  if (!id || !who || !asked || !take) return undefined
  const b = r.before as Record<string, unknown> | undefined
  const before = { who: str(b?.who, 80), text: str(b?.text, 600) ?? '', clip: str(b?.clip, 40) }
  const side = (v: unknown) => (typeof v === 'number' && v > 0 && v < 20000 ? v : undefined)
  const pictures = (Array.isArray(r.pictures) ? r.pictures : []).slice(0, 3).flatMap((p): QuestionPicture[] => {
    const at = mxc(p?.mxc)
    return at ? [{ mxc: at, w: side(p.w), h: side(p.h) }] : []
  })
  const s = r.state as Record<string, unknown> | undefined
  const state = str(s?.name, 60)
  const at = typeof r.at === 'string' ? Date.parse(r.at) : NaN
  const source = str(r.source, 40) ?? 'Linear'
  return {
    id, who, asked, take, source, pictures,
    kind: r.kind === 'replied' || r.kind === 'mentioned' ? r.kind : 'asked',
    at: Number.isFinite(at) ? at : undefined,
    title: str(r.title, 300) ?? source,
    ref: str(r.ref, 100),
    place: str(r.place, 300),
    state: state ? { name: state, type: str(s?.type, 20), color: hex(s?.color) } : undefined,
    yours: r.yours === true,
    full: str(r.full, 8000) ?? asked,
    me: str(r.me, 60),
    url: webUrl(r.url),
    avatar: mxc(r.avatar),
    initials: str(r.initials, 3) ?? who.slice(0, 1).toUpperCase(),
    avatarColor: hex(r.avatar_color),
    before: before.who && (before.text || before.clip) ? { ...before, who: before.who } : undefined,
    why: str(r.why, 8000),
    reply: str(r.reply, 4000),
    remind: str(r.remind, 200),
    ask: (Array.isArray(r.ask) ? r.ask : []).slice(0, 4).flatMap((a) => str(a, 80) ?? []),
    canSend: r.can_send === true,
    canReact: r.can_react === true,
    sent: str(r.sent, 4000),
    liked: r.liked === true,
    reminded: r.reminded === true,
  }
}

/** Those not asked in the thread yet. */
export const openAsks = (ask: string[], said: string[]) => ask.filter((a) => !said.some((s) => s.trim() === a))

const BLANK = /\[[^\]\n]+\](?!\()/
/** A [blank] the suggestion left for Sinan: not something to send as it is. */
export const hasBlank = (text: string) => BLANK.test(text)
/** Where that blank is, to select it. */
export function blankAt(text: string): [number, number] | undefined {
  const m = BLANK.exec(text)
  return m ? [m.index, m.index + m[0].length] : undefined
}

const naming = (me: string) => new RegExp(`(?<![\\w.@])${me.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w])`, 'gi')

/** The start of a long comment, cut between paragraphs; undefined when it is
 *  shown whole. Never cut before the part that names Sinan. */
export function opening(q: Pick<ConstructQuestion, 'full' | 'me'>): string | undefined {
  if (q.full.length <= 700) return undefined
  const parts = q.full.split(/\n\s*\n/)
  const named = q.me ? parts.findIndex((p) => naming(q.me!).test(p)) : -1
  let head = '', i = 0
  // A code block is not cut in half either.
  while (i < parts.length && (i <= named || !head || head.length + parts[i].length < 500 || (head.match(/```/g)?.length ?? 0) % 2)) head += `${i ? '\n\n' : ''}${parts[i++]}`
  return q.full.length - head.length > 120 ? head : undefined
}

/** Marks where Sinan is named, in HTML that is already sanitized. */
export const markMe = (html: string, me?: string) =>
  me ? html.split(/(<[^>]*>)/).map((p, i) => (i % 2 ? p : p.replace(naming(me), '<mark>$&</mark>'))).join('') : html

/** "14:44", "yesterday 14:44", "28 Dec 14:44". */
export function askedAt(at: number, now = Date.now()): string {
  const time = new Date(at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })
  const day = (t: number) => new Date(t).toDateString()
  if (day(at) === day(now)) return time
  if (day(at) === day(now - 864e5)) return `yesterday ${time}`
  return `${new Date(at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })} ${time}`
}

// ── what was tapped ─────────────────────────────────────────────────────────

export interface QuestionApi {
  send: (id: string, text: string) => Promise<{ ok: boolean; error?: string; what?: string }>
  react: (id: string, on: boolean) => Promise<{ ok: boolean; error?: string }>
  remind: (id: string, on: boolean) => Promise<{ ok: boolean; error?: string }>
}
export type Outgoing =
  | { step: 'waiting'; text: string; left: number }
  | { step: 'sending' | 'sent'; text: string }
  | { step: 'failed'; text: string; error: string }
export interface Mark { on: boolean; busy: boolean; error?: string }
/** Undefined where nothing was tapped here: then the card says how it stands. */
export interface QuestionTaps { reply?: Outgoing; like?: Mark; remind?: Mark }

const NONE: QuestionTaps = {}
export const UNDO_SECONDS = 5

/** What was tapped on this device, for every question. Kept outside the card:
 *  a reply waits a few seconds for Undo, and closing the thread meanwhile must
 *  neither lose it nor hide that it failed. */
export class QuestionActs {
  private taps = new Map<string, QuestionTaps>()
  private timers = new Map<string, ReturnType<typeof setTimeout>>()
  private listeners = new Set<() => void>()
  private api: QuestionApi
  constructor(api: QuestionApi) { this.api = api }

  subscribe = (fn: () => void) => { this.listeners.add(fn); return () => { this.listeners.delete(fn) } }
  get = (id: string): QuestionTaps => this.taps.get(id) ?? NONE
  private set(id: string, next: Partial<QuestionTaps>) {
    this.taps.set(id, { ...this.get(id), ...next })
    for (const fn of this.listeners) fn()
  }

  /** Sends it after the countdown, unless undo() comes first. */
  reply = (id: string, text: string) => {
    const now = this.get(id).reply?.step
    if (!text.trim() || (now && now !== 'failed')) return
    this.tick(id, text.trim(), UNDO_SECONDS)
  }
  private tick(id: string, text: string, left: number) {
    if (left <= 0) return void this.deliver(id, text)
    this.set(id, { reply: { step: 'waiting', text, left } })
    this.timers.set(id, setTimeout(() => this.tick(id, text, left - 1), 1000))
  }
  undo = (id: string) => {
    const step = this.get(id).reply?.step
    if (step !== 'waiting' && step !== 'failed') return
    clearTimeout(this.timers.get(id))
    this.timers.delete(id)
    this.set(id, { reply: undefined })
  }
  /** The app is going away, where timers stop: what waits is sent now. */
  flush = () => {
    for (const [id, { reply }] of this.taps) if (reply?.step === 'waiting') void this.deliver(id, reply.text)
  }
  private async deliver(id: string, text: string) {
    clearTimeout(this.timers.get(id))
    this.timers.delete(id)
    this.set(id, { reply: { step: 'sending', text } })
    const r = await this.api.send(id, text).catch(() => ({ ok: false, error: undefined, what: undefined }))
    // Another device may have been first: what counts is what was really sent.
    this.set(id, { reply: r.ok ? { step: 'sent', text: r.what || text } : { step: 'failed', text, error: r.error ?? 'It was not sent.' } })
  }

  like = (id: string, on: boolean) => this.mark(id, 'like', this.api.react, on)
  remind = (id: string, on: boolean) => this.mark(id, 'remind', this.api.remind, on)
  private async mark(id: string, key: 'like' | 'remind', call: QuestionApi['react'], on: boolean) {
    if (this.get(id)[key]?.busy) return
    this.set(id, { [key]: { on, busy: true } })
    const r = await call(id, on).catch(() => ({ ok: false, error: undefined }))
    this.set(id, { [key]: r.ok ? { on, busy: false } : { on: !on, busy: false, error: r.error ?? 'That did not work.' } })
  }
}
