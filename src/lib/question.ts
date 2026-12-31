/**
 * Question cards (com.construct.question): somebody asked Sinan something, and
 * Colonist Copilot looked into it first. Sent by colonist-copilot's
 * src/checks.mjs next to a plain-text body, which stays the fallback.
 *
 * The room shows a short card; its thread has all of it (QuestionCard.tsx), and
 * is where Sinan asks Copilot more.
 *
 * Send puts the reply under the question as Sinan. It only works where
 * `can_send` is set (Linear); elsewhere the card copies the text and opens the
 * place. Sent on the Pi (POST /voice-action, kind "question", then
 * colonist-copilot src/question-reply.mjs; questionApi.ts), which refuses a second reply and
 * edits the card, so `sent` shows on every device.
 */
import { webUrl } from './alerts.ts'

export interface QuestionReply { label: string; text: string }
/** Copied from where it was asked to the Matrix server. */
export interface QuestionPicture { mxc: string; w?: number; h?: number }

export interface ConstructQuestion {
  id: string
  source: string
  who: string
  asked: string
  take: string
  /** The issue, pull request or channel it was asked in. */
  where?: string
  url?: string
  /** What the issue or thread is about, for somebody who forgot. */
  about?: string
  /** The message the question follows on from. */
  before?: { who: string; text: string }
  pictures: QuestionPicture[]
  /** Markdown. */
  why?: string
  replies: QuestionReply[]
  canSend: boolean
  sent?: string
}

const str = (v: unknown, max: number): string | undefined =>
  typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined

export function parseQuestion(value: unknown): ConstructQuestion | undefined {
  if (!value || typeof value !== 'object') return undefined
  const r = value as Record<string, unknown>
  const id = str(r.id, 200), who = str(r.who, 80), asked = str(r.asked, 600), take = str(r.take, 300)
  if (!id || !who || !asked || !take) return undefined
  const replies = (Array.isArray(r.replies) ? r.replies : []).slice(0, 4).flatMap((x): QuestionReply[] => {
    const text = str(x?.text, 4000)
    return text ? [{ label: str(x?.label, 40) ?? 'Reply', text }] : []
  })
  const b = r.before as Record<string, unknown> | undefined
  const before = { who: str(b?.who, 80), text: str(b?.text, 600) }
  const side = (v: unknown) => (typeof v === 'number' && v > 0 && v < 20000 ? v : undefined)
  const pictures = (Array.isArray(r.pictures) ? r.pictures : []).slice(0, 3).flatMap((p): QuestionPicture[] =>
    typeof p?.mxc === 'string' && p.mxc.startsWith('mxc://') ? [{ mxc: p.mxc, w: side(p.w), h: side(p.h) }] : [])
  return {
    id, who, asked, take, replies,
    source: str(r.source, 40) ?? 'Question',
    where: str(r.where, 200),
    url: webUrl(r.url),
    about: str(r.about, 1000),
    before: before.who && before.text ? { who: before.who, text: before.text } : undefined,
    pictures,
    why: str(r.why, 8000),
    canSend: r.can_send === true,
    sent: str(r.sent, 4000),
  }
}

/** A [blank] the draft left for Sinan: not something to send as it is. */
export const hasBlank = (text: string) => /\[[^\]\n]+\](?!\()/.test(text)
