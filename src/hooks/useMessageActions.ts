import { useMemo } from 'react'
import type { Message } from '../types'
import { isChoiceList, parseActions } from '../lib/actions'
import { choiceStates, type ChoiceEntry } from '../lib/choices'
import { approvalChoices, parseApprovalCard } from '../lib/approval'
import { isBotToolProgress } from '../lib/toolProgress'
import { isModelPicker } from '../lib/roomModel'
import type { RoomStatus } from '../lib/roomStatus'

/** What the newest bot message asks of you: its [[…]] answers, and which of
 *  the approval bar, the model menu, a lettered list or the pill row shows them. */
export function useMessageActions(messages: Message[], status?: RoomStatus | null) {
  // Action pills reflect the last message only: once you reply (or the bot
  // says anything after), the previous message's [[buttons]] should clear.
  // Tool lines and mid-turn narration don't count as "saying anything" — the
  // bot keeps posting those while an approval card waits on you, and letting
  // them win took the Approve / Deny pills away the moment one landed.
  const lastActionMessage = useMemo(() => {
    for (let i = messages.length - 1; i >= 0; i--) {
      const m = messages[i]
      // A subagent card is progress too; one posted behind an approval card
      // must not take its approval bar away.
      if (isBotToolProgress(m) || ((m.interim || m.subagent || m.artifact || m.browser) && !m.isOwnMessage && !m.isPeerMessage)) continue
      return m.isOwnMessage ? null : m
    }
    return null
  }, [messages])
  const lastActions = useMemo(
    () => (lastActionMessage ? parseActions(lastActionMessage.body).actions : []),
    [lastActionMessage],
  )
  // The card waiting on you gets the approval bar in place of the pill row.
  // Where the bot publishes the room's status, that says which card it is, and
  // whether any is. A card newer than the status is one the bot hasn't
  // recorded yet (the write lags the post, or failed), so the newest message
  // still counts then. Without a status (Hermes rooms, older bots), the newest
  // message is all there is to go by.
  const pendingApproval = useMemo(() => {
    const asCard = (m: Message | null | undefined) => {
      if (!m) return null
      const { approve, deny, always, session, auto } = approvalChoices(parseActions(m.body).actions)
      const card = approve ? parseApprovalCard(m.body) : null
      if (!approve || !card) return null
      return { msg: m, card, approve, deny, always, session, auto }
    }
    const latest = asCard(lastActionMessage)
    if (!status) return latest
    if (status.approval) {
      const id = status.approval.eventId
      return asCard(messages.findLast((m) => m.eventId === id)) ?? latest
    }
    return latest && latest.msg.timestamp > status.at ? latest : null
  }, [messages, lastActionMessage, status])
  // An answered card's buttons are not reply pills either.
  const answeredCard = !pendingApproval && !!lastActionMessage &&
    !!approvalChoices(lastActions).approve && !!parseApprovalCard(lastActionMessage.body)
  // That message, when it is a model picker — the agent bot's answer to !model
  // ("Model: …" + [[!model <id>]]) or Hermes' to !switch ("Pick model:" +
  // [[/luna]]): the model menu lists its options, and the timeline hides it.
  const modelPicker = useMemo(
    () => (lastActionMessage && isModelPicker(lastActionMessage) ? { msg: lastActionMessage, options: lastActions } : null),
    [lastActionMessage, lastActions],
  )
  // A bot message's [[…]] answers show as a lettered list under its text, not
  // as pills. See lib/choices for how long one stays open. A message of yours
  // that is a pick leaves the timeline: the lit option already says it.
  const { choiceLists, choiceReplies, openChoices } = useMemo(() => {
    const entries: ChoiceEntry[] = []
    for (const m of messages) {
      if (m.isOwnMessage) {
        entries.push({ id: m.eventId, said: m.body, pick: m.choicePick, aside: !!m.formResponse || m.answersApproval })
        continue
      }
      if (!m.body.includes('[[')) continue
      const { actions } = parseActions(m.body)
      if (!isChoiceList(actions)) continue
      // Approval cards answer through the approval bar.
      if (approvalChoices(actions).approve && parseApprovalCard(m.body)) continue
      entries.push({ id: m.eventId, actions })
    }
    const { lists, replies, newestOpen } = choiceStates(entries)
    const newest = newestOpen ? entries.find((e) => e.id === newestOpen) : undefined
    return {
      choiceLists: lists,
      choiceReplies: replies,
      openChoices: newest && 'actions' in newest ? { eventId: newest.id, actions: newest.actions } : null,
    }
  }, [messages])
  const lastIsList = !!lastActionMessage && !!choiceLists[lastActionMessage.eventId]
  // The reply buttons the pill row shows: none when the model menu or the
  // lettered list stands in for them.
  const pillActions = modelPicker || lastIsList || answeredCard ? [] : lastActions

  return { lastActionMessage, pendingApproval, modelPicker, choiceLists, choiceReplies, openChoices, pillActions }
}
