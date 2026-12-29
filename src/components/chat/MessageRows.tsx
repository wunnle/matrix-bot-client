import { useCallback, useEffect, useMemo, useRef, type ReactNode } from 'react'
import type { Message } from '../../types'
import type { AgentRun } from '../../hooks/useAgentActivity'
import type { RoomAgents } from '../../hooks/useRoomAgents'
import type { ThreadSummary } from '../../lib/threads'
import { AgentActivityBar } from '../AgentActivityBar'
import { sameDay, shortUserId } from '../../lib/chatFormat'
import { quoteAuthor, quoteText } from '../../lib/quote'
import { isBotToolProgress, parseToolProgressMessage, summarizeToolLines } from '../../lib/toolProgress'
import { MessageRow, type MessageRowProps } from './MessageRow'

type RowCallbacks = Pick<MessageRowProps, 'onLiveChange' | 'onOpenLightbox' | 'onOpenApproval' | 'onSubmitForm' | 'onShareLog' | 'onPickChoice'
  | 'onRichClick' | 'onRichPointerDown' | 'onReact' | 'onCopy' | 'onTogglePin' | 'onInspect' | 'onReply' | 'onJumpTo' | 'onOpenThread'>

interface Props extends RowCallbacks {
  /** The rows to draw, in order. */
  messages: Message[]
  /** When the message drawn above these was sent, so its day isn't named twice. */
  after?: number
  /** Everything loaded, for the quotes of replies to messages not drawn. */
  messagesById: Map<string, Message>
  userId: string
  roomAgents: RoomAgents
  imageUrls: Record<string, string>
  pinnedIds: string[]
  pinInFlight: boolean
  selectingId: string | null
  agentRun: AgentRun | null
  botTyping: boolean
  choiceLists: Record<string, { open: boolean; picked?: string }>
  choiceReplies: Set<string>
  /** Each answered form's picks, by the form's event id. */
  formAnswers: Record<string, string>
  onOpenTools: (lines: ReturnType<typeof parseToolProgressMessage>) => void
  /** Unset in a room without threads, and inside one. */
  threadSummary?: (eventId: string) => ThreadSummary | undefined
}

/** The rows of a chat: the room's own, or one thread's. */
export function MessageRows({
  messages, after, messagesById, userId, roomAgents, imageUrls, pinnedIds, pinInFlight, selectingId, agentRun, botTyping,
  choiceLists, choiceReplies, formAnswers, onOpenTools, threadSummary, onLiveChange, onOpenLightbox, onOpenApproval,
  onSubmitForm, onShareLog, onPickChoice, onRichClick, onRichPointerDown, onReact, onCopy, onTogglePin, onInspect, onReply, onJumpTo, onOpenThread,
}: Props) {
  // Tool group IDs: each tool message maps to the eventId its group starts at,
  // and a group is "collapsible" once something non-tool follows it (i.e. the
  // run moved on). Derived from the message list alone, so it is memoised
  // rather than recomputed inside the render.
  const toolGroups = useMemo(() => {
    const toolGroupId: Record<string, string> = {}
    const collapsibleGroups = new Set<string>()
    let currentGroupStart = ''
    for (let i = 0; i < messages.length; i++) {
      const m = messages[i]
      const p = i > 0 ? messages[i - 1] : null
      const n = i + 1 < messages.length ? messages[i + 1] : null
      const iT = isBotToolProgress(m)
      if (!iT) continue
      const pT = p && isBotToolProgress(p)
      const nT = n && isBotToolProgress(n)
      if (!pT) currentGroupStart = m.eventId
      toolGroupId[m.eventId] = currentGroupStart
      if (!nT && n !== null) collapsibleGroups.add(currentGroupStart)
    }
    return { toolGroupId, collapsibleGroups }
  }, [messages])

  // The tool group the run is adding to right now — the one the timeline ends
  // in, when a run is on. Its chip carries the step in flight.
  const tailMessage = messages[messages.length - 1]
  const liveToolGroupId = agentRun && tailMessage && isBotToolProgress(tailMessage)
    ? toolGroups.toolGroupId[tailMessage.eventId] ?? null
    : null

  // MessageRow is memoised, so what it is handed has to stay the same function.
  const toolsRef = useRef({ toolGroupId: toolGroups.toolGroupId, messages })
  useEffect(() => { toolsRef.current = { toolGroupId: toolGroups.toolGroupId, messages } }, [toolGroups, messages])
  const openToolDialog = useCallback((eventId: string) => {
    const { toolGroupId, messages: msgs } = toolsRef.current
    const groupId = toolGroupId[eventId]
    onOpenTools(msgs
      .filter((m) => toolGroupId[m.eventId] === groupId)
      .flatMap((m) => parseToolProgressMessage(m.body, m)))
  }, [onOpenTools])

  const { toolGroupId, collapsibleGroups } = toolGroups
  let lastOwnId: string | undefined
  const rows: ReactNode[] = messages.map((msg, i) => {
    const ownBefore = lastOwnId
    if (msg.isOwnMessage) lastOwnId = msg.eventId
    // A reply's quote, unless it's the bot answering your latest
    // message: that one is right above it already, so it says nothing.
    let replyAuthor: string | undefined
    let replyText: string | undefined
    // A quick-answer pick is hidden (it lights its option instead), so a
    // reply to one counts the same.
    const answersLastTurn = !msg.isOwnMessage && !!msg.replyTo
      && (msg.replyTo.eventId === ownBefore || choiceReplies.has(msg.replyTo.eventId))
    if (msg.replyTo && !answersLastTurn) {
      const target = messagesById.get(msg.replyTo.eventId)
      replyAuthor = target ? quoteAuthor(target)
        : msg.replyTo.sender ? (msg.replyTo.sender === userId ? 'You' : shortUserId(msg.replyTo.sender)) : undefined
      replyText = target ? quoteText(target) : (msg.replyTo.text || 'Message not loaded')
    }
    const showDateDivider = i === 0
      ? after === undefined || !sameDay(after, msg.timestamp)
      : !sameDay(messages[i - 1].timestamp, msg.timestamp)
    const imageUrl = msg.imageUrl ?? (msg.imageMxc ? imageUrls[msg.eventId] : undefined)
    const fileUrl = msg.fileMxc ? imageUrls[msg.eventId] : undefined
    const isTool = isBotToolProgress(msg)
    const prev = i > 0 ? messages[i - 1] : null
    const next = i + 1 < messages.length ? messages[i + 1] : null
    const prevIsTool = !!(!showDateDivider && prev && isBotToolProgress(prev))
    const nextIsTool = !!(next && isBotToolProgress(next) &&
      sameDay(msg.timestamp, next.timestamp))
    const canPin = !msg.isDecryptionFailure
    // Only the row that starts a tool group renders a summary, so only
    // that row needs one computed.
    const groupId = toolGroupId[msg.eventId]
    const isGroupStart = isTool && !prevIsTool
    // The rest of the group is folded into that summary. Render no row
    // at all: an empty row still draws its meta bar (fixed height, and a
    // ⋯ on touch), so a bot that posts one event per tool call — the
    // agent rooms do — left a stack of blank messages under the picker.
    if (isTool && !isGroupStart) return null
    const toolSummary = isGroupStart
      ? summarizeToolLines(
          messages
            .filter(m => toolGroupId[m.eventId] === groupId)
            .flatMap(m => parseToolProgressMessage(m.body, m)),
        )
      : ''
    const toolLive = isGroupStart && !collapsibleGroups.has(groupId)
    const thread = threadSummary?.(msg.eventId)
    return (
      <MessageRow
        key={msg.eventId}
        msg={msg}
        userId={userId}
        showDateDivider={showDateDivider}
        senderSwitch={!!(prev && !showDateDivider && (prev.isOwnMessage !== msg.isOwnMessage || prev.senderName !== msg.senderName))}
        showPeerSender={!prev || showDateDivider || prev.senderName !== msg.senderName}
        // Several agents in the room: each run of one agent's rows gets its
        // avatar on the first row and an empty column after, so text lines up.
        avatar={!roomAgents.multi || msg.isOwnMessage || msg.isPeerMessage
          ? 'none'
          : (!prev || showDateDivider || prev.isOwnMessage || prev.sender !== msg.sender) ? 'first' : 'spacer'}
        avatarUrl={roomAgents.multi ? roomAgents.avatars[msg.sender] : undefined}
        agentTint={roomAgents.multi && !msg.isOwnMessage && !msg.isPeerMessage ? roomAgents.tints[msg.sender] : undefined}
        isTool={isTool}
        prevIsTool={prevIsTool}
        nextIsTool={nextIsTool}
        canPin={canPin}
        toolSummary={toolSummary}
        toolLive={toolLive}
        imageUrl={imageUrl}
        fileUrl={fileUrl}
        isPinned={pinnedIds.includes(msg.eventId)}
        pinInFlight={pinInFlight}
        selecting={selectingId === msg.eventId}
        liveRun={groupId === liveToolGroupId ? agentRun : null}
        botTyping={groupId === liveToolGroupId && botTyping}
        onLiveChange={onLiveChange}
        onOpenToolDialog={openToolDialog}
        onOpenLightbox={onOpenLightbox}
        onOpenApproval={onOpenApproval}
        formAnswer={msg.form || msg.logRequest ? formAnswers[msg.eventId] : undefined}
        threadCount={thread?.count}
        threadAt={thread?.lastTs}
        threadUnread={thread?.unread}
        threadVerdict={thread?.verdict}
        onOpenThread={onOpenThread}
        onSubmitForm={onSubmitForm}
        onShareLog={onShareLog}
        choiceOpen={choiceLists[msg.eventId]?.open}
        choicePicked={choiceLists[msg.eventId]?.picked}
        onPickChoice={onPickChoice}
        onRichClick={onRichClick}
        onRichPointerDown={onRichPointerDown}
        onReact={onReact}
        onCopy={onCopy}
        onTogglePin={onTogglePin}
        onInspect={onInspect}
        onReply={onReply}
        replyAuthor={replyAuthor}
        replyText={replyText}
        onJumpTo={onJumpTo}
      />
    )
    })

  return (
    <>
      {rows}
      {/* A run with no tool history to hang off yet (thinking, or talking
          between tools): its step still belongs at the end of the chat. */}
      {agentRun && !liveToolGroupId && (
        <div className="message other">
          <div className="message-body">
            <AgentActivityBar run={agentRun} botTyping={botTyping} onLiveChange={onLiveChange} />
          </div>
        </div>
      )}
    </>
  )
}
