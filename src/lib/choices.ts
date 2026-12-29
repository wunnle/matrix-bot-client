/**
 * Which lettered lists ([[A]] [[B]] under an agent's message) still take a
 * pick, and how a pick is sent.
 *
 * A list waits for you until you answer it. What the agent says after it (a
 * worker's report, another question) leaves it open. Typing something else
 * instead fades it, but a faded list still takes a tap. A pick locks it.
 */

/** On a pick: the list it answers, so the right one lights up. */
export const CHOICE_KEY = 'com.construct.choice'

export interface ChoicePick { eventId: string; picked: string }

export function choicePickFromContent(content: Record<string, unknown> | undefined): ChoicePick | undefined {
  const raw = content?.[CHOICE_KEY] as Record<string, unknown> | undefined
  if (!raw || typeof raw.event_id !== 'string' || typeof raw.picked !== 'string') return undefined
  return { eventId: raw.event_id, picked: raw.picked }
}

export interface ChoiceListState {
  /** Waiting on you: drawn bright. A list neither open nor picked is faded. */
  open: boolean
  picked?: string
}

/** The timeline, oldest first, as far as lists care. */
export type ChoiceEntry =
  | { id: string; actions: string[] }
  | { id: string; said: string; pick?: ChoicePick; /** Answers something else: a card, a form. */ aside?: boolean }

export function choiceStates(entries: ChoiceEntry[]) {
  const lists: Record<string, ChoiceListState> = {}
  // Your messages that are a pick: the lit option already says what you sent.
  const replies = new Set<string>()
  const actionsOf = new Map<string, string[]>()
  let open: string[] = []
  const settle = (id: string, picked: string, reply: string) => {
    lists[id] = { open: false, picked }
    open = open.filter((o) => o !== id)
    replies.add(reply)
  }
  for (const e of entries) {
    if ('actions' in e) {
      lists[e.id] = { open: true }
      actionsOf.set(e.id, e.actions)
      open.push(e.id)
      continue
    }
    if (e.pick) {
      const { eventId, picked } = e.pick
      if (lists[eventId] && !lists[eventId].picked && actionsOf.get(eventId)!.includes(picked)) settle(eventId, picked, e.id)
      continue
    }
    // An untagged pick: an older client, a notification button, or the label typed out.
    const said = e.said.trim().toLowerCase()
    const match = (id: string) => actionsOf.get(id)!.find((a) => a.toLowerCase() === said)
    const id = open.findLast(match)
    if (id) settle(id, match(id)!, e.id)
    // Room commands (!model, !auto) are not you moving on from the question.
    else if (e.aside || said.startsWith('!')) continue
    for (const o of open) lists[o] = { open: false }
    open = []
  }
  return { lists, replies, newestOpen: open.at(-1) }
}

const QUOTE_MAX = 500

/**
 * What a pick sends. On the newest message it is the bare option. On an older
 * one it quotes the question, and the arrow keeps a late "Yes" from ever
 * reading as the answer to an approval that is up by then: both bots take a
 * bare yes for one, and Hermes drops the quote first. Commands (!end) go as
 * they are, since only the exact text runs.
 */
export function choiceMessage(question: string, label: string, late: boolean): { text: string; quote?: string } {
  if (!late || label.startsWith('!')) return { text: label }
  const q = question.trim()
  // The question closes a message, so a long one keeps its end.
  return { text: `→ ${label}`, quote: q.length > QUOTE_MAX ? `…${q.slice(-QUOTE_MAX).trimStart()}` : q }
}
