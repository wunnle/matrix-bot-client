import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent, type RefObject } from 'react'
import * as sdk from 'matrix-js-sdk'
import type { ConstructForm, Message } from '../../types'
import type { RoomAgents } from '../../hooks/useRoomAgents'
import type { RoomThreads } from '../../lib/roomThreads'
import type { MessageRowProps } from './MessageRow'
import type { parseToolProgressMessage } from '../../lib/toolProgress'
import { agentRunFrom } from '../../hooks/useAgentActivity'
import { useMessageActions } from '../../hooks/useMessageActions'
import { useMessageLongPress } from '../../hooks/useMessageLongPress'
import { useSpeechDictation } from '../../hooks/useSpeechDictation'
import { useSwipe } from '../../hooks/useSwipe'
import { actionLabel, parseActions } from '../../lib/actions'
import { CHOICE_KEY, choiceMessage } from '../../lib/choices'
import { formatSentAt } from '../../lib/chatFormat'
import { createDraftStore } from '../../lib/drafts'
import { useReloadHold } from '../../lib/reloadHold'
import { eventsToMessages } from '../../lib/eventToMessage'
import { formAnswerBody, FORM_RESPONSE_KEY } from '../../lib/form'
import { LOG_SHARED, SHARED_LOG_KEY } from '../../lib/logRequest'
import { sharedLogBody } from '../../lib/shareLog'
import { hapticSend } from '../../lib/haptics'
import { sendErrorMessage } from '../../lib/matrix'
import { quoteAuthor, quoteText } from '../../lib/quote'
import { replyFallbackBody } from '../../lib/reply'
import { threadRelation } from '../../lib/threads'
import ApprovalBar from '../ApprovalBar'
import { approvalAnswer } from '../../lib/approval'
import MessageActionSheet from '../MessageActionSheet'
import { MessageRows } from './MessageRows'
import { openAsks } from '../../lib/question'

const NO_CHOICES = {}
const NO_REPLIES = new Set<string>()
const noop = () => {}

interface Props extends Pick<MessageRowProps, 'onOpenLightbox' | 'onOpenApproval' | 'onRichClick' | 'onRichPointerDown' | 'onReact' | 'onCopy' | 'onTogglePin' | 'onInspect'> {
  client: sdk.MatrixClient
  roomId: string
  userId: string
  rootId: string
  threads: RoomThreads
  /** Moves when anything in `threads` changed. */
  version: number
  isActive: boolean
  bodyRef: RefObject<HTMLDivElement | null>
  roomAgents: RoomAgents
  imageUrls: Record<string, string>
  onMedia: (messages: Message[]) => void
  pinnedIds: string[]
  pinInFlight: boolean
  selectingId: string | null
  botTyping: boolean
  onClose: () => void
  onOpenTools: (lines: ReturnType<typeof parseToolProgressMessage>) => void
  onSelectText: (eventId: string) => void
}

/** The messages again, each the same object as before when nothing in it
 *  changed, so the memoised rows don't all render on every arrival. */
function useStable(messages: Message[]): Message[] {
  const [kept, setKept] = useState(messages)
  if (kept === messages) return kept
  const before = new Map(kept.map((m) => [m.eventId, m]))
  const next = messages.map((m) => {
    const old = before.get(m.eventId)
    return old && JSON.stringify(old) === JSON.stringify(m) ? old : m
  })
  if (next.length === kept.length && next.every((m, i) => m === kept[i])) return kept
  setKept(next)
  return next
}

/** One thread, in the side panel's place: the message it hangs off, its
 *  replies, and a composer whose messages stay in it. */
export default function ThreadPanel({
  client, roomId, userId, rootId, threads, version, isActive, bodyRef, roomAgents, imageUrls, onMedia, pinnedIds, pinInFlight,
  selectingId, botTyping, onClose, onOpenTools, onSelectText, onOpenLightbox, onOpenApproval, onRichClick, onRichPointerDown,
  onReact, onCopy, onTogglePin, onInspect,
}: Props) {
  // --- What is in it
  const [failed, setFailed] = useState(false)
  const [loading, setLoading] = useState(true)
  const load = useCallback(() => Promise.all([threads.loadRoot(rootId), threads.load(rootId, true)])
    .then(() => setFailed(false), () => setFailed(true))
    .finally(() => setLoading(false)), [threads, rootId])
  useEffect(() => { void load() }, [load])

  const [receipts, setReceipts] = useState(0)
  useEffect(() => {
    const onReceipt = (_: sdk.MatrixEvent, room: sdk.Room) => { if (room.roomId === roomId) setReceipts((n) => n + 1) }
    client.on(sdk.RoomEvent.Receipt, onReceipt)
    return () => { client.off(sdk.RoomEvent.Receipt, onReceipt) }
  }, [client, roomId])

  const { rootNow, repliesNow } = useMemo(() => {
    const room = client.getRoom(roomId)
    const event = threads.root(rootId)
    return {
      rootNow: room && event ? eventsToMessages([event, ...threads.index.relatedTo(rootId)], userId, room) : [],
      repliesNow: room ? eventsToMessages(threads.index.eventsIn(rootId), userId, room) : [],
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- version and receipts stand for what the store and the room hold
  }, [client, roomId, userId, rootId, threads, version, receipts])
  const root = useStable(rootNow)
  const replies = useStable(repliesNow)
  useEffect(() => { onMedia([...root, ...replies]) }, [root, replies, onMedia])

  const { lastActionMessage, pendingApproval, choiceLists, choiceReplies, pillActions } = useMessageActions(replies, null)
  // A question card's own pills go on from what the bot offers in its last answer.
  const pills = useMemo(() => [...new Set([...pillActions, ...openAsks(root[0]?.question?.ask ?? [], replies.filter((m) => m.isOwnMessage).map((m) => m.body))])], [pillActions, root, replies])
  const shown = useMemo(() => replies.filter((m) => !choiceReplies.has(m.eventId)), [replies, choiceReplies])
  // The same number as the row under the message, picks of quick answers included.
  const count = threads.summary(rootId)?.count ?? shown.length
  const byId = useMemo(() => new Map([...root, ...replies].map((m) => [m.eventId, m])), [root, replies])
  const formAnswers = useMemo(() => {
    const out: Record<string, string> = {}
    for (const m of replies) if (m.formResponse) out[m.formResponse.eventId] = m.formResponse.picked.join('\n')
    return out
  }, [replies])
  const agentRun = useMemo(() => {
    // A bot can start on a thread by itself: then the work is counted from its
    // first line, as if the message above had asked for it.
    if (!replies.length || replies.some((m) => m.isOwnMessage) || !root[0]) return agentRunFrom(replies)
    return agentRunFrom([{ ...root[0], isOwnMessage: true, timestamp: replies[0].timestamp }, ...replies])
  }, [root, replies])

  // Seen only while it is on screen in front of you.
  useEffect(() => {
    const mark = () => { if (isActive && document.visibilityState === 'visible') threads.markSeen(rootId) }
    mark()
    document.addEventListener('visibilitychange', mark)
    return () => document.removeEventListener('visibilitychange', mark)
  }, [threads, rootId, isActive, version])

  // --- Scrolling: at the end, and staying there unless you scrolled up. A
  // question nobody wrote under yet is read from its top.
  const stickRef = useRef(true)
  const fromTopRef = useRef(false)
  useLayoutEffect(() => { fromTopRef.current = !!root[0]?.question && !shown.length }, [root, shown])
  const innerRef = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const el = bodyRef.current
    const inner = innerRef.current
    if (!el || !inner) return
    const follow = () => { if (stickRef.current && !fromTopRef.current) el.scrollTop = el.scrollHeight }
    follow()
    const seen = new ResizeObserver(follow)
    seen.observe(inner)
    seen.observe(el)
    return () => seen.disconnect()
  }, [bodyRef])
  const onScroll = () => {
    const el = bodyRef.current
    if (el) stickRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40
  }

  // --- Composer
  const draft = useMemo(() => createDraftStore(userId, `${roomId}:${rootId}`), [userId, roomId, rootId])
  const hasText = useSyncExternalStore(draft.subscribe, () => !!draft.get().trim())
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const [replyTo, setReplyTo] = useState<Message | null>(null)
  const [sending, setSending] = useState(false)
  const [error, setError] = useState('')
  const size = () => {
    const el = inputRef.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight, 140)}px`
  }
  useLayoutEffect(size, [])
  const setInput = useCallback((text: string) => {
    draft.set(text)
    if (inputRef.current) inputRef.current.value = text
    size()
  }, [draft])
  const { supported: canDictate, dictating, start: startDictation, stop: stopDictation } = useSpeechDictation(setInput)
  useReloadHold(dictating)
  useReloadHold(sending, 120_000)

  const byIdRef = useRef(byId)
  useEffect(() => { byIdRef.current = byId }, [byId])
  const send = useCallback(async (text: string, { extra, reply }: { extra?: Record<string, unknown>, reply?: Message } = {}): Promise<boolean> => {
    if (!text.trim()) return false
    hapticSend()
    setSending(true)
    setError('')
    stickRef.current = true
    // Only a message the server knows can be pointed at.
    const latest = threads.index.replies(rootId).findLast((e) => e.getId()?.startsWith('$'))?.getId()
    try {
      await client.sendMessage(roomId, {
        msgtype: 'm.text',
        body: reply ? replyFallbackBody(reply.sender, reply.body, text) : text,
        'm.relates_to': threadRelation(rootId, latest, reply?.eventId),
        'com.construct.capabilities': ['actionable'],
        'com.construct.client': 'construct-web',
        'com.construct.version': __CONSTRUCT_VERSION__,
        ...extra,
      } as any)
      return true
    } catch (err) {
      setError(sendErrorMessage(err, 'Failed to send'))
      return false
    } finally {
      setSending(false)
    }
  }, [client, roomId, rootId, threads])

  const sendComposer = async () => {
    const text = draft.get()
    if (sending || !text.trim()) return
    stopDictation()
    const reply = replyTo ?? undefined
    draft.clearForSend()
    if (inputRef.current) inputRef.current.value = ''
    size()
    if (await send(text, { reply })) {
      draft.settle()
      setReplyTo((r) => (r === reply ? null : r))
    } else if (!draft.get()) setInput(text)
  }
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.nativeEvent.isComposing) return
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void sendComposer() }
    if (e.key === 'Escape') { e.preventDefault(); if (replyTo) setReplyTo(null); else onClose() }
  }
  const pick = useCallback((label: string) => { void send(label) }, [send])
  // A pick from a lettered list. One further up than the newest message goes
  // as a reply to its question, so the agent knows what it answers.
  const lastActionIdRef = useRef<string | undefined>(undefined)
  useEffect(() => { lastActionIdRef.current = lastActionMessage?.eventId }, [lastActionMessage])
  const pickChoice = useCallback((eventId: string, label: string) => {
    const msg = byIdRef.current.get(eventId)
    if (!msg) return
    const { text, quote } = choiceMessage(parseActions(msg.body).text, label, eventId !== lastActionIdRef.current)
    void send(text, {
      reply: quote === undefined ? undefined : { ...msg, body: quote },
      extra: { [CHOICE_KEY]: { event_id: eventId, picked: label } },
    })
  }, [send])
  const submitForm = useCallback((eventId: string, form: ConstructForm, picked: string[]) => {
    void send(formAnswerBody(form, picked), { extra: { [FORM_RESPONSE_KEY]: { event_id: eventId, picked } } })
  }, [send])

  // The tap on an agent's log request: this device's log, read only now.
  const shareLog = useCallback((eventId: string) => {
    void send(sharedLogBody(), {
      extra: { [SHARED_LOG_KEY]: true, [FORM_RESPONSE_KEY]: { event_id: eventId, picked: [LOG_SHARED] } },
    })
  }, [send])

  // --- Rows
  const [sheetId, setSheetId] = useState<string | null>(null)
  const longPress = useMessageLongPress(setSheetId)
  const sheetMsg = sheetId ? byId.get(sheetId) : undefined
  const startReply = useCallback((id: string) => {
    setReplyTo(byIdRef.current.get(id) ?? null)
    inputRef.current?.focus()
  }, [])
  const jumpTo = useCallback((id: string) => {
    bodyRef.current?.querySelector(`[data-event-id="${window.CSS.escape(id)}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'center' })
  }, [bodyRef])
  const swipeAway = useSwipe((direction) => { if (direction === 'right') onClose() })

  const rows = {
    messagesById: byId, userId, roomAgents, imageUrls, pinnedIds, pinInFlight, selectingId, botTyping, formAnswers,
    onOpenTools, onLiveChange: noop, onOpenLightbox, onOpenApproval, onSubmitForm: submitForm, onShareLog: shareLog, onPickChoice: pickChoice,
    onRichClick, onRichPointerDown, onReact, onCopy, onTogglePin, onInspect, onReply: startReply, onJumpTo: jumpTo,
  }

  return (
    <>
      <div className="room-sidebar-backdrop" onClick={onClose} />
      <aside className="room-sidebar room-sidebar--in thread-panel" aria-label="Thread" {...swipeAway}>
        <div className="room-sidebar-header">
          <span className="room-sidebar-title">Thread</span>
          <button type="button" className="thread-panel-close" aria-label="Close thread" onClick={onClose}>
            <span className="material-symbols-outlined" aria-hidden>close</span>
          </button>
        </div>
        <div className="thread-panel-main">
          <div className="messages" ref={bodyRef} onScroll={onScroll} {...longPress}>
            <div className="messages-inner" ref={innerRef}>
              <MessageRows {...rows} messages={root} agentRun={null} choiceLists={NO_CHOICES} choiceReplies={NO_REPLIES} />
              {shown.length > 0 && (
                <div className="thread-divider">{count === 1 ? '1 reply' : `${count} replies`}</div>
              )}
              <MessageRows {...rows} messages={shown} after={root[0]?.timestamp} agentRun={agentRun} choiceLists={choiceLists} choiceReplies={choiceReplies} />
              {failed
                ? <div className="thread-panel-note">Couldn’t load the whole thread.<button type="button" onClick={() => { setLoading(true); void load() }}>Retry</button></div>
                : loading && !replies.length && threads.summary(rootId)
                  ? <div className="load-more"><span className="loading-dots"><span /><span /><span /></span></div>
                  : null}
            </div>
          </div>
          <div className="chat-footer">
            {pendingApproval && (
              <ApprovalBar
                key={pendingApproval.msg.eventId}
                card={pendingApproval.card}
                approve={pendingApproval.approve}
                deny={pendingApproval.deny}
                always={pendingApproval.always}
                session={pendingApproval.session}
                auto={pendingApproval.auto}
                onAnswer={(label) => send(label, { extra: approvalAnswer(pendingApproval.msg.eventId) })}
                onView={() => { if (pendingApproval.msg.approval) onOpenApproval(pendingApproval.msg.approval); else jumpTo(pendingApproval.msg.eventId) }}
              />
            )}
            {!pendingApproval && pills.length > 0 && (
              <div className="pills">
                {pills.map((action) => (
                  <button key={action} type="button" className="pill pill-action" onMouseDown={(e) => e.preventDefault()} onClick={() => pick(action)}>
                    {actionLabel(action)}
                  </button>
                ))}
              </div>
            )}
            {error && <div className="send-error" role="alert"><span className="send-error-text">{error}</span></div>}
            {replyTo && (
              <div className="composer-reply">
                <span className="material-symbols-outlined composer-reply-icon" aria-hidden>reply</span>
                <button type="button" className="composer-reply-quote" onMouseDown={(e) => e.preventDefault()} onClick={() => jumpTo(replyTo.eventId)}>
                  <span className="reply-quote-author">Replying to {quoteAuthor(replyTo)}</span>
                  <span className="reply-quote-text">{quoteText(replyTo)}</span>
                </button>
                <button type="button" className="composer-attachment-remove" aria-label="Cancel reply" onMouseDown={(e) => e.preventDefault()} onClick={() => setReplyTo(null)}>
                  <span className="material-symbols-outlined" aria-hidden>close</span>
                </button>
              </div>
            )}
            <div className="input-row glass thread-input-row">
              <textarea
                ref={inputRef}
                rows={1}
                defaultValue={draft.get()}
                onChange={(e) => { draft.set(e.target.value); size() }}
                onKeyDown={onKeyDown}
                placeholder={root[0]?.question ? 'Ask about this…' : 'Reply in thread…'}
                enterKeyHint="send"
                readOnly={dictating}
              />
              {canDictate && (
                <button type="button" className={dictating ? 'dictation-btn dictation-btn--on' : 'dictation-btn'} aria-label={dictating ? 'Stop dictation' : 'Dictate'} onClick={() => {
                  if (dictating) { stopDictation(); return }
                  const text = draft.get().trimEnd()
                  startDictation(text ? `${text} ` : '')
                }}>
                  <span className="material-icons" aria-hidden>{dictating ? 'stop' : 'mic'}</span>
                </button>
              )}
              <button type="button" className="send-btn" aria-label="Send in thread" onMouseDown={(e) => e.preventDefault()} onClick={() => void sendComposer()} disabled={sending || !hasText}>
                {sending ? '…' : <><span className="send-btn-label">Send</span><span className="send-btn-icon">↑</span></>}
              </button>
            </div>
          </div>
        </div>
      </aside>
      {sheetMsg && (
        <MessageActionSheet
          msg={sheetMsg}
          subtitle={`${sheetMsg.isOwnMessage || !sheetMsg.authorName ? '' : `${sheetMsg.authorName} · `}${formatSentAt(sheetMsg.timestamp)}`}
          preview={sheetMsg.isOwnMessage ? sheetMsg.body : parseActions(sheetMsg.body).text}
          userId={userId}
          isPinned={pinnedIds.includes(sheetMsg.eventId)}
          pinInFlight={pinInFlight}
          onClose={() => setSheetId(null)}
          onReact={onReact}
          onCopy={onCopy}
          onSelectText={onSelectText}
          onTogglePin={onTogglePin}
          onInspect={onInspect}
          onReply={startReply}
        />
      )}
    </>
  )
}
