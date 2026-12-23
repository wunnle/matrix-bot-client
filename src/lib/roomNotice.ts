/**
 * What an agent's message is, beyond "there's something new": the badge a
 * Hermes room's tile wears in place of the plain unread dot.
 *
 * The construct-matrix plugin tags a message (NOTICE_KEY) when the agent marked
 * it. Untagged ones are read from their shape, which also covers posts scripts
 * send into a room without going through the gateway.
 */
export type RoomNotice = 'important' | 'question' | 'update'

export const NOTICE_KEY = 'com.construct.notice'

export function parseNotice(value: unknown): RoomNotice | undefined {
  return value === 'important' || value === 'question' || value === 'update' ? value : undefined
}

export function noticeLabel(notice: RoomNotice): string {
  switch (notice) {
    case 'important': return 'Important'
    case 'question': return 'Has a question'
    case 'update': return 'Update'
  }
}

export interface NoticeMessage {
  own: boolean
  ts: number
  /** Past the read receipt. */
  unread: boolean
  tag?: RoomNotice
  /** Carries a form: a question for certain. */
  form?: boolean
  /** Ends in quick answers: a question, but often an optional one. */
  choices?: boolean
  /** From another person in the room, not its agent. */
  peer?: boolean
}

// A reply can arrive as several messages; past this it's something new.
const REPLY_WINDOW_MS = 10 * 60_000

const RANK: Record<RoomNotice, number> = { update: 1, question: 2, important: 3 }

/**
 * The most pressing notice in a room, oldest message first. Unread messages
 * count by rank, so a later aside can't hide an important one. A question asked
 * outright (tagged, or a form) also outlives being read: it stands until you
 * write in the room. Quick answers don't, since many are only offers.
 */
export function roomNotice(messages: NoticeMessage[]): RoomNotice | undefined {
  return pressingNotice(messages)?.kind
}

export interface PressingNotice {
  kind: RoomNotice
  /** The message it came from, as an index into the list. */
  index: number
  /** A question asked outright, which stands until you write in the room. */
  open: boolean
}

export function pressingNotice(messages: NoticeMessage[]): PressingNotice | undefined {
  let best: PressingNotice | undefined
  let openQuestion: PressingNotice | undefined
  let asked = false
  let repliedAt: number | undefined
  for (const [index, m] of messages.entries()) {
    if (m.own) {
      asked = true
      repliedAt = undefined
      openQuestion = undefined
      continue
    }
    if (m.peer) continue
    const prompted = asked && (repliedAt === undefined || m.ts - repliedAt < REPLY_WINDOW_MS)
    repliedAt ??= m.ts
    if (m.tag === 'question' || (m.form && !m.tag)) openQuestion = { kind: 'question', index, open: true }
    if (!m.unread) continue
    const kind = m.tag ?? (m.form || m.choices ? 'question' : prompted ? undefined : 'update')
    if (kind && (!best || RANK[kind] >= RANK[best.kind])) best = { kind, index, open: false }
  }
  if (openQuestion && best?.kind !== 'important') return openQuestion
  return best
}
