import * as sdk from 'matrix-js-sdk'
import { isThinkingMessage } from '../matrix'

// The `ask_room` voice tool (BEN-390): post the spoken request into the room
// as an ordinary message, then wait for the room's agent to answer.
//
// Agents rarely answer in one event. They stream (a message, then m.replace
// edits), post interim "on it" notes, tool-progress lines, sometimes several
// messages in a row. So "the reply" is every real message from someone else
// since ours, and it is done once nobody else is typing and nothing new has
// arrived for a settle time.
//
// The settle time depends on the agent. Hermes and the Claude bot keep a
// typing indicator up for their whole run (refreshed every couple of
// seconds), so once we've seen one typing and it has stopped with a reply in
// hand, that reply is the answer: settle almost at once. An agent we never saw
// typing might still be about to send a second message, so give it longer.

export const ASK_TIMEOUT_MS = 3 * 60 * 1000
const SETTLE_TYPED_MS = 400
const SETTLE_UNTYPED_MS = 2500
const CHECK_MS = 200
// A reply that keeps "typing" forever still has to end: after this long with
// an answer in hand, take what we have.
const MAX_TYPING_AFTER_REPLY_MS = 45 * 1000

export type AskResult =
  | { status: 'answered'; reply: string }
  | { status: 'timeout'; partial?: string }
  | { status: 'error'; error: string }

export interface AskOptions {
  /** Something happened that says the agent is working (a progress line,
      an interim note). `note` is that note's text, when it had one. */
  onProgress?: (note?: string) => void
  signal?: AbortSignal
  timeoutMs?: number
  /** The reply will be one message (a fast command's receipt): settle on it at once. */
  oneMessage?: boolean
}

type Verdict = { kind: 'reply'; text: string } | { kind: 'progress'; text?: string } | { kind: 'skip' }

function classify(content: Record<string, unknown> | undefined): Verdict {
  if (!content) return { kind: 'skip' }
  if (content['com.construct.machine']) return { kind: 'skip' }
  const progress = content['com.construct.tool_progress']
  if (Array.isArray(progress) && progress.length) return { kind: 'progress' }
  const body = typeof content.body === 'string' ? content.body.trim() : ''
  if (!body) return { kind: 'skip' }
  if (content['com.construct.interim'] === true) return { kind: 'progress', text: body }
  if (isThinkingMessage(body)) return { kind: 'progress' }
  return { kind: 'reply', text: body }
}

export async function askRoom(
  client: sdk.MatrixClient,
  roomId: string,
  request: string,
  { onProgress, signal, timeoutMs = ASK_TIMEOUT_MS, oneMessage = false }: AskOptions = {},
): Promise<AskResult> {
  const me = client.getUserId()
  // event id → text, in arrival order. Edits rewrite their target's entry.
  const replies = new Map<string, string>()
  // Other senders' events since we posted, reply or not, so an edit that
  // turns an interim note into the answer is recognised.
  const seen = new Set<string>()
  let lastAt = 0
  let firstReplyAt = 0
  let sentTs = Date.now()

  const handle = (ev: sdk.MatrixEvent) => {
    if (ev.getRoomId() !== roomId) return
    if (ev.getType() !== 'm.room.message') return // still encrypted, or not a message
    if (ev.getSender() === me) return
    if (ev.isRedacted()) return
    if (ev.getTs() < sentTs - 1000) return
    const rel = ev.getRelation()
    let id = ev.getId()
    let content = ev.getContent() as Record<string, unknown>
    if (rel?.rel_type === 'm.replace' && rel.event_id) {
      if (!seen.has(rel.event_id)) return // an edit of something older than our question
      id = rel.event_id
      content = (content['m.new_content'] as Record<string, unknown> | undefined) ?? content
    }
    if (!id) return
    seen.add(id)
    const v = classify(content)
    if (v.kind === 'reply') {
      replies.set(id, v.text)
      lastAt = Date.now()
      if (!firstReplyAt) firstReplyAt = lastAt
    } else {
      if (replies.delete(id)) lastAt = Date.now()
      if (v.kind === 'progress') onProgress?.(v.text)
    }
  }

  const onTimeline = (ev: sdk.MatrixEvent, room: sdk.Room | undefined, toStart: boolean | undefined) => {
    if (toStart || room?.roomId !== roomId) return
    handle(ev)
  }
  const onDecrypted = (ev: sdk.MatrixEvent) => handle(ev)

  const othersTyping = () => {
    const room = client.getRoom(roomId)
    return !!room?.getMembersWithMembership('join').some((m) => m.typing && m.userId !== me)
  }

  client.on(sdk.RoomEvent.Timeline, onTimeline)
  client.on(sdk.MatrixEventEvent.Decrypted, onDecrypted)
  let timer: ReturnType<typeof setInterval> | undefined
  let onAbort: (() => void) | undefined
  const collected = () => [...replies.values()].join('\n\n')

  try {
    sentTs = Date.now()
    await client.sendMessage(roomId, {
      msgtype: 'm.text',
      body: request,
      'com.construct.capabilities': ['actionable'],
      'com.construct.client': 'construct-web',
      'com.construct.version': __CONSTRUCT_VERSION__,
      'com.construct.voice': true,
    } as never)

    return await new Promise<AskResult>((resolve) => {
      const started = Date.now()
      let sawTyping = false
      onAbort = () => resolve({ status: 'error', error: 'cancelled' })
      signal?.addEventListener('abort', onAbort)
      timer = setInterval(() => {
        const now = Date.now()
        const typing = othersTyping()
        if (typing) sawTyping = true
        if (replies.size) {
          const quiet = now - lastAt >= (sawTyping || oneMessage ? SETTLE_TYPED_MS : SETTLE_UNTYPED_MS)
          if (quiet && (!typing || now - firstReplyAt > MAX_TYPING_AFTER_REPLY_MS)) {
            resolve({ status: 'answered', reply: collected() })
            return
          }
        }
        if (now - started > timeoutMs) {
          resolve({ status: 'timeout', partial: replies.size ? collected() : undefined })
        }
      }, CHECK_MS)
    })
  } catch (err) {
    return { status: 'error', error: err instanceof Error ? err.message : String(err) }
  } finally {
    if (timer) clearInterval(timer)
    if (onAbort) signal?.removeEventListener('abort', onAbort)
    client.off(sdk.RoomEvent.Timeline, onTimeline)
    client.off(sdk.MatrixEventEvent.Decrypted, onDecrypted)
  }
}
