import React from 'react'
import {
  memo,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useCallback,
  useMemo,
  useSyncExternalStore,
  type CSSProperties,
} from 'react'
import * as sdk from 'matrix-js-sdk'
import {
  DndContext,
  MouseSensor,
  TouchSensor,
  useSensor,
  useSensors,
  closestCenter,
  type DragEndEvent,
} from '@dnd-kit/core'
import {
  SortableContext,
  useSortable,
  horizontalListSortingStrategy,
  arrayMove,
} from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { useSearchParams } from 'react-router-dom'
import { getClient, sendErrorMessage } from '../lib/matrix'
import { pinRoomEvent, unpinRoomEvent } from '../lib/pinRoomMessage'
import { loadPills, savePills, isAgentRoom, agentRoomModels } from '../lib/roomMeta'
import { resolveMediaUrl, type EncryptedMedia } from '../lib/mediaUrl'
import { encryptAttachment, type EncryptedFile } from '../lib/attachmentCrypto.js'
import { Capacitor } from '@capacitor/core'
import { isMobileSafari } from '../lib/isMobileSafari'
import { isTouchFirst } from '../lib/isTouchFirst'
import { actionLabel, choiceIndexFromKey, parseActions, stripActionMarkersInRichHtml } from '../lib/actions'
import { useSpeechDictation } from '../hooks/useSpeechDictation'
import { useToast } from '../hooks/useToast'
import { useVisualViewportResize } from '../hooks/useVisualViewport'
import RoomEditor from './RoomEditor'
import RoomSidebar, { type RoomOverview, type SidebarTab } from './RoomSidebar'
import { collectRoomMedia } from '../lib/roomMedia'
import { HeaderUsageBar } from './PlanUsageMeter'
import { usePlanUsage, useCodexUsage } from '../hooks/usePlanUsage'
import type { Message, RoomConfig, ConstructApproval, ConstructForm, SharedLocation } from '../types'
import { useAgentRun } from '../hooks/useAgentActivity'
import { useRoomAgents } from '../hooks/useRoomAgents'
import { AgentActivityBar } from './AgentActivityBar'
import MessageActionSheet from './MessageActionSheet'
import VoiceMode from './VoiceMode'
import { createVoiceAudioContext } from '../lib/voice/audio'
import ApprovalBar from './ApprovalBar'
import ModelMenu from './ModelMenu'
import RoomDetails from './RoomDetails'
import { ONE_COLUMN_QUERY, PANEL_BESIDE_QUERY } from '../lib/layoutWidths'
import { useMediaQuery } from '../hooks/useMediaQuery'
import { useEdgeSwipes } from '../hooks/useSwipe'
import { artifactIdOf, parseArtifact } from '../lib/artifact'
import { parseBrowserPage, roomEntry, storedPage, storePage } from '../lib/browser'
import { useRoomHomePage } from '../hooks/useRoomHomePage'
import { useArtifactIndex, useArtifactsUpdatedAt } from '../hooks/useArtifactIndex'
import { useLinearIndex } from '../hooks/useLinearIndex'
import { useRoomStatus } from '../hooks/useRoomStatus'
import { usePinnedDoc } from '../hooks/usePinnedDoc'
import { useRoomPlan } from '../hooks/useRoomPlan'
import { formAnswerBody, FORM_RESPONSE_KEY } from '../lib/form'
import { locationContent } from '../lib/location'
import LocationPicker from './LocationPicker'
import RoomViewToggle from './RoomViewToggle'
import RoomPage from './views/RoomPage'
import { useRoomViewKind } from '../hooks/useRoomViewKind'
import { ROOM_VIEW_COMPOSER_HINT, ROOM_VIEW_OWN_INPUT } from '../lib/roomView'
import { hapticPress, hapticSend, hapticSuccess, hapticTick, hapticWarning } from '../lib/haptics'
import { copyTextToClipboard } from '../lib/clipboard'
import { useAgentBlocked, formatResetsAt, blockedHeadline } from '../hooks/useAgentBlocked'
import { sameDay, formatSentAt, shortUserId } from '../lib/chatFormat'
import { replyFallbackBody } from '../lib/reply'
import { sanitizeHtml } from '../lib/sanitizeHtml'
import { threadMd } from '../lib/threadMarkdown'
import { isBotToolProgress, parseToolProgressMessage, summarizeToolLines } from '../lib/toolProgress'
import { getRoomModel, setRoomModel, isModelPickerTraffic } from '../lib/roomModel'
import { scrollbackWithRetry, roomIsEncrypted, sendReadReceiptThrottled } from '../lib/chatRoom'
import { scrollToEnd, isOnScrollbar, loadScrollAnchor, saveScrollAnchor, readScrollAnchor, applyScrollAnchor, type ScrollAnchor, readKeptRows, keepRowsInPlace, type KeptRow } from '../lib/scroll'
import { getMaxReadTs, eventToMessage, eventsToMessages } from '../lib/eventToMessage'
import { ArtifactOpenContext, BrowserOpenContext } from './chat/openContexts'
import { MessageRow } from './chat/MessageRow'
import { useRoomPills } from '../hooks/useRoomPills'
import { useTypingUsers } from '../hooks/useTypingUsers'
import { useRoomHeaderInfo } from '../hooks/useRoomHeaderInfo'
import { usePinnedMessages } from '../hooks/usePinnedMessages'
import { useMessageActions } from '../hooks/useMessageActions'
import { fold } from '../lib/commandSearch'
import { agentStatusLabel, type NeedsYou, type RoomAgentState } from '../lib/roomAgentState'
import { MOD_KEY } from '../lib/paletteKeys'
import { createDraftStore } from '../lib/drafts'

interface Props {
  roomId: string
  /** On screen: the open room, or either pane of a split. */
  isActive: boolean
  /** The one that has the keyboard: its composer takes focus and it alone
      acts on the URL's one-shot params (?listen, ?event, ?camera). The active
      room when there is no split. */
  isFocused?: boolean
  roomName: string
  config?: RoomConfig
  userId: string
  onBack: (roomId: string) => void
  /** Brings the room list over the room, where it floats; without it ← goes back. */
  onShowRooms?: () => void
  /** Set where the side panel and the room list take turns: the layout then
   *  says whether the panel is open, whichever room is. */
  panelOpen?: boolean
  onPanelOpen?: (open: boolean) => void
  /** An agent in another room is paused on you: a dot on ←. */
  needsYouElsewhere?: NeedsYou
  /** In a split view: this pane's number from 0, its agent's state for the
      header, and the pane's own controls. Absent otherwise. */
  paneIndex?: number
  /** The pane is too narrow for the side panel to be a column in it. */
  panelFloats?: boolean
  paneStatus?: RoomAgentState
  onPaneMaximize?: (roomId: string) => void
  onPaneClose?: (roomId: string) => void
  /** Global: when true, mic dictation auto-sends after long silence (see user menu). */
  dictationAutoSend: boolean
}

const PAGE_SIZE = 50
// Older messages are fetched while there is still this many screens of chat
// above you, so scrolling back rarely catches up with the network.
const SCREENS_LOADED_ABOVE = 4
// On a touch screen, no scrolling for this long means a flick has run out.
const GLIDE_OVER_MS = 120
// Scrollback pages in a row that add nothing visible before the fill gives up.
const MAX_EMPTY_FILLS = 60
// Pages of history fetched looking for where you left a room before giving up.
const MAX_RESTORE_PAGES = 10
// Closer to the end than this counts as "at the end" when saving where you are.
const AT_END_PX = 40
const RENDER_LIMIT = 60 // rows drawn when a room is shown again; scrolling up draws more
const MSG_CAP = 200 // max messages kept in state while at the end; old ones dropped from the front
// How long a room with nothing cached waits on the server before the spinner
// gives way to a retry. /messages has no timeout of its own.
const INITIAL_LOAD_TIMEOUT_MS = 8000

// Whether the side panel was left open, where it is a column beside the chat.
const SIDEBAR_KEY = 'room-sidebar-open'
function storedSidebarOpen(): boolean {
  try { return localStorage.getItem(SIDEBAR_KEY) !== '0' } catch { return true }
}
const REDUCED_MOTION = '(prefers-reduced-motion: reduce)'
// The newest artifact time the panel was open for, per room.
const SEEN_KEY = 'room-sidebar-seen:'
function storedSeen(roomId: string): number | null {
  try {
    const v = localStorage.getItem(SEEN_KEY + roomId)
    return v === null ? null : Number(v) || 0
  } catch { return null }
}
function storeSeen(roomId: string, at: number) {
  try { localStorage.setItem(SEEN_KEY + roomId, String(at)) } catch { /* private mode: no dot memory */ }
}

// Our swipe-back gesture is only useful where nothing else owns the edge
// swipe. In a regular browser (iOS Safari, most Android browsers) the
// OS/browser already provides an edge-swipe-back whose animation fights
// ours and makes the transition feel glitchy. Enable it in the native app
// (Capacitor WKWebView has no back gesture of its own) and in an installed
// PWA. Detect once at module load.
const enableSwipeBack =
  typeof window !== 'undefined' &&
  (Capacitor.isNativePlatform() ||
    window.matchMedia?.('(display-mode: standalone)').matches ||
    // iOS-specific standalone flag (non-standard, still used)
    (navigator as unknown as { standalone?: boolean }).standalone === true)

function sizeComposer(el: HTMLTextAreaElement) {
  el.style.height = 'auto'
  // Where CSS sizes the field itself (field-sizing, on the Mac), leave it:
  // scrollHeight is rounded, and under the Mac's page zoom that left the box
  // a fraction off and the text jittering.
  if (!composerSizesItself()) el.style.height = `${el.scrollHeight}px`
}

function SortablePill({ pill, onActivate }: { pill: string; onActivate: () => void }) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: pill })
  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.4 : 1,
  }
  const paramIdx = pill.indexOf('<>')
  const hasParam = paramIdx !== -1
  const label = hasParam ? pill.replace('<>', '…') : pill
  return (
    <button
      ref={setNodeRef}
      style={style}
      {...attributes}
      {...listeners}
      className={`pill${hasParam ? ' pill-param' : ''}`}
      onClick={onActivate}
    >
      {label}
    </button>
  )
}

function ChatView({ roomId, isActive, isFocused: isFocusedProp, roomName, config, userId, onBack: onBackProp, onShowRooms, panelOpen, onPanelOpen, needsYouElsewhere, dictationAutoSend, paneIndex, panelFloats = false, paneStatus, onPaneMaximize, onPaneClose }: Props) {
  const isFocused = isFocusedProp ?? isActive
  const onBack = () => onBackProp(roomId)
  const showRooms = onShowRooms ?? onBack
  const client = getClient()
  // Read inside the timeline listener, which must not re-subscribe whenever
  // the active room changes.
  const isActiveRef = useRef(isActive)
  useEffect(() => { isActiveRef.current = isActive }, [isActive])

  // Keyboard show/hide resizes the layout; keep the tail visible, but only
  // if the user was already at the bottom — never yank them out of history.
  useVisualViewportResize(() => {
    if (!stickToBottomRef.current) return
    programmaticScrollUntilRef.current = performance.now() + 100
    scrollToEnd(messagesRef.current)
  }, isActive)
  const { toast, showToast } = useToast()
  const [searchParams, setSearchParams] = useSearchParams()
  const [cameraPrompt, setCameraPrompt] = useState(false)
  const [messages, setMessages] = useState<Message[]>([])
  const [draft] = useState(() => createDraftStore(userId, roomId))
  // For a message on its way out: see clearForSend in lib/drafts.
  const clearComposerForSend = useCallback(() => {
    draft.clearForSend()
    const el = textareaRef.current
    if (!el) return
    el.value = ''
    el.style.height = 'auto'
  }, [draft])
  const setInput = useCallback((v: string) => {
    draft.set(v)
    const el = textareaRef.current
    if (el && el.value !== v) {
      el.value = v
      sizeComposer(el)
    }
  }, [draft])
  const hasText = useSyncExternalStore(draft.subscribe, () => draft.get().trim() !== '')
  const [suggestions, setSuggestions] = useState<string[]>([])
  const [showEditor, setShowEditor] = useState(false)
  // Voice mode (BEN-390): the AudioContext made in the tap that opened it.
  const [voiceCtx, setVoiceCtx] = useState<AudioContext | null>(null)
  const [pills, setPills] = useRoomPills(client, roomId)
  const [currentModel, setCurrentModel] = useState<string | null>(() => getRoomModel(roomId))
  // MouseSensor, not PointerSensor: a finger fires pointerdown too, and the
  // pointer sensor claims the drag before TouchSensor's long-press can — then
  // the row's native sideways scroll cancels it, so touch drags never started.
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 5 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 200, tolerance: 5 } }),
  )
  const handleDragEnd = useCallback((event: DragEndEvent) => {
    const { active, over } = event
    if (!over || active.id === over.id) return
    setPills(prev => {
      const oldIndex = prev.indexOf(active.id as string)
      const newIndex = prev.indexOf(over.id as string)
      const next = arrayMove(prev, oldIndex, newIndex)
      savePills(getClient(), roomId, next)
      return next
    })
  }, [roomId, setPills])

  // A drag is not a tap. Scrolling a code block sideways ends in a click on
  // it, which would otherwise copy the block and pop a toast on every swipe.
  const richTextPointerRef = useRef<{ x: number; y: number; pre: HTMLElement | null; scrollLeft: number } | null>(null)
  // A native scrollbar drag dies the instant its element is replaced, and every
  // timeline re-render rebuilds the <pre>. Dragging the thumb towards the edge
  // of the block makes WebKit autoscroll the message list, which is a scroll on
  // the container itself — past the nested-scroller guard in handleScroll — and
  // near the top that kicks off scrollback. So: hold the timeline still for as
  // long as the thumb is held.
  const scrollbarDragRef = useRef(false)
  const onBotRichTextPointerDown = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    const target = e.target
    const pre = target instanceof Element ? (target.closest('pre') as HTMLElement | null) : null
    richTextPointerRef.current = { x: e.clientX, y: e.clientY, pre, scrollLeft: pre?.scrollLeft ?? 0 }
    if (pre && isOnScrollbar(pre, e)) {
      scrollbarDragRef.current = true
      const end = () => {
        scrollbarDragRef.current = false
        window.removeEventListener('pointerup', end)
        window.removeEventListener('pointercancel', end)
      }
      window.addEventListener('pointerup', end)
      window.addEventListener('pointercancel', end)
    }
  }, [])


  const onBotRichTextClick = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
    const start = richTextPointerRef.current
    richTextPointerRef.current = null
    if (start && Math.hypot(e.clientX - start.x, e.clientY - start.y) > 10) return
    // Dragging the thumb back to roughly where you grabbed it, or clicking the
    // track to page sideways, both stay under the move threshold but are plainly
    // not a tap on the code.
    if (start?.pre && start.pre.scrollLeft !== start.scrollLeft) return
    if (start?.pre && isOnScrollbar(start.pre, { clientX: start.x, clientY: start.y })) return
    const raw = e.target
    if (raw == null || !(raw instanceof Element)) return
    if (raw.closest('a')) return
    const code = raw.closest('code')
    const block: HTMLElement | null = (code as HTMLElement) ?? (raw.closest('pre') as HTMLElement | null)
    if (!block) return
    const pre = block.closest('pre')
    if (pre instanceof HTMLElement && isOnScrollbar(pre, e)) return
    e.preventDefault()
    const text = block.textContent ?? ''
    void copyTextToClipboard(text).then(() => showToast('Copied'))
  }, [showToast])

  // What the bot says the room is doing: the approval card waiting, the issue.
  const roomStatus = useRoomStatus(client, roomId)
  const pinnedDoc = usePinnedDoc(client, roomId)
  const roomPlan = useRoomPlan(client, roomId, roomStatus.status?.planEventId ?? null)
  const { lastActionMessage, pendingApproval, modelPicker, choiceLists, choiceReplies, openChoices, pillActions } = useMessageActions(messages, roomStatus.status)
  // The side panel's model dropdown, holding the command it sent. It opens at once
  // and loads for as long as that command is still the last word.
  const [modelMenuRequest, setModelMenuRequest] = useState<string | null>(null)
  const modelMenuLoading = !!modelMenuRequest && !lastActionMessage &&
    messages.findLast((m) => m.isOwnMessage)?.body === modelMenuRequest
  // Agent rooms list their models in room state, so their menu opens with
  // them straight away and nothing is sent until you pick.
  const [modelMenuOptions, setModelMenuOptions] = useState<string[] | null>(null)
  // A picker asked for some other way — the !model pill, typing it — opens
  // the menu too, since the timeline no longer shows it. Only one that lands
  // while the room is open, so an old one doesn't pop up on entering.
  const [openedAt] = useState(() => Date.now())
  const [dismissedPickerId, setDismissedPickerId] = useState<string | null>(null)
  const showModelMenu = !!modelMenuOptions || !!modelMenuRequest ||
    (!!modelPicker && modelPicker.msg.timestamp >= openedAt && modelPicker.msg.eventId !== dismissedPickerId)
  const closeModelMenu = () => {
    setModelMenuOptions(null)
    setModelMenuRequest(null)
    if (modelPicker) setDismissedPickerId(modelPicker.msg.eventId)
  }
  const [addingPill, setAddingPill] = useState(false)
  const [newPillInput, setNewPillInput] = useState('')
  const newPillRef = useRef<HTMLInputElement>(null)
  // The pill row. A tapped pill sends it back to its start, so the action
  // pills and the first saved ones are in reach for the next tap.
  const pillsRowRef = useRef<HTMLDivElement>(null)
  const resetPillsScroll = () => pillsRowRef.current?.scrollTo({ left: 0, behavior: 'smooth' })
  const [sending, setSending] = useState(false)
  // Which room the location picker was opened in, like the attach menu.
  const [locationPickerRoom, setLocationPickerRoom] = useState<string | null>(null)
  const [initializing, setInitializing] = useState(true)
  const [loadError, setLoadError] = useState(false)
  const retryInitialLoadRef = useRef<() => void>(() => {})
  const [loadingMore, setLoadingMore] = useState(false)
  const [hasMore, setHasMore] = useState(true)
  const [renderStart, setRenderStart] = useState(0)
  const typingUsers = useTypingUsers(client, roomId, userId)
  const { bot, roomTopic, roomAvatarUrl } = useRoomHeaderInfo(client, roomId, userId)
  const roomAgents = useRoomAgents(client, roomId, userId)
  // When the bot started typing, for the page's "Thinking… 12s" strip; ticks
  // once a second while it lasts.
  const thinking = typingUsers.length > 0
  const [thinkingSince, setThinkingSince] = useState<number | null>(null)
  const [, setThinkingTick] = useState(0)
  useEffect(() => {
    setThinkingSince((since) => (thinking ? since ?? Date.now() : null))
    if (!thinking) return
    const t = setInterval(() => setThinkingTick((n) => n + 1), 1000)
    return () => clearInterval(t)
  }, [thinking])
  const [sendError, setSendError] = useState('')
  const [pinError, setPinError] = useState('')
  const [pinInFlight, setPinInFlight] = useState(false)
  // Touch only: the message whose action sheet a long-press opened. Hover
  // devices use the inline meta row instead.
  const [actionSheetId, setActionSheetId] = useState<string | null>(null)
  const closeActionSheet = useCallback(() => setActionSheetId(null), [])
  const [showScrollDown, setShowScrollDown] = useState(false)
  const footerRef = useRef<HTMLDivElement>(null)
  // The footer floats over the end of the list (the composer is glass), so the
  // list pads its end by the footer's height — which pills, the activity row
  // and a growing textarea all change. Stay pinned to the end if you were there.
  useLayoutEffect(() => {
    const footer = footerRef.current
    if (!footer) return
    const apply = () => {
      // A hidden (display:none) room measures 0; scrolling it would throw away
      // its position for when it is shown again.
      if (footer.offsetHeight === 0) return
      const list = messagesRef.current
      const atEnd = !!list && list.scrollHeight - list.scrollTop - list.clientHeight < 150
      footer.parentElement?.style.setProperty('--footer-h', `${footer.offsetHeight}px`)
      if (atEnd) scrollToEnd(list)
    }
    apply()
    const observer = new ResizeObserver(apply)
    observer.observe(footer)
    return () => observer.disconnect()
  }, [])
  const [dragOver, setDragOver] = useState(false)
  const dragCounterRef = useRef(0)
  const { pinnedEventIds, pinnedDisplay, pinnedIdsRef, refreshPinnedRef } = usePinnedMessages(client, roomId, userId, messages.length)
  const [pinnedExpanded, setPinnedExpanded] = useState(true)

  // A room with a page opens on it; the chat stays mounted underneath, so
  // switching back keeps its scroll position and live timeline.
  const viewKind = useRoomViewKind(client, roomId)
  const [showPage, setShowPage] = useState(true)
  useEffect(() => { setShowPage(true) }, [roomId])
  const pageShown = showPage && viewKind !== null
  /** The page has its own input (the Jane screen), so the composer goes (BEN-400). */
  const pageOwnInput = pageShown && ROOM_VIEW_OWN_INPUT.has(viewKind)
  const bottomRef = useRef<HTMLDivElement>(null)
  const messagesRef = useRef<HTMLDivElement>(null)
  const codeScrollRef = useRef(new Map<string, number>())
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  // A restored draft can be several lines long. Measured as the room comes on
  // screen, since a hidden one has no height.
  useLayoutEffect(() => {
    const el = textareaRef.current
    if (isActive && el?.value) sizeComposer(el)
  }, [isActive, pageOwnInput])
  const fileInputRef = useRef<HTMLInputElement>(null)
  const cameraInputRef = useRef<HTMLInputElement>(null)
  // A pasted, dropped or picked file waits here until Send, so it can go out
  // with whatever is typed as its caption. previewUrl is set for images only.
  const [pending, setPending] = useState<{ file: File, previewUrl?: string } | null>(null)
  // Which room the paperclip menu was opened in, so switching rooms closes it.
  const [attachMenuRoom, setAttachMenuRoom] = useState<string | null>(null)
  const attachMenuOpen = attachMenuRoom === roomId
  const autoSendToMessage = useRef<((t: string) => void) | null>(null)

  useEffect(() => {
    setPinnedExpanded(true)
  }, [roomId])

  useEffect(() => {
    if (!isFocused) return
    if (window.matchMedia(ONE_COLUMN_QUERY).matches) return
    // Something in this pane already has it (a click on a field or button):
    // leave it there.
    const el = document.activeElement
    const shell = textareaRef.current?.closest('.chat-shell')
    if (el && el !== document.body && shell?.contains(el)) return
    if (!isTouchFirst()) {
      textareaRef.current?.focus()
      return
    }
    // On touch, focus means the keyboard covers half the room, and the next
    // step may be reading or a voice message: wait for a tap. A composer still
    // focused in another pane has to let go, or typing would land in that room.
    // Delayed, so a tap on this pane's own composer moves focus by itself.
    const release = setTimeout(() => {
      const active = document.activeElement
      if (active instanceof HTMLTextAreaElement && active.closest('.input-row') && !shell?.contains(active)) active.blur()
    }, 350)
    return () => clearTimeout(release)
  }, [roomId, isFocused])

  // Model-picker traffic is the header menu's business, not the timeline's;
  // a pick from a lettered list shows as that list's lit option.
  const visibleMessages = useMemo(
    () => (renderStart > 0 ? messages.slice(renderStart) : messages)
      .filter((m) => !isModelPickerTraffic(m) && !choiceReplies.has(m.eventId)),
    [messages, renderStart, choiceReplies],
  )

  // Reply: the message picked from the action sheet or the hover row, quoted
  // above the composer until sent or dismissed. A snapshot, so it survives
  // that message leaving the loaded window; it belongs to the room it was
  // picked in.
  const messagesById = useMemo(() => new Map(messages.map((m) => [m.eventId, m])), [messages])
  const messagesByIdRef = useRef(messagesById)
  messagesByIdRef.current = messagesById
  const [replyDraft, setReplyDraft] = useState<{ roomId: string, msg: Message } | null>(null)
  const replyMsg = replyDraft?.roomId === roomId ? replyDraft.msg : null
  const clearReply = useCallback(() => setReplyDraft(null), [])
  // How a quoted message reads in a reply's quote and the composer preview.
  const quoteAuthor = (m: Message) => (m.isOwnMessage ? 'You' : m.authorName || shortUserId(m.sender))
  const quoteText = (m: Message) => (m.imageMxc ? (m.caption || 'Photo')
    : m.fileMxc ? (m.fileName || 'File')
    : m.location ? 'Location'
    : (m.isOwnMessage ? m.body : parseActions(m.body).text).trim() || m.cards?.[0]?.title || 'Message')
  const startReply = useCallback((eventId: string) => {
    const msg = messagesByIdRef.current.get(eventId)
    if (!msg) return
    setReplyDraft({ roomId, msg })
    // Synchronously, inside the tap: iOS only raises the keyboard for a focus
    // that happens in the user's gesture.
    textareaRef.current?.focus()
  }, [roomId])

  // Tool group IDs: each tool message maps to the eventId its group starts at,
  // and a group is "collapsible" once something non-tool follows it (i.e. the
  // run moved on). Derived from the message list alone, so it is memoised
  // rather than recomputed inside the render.
  const toolGroups = useMemo(() => {
    const toolGroupId: Record<string, string> = {}
    const collapsibleGroups = new Set<string>()
    let currentGroupStart = ''
    for (let i = 0; i < visibleMessages.length; i++) {
      const m = visibleMessages[i]
      const p = i > 0 ? visibleMessages[i - 1] : null
      const n = i + 1 < visibleMessages.length ? visibleMessages[i + 1] : null
      const iT = isBotToolProgress(m)
      if (!iT) continue
      const pT = p && isBotToolProgress(p)
      const nT = n && isBotToolProgress(n)
      if (!pT) currentGroupStart = m.eventId
      toolGroupId[m.eventId] = currentGroupStart
      if (!nT && n !== null) collapsibleGroups.add(currentGroupStart)
    }
    return { toolGroupId, collapsibleGroups }
  }, [visibleMessages])

  // What the bot looks like it's doing, for the status row above the composer.
  // Any typing member counts as "the run is alive": the room's bot isn't
  // separable from a peer by user id here (getRoomBotMeta only takes the first
  // other member), and a peer typing only keeps the row up a little longer.
  const agentRun = useAgentRun(messages, roomStatus.status)
  // Only whether the strip is showing, not its ticking contents — the clock
  // lives in AgentActivityBar so a tick doesn't repaint the timeline.
  const [agentActivity, setAgentActivity] = useState(false)
  useEffect(() => {
    if (!agentRun) setAgentActivity(false)
  }, [agentRun])

  // Set by the bot when a turn came back "usage limit reached" — the one state
  // where the room is alive but nothing the user types will run.
  const agentBlocked = useAgentBlocked(client, roomId)

  // Feel it when the agent you're watching finishes or gets stuck. Only for the
  // room on screen, and not in the first moments after it comes on screen:
  // opening a room settles its run and blocked state from history, and that
  // settling is not news.
  const hapticsArmedAtRef = useRef(0)
  useEffect(() => { if (isActive) hapticsArmedAtRef.current = Date.now() + 1500 }, [isActive])
  const watching = useCallback(() =>
    isActiveRef.current &&
    document.visibilityState === 'visible' &&
    Date.now() > hapticsArmedAtRef.current, [])
  const hadRunRef = useRef(false)
  useEffect(() => {
    const hadRun = hadRunRef.current
    hadRunRef.current = agentRun !== null
    // A run ends only when the bot's reply lands (see useAgentRun).
    if (hadRun && !agentRun && watching()) hapticSuccess()
  }, [agentRun, watching])
  const wasBlockedRef = useRef(false)
  useEffect(() => {
    const wasBlocked = wasBlockedRef.current
    wasBlockedRef.current = agentBlocked !== null
    if (!wasBlocked && agentBlocked && watching()) hapticWarning()
  }, [agentBlocked, watching])

  useEffect(() => {
    isFirstLoad.current = true
    stickToBottomRef.current = true
    lastTailEventIdRef.current = undefined
    pendingAnchorRef.current = loadScrollAnchor(roomId)
    restorePagesRef.current = 0
    setHasMore(true)
    setMessages([])
    setRenderStart(0)
    setInitializing(true)
    setLoadError(false)
    resolvedImagesRef.current = new Set()
    setImageUrls({})
    setCurrentModel(getRoomModel(roomId))

    let disposed = false
    let giveUpTimer: ReturnType<typeof setTimeout> | undefined

    // The listener below only sees events that arrive while the room is open,
    // so a room opened cold showed no model until the bot happened to reply
    // again. Recover it from the most recent tagged message already loaded.
    const harvestModel = (events: sdk.MatrixEvent[]) => {
      for (let i = events.length - 1; i >= 0; i--) {
        const ev = events[i]
        if (ev.getSender() === userId) continue
        const tagged = ev.getContent()?.['com.construct.model']
        if (typeof tagged === 'string' && tagged) {
          setRoomModel(roomId, tagged)
          setCurrentModel(tagged)
          return
        }
      }
    }

    // Block rendering until we have a stable first batch to avoid jump cascades.
    const populate = (msgs: ReturnType<typeof eventsToMessages>) => {
      setMessages(msgs)
      setInitializing(false)
    }

    // Nothing cached, so the first screen has to come from the server. After
    // iOS suspends the app that request can sit on a dead socket for a long
    // time: stop spinning after a while and offer a retry, but still take the
    // result if it lands late.
    const fetchInitial = (room: sdk.Room) => {
      setLoadError(false)
      clearTimeout(giveUpTimer)
      giveUpTimer = setTimeout(() => { if (!disposed) setLoadError(true) }, INITIAL_LOAD_TIMEOUT_MS)
      scrollbackWithRetry(client, room, 20)
        .then(() => {
          if (disposed) return
          clearTimeout(giveUpTimer)
          setLoadError(false)
          if (room.oldState.paginationToken === null) setHasMore(false)
          const events = room.getLiveTimeline().getEvents()
          harvestModel(events)
          populate(eventsToMessages(events, userId, room))
        })
        .catch(() => {
          if (disposed) return
          clearTimeout(giveUpTimer)
          setLoadError(true)
        })
    }

    // Some history is cached but not a full screen of it — common after a
    // limited sync on resume. Show what we have now and fetch the rest behind
    // it, rather than holding the whole room on the network.
    const topUp = (room: sdk.Room) => {
      scrollbackWithRetry(client, room, 20)
        .then(() => {
          if (disposed) return
          if (room.oldState.paginationToken === null) setHasMore(false)
          setMessages(eventsToMessages(room.getLiveTimeline().getEvents(), userId, room))
        })
        .catch(() => {}) // the cached messages are up; scrolling up retries
    }

    const loadInitial = (room: sdk.Room) => {
      const existing = room.getLiveTimeline().getEvents()
      const cached = eventsToMessages(existing, userId, room)
      if (cached.length > 0) {
        harvestModel(existing)
        populate(cached)
        if (existing.length < 20) topUp(room)
      } else {
        fetchInitial(room)
      }
      // Send read receipt when opening room
      client.sendReadReceipt(room.getLiveTimeline().getEvents().at(-1) ?? null)
        .catch(() => {})
    }

    retryInitialLoadRef.current = () => {
      const room = client.getRoom(roomId)
      if (room) fetchInitial(room)
    }

    // Opened before the client knows the room — a deep link or notification
    // tap racing the first sync, or a room made on another device. Load it
    // the moment it arrives instead of spinning forever.
    const onRoom = (room: sdk.Room) => {
      if (room.roomId !== roomId) return
      client.off(sdk.ClientEvent.Room, onRoom)
      loadInitial(room)
    }
    const room = client.getRoom(roomId)
    if (room) loadInitial(room)
    else client.on(sdk.ClientEvent.Room, onRoom)

    const onEvent = (event: sdk.MatrixEvent, room_: sdk.Room | undefined) => {
      if (room_?.roomId !== roomId) return
      const type = event.getType()
      if (type !== 'm.room.message' && type !== 'm.room.encrypted') return
      const maxReadTs = getMaxReadTs(room_, userId)
      const msg = eventToMessage(event, userId, maxReadTs, room_)
      if (!msg.isOwnMessage) {
        const content = event.getContent()
        const eventModel: string | undefined = content['com.construct.model']
        if (eventModel) {
          setRoomModel(roomId, eventModel)
          setCurrentModel(eventModel)
        }
        // A receipt is otherwise only sent when the room is opened, so anything
        // arriving while you are sitting in the room stayed unread forever and
        // the badge climbed. Agent rooms hit this constantly: the bot replies
        // while you watch.
        if (isActiveRef.current && document.visibilityState === 'visible') {
          sendReadReceiptThrottled(client, event)
        }
      }
      setMessages((prev) => {
        const id = event.getId() ?? ''
        // m.replace edits (streamed responses, tool progress) update the
        // target bubble in place; appending them would duplicate the text.
        const rel = event.getRelation()
        if (rel?.rel_type === 'm.replace' && rel.event_id) {
          const targetId = rel.event_id
          if (prev.some((m) => m.eventId === targetId)) {
            return prev
              .filter((m) => m.eventId !== id)
              .map((m) => (m.eventId === targetId
                ? { ...msg, eventId: m.eventId, timestamp: m.timestamp, reactions: m.reactions, isRead: m.isRead }
                : m))
          }
          // Target not rendered (scrolled out of window) — fall through
          // and keep the edit as a standalone bubble so content shows.
        }
        if (prev.some((m) => m.eventId === id)) return prev
        const next = [...prev, msg]
        // Reading back through the history keeps all of it: trimming then
        // would take away the very messages on screen.
        if (next.length <= MSG_CAP || !stickToBottomRef.current) return next
        trimmedRef.current = true
        return next.slice(next.length - MSG_CAP)
      })
    }

    // Re-render message when decryption completes late
    const onDecrypted = (event: sdk.MatrixEvent) => {
      if (event.getRoomId() !== roomId) return
      if (event.isDecryptionFailure()) {
        // Try to fetch missing keys from key backup
        client.getCrypto()?.checkKeyBackupAndEnable().catch(() => {})
      }
      const room_ = client.getRoom(roomId)
      // History loaded before decryption finished carries no readable tag, so
      // pick the model up here once the content is actually available.
      if (event.getSender() !== userId) {
        const tagged = event.getContent()?.['com.construct.model']
        if (typeof tagged === 'string' && tagged) {
          setRoomModel(roomId, tagged)
          setCurrentModel(tagged)
        }
      }
      // Only messages are bubbles (eventsToMessages): a decrypted plan or
      // other custom event drops its "Unable to decrypt" placeholder.
      if (!event.isDecryptionFailure() && event.getType() !== 'm.room.message') {
        const id = event.getId() ?? ''
        setMessages((prev) => (prev.some((m) => m.eventId === id) ? prev.filter((m) => m.eventId !== id) : prev))
        return
      }
      const maxReadTs = room_ ? getMaxReadTs(room_, userId) : 0
      const decrypted = eventToMessage(event, userId, maxReadTs, room_ ?? undefined)
      const rel = event.getRelation()
      setMessages((prev) => {
        const id = event.getId() ?? ''
        // Decrypted m.replace edits fold into their target bubble; drop
        // the encrypted placeholder appended before decryption revealed
        // the relation.
        if (rel?.rel_type === 'm.replace' && rel.event_id && prev.some((m) => m.eventId === rel.event_id)) {
          return prev
            .filter((m) => m.eventId !== id)
            .map((m) => (m.eventId === rel.event_id
              ? { ...decrypted, eventId: m.eventId, timestamp: m.timestamp, reactions: m.reactions, isRead: m.isRead }
              : m))
        }
        return prev.map((m) => (m.eventId === id ? decrypted : m))
      })
      if (pinnedIdsRef.current.has(event.getId() ?? '')) {
        refreshPinnedRef.current()
      }
    }

    const onReceipt = (_event: sdk.MatrixEvent, room_: sdk.Room) => {
      if (room_.roomId !== roomId) return
      const maxReadTs = getMaxReadTs(room_, userId)
      if (maxReadTs === 0) return
      setMessages((prev) => {
        let changed = false
        const next = prev.map((m) => {
          if (!m.isOwnMessage || m.isRead || m.timestamp > maxReadTs) return m
          changed = true
          return { ...m, isRead: true }
        })
        return changed ? next : prev
      })
    }

    const onTimeline = (event: sdk.MatrixEvent, room_: sdk.Room | undefined, toStartOfTimeline?: boolean) => {
      // Older history paging in, not news: loadMore puts it above what is
      // shown. Taken as new it would land at the end of the chat.
      if (toStartOfTimeline) return
      if (event.getType() === 'm.reaction') {
        if (room_?.roomId !== roomId) return
        const rel = event.getContent()['m.relates_to']
        if (!rel || rel.rel_type !== 'm.annotation') return
        const targetId = rel.event_id as string
        const emoji = rel.key as string
        const sender = event.getSender() ?? ''
        setMessages((prev) => prev.map((m) => {
          if (m.eventId !== targetId) return m
          const reactions = { ...(m.reactions ?? {}) }
          const senders = reactions[emoji] ? [...reactions[emoji]] : []
          if (!senders.includes(sender)) senders.push(sender)
          reactions[emoji] = senders
          return { ...m, reactions }
        }))
      } else {
        onEvent(event, room_)
      }
    }

    // A sent message shows at once under its local "~" id, and the server's
    // copy only renames that event in place: no new Timeline event comes. Rename
    // the bubble too, or replies to it ("Message not loaded") and the
    // answers-your-last-message check look for an id nothing has.
    const onLocalEchoUpdated = (event: sdk.MatrixEvent, room_: sdk.Room, oldEventId?: string) => {
      if (room_.roomId !== roomId || !oldEventId) return
      const newId = event.getId()
      if (!newId || newId === oldEventId) return
      setMessages((prev) => {
        if (!prev.some((m) => m.eventId === oldEventId)) return prev
        return prev
          .filter((m) => m.eventId !== newId)
          .map((m) => (m.eventId === oldEventId ? { ...m, eventId: newId } : m))
      })
    }

    client.on(sdk.MatrixEventEvent.Decrypted, onDecrypted)
    client.on(sdk.RoomEvent.Timeline, onTimeline)
    client.on(sdk.RoomEvent.Receipt, onReceipt)
    client.on(sdk.RoomEvent.LocalEchoUpdated, onLocalEchoUpdated)
    return () => {
      disposed = true
      clearTimeout(giveUpTimer)
      client.off(sdk.ClientEvent.Room, onRoom)
      client.off(sdk.RoomEvent.Timeline, onTimeline)
      client.off(sdk.MatrixEventEvent.Decrypted, onDecrypted)
      client.off(sdk.RoomEvent.Receipt, onReceipt)
      client.off(sdk.RoomEvent.LocalEchoUpdated, onLocalEchoUpdated)
    }
  }, [roomId, userId, client, pinnedIdsRef, refreshPinnedRef])

  // A failed first load retries by itself once there is reason to think it
  // would now work: the app is back in front, or sync has just recovered.
  useEffect(() => {
    if (!loadError) return
    const retry = () => {
      if (document.visibilityState === 'visible') retryInitialLoadRef.current()
    }
    const onSync = (state: string, prev: string | null) => {
      if (state === 'SYNCING' && prev !== 'SYNCING') retry()
    }
    document.addEventListener('visibilitychange', retry)
    client.on(sdk.ClientEvent.Sync, onSync)
    return () => {
      document.removeEventListener('visibilitychange', retry)
      client.off(sdk.ClientEvent.Sync, onSync)
    }
  }, [loadError, client])

  // Mark the room read whenever it's actually in front of you: on becoming the
  // active room and on the app coming back to the foreground. The receipt in
  // the effect above only runs on first mount, but ChatViews stay mounted once
  // visited, so reopening a room — or unlocking the phone onto it — sent
  // nothing. The room list showed 0 locally while the server kept the old
  // receipt: the badge came back on the next message, and never cleared on the
  // other device.
  useEffect(() => {
    if (!isActive) return
    const markRead = () => {
      if (document.visibilityState !== 'visible') return
      const room = client.getRoom(roomId)
      // Skip local echoes: a receipt needs a server event id.
      const last = room?.getLiveTimeline().getEvents().findLast((e) => e.getId()?.startsWith('$'))
      if (!last || room?.hasUserReadEvent(userId, last.getId()!)) return
      client.sendReadReceipt(last).catch(() => {})
    }
    markRead()
    document.addEventListener('visibilitychange', markRead)
    return () => document.removeEventListener('visibilitychange', markRead)
  }, [isActive, roomId, userId, client])

  // Last resort for the model tag. In an encrypted room, history is often
  // decrypted during sync before this component mounts, so the Decrypted
  // listener never fires for it and the open-time scan sees only ciphertext.
  // Deriving from the rendered list re-runs on every update, so it does not
  // depend on catching any particular event at the right moment.
  const scannedModel = useMemo(() => {
    const room = client.getRoom(roomId)
    if (!room) return null
    const events = room.getLiveTimeline().getEvents()
    for (let i = events.length - 1; i >= 0; i--) {
      const ev = events[i]
      if (ev.getSender() === userId) continue
      const tagged = ev.getContent()?.['com.construct.model']
      if (typeof tagged === 'string' && tagged) return tagged
    }
    return null
  }, [messages, roomId, userId])

  const shownModel = currentModel ?? scannedModel
  // A plan quota only means something in a room that spends it. A freshly
  // spawned agent room has no tagged reply yet, but the bot wrote its model
  // into the topic ("<branch> · <model>"), so that stands in until one lands.
  const topicModel = !shownModel && isAgentRoom(client, roomId)
    ? roomTopic.split(' · ').pop()?.trim() || null
    : null
  const usageModel = shownModel ?? topicModel
  const isClaudeRoom = !!usageModel && /claude|opus|sonnet|haiku|fable/i.test(usageModel)
  const isCodexRoom = !!usageModel && /gpt|codex/i.test(usageModel)
  const planUsage = usePlanUsage(isClaudeRoom ? client : null)
  const codexUsage = useCodexUsage(isCodexRoom ? client : null)

  useEffect(() => {
    if (scannedModel) setRoomModel(roomId, scannedModel)
  }, [scannedModel, roomId])

  // Resolve mxc image URLs to authenticated blob URLs. Kept out of
  // `messages` so resolution doesn't mutate the message array and
  // re-trigger this effect in a feedback loop.
  const [imageUrls, setImageUrls] = useState<Record<string, string>>({})
  const [toolDialog, setToolDialog] = useState<{ lines: ReturnType<typeof parseToolProgressMessage> } | null>(null)
  const [lightbox, setLightbox] = useState<{ url: string; alt: string } | null>(null)
  const [approvalDialog, setApprovalDialog] = useState<ConstructApproval | null>(null)
  const [expandedToolLine, setExpandedToolLine] = useState<string | null>(null)
  const resolvedImagesRef = useRef<Set<string>>(new Set())
  useEffect(() => {
    if (!lightbox) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setLightbox(null) }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [lightbox])
  useEffect(() => {
    const toResolve: { eventId: string; mxc: string; encrypted?: EncryptedMedia }[] = []
    for (const m of [...messages, ...pinnedDisplay]) {
      const mxc = m.imageMxc ?? m.fileMxc
      if (mxc && !m.imageUrl && !resolvedImagesRef.current.has(m.eventId)) {
        resolvedImagesRef.current.add(m.eventId)
        toResolve.push({
          eventId: m.eventId,
          mxc,
          encrypted: m.mediaFile ? { file: m.mediaFile, mimetype: m.fileMime } : undefined,
        })
      }
    }
    if (toResolve.length === 0) return
    // No cancellation: these ids are already marked resolved, so a result
    // dropped here is never fetched again. A photo the user sends is followed
    // within seconds by the bot's reply, which re-runs this effect while the
    // full-size download is still in flight — dropping it left the photo blank.
    // Merging by eventId is idempotent, so a late result is always safe to keep.
    Promise.all(toResolve.map(async ({ eventId, mxc, encrypted }) => {
      const url = await resolveMediaUrl(client, mxc, undefined, undefined, undefined, encrypted)
      return { eventId, url }
    })).then(results => {
      setImageUrls(prev => {
        const next = { ...prev }
        let changed = false
        for (const r of results) {
          if (r.url && !next[r.eventId]) { next[r.eventId] = r.url; changed = true }
        }
        return changed ? next : prev
      })
    })
  }, [messages, pinnedDisplay, client])


  // Keep scroll-down button in sync after renders (not just on scroll events)
  useEffect(() => {
    const container = messagesRef.current
    if (!container) return
    const isNearBottom = container.scrollHeight - container.scrollTop - container.clientHeight < 150
    setShowScrollDown(!isNearBottom)
  }, [visibleMessages, renderStart])


  // Scroll policy: stay pinned to bottom unless the user scrolls away.
  //   - stickToBottomRef starts true and is toggled by handleScroll.
  //   - Use 'instant' scroll for sticky-to-bottom updates. A 'smooth'
  //     scroll during the async decryption/scrollback cascade races
  //     with its own scroll events (which would briefly show us as
  //     "not near bottom" mid-animation), and with further content
  //     being appended after the animation target was already locked.
  //   - Suppress stickToBottom changes while a programmatic scroll is
  //     in flight so the scroll handler doesn't see the intermediate
  //     position and flip the flag to false.
  const isFirstLoad = useRef(true)
  const stickToBottomRef = useRef(true)
  const lastTailEventIdRef = useRef<string | undefined>(undefined)
  const programmaticScrollUntilRef = useRef(0)
  const wasActiveRef = useRef(false)
  const loadingMoreRef = useRef(false)
  // The rows you are reading, while scrolled up. Anything that changes above
  // them (older messages, an image finishing its load) is scrolled away before
  // it paints, so they stay put.
  const keptRowsRef = useRef<KeptRow[]>([])
  // A finger on the list, and when it last moved: see untilStill.
  const touchingRef = useRef(false)
  const lastScrollAtRef = useRef(0)
  // MSG_CAP dropped messages the client still has; scrolling up brings them back.
  const trimmedRef = useRef(false)
  // The last fetch of older messages failed: wait for a scroll to try again.
  const loadFailedRef = useRef(false)
  // Last scrollTop seen while the room was visible. A display:none list can
  // report (or clamp to) 0, so read the position from here when it is shown again.
  const lastScrollTopRef = useRef(0)
  // Where you left this room on a previous mount (see loadScrollAnchor), still
  // to be put back. Cleared once applied, or once you scroll by hand: from then
  // on where you are wins. While it is set, nothing overwrites the saved copy,
  // so a cold open that lands at the end first doesn't erase it.
  const pendingAnchorRef = useRef<ScrollAnchor | null>(null)
  const restorePagesRef = useRef(0)
  // Where you are, as an anchor (see readScrollAnchor); null at the end.
  const currentAnchorRef = useRef<ScrollAnchor | null>(null)
  // An anchor just put back, kept in place while content above it settles
  // (images loading, messages decrypting, history paging in) until you scroll.
  const heldAnchorRef = useRef<ScrollAnchor | null>(null)
  const saveAnchorTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  // Until then, your own new message doesn't pull the list to the end. Set by
  // quick-command sends; see sendMessage.
  const quietSendUntilRef = useRef(0)

  // Content that grows without a new message — the run's live step appearing
  // under its tool history, an image finishing its load — would otherwise
  // slide the end of the chat under the composer. Follow it if you were there.
  useLayoutEffect(() => {
    const inner = messagesRef.current?.firstElementChild
    if (!inner) return
    const observer = new ResizeObserver(() => {
      const list = messagesRef.current
      if (!list || list.offsetHeight === 0) return
      if (stickToBottomRef.current) scrollToEnd(list)
      // Images above a just-restored spot finish loading and push it down;
      // hold it in place until you scroll.
      else if (heldAnchorRef.current) {
        programmaticScrollUntilRef.current = performance.now() + 100
        applyScrollAnchor(list, heldAnchorRef.current)
        keptRowsRef.current = readKeptRows(list)
      } else if (!stickToBottomRef.current) {
        keepRowsInPlace(list, keptRowsRef.current)
        keptRowsRef.current = readKeptRows(list)
      }
    })
    observer.observe(inner)
    return () => observer.disconnect()
  }, [])

  // When this room is shown again, its ChatView was only hidden (display)
  // but kept state. If you had scrolled up into the history, put you back
  // where you were. If you were at the end, reset to the tail and pin to
  // bottom, so whatever arrived while you were away is on screen.
  useLayoutEffect(() => {
    /* eslint-disable react-hooks/immutability, react-hooks/set-state-in-effect -- must sync refs + renderStart before the visible-messages useLayoutEffect in the same commit */
    if (!isActive) {
      wasActiveRef.current = false
      return
    }
    const justBecameActive = !wasActiveRef.current
    wasActiveRef.current = true
    if (!justBecameActive) return
    // First activation mounts pinned, so this only fires on a return visit.
    // Back to the row you were on, not the raw scrollTop: while the room was
    // hidden, old messages can drop off the top (MSG_CAP) and rows can change
    // height, which moved a pixel position somewhere else.
    if (!stickToBottomRef.current || currentAnchorRef.current) {
      stickToBottomRef.current = false
      const container = messagesRef.current
      if (container) {
        programmaticScrollUntilRef.current = performance.now() + 200
        const anchor = currentAnchorRef.current
        if (anchor && applyScrollAnchor(container, anchor)) heldAnchorRef.current = anchor
        else container.scrollTop = lastScrollTopRef.current
        keptRowsRef.current = readKeptRows(container)
      }
      setShowScrollDown(true)
      return
    }
    const n = messages.length
    stickToBottomRef.current = true
    isFirstLoad.current = true
    setShowScrollDown(false)
    lastTailEventIdRef.current = undefined
    if (n > RENDER_LIMIT) {
      const newStart = Math.max(0, n - RENDER_LIMIT)
      setRenderStart(newStart)
      const visibleIds = new Set(messages.slice(newStart).map(m => m.eventId))
      resolvedImagesRef.current = new Set([...resolvedImagesRef.current].filter(id => visibleIds.has(id)))
      setImageUrls(prev => {
        const next: Record<string, string> = {}
        for (const id of visibleIds) if (prev[id]) next[id] = prev[id]
        return next
      })
    } else {
      setRenderStart(0)
    }
    programmaticScrollUntilRef.current = performance.now() + 200
    /* eslint-enable react-hooks/immutability, react-hooks/set-state-in-effect */
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        // A cold open may have restored where you left off in the meantime.
        if (stickToBottomRef.current) scrollToEnd(messagesRef.current)
      })
    })
  }, [isActive, messages.length])

  // useLayoutEffect so we set scrollTop before the browser paints the new
  // content. Otherwise there's a one-frame flash where the new messages
  // render at the top of the scroll container before being scrolled down.
  useLayoutEffect(() => {
    if (visibleMessages.length === 0) return

    // Back to where you left this room last time, once its row has rendered.
    const saved = pendingAnchorRef.current
    const list = messagesRef.current
    if (saved && list && list.clientHeight > 0 && applyScrollAnchor(list, saved)) {
      pendingAnchorRef.current = null
      heldAnchorRef.current = saved
      currentAnchorRef.current = saved
      keptRowsRef.current = readKeptRows(list)
      loadingMoreRef.current = false
      stickToBottomRef.current = false
      isFirstLoad.current = false
      lastTailEventIdRef.current = visibleMessages[visibleMessages.length - 1].eventId
      lastScrollTopRef.current = list.scrollTop
      programmaticScrollUntilRef.current = performance.now() + 200
      setShowScrollDown(true)
      return
    }

    // Scrolled up: whatever was added above, you stay on the rows you were
    // reading. Before paint, so there is no jump to see.
    if (!stickToBottomRef.current && list && list.clientHeight > 0) {
      keepRowsInPlace(list, keptRowsRef.current)
      keptRowsRef.current = readKeptRows(list)
    }

    const tail = visibleMessages[visibleMessages.length - 1]
    const tailChanged = tail.eventId !== lastTailEventIdRef.current
    lastTailEventIdRef.current = tail.eventId
    const ownSend = tailChanged && tail.isOwnMessage && performance.now() >= quietSendUntilRef.current
    const shouldScroll = stickToBottomRef.current || ownSend
    if (!shouldScroll) return
    const behavior: ScrollBehavior = (!isFirstLoad.current && tailChanged && tail.isOwnMessage) ? 'smooth' : 'instant'
    isFirstLoad.current = false
    heldAnchorRef.current = null
    programmaticScrollUntilRef.current = performance.now() + (behavior === 'smooth' ? 500 : 100)
    scrollToEnd(messagesRef.current, behavior)
  }, [visibleMessages])

  // Scroll to bottom when own message is sent
  const scrollToBottom = useCallback(() => {
    stickToBottomRef.current = true
    heldAnchorRef.current = null
    scrollToEnd(messagesRef.current)
  }, [])

  useEffect(() => {
    const list = messagesRef.current
    if (!list) return
    const onTouch = (e: TouchEvent) => { touchingRef.current = e.touches.length > 0 }
    const events = ['touchstart', 'touchend', 'touchcancel'] as const
    for (const name of events) list.addEventListener(name, onTouch, { passive: true })
    return () => { for (const name of events) list.removeEventListener(name, onTouch) }
  }, [])

  // iOS runs a flick on its own thread: moving the list under it shows the
  // wrong place for a frame. So rows are added above only once it is still.
  const untilStill = useCallback(async () => {
    if (navigator.maxTouchPoints === 0) return
    const isMoving = () => touchingRef.current || performance.now() - lastScrollAtRef.current < GLIDE_OVER_MS
    while (isMoving()) await new Promise((resolve) => setTimeout(resolve, 40))
  }, [])

  // Load older messages
  const loadMore = useCallback(async (fill = false) => {
    if (loadingMoreRef.current) return
    const room = client.getRoom(roomId)
    if (!room) return

    // User is scrolling up — unpin from bottom so the messages.length effect
    // doesn't advance renderStart to the tail after new messages are loaded.
    // A fill (see below) isn't the user moving, so it leaves the pin alone.
    if (!fill) {
      stickToBottomRef.current = false
      programmaticScrollUntilRef.current = 0
    }

    // Put what the client's timeline has in front of what is shown. Messages
    // already on screen keep their identity, so only the new rows render.
    const addOlder = () => {
      const events = room.getLiveTimeline().getEvents()
      const all = eventsToMessages(events, userId, room)
      const indexById = new Map(all.map((m, i) => [m.eventId, i]))
      // An edit shown on its own folds into its target once that has loaded.
      const foldedEdits = new Set(events
        .filter((e) => e.getRelation()?.rel_type === 'm.replace' && !indexById.has(e.getId() ?? ''))
        .map((e) => e.getId()))
      setMessages((prev) => {
        const shown = prev.filter((m) => !foldedEdits.has(m.eventId))
        const at = shown.findIndex((m) => indexById.has(m.eventId))
        if (at < 0) return all
        const shownIds = new Set(shown.map((m) => m.eventId))
        const older = all.slice(0, indexById.get(shown[at].eventId)).filter((m) => !shownIds.has(m.eventId))
        if (older.length === 0 && shown.length === prev.length) return prev
        return [...shown.slice(0, at), ...older, ...shown.slice(at)]
      })
    }

    // Messages this device already has come first; the server is for the rest.
    if (renderStart > 0 || trimmedRef.current) {
      loadingMoreRef.current = true
      await untilStill()
      loadingMoreRef.current = false
      if (renderStart > 0) {
        setRenderStart((start) => Math.max(0, start - RENDER_LIMIT))
      } else {
        trimmedRef.current = false
        addOlder()
      }
      return
    }
    if (!hasMore) return

    setLoadingMore(true)
    loadingMoreRef.current = true
    try {
      const result = await scrollbackWithRetry(client, room, PAGE_SIZE)
      loadFailedRef.current = false
      await untilStill()
      addOlder()
      if (result.oldState.paginationToken === null) {
        setHasMore(false)
      }
    } catch {
      // Not the end of history, just a failed fetch: leave hasMore set so the
      // next scroll up tries again.
      loadFailedRef.current = true
    } finally {
      loadingMoreRef.current = false
      setLoadingMore(false)
    }
  }, [client, roomId, userId, renderStart, hasMore, untilStill])

  // Scrollback is driven by scroll events, and a list too short to scroll never
  // fires one. Agent rooms get there easily: a whole tool run folds into one
  // chip, so a page of events can draw a few rows and leave the screen empty
  // above them with no way to pull the history in. Keep fetching until the
  // list overflows or the history runs out. Pages of hidden events (a stretch
  // of usage state, say) are walked past, but only so many in a row, so a room
  // of nothing else can't loop.
  // The same goes for the screens kept ready above you: a page that folds into
  // a chip or two doesn't reach them, so the next one follows without waiting
  // for another scroll.
  const fillRowsRef = useRef(-1)
  const emptyFillsRef = useRef(0)
  useEffect(() => {
    if (!isActive || initializing || loadingMore) return
    if (!hasMore && renderStart === 0 && !trimmedRef.current) return
    const container = messagesRef.current
    if (!container || container.clientHeight === 0) return
    const overflows = container.scrollHeight > container.clientHeight + 80
    // At the end, messages trimmed a moment ago stay trimmed until you scroll up.
    const trimmedAtEnd = trimmedRef.current && stickToBottomRef.current
    if (overflows && (loadFailedRef.current || trimmedAtEnd)) return
    if (overflows && container.scrollTop > container.clientHeight * SCREENS_LOADED_ABOVE) {
      fillRowsRef.current = -1
      emptyFillsRef.current = 0
      return
    }
    if (fillRowsRef.current === visibleMessages.length) {
      if (emptyFillsRef.current >= MAX_EMPTY_FILLS) return
      emptyFillsRef.current++
    } else {
      emptyFillsRef.current = 0
    }
    fillRowsRef.current = visibleMessages.length
    void loadMore(true)
  }, [isActive, initializing, loadingMore, hasMore, renderStart, visibleMessages, loadMore])

  // The saved spot can be older than what the cache holds after a reload: page
  // back for it, but only so far. Past that, give up and stay at the end.
  useEffect(() => {
    const saved = pendingAnchorRef.current
    if (!saved || !isActive || initializing || loadingMore) return
    if (messages.some((m) => m.eventId === saved.eventId)) return
    if (!hasMore || restorePagesRef.current >= MAX_RESTORE_PAGES) {
      pendingAnchorRef.current = null
      return
    }
    restorePagesRef.current++
    void loadMore(true)
  }, [isActive, initializing, loadingMore, hasMore, messages, loadMore])
  useEffect(() => () => clearTimeout(saveAnchorTimerRef.current), [])

  // Slide render window up when user scrolls to top of rendered slice
  // How far a code block is scrolled sideways is state the DOM does not keep
  // for us. Any render that replaces a message's markup — a streamed edit, an
  // image URL resolving, the render window sliding — builds a fresh <pre>,
  // and a fresh <pre> starts back at the left. Remember the offset per block
  // and put it back whenever the timeline's DOM changes underneath it.
  useEffect(() => {
    const container = messagesRef.current
    if (!container) return

    // Identify a block by the message it belongs to rather than by element
    // identity, which is exactly what gets thrown away on a re-render.
    const keyFor = (pre: Element): string | null => {
      const message = pre.closest('[data-event-id]')
      const eventId = message instanceof HTMLElement ? message.dataset.eventId : undefined
      if (!eventId) return null
      const index = Array.prototype.indexOf.call(message!.querySelectorAll('pre'), pre)
      return index < 0 ? null : `${eventId}:${index}`
    }

    // 'scroll' does not bubble, so catch the blocks' own events on the way down.
    const onScroll = (e: Event) => {
      const pre = e.target
      if (!(pre instanceof HTMLElement) || pre.tagName !== 'PRE') return
      const key = keyFor(pre)
      if (key) codeScrollRef.current.set(key, pre.scrollLeft)
    }
    container.addEventListener('scroll', onScroll, true)

    let queued = 0
    const restore = () => {
      queued = 0
      for (const pre of container.querySelectorAll('pre')) {
        const key = keyFor(pre)
        const want = key ? codeScrollRef.current.get(key) : undefined
        // Only ever push a block back out from the left edge. Restoring in any
        // other direction would fight a user who scrolled back to the start.
        if (want && pre.scrollLeft === 0) pre.scrollLeft = want
      }
    }
    const observer = new MutationObserver(() => {
      if (queued) return
      queued = requestAnimationFrame(restore)
    })
    observer.observe(container, { childList: true, subtree: true })

    return () => {
      container.removeEventListener('scroll', onScroll, true)
      observer.disconnect()
      if (queued) cancelAnimationFrame(queued)
    }
  }, [])

  function handleScroll(e: React.UIEvent<HTMLDivElement>) {
    // React listens for 'scroll' at the root, so this also fires for nested
    // scrollers — e.g. dragging a code block sideways. Those ticks would
    // re-render the whole timeline (and, near the top, kick off scrollback),
    // which rebuilds the <pre> and throws away its horizontal position.
    if (e.target !== e.currentTarget) return
    const el = e.currentTarget
    // A hidden room measures 0 and reads as "at the bottom"; letting that
    // through would re-pin it and lose its place for when it is shown again.
    if (el.clientHeight === 0) return
    // An image can finish loading in the same frame as a scroll. Settle that
    // before reading the new position, or the jump becomes the place to keep.
    if (!stickToBottomRef.current) keepRowsInPlace(el, keptRowsRef.current)
    const movedUp = el.scrollTop < lastScrollTopRef.current
    lastScrollTopRef.current = el.scrollTop
    lastScrollAtRef.current = performance.now()
    // A held scrollbar thumb outranks this: autoscrolling the timeline here
    // would rebuild the <pre> and kill the drag. See scrollbarDragRef.
    if (scrollbarDragRef.current) return
    const scrollTop = el.scrollTop
    const fromEnd = el.scrollHeight - scrollTop - el.clientHeight
    // At the end and further from it without having moved up: images grew the
    // chat. That isn't you leaving, and the ResizeObserver catches up.
    const grewAtEnd = stickToBottomRef.current && !movedUp
    const isNearBottom = fromEnd < 150 || grewAtEnd
    // Ignore scroll events fired by our own programmatic scrollIntoView
    // so we don't see the mid-animation position as "user scrolled up".
    const byHand = performance.now() >= programmaticScrollUntilRef.current
    if (byHand) {
      stickToBottomRef.current = isNearBottom
      pendingAnchorRef.current = null
      heldAnchorRef.current = null
    } else if (isNearBottom) {
      stickToBottomRef.current = true
    }
    // Remember the spot for the next mount (a reload, or after this room has
    // dropped out of the few kept mounted). Read on every scroll, so switching
    // rooms straight after scrolling keeps the latest spot; only the storage
    // write is debounced.
    if (!pendingAnchorRef.current) {
      // Tighter than the 150px that keeps you following new messages: a
      // spot just above the end is still a spot, not "the end".
      const atEnd = fromEnd < AT_END_PX || grewAtEnd
      const anchor = atEnd ? null : readScrollAnchor(el)
      currentAnchorRef.current = anchor
      keptRowsRef.current = readKeptRows(el, anchor)
      clearTimeout(saveAnchorTimerRef.current)
      saveAnchorTimerRef.current = setTimeout(() => saveScrollAnchor(roomId, anchor), 150)
    }
    setShowScrollDown(!isNearBottom)
    if (!isNearBottom && scrollTop < el.clientHeight * SCREENS_LOADED_ABOVE) {
      void loadMore(!byHand)
    }
  }

  // Autocomplete
  useEffect(() => {
    const all = [...pills, ...(config?.suggestions ?? [])]
    const update = () => {
      const input = draft.get()
      let next: string[] = []
      if (input.trim().length >= 2 && all.length) {
        const q = fold(input)
        next = all.filter((s) => fold(s).includes(q)).slice(0, 5)
      }
      // Same list → same array, so a keystroke that changes nothing renders nothing.
      setSuggestions((prev) => (prev.length === next.length && prev.every((s, i) => s === next[i]) ? prev : next))
    }
    update()
    return draft.subscribe(update)
  }, [draft, pills, config])

  const onAutoSend = useCallback((text: string) => {
    void autoSendToMessage.current?.(text)
  }, [])

  const onDictationText = useCallback((full: string) => {
    setInput(full)
  }, [setInput])

  const {
    dictating,
    userSpeaking,
    start: startDictation,
    stop: stopDictation,
    error: dictationError,
    clearError: clearDictationError,
    supported: dictationSupported,
  } = useSpeechDictation(onDictationText, { onAutoSend })
  const showDictation = useMemo(() => isMobileSafari() || Capacitor.isNativePlatform(), [])

  useEffect(() => {
    stopDictation()
  }, [roomId, stopDictation])

  // ?camera=1 — open camera/file picker after navigation
  useEffect(() => {
    if (!isFocused) return
    const camera = searchParams.get('camera')
    if (!camera) return
    setSearchParams((prev) => { const next = new URLSearchParams(prev); next.delete('camera'); return next }, { replace: true })
    setCameraPrompt(true)
  }, [isFocused, roomId, searchParams])

  // ?event=$id — a message picked in the ⌘K palette: scroll to it and flash it
  // once it has rendered. Messages arrive in stages on a cold open, so this
  // keeps looking for a few seconds. The first look waits out the open's own
  // scroll-to-bottom, which would undo ours.
  const eventParam = isFocused ? searchParams.get('event') : null
  useEffect(() => {
    if (!eventParam) return
    // A message you asked for outranks where you left off.
    pendingAnchorRef.current = null
    let tries = 0
    const timer = setInterval(() => {
      const row = messagesRef.current?.querySelector<HTMLElement>(`[data-event-id="${window.CSS.escape(eventParam)}"]`)
      if (!row && ++tries < 16) return
      clearInterval(timer)
      setSearchParams((prev) => { const next = new URLSearchParams(prev); next.delete('event'); return next }, { replace: true })
      if (!row) { showToast('Not in the loaded part of the chat'); return }
      row.scrollIntoView({ block: 'center' })
      row.classList.remove('message--found')
      void row.offsetWidth
      row.classList.add('message--found')
    }, 250)
    return () => clearInterval(timer)
  }, [eventParam, setSearchParams, showToast])

  // ?listen=true (or 1) — start dictation after navigation; strip the param (active room only)
  useEffect(() => {
    if (!isFocused) return
    const listen = searchParams.get('listen')
    if (!listen) return
    if (sending) return
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev)
        next.delete('listen')
        return next
      },
      { replace: true },
    )
    if (!dictationSupported) return
    setTimeout(() => {
      startDictation(draft.get(), dictationAutoSend ? { autoSend: true } : undefined)
    }, 300)
  }, [
    isFocused,
    roomId,
    searchParams,
    sending,
    dictationSupported,
    startDictation,
    dictationAutoSend,
    draft,
    setSearchParams,
  ])

  // ?voice=<ts> — construct://voice from the Action Button landed here: open
  // voice mode without a tap. Making the AudioContext outside a gesture is
  // only safe because the app's WebView allows it (Capacitor clears
  // mediaTypesRequiringUserActionForPlayback); where a browser refuses, the
  // session says so instead of listening to silence. The mic is already
  // running natively by now — useVoiceSession collects what it heard, so the
  // words spoken during the launch are not lost.
  useEffect(() => {
    if (!isFocused) return
    if (!searchParams.get('voice')) return
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev)
        next.delete('voice')
        return next
      },
      { replace: true },
    )
    stopDictation()
    // Deferred like the dictation effect above, and for the same reason: the
    // AudioContext and the socket should not open inside the render that
    // mounted the room. No words are lost waiting a beat — the native
    // pre-roll is still holding everything the mic heard.
    setTimeout(() => setVoiceCtx((ctx) => ctx ?? createVoiceAudioContext()), 0)
  }, [isFocused, searchParams, setSearchParams, stopDictation])

  // follow: false is for the quick-command pills, which you tap from wherever
  // you are reading. The sent message lands at the end without taking you there.
  // extra: more keys for the event, e.g. which form this message answers.
  // reply: the message this answers; resolves true once sent.
  const sendMessage = useCallback(async (
    text: string,
    { follow = true, extra, reply }: { follow?: boolean, extra?: Record<string, unknown>, reply?: Message } = {},
  ): Promise<boolean> => {
    if (!text.trim() || sending) return false
    hapticSend()
    // Keep the keyboard up only if the composer was already focused (i.e. the
    // user was typing and hit Enter/Send). Tapping a pill on a blurred input
    // should send silently without popping the keyboard.
    const keepFocus = document.activeElement === textareaRef.current
    stopDictation()
    // Only wipe the composer when what's being sent IS the composer's content.
    // Quick-action pills send their own text and must leave a half-typed
    // message alone.
    const clearedComposer = (textareaRef.current?.value ?? '') === text
    if (clearedComposer) {
      clearComposerForSend()
      setSuggestions([])
    }
    setSending(true)
    // The local echo and then the server's copy each become a new own-message
    // tail; the window has to outlast both.
    if (follow) requestAnimationFrame(scrollToBottom)
    else quietSendUntilRef.current = performance.now() + 10_000
    try {
      await client.sendMessage(roomId, {
        msgtype: 'm.text',
        // A reply quotes the whole message in body as well as naming it in the
        // relation: Hermes reads what you replied to from that quote alone.
        body: reply ? replyFallbackBody(reply.sender, reply.body, text) : text,
        ...(reply ? { 'm.relates_to': { 'm.in_reply_to': { event_id: reply.eventId } } } : {}),
        'com.construct.capabilities': ['actionable'],
        'com.construct.client': 'construct-web',
        'com.construct.version': __CONSTRUCT_VERSION__,
        ...extra,
      } as any)
      if (clearedComposer) draft.settle()
      return true
    } catch (err: any) {
      if (clearedComposer) setInput(text) // restore input so message isn't lost
      setSendError(sendErrorMessage(err, 'Failed to send'))
      setTimeout(() => setSendError(''), 4000)
      return false
    } finally {
      setSending(false)
      if (keepFocus) textareaRef.current?.focus()
    }
  }, [client, roomId, sending, scrollToBottom, stopDictation, setInput, clearComposerForSend, draft])

  // A form's Submit: an ordinary message the agent reads as your answer, tagged
  // so the form can show what you picked and stop taking answers.
  const submitForm = useCallback((eventId: string, form: ConstructForm, picked: string[]) => {
    void sendMessage(formAnswerBody(form, picked), {
      follow: false,
      extra: { [FORM_RESPONSE_KEY]: { event_id: eventId, picked } },
    })
  }, [sendMessage])

  // Each answered form's picks, by the form's event id. Joined into one string
  // so the row gets a primitive prop (labels never hold a newline).
  const formAnswers = useMemo(() => {
    const out: Record<string, string> = {}
    for (const m of messages) if (m.formResponse) out[m.formResponse.eventId] = m.formResponse.picked.join('\n')
    return out
  }, [messages])

  const sendReaction = useCallback(async (eventId: string, emoji: string) => {
    try {
      await client.sendEvent(roomId, 'm.reaction' as any, {
        'm.relates_to': { rel_type: 'm.annotation', event_id: eventId, key: emoji },
      })
    } catch {
      // ignore — reaction is best-effort
    }
  }, [client, roomId])

  const attachFile = useCallback((file: File) => {
    setPending((prev) => {
      if (prev?.previewUrl) URL.revokeObjectURL(prev.previewUrl)
      return {
        file,
        previewUrl: file.type.startsWith('image/') ? URL.createObjectURL(file) : undefined,
      }
    })
    textareaRef.current?.focus()
  }, [])

  const clearPending = useCallback(() => {
    setPending((prev) => {
      if (prev?.previewUrl) URL.revokeObjectURL(prev.previewUrl)
      return null
    })
  }, [])

  // An attachment belongs to the room it was picked in.
  useEffect(() => clearPending, [roomId, clearPending])

  // One event for file and text: Matrix puts the caption in body and the
  // original name in filename, which is also how the bot tells them apart.
  const sendFile = useCallback(async (file: File, caption: string, previewUrl?: string, reply?: Message): Promise<boolean> => {
    if (sending) return false
    hapticSend()
    stopDictation()
    const text = caption.trim()
    setPending(null)
    clearComposerForSend()
    setSuggestions([])
    setSending(true)
    requestAnimationFrame(scrollToBottom)
    try {
      // In an encrypted room the event is megolm-encrypted, but the upload
      // isn't: it has to be encrypted here, or the homeserver keeps the file in
      // the clear. The ciphertext goes up nameless and typeless, since both
      // would be readable server-side; the real ones travel in the event.
      const encrypt = await roomIsEncrypted(client, roomId)
      let media: { url: string } | { file: EncryptedFile }
      if (encrypt) {
        const sealed = await encryptAttachment(await file.arrayBuffer())
        const upload = await client.uploadContent(new Blob([sealed.data]), {
          type: 'application/octet-stream',
          includeFilename: false,
        })
        media = { file: { ...sealed.file, url: upload.content_uri } }
      } else {
        const upload = await client.uploadContent(file, { name: file.name, type: file.type })
        media = { url: upload.content_uri }
      }
      const isImage = file.type.startsWith('image/')
      const msgContent: Record<string, unknown> = {
        msgtype: isImage ? 'm.image' : 'm.file',
        body: text || file.name,
        ...(text ? { filename: file.name } : {}),
        ...media,
        info: { mimetype: file.type, size: file.size },
        // No quote fallback here: body is the caption or the file's name.
        ...(reply ? { 'm.relates_to': { 'm.in_reply_to': { event_id: reply.eventId } } } : {}),
        'com.construct.capabilities': ['actionable'],
        'com.construct.client': 'construct-web',
        'com.construct.version': __CONSTRUCT_VERSION__,
      }
      if (isImage) {
        await new Promise<void>((resolve) => {
          const img = new Image()
          img.onload = () => {
            msgContent.info = { ...msgContent.info as object, w: img.naturalWidth, h: img.naturalHeight }
            resolve()
          }
          img.onerror = () => resolve()
          img.src = previewUrl ?? URL.createObjectURL(file)
        })
      }
      await client.sendMessage(roomId, msgContent as any)
      draft.settle()
      if (previewUrl) URL.revokeObjectURL(previewUrl)
      return true
    } catch (err: any) {
      // Put both back so nothing typed or picked is lost.
      setPending({ file, previewUrl })
      setInput(caption)
      setSendError(sendErrorMessage(err, 'Failed to send file'))
      setTimeout(() => setSendError(''), 4000)
      return false
    } finally {
      setSending(false)
      textareaRef.current?.focus()
    }
  }, [client, roomId, sending, scrollToBottom, stopDictation, setInput, clearComposerForSend, draft])

  // What the location picker's Send does. Anything typed stays in the
  // composer for after, like a photo from the camera prompt.
  const sendLocation = useCallback(async (loc: SharedLocation, kind: 'self' | 'pin') => {
    setLocationPickerRoom(null)
    hapticSend()
    requestAnimationFrame(scrollToBottom)
    try {
      await client.sendMessage(roomId, {
        ...locationContent(loc, kind),
        'com.construct.client': 'construct-web',
        'com.construct.version': __CONSTRUCT_VERSION__,
      } as any)
    } catch (err: any) {
      setSendError(err?.message ?? 'Failed to share location')
      setTimeout(() => setSendError(''), 4000)
    }
  }, [client, roomId, scrollToBottom])

  const pickChoice = useCallback((label: string) => {
    void sendMessage(label, { follow: false })
  }, [sendMessage])

  // With nothing focused to type into, a letter key picks the open list's
  // option outright. In a focused composer a letter is only ever text.
  useEffect(() => {
    // Of two panes, only the focused one: the other's list isn't what you're looking at.
    if (!openChoices || !isFocused) return
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || e.repeat || e.isComposing) return
      const el = document.activeElement
      if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || (el as HTMLElement | null)?.isContentEditable) return
      const i = choiceIndexFromKey(e.key, openChoices.length)
      if (i < 0) return
      e.preventDefault()
      pickChoice(openChoices[i])
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [openChoices, pickChoice, isFocused])

  // What Send, Enter and dictation auto-send do: the composer's text, plus the
  // pending attachment if there is one.
  // A reply in progress goes with it, and is dropped once it has been sent.
  const sendComposer = useCallback((text: string) => {
    const reply = replyMsg ?? undefined
    const sent = pending
      ? sendFile(pending.file, text, pending.previewUrl, reply)
      : sendMessage(text, { reply })
    if (reply) void sent.then((ok) => { if (ok) setReplyDraft((d) => (d?.msg === reply ? null : d)) })
  }, [pending, sendFile, sendMessage, replyMsg])

  const handleDragEnter = useCallback((e: React.DragEvent) => {
    e.preventDefault()
    dragCounterRef.current++
    if (e.dataTransfer.types.includes('Files')) setDragOver(true)
  }, [])

  const handleDragLeave = useCallback((e: React.DragEvent) => {
    e.preventDefault()
    dragCounterRef.current--
    if (dragCounterRef.current === 0) setDragOver(false)
  }, [])

  const handleDragOver = useCallback((e: React.DragEvent) => {
    e.preventDefault()
  }, [])

  const handleDrop = useCallback((e: React.DragEvent) => {
    e.preventDefault()
    dragCounterRef.current = 0
    setDragOver(false)
    const file = e.dataTransfer.files[0]
    if (file) attachFile(file)
  }, [attachFile])

  const handlePaste = useCallback((e: React.ClipboardEvent) => {
    const items = Array.from(e.clipboardData?.items ?? [])
    const fileItem = items.find(it => it.kind === 'file')
    if (!fileItem) return
    const file = fileItem.getAsFile()
    if (!file) return
    e.preventDefault()
    attachFile(file)
  }, [attachFile])

  useLayoutEffect(() => {
    autoSendToMessage.current = sendComposer
  }, [sendComposer])

  function handleKeyDown(e: React.KeyboardEvent) {
    if (e.key === 'Escape' && replyMsg) {
      e.preventDefault()
      clearReply()
      return
    }
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      sendComposer(draft.get())
    }
  }

  const edgeSwipes = useEdgeSwipes({
    onLeftEdge: enableSwipeBack ? showRooms : undefined,
    // No browser owns the right edge the way it owns the left one, beyond
    // Safari's rarely-used "forward", so this one is on in the browser too.
    onRightEdge: () => { if (!showSidebar) toggleSidebar(true) },
  })

  const copyMessage = useCallback((body: string) => {
    void copyTextToClipboard(body).then(() => showToast('Copied'))
  }, [showToast])

  // Long-press → action sheet, touch only. Delegated from the list rather than
  // wired per row, so MessageRow's memoised props stay as they are.
  const longPressRef = useRef<{ timer: ReturnType<typeof setTimeout>; x: number; y: number } | null>(null)
  // Set when a press fired, so the click the lifting finger produces is eaten
  // instead of reaching whatever is under it (a code block copies on tap).
  const longPressFiredRef = useRef(false)
  const cancelLongPress = useCallback(() => {
    if (longPressRef.current) clearTimeout(longPressRef.current.timer)
    longPressRef.current = null
  }, [])
  const handleMessagesPointerDown = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    longPressFiredRef.current = false
    cancelLongPress()
    if (e.pointerType !== 'touch') return
    const target = e.target instanceof Element ? e.target : null
    if (!target?.closest('.message-pin-surface')) return
    // These keep the OS's own long-press: the link / image sheet, and selecting
    // inside a code block. Controls just get tapped.
    if (target.closest('a, img, video, pre, button, input, textarea, .msg-card')) return
    // Adjusting a live selection is not a new press.
    const sel = window.getSelection()
    if (sel && !sel.isCollapsed) return
    const row = target.closest<HTMLElement>('[data-event-id]')
    // A row without the meta bar (decryption failure) has no actions to offer.
    if (!row?.querySelector('.message-meta')) return
    const eventId = row.dataset.eventId
    if (!eventId) return
    longPressRef.current = {
      x: e.clientX,
      y: e.clientY,
      timer: setTimeout(() => {
        longPressRef.current = null
        longPressFiredRef.current = true
        // The sheet itself is unselectable; this drops anything the held
        // press had already started selecting before it opened.
        window.getSelection()?.removeAllRanges()
        hapticPress()
        setActionSheetId(eventId)
      }, 450),
    }
  }, [cancelLongPress])
  const handleMessagesPointerMove = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    const start = longPressRef.current
    if (start && Math.hypot(e.clientX - start.x, e.clientY - start.y) > 10) cancelLongPress()
  }, [cancelLongPress])
  const handleMessagesClickCapture = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
    if (!longPressFiredRef.current) return
    longPressFiredRef.current = false
    e.preventDefault()
    e.stopPropagation()
  }, [])
  // Android turns a long-press into contextmenu; the sheet already answered it.
  const handleMessagesContextMenu = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
    if (longPressFiredRef.current || longPressRef.current) e.preventDefault()
  }, [])
  useEffect(() => cancelLongPress, [cancelLongPress])

  // Message text isn't selectable on touch (that is what frees long-press for
  // the sheet), so "Select text" switches one message back on and selects it
  // all, leaving the native handles to narrow it down. It switches off again
  // once the selection is dismissed.
  const [selectingId, setSelectingId] = useState<string | null>(null)
  const selectMessageText = useCallback((eventId: string) => {
    setSelectingId(eventId)
    // After the class lands — selecting inside user-select:none is a no-op.
    requestAnimationFrame(() => {
      const surface = messagesRef.current?.querySelector(
        `[data-event-id="${window.CSS.escape(eventId)}"] .message-pin-surface`,
      )
      const text = surface?.querySelector('.bubble, .bot-text') ?? surface
      if (text) window.getSelection()?.selectAllChildren(text)
    })
  }, [])
  useEffect(() => {
    if (!selectingId) return
    const onChange = () => {
      const sel = window.getSelection()
      if (!sel || sel.isCollapsed) setSelectingId(null)
    }
    // Registered a frame late so the selection made above isn't judged
    // before it exists.
    const raf = requestAnimationFrame(() => document.addEventListener('selectionchange', onChange))
    return () => {
      cancelAnimationFrame(raf)
      document.removeEventListener('selectionchange', onChange)
    }
  }, [selectingId])

  // MessageRow is memoised, so everything handed to it has to be referentially
  // stable — these wrappers exist so a row never re-renders just because an
  // inline arrow function was recreated.
  const toolGroupsRef = useRef<{ toolGroupId: Record<string, string>; messages: Message[] }>({
    toolGroupId: {},
    messages: [],
  })
  useEffect(() => {
    toolGroupsRef.current = { toolGroupId: toolGroups.toolGroupId, messages: visibleMessages }
  }, [toolGroups, visibleMessages])
  const openToolDialog = useCallback((eventId: string) => {
    const { toolGroupId, messages: msgs } = toolGroupsRef.current
    const groupId = toolGroupId[eventId]
    const lines = msgs
      .filter((m) => toolGroupId[m.eventId] === groupId)
      .flatMap((m) => parseToolProgressMessage(m.body, m))
    setToolDialog({ lines })
  }, [])
  const openLightbox = useCallback((url: string, alt: string) => setLightbox({ url, alt }), [])
  // togglePin is defined further down and changes identity; the ref keeps the
  // callback handed to rows constant.
  const togglePinRef = useRef<(id: string) => Promise<void>>(async () => {})
  const togglePinById = useCallback((eventId: string) => { void togglePinRef.current(eventId) }, [])

  const inspectMessage = useCallback((eventId: string) => {
    const room = client.getRoom(roomId)
    const ev = room?.findEventById(eventId)
    if (!ev) { showToast('Event not found'); return }
    const replacing = (ev as any).replacingEvent?.()
    const payload = {
      eventId: ev.getId(),
      type: ev.getType(),
      sender: ev.getSender(),
      ts: ev.getTs(),
      content: ev.getContent(),
      hasReplacing: !!replacing,
      replacingEventId: replacing?.getId?.(),
      replacingContent: replacing?.getContent?.(),
      replacingNewContent: replacing?.getContent?.()?.['m.new_content'],
    }
    console.log('[inspect event]', payload)
    void copyTextToClipboard(JSON.stringify(payload, null, 2))
      .then(() => showToast('Event JSON copied to clipboard'))
      .catch(() => showToast('Logged to console'))
  }, [client, roomId, showToast])

  const togglePin = useCallback(async (id: string) => {
    setPinInFlight(true)
    setPinError('')
    const isPinned = pinnedIdsRef.current.has(id)
    try {
      if (isPinned) await unpinRoomEvent(roomId, id)
      else await pinRoomEvent(roomId, id)
      refreshPinnedRef.current()
    } catch (err: unknown) {
      const m = err instanceof Error ? err.message : 'Could not update pins'
      setPinError(m)
      setTimeout(() => setPinError(''), 5000)
    } finally {
      setPinInFlight(false)
    }
  }, [roomId, pinnedIdsRef, refreshPinnedRef])
  useEffect(() => {
    togglePinRef.current = togglePin
  }, [togglePin])

  const sheetMsg = actionSheetId ? visibleMessages.find((m) => m.eventId === actionSheetId) : undefined

  const composing = hasText && !addingPill

  // The tool group the run is adding to right now — the one the timeline ends
  // in, when a run is on. Its chip carries the step in flight.
  const tailMessage = visibleMessages[visibleMessages.length - 1]
  const liveToolGroupId = agentRun && tailMessage && isBotToolProgress(tailMessage)
    ? toolGroups.toolGroupId[tailMessage.eventId] ?? null
    : null

  // The card's own full-change dialog when it has one; otherwise the card is
  // already complete in the timeline, so bring it into view.
  const viewApprovalCard = (msg: Message) => {
    if (msg.approval) { setApprovalDialog(msg.approval); return }
    messagesRef.current
      ?.querySelector(`[data-event-id="${window.CSS.escape(msg.eventId)}"]`)
      ?.scrollIntoView({ behavior: 'smooth', block: 'center' })
  }
  // The room's side panel. A column on wide screens, open unless you closed it
  // (remembered across rooms and launches); over the chat on narrower ones,
  // closed each time.
  const panelBeside = useMediaQuery(PANEL_BESIDE_QUERY) && !panelFloats
  const panelOpensItselfRef = useRef(false)
  // Where opening the panel would put the room list away, only you open it.
  const panelTakesTurns = panelOpen !== undefined
  const panelOpensItself = panelBeside && !panelTakesTurns
  useEffect(() => { panelOpensItselfRef.current = panelOpensItself }, [panelOpensItself])
  const [ownSidebar, setOwnSidebar] = useState(() => panelBeside && storedSidebarOpen())
  // Shrinking the window (half an iPad's screen) would leave an open column
  // floating over the chat, so it goes; growing it back brings it back.
  const [wasBeside, setWasBeside] = useState(panelBeside)
  if (wasBeside !== panelBeside) {
    setWasBeside(panelBeside)
    setOwnSidebar(panelBeside && storedSidebarOpen())
  }
  const showSidebar = panelOpen ?? ownSidebar
  const setShowSidebar = panelTakesTurns && onPanelOpen ? onPanelOpen : setOwnSidebar
  // It slides in when opened and out when closed, staying mounted until it is
  // gone ('out'). Not when it was already open on arrival, and not at all with
  // reduced motion. The timer ends it if the animation never runs (a hidden tab).
  const [sidebarMotion, setSidebarMotion] = useState<'in' | 'out' | null>(null)
  const [sidebarWasShown, setSidebarWasShown] = useState(showSidebar)
  if (sidebarWasShown !== showSidebar) {
    setSidebarWasShown(showSidebar)
    setSidebarMotion(window.matchMedia(REDUCED_MOTION).matches ? null : showSidebar ? 'in' : 'out')
  }
  useEffect(() => {
    if (!sidebarMotion) return
    const timer = setTimeout(() => setSidebarMotion(null), 500)
    return () => clearTimeout(timer)
  }, [sidebarMotion])
  const sidebarMounted = showSidebar || sidebarMotion === 'out'
  const [sidebarTab, setSidebarTab] = useState<SidebarTab>('room')
  // A room with a home page (room state) opens on it in the Browser tab.
  const homePage = useRoomHomePage(client, roomId)
  const toggleSidebar = (open: boolean) => {
    // Opening starts on the Room tab, what the agent is doing; or on the
    // Browser tab, in a room with a home page.
    if (open) setSidebarTab(homePage ? 'browser' : 'room')
    setShowSidebar(open)
    if (panelOpensItself) {
      try { localStorage.setItem(SIDEBAR_KEY, open ? '1' : '0') } catch { /* not remembered */ }
    }
  }
  // The model picker lives in the panel, so one asked for from the composer or
  // a pill brings the panel up with it.
  useEffect(() => {
    if (!showModelMenu || !isActive) return
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the menu can be opened by a message arriving
    setSidebarTab('room')
    setShowSidebar(true)
  }, [showModelMenu, isActive, setShowSidebar])
  const loadedMedia = useMemo(() => (sidebarMounted ? collectRoomMedia(messages) : null), [sidebarMounted, messages])
  // Artifacts whose cards are further back than the loaded messages, found
  // through the bot's index in room state; listed after the loaded ones, as
  // they are older.
  const loadedArtifactIds = useMemo(() => loadedMedia?.artifacts.map((a) => a.id) ?? [], [loadedMedia])
  const indexedArtifacts = useArtifactIndex(client, roomId, sidebarMounted, loadedArtifactIds)
  // Linear issues named before the loaded messages, likewise from room state.
  const loadedRefLabels = useMemo(() => loadedMedia?.refs.map((r) => r.label) ?? [], [loadedMedia])
  const indexedIssues = useLinearIndex(client, roomId, sidebarMounted, loadedRefLabels)
  // A dot on the header's button for an artifact published or republished
  // since the panel was last open in this room, on this device. A room seen
  // for the first time starts with everything in it counted as seen.
  const indexedArtifactsAt = useArtifactsUpdatedAt(client, roomId)
  const latestArtifactAt = useMemo(() => {
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i].artifact) return Math.max(indexedArtifactsAt, messages[i].timestamp)
    }
    return indexedArtifactsAt
  }, [messages, indexedArtifactsAt])
  const [artifactsSeenAt, setArtifactsSeenAt] = useState(() => storedSeen(roomId))
  if ((artifactsSeenAt === null || showSidebar) && latestArtifactAt > (artifactsSeenAt ?? -1)) {
    setArtifactsSeenAt(latestArtifactAt)
  }
  useEffect(() => {
    if (artifactsSeenAt !== null) storeSeen(roomId, artifactsSeenAt)
  }, [roomId, artifactsSeenAt])
  const unseenArtifacts = !showSidebar && artifactsSeenAt !== null && latestArtifactAt > artifactsSeenAt
  const roomMedia = useMemo(
    () => (loadedMedia && (indexedArtifacts.length || indexedIssues.length)
      ? { ...loadedMedia, artifacts: [...loadedMedia.artifacts, ...indexedArtifacts], refs: [...loadedMedia.refs, ...indexedIssues] }
      : loadedMedia),
    [loadedMedia, indexedArtifacts, indexedIssues],
  )
  const roomOverview = useMemo<RoomOverview>(() => ({
    approval: pendingApproval
      ? { tool: pendingApproval.card.tool, agent: pendingApproval.card.agent, target: pendingApproval.card.target, eventId: pendingApproval.msg.eventId }
      : null,
    blocked: agentBlocked ? blockedHeadline(agentBlocked.reason) : null,
    plan: roomPlan,
    issues: roomStatus.issues,
    issuesFrom: roomStatus.issuesFrom,
    pinned: pinnedDoc,
  }), [pendingApproval, agentBlocked, roomPlan, roomStatus, pinnedDoc])
  // Artifacts open on their own tab, newest first unless one was picked
  // (undefined: the newest; null: the list).
  const [openArtifact, setOpenArtifact] = useState<string | null | undefined>(undefined)
  const showArtifact = useCallback((url: string) => {
    setSidebarTab('artifacts')
    setOpenArtifact(artifactIdOf(url) ?? undefined)
    setShowSidebar(true)
  }, [setSidebarTab, setOpenArtifact, setShowSidebar])
  // The Browser tab's page: the last one open in this room on this device,
  // else the newest an agent sent in the loaded messages.
  const [browserPage, setBrowserPage] = useState<string | null>(() => storedPage(roomId))
  const latestSentPage = useMemo(() => {
    if (!sidebarMounted) return null
    for (let i = messages.length - 1; i >= 0; i--) if (messages[i].browser) return messages[i].browser!.url
    return null
  }, [sidebarMounted, messages])
  const changeBrowserPage = useCallback((url: string | null) => {
    setBrowserPage(url)
    storePage(roomId, url)
  }, [roomId])
  const showBrowser = useCallback((url: string) => {
    setSidebarTab('browser')
    changeBrowserPage(url)
    setShowSidebar(true)
  }, [setSidebarTab, changeBrowserPage, setShowSidebar])
  // A page published while the room is open comes up beside the chat on a wide
  // screen. Not on the phone, where the panel would cover what's being read,
  // and not for pages already there: only a card (or a republish's edit of
  // one) that arrives now, in this room. Encrypted rooms only show the content
  // once it decrypts, so that event counts too.
  useEffect(() => {
    const handled = new Set<string>()
    const consider = (event: sdk.MatrixEvent) => {
      if (event.getRoomId() !== roomId || Date.now() - event.getTs() > 60_000) return
      const id = event.getId()
      if (!id || handled.has(id)) return
      const c = event.getContent()
      const artifact = parseArtifact(c?.['com.construct.artifact'] ?? c?.['m.new_content']?.['com.construct.artifact'])
      const page = parseBrowserPage(c?.['com.construct.browser'])
      if (!artifact && !page) return
      handled.add(id)
      if (!panelOpensItselfRef.current) return
      if (artifact) showArtifact(artifact.url)
      else if (page) showBrowser(page.url)
    }
    const onTimeline = (event: sdk.MatrixEvent, _room: sdk.Room | undefined, toStart: boolean | undefined) => {
      if (!toStart) consider(event)
    }
    client.on(sdk.RoomEvent.Timeline, onTimeline)
    client.on(sdk.MatrixEventEvent.Decrypted, consider)
    return () => {
      client.off(sdk.RoomEvent.Timeline, onTimeline)
      client.off(sdk.MatrixEventEvent.Decrypted, consider)
    }
  }, [client, roomId, showArtifact, showBrowser])
  // Each room opens on the Room tab, its newest artifact ready behind
  // Artifacts: reset while rendering the new room, not in an effect after it.
  const [artifactRoom, setArtifactRoom] = useState(roomId)
  if (artifactRoom !== roomId) {
    setArtifactRoom(roomId)
    setSidebarTab('room')
    setOpenArtifact(undefined)
    setBrowserPage(storedPage(roomId))
    setArtifactsSeenAt(storedSeen(roomId))
  }
  // Unless it has a home page: then the Browser tab on that page, beside the
  // chat on a wide screen. Once per room visit and home page, so it also comes
  // up when the room's state arrives after the room opened, or changes.
  const homeKey = homePage ? `${roomId}\n${homePage.url}` : null
  const [homeShown, setHomeShown] = useState<string | null>(null)
  if (homeKey !== homeShown && (homeKey || artifactRoom !== roomId)) {
    setHomeShown(homeKey)
    if (homeKey) {
      const entry = roomEntry(homePage, storedPage(roomId), panelOpensItself)
      setSidebarTab(entry.tab)
      setBrowserPage(entry.page)
      if (entry.open !== undefined) setShowSidebar(entry.open)
    }
  }
  const jumpToMessage = (eventId: string) => {
    const row = messagesRef.current?.querySelector(`[data-event-id="${window.CSS.escape(eventId)}"]`)
    if (!row) { showToast('Not in the loaded part of the chat'); return }
    // Over the chat, the panel covers it; get out of the way first.
    if (!panelBeside) setShowSidebar(false)
    row.scrollIntoView({ behavior: 'smooth', block: 'center' })
  }
  const jumpToMessageRef = useRef(jumpToMessage)
  jumpToMessageRef.current = jumpToMessage
  const jumpToQuoted = useCallback((eventId: string) => jumpToMessageRef.current(eventId), [])

  const footerError = sendError || dictationError || pinError
  const dismissFooterError = () => {
    setSendError('')
    setPinError('')
    clearDictationError()
  }

  // Tapping the model in the side panel asks the room's bot for its picker,
  // which drops down from it. Agent rooms answer !model; Hermes rooms use
  // !switch, since v0.21 rewrites !model there into upstream's reaction picker.
  const toggleModelMenu = () => {
    if (showModelMenu) { closeModelMenu(); return }
    const agent = isAgentRoom(client, roomId)
    const listed = agent ? agentRoomModels(client, roomId) : []
    if (listed.length) { setModelMenuOptions(listed.map((id) => `!model ${id}`)); return }
    // No list in state (Hermes, or a room the bot has not backfilled yet):
    // ask the bot for its picker.
    const command = agent ? '!model' : '!switch'
    setModelMenuRequest(command)
    void sendMessage(command, { follow: false })
  }
  const roomDetails = (
    <RoomDetails
      model={shownModel}
      topic={roomTopic}
      onModel={toggleModelMenu}
      menu={showModelMenu && (
        <ModelMenu
          current={shownModel}
          options={modelMenuOptions ?? modelPicker?.options ?? []}
          loading={!modelMenuOptions && modelMenuLoading}
          onPick={(option) => {
            closeModelMenu()
            // The agent bot switches as soon as it reads the command, so the
            // panel need not wait for its confirmation.
            const picked = /^!model\s+(\S+)$/.exec(option)?.[1]
            if (picked && modelMenuOptions) {
              setCurrentModel(picked)
              setRoomModel(roomId, picked)
            }
            void sendMessage(option, { follow: false })
          }}
          onClose={closeModelMenu}
        />
      )}
    />
  )

  // The chat and its side panel share a row, so the chat column narrows
  // rather than being covered. (The chat-view below keeps its old indent.)
  return (
    <ArtifactOpenContext.Provider value={showArtifact}>
    <BrowserOpenContext.Provider value={showBrowser}>
    <div className={`chat-shell${panelFloats ? ' chat-shell--panel-floats' : ''}`}>
    <div
      className={`chat-view${pageShown ? ' chat-view--page' : ''}${pageOwnInput ? ' chat-view--own-input' : ''}`}
      {...edgeSwipes}
      onDragEnter={handleDragEnter}
      onDragLeave={handleDragLeave}
      onDragOver={handleDragOver}
      onDrop={handleDrop}
    >
      {toast && <div className="toast">{toast}</div>}
      {dragOver && (
        <div className="drop-overlay">
          <span className="material-icons drop-overlay-icon">upload_file</span>
          <span>Drop to send</span>
        </div>
      )}
      <div className="chat-header">
        <div className="chat-header-inner">
          <button className="back" onClick={showRooms} aria-label="Rooms" aria-description={needsYouElsewhere && 'Another agent needs you'}>
            ←
            {needsYouElsewhere && <span className={`needs-you-dot needs-you-dot--${needsYouElsewhere}`} aria-hidden />}
          </button>
          {paneIndex !== undefined && (
            <span className="pane-key" title={`${MOD_KEY}${paneIndex + 1} focuses this pane`}>{MOD_KEY === '⌘' ? '⌘' : 'Ctrl '}{paneIndex + 1}</span>
          )}
          {roomAvatarUrl
            ? <img className="chat-avatar" src={roomAvatarUrl} alt="" />
            : <div className="chat-avatar chat-avatar-fallback">{roomName.slice(0, 1).toUpperCase()}</div>}
          <div className="chat-header-info" onClick={() => setShowEditor(true)} style={{ cursor: 'pointer' }}>
            {paneIndex !== undefined ? (
              <span className="chat-title-row">
                <span className={`pane-status-dot pane-status-dot--${paneStatus?.kind ?? 'idle'}`} aria-hidden />
                <span className="chat-title">{roomName}</span>
                {paneStatus && paneStatus.kind !== 'idle' && (
                  <span className={`pane-status pane-status--${paneStatus.kind}`}>{agentStatusLabel(paneStatus)}</span>
                )}
              </span>
            ) : (
              <span className="chat-title">{roomName}</span>
            )}
            {/* The activity row above the composer says this better when it's
                up; don't repeat it in the header. */}
            {typingUsers.length > 0 && !agentActivity && (
              <span className="chat-subtitle chat-subtitle--thinking">
                {`${roomAgents.multi ? typingUsers.join(' & ') : (bot?.name ?? 'Bot')} is thinking…`}
              </span>
            )}
          </div>
          {pinnedEventIds.length > 0 && (
            <button
              type="button"
              className="header-pinned"
              id="pinned-messages-button"
              aria-expanded={pinnedExpanded}
              aria-controls={pinnedExpanded ? 'pinned-messages-content' : undefined}
              aria-label={pinnedExpanded ? 'Hide pinned messages' : 'Show pinned messages'}
              title={pinnedExpanded ? 'Hide pinned' : 'Show pinned'}
              onClick={() => setPinnedExpanded((v) => !v)}
            >
              <span className="material-icons header-pinned-icon" aria-hidden>push_pin</span>
              <span className="material-icons header-pinned-chevron" aria-hidden>
                {pinnedExpanded ? 'expand_less' : 'expand_more'}
              </span>
            </button>
          )}
          <button
            type="button"
            className={`header-sidebar${showSidebar ? ' header-sidebar--open' : ''}${unseenArtifacts ? ' header-sidebar--unseen' : ''}`}
            aria-pressed={showSidebar}
            aria-label={showSidebar ? 'Hide side panel' : unseenArtifacts ? 'Show side panel, new artifacts' : 'Show side panel'}
            title={unseenArtifacts ? 'Side panel · new artifacts' : 'Side panel'}
            onClick={() => toggleSidebar(!showSidebar)}
          >
            <span className="material-symbols-outlined" aria-hidden>side_navigation</span>
          </button>
          {viewKind && <RoomViewToggle showPage={showPage} onChange={setShowPage} />}
          {paneIndex !== undefined && (
            <>
              <button
                type="button"
                className="pane-btn"
                aria-label="Maximize pane"
                title="Maximize (close the other pane)"
                onClick={() => onPaneMaximize?.(roomId)}
              >
                <span className="material-symbols-outlined" aria-hidden>open_in_full</span>
              </button>
              <button
                type="button"
                className="pane-btn"
                aria-label="Close pane"
                title={`Close pane (${MOD_KEY === '⌘' ? '⌘' : 'Ctrl+'}W)`}
                onClick={() => onPaneClose?.(roomId)}
              >
                <span className="material-symbols-outlined" aria-hidden>close</span>
              </button>
            </>
          )}
        </div>
        {isClaudeRoom && planUsage && (
          <HeaderUsageBar window={planUsage.session} fetchedAt={planUsage.fetchedAt} label="Claude session usage" />
        )}
        {isCodexRoom && codexUsage && (
          <HeaderUsageBar window={codexUsage.windows[0]} fetchedAt={codexUsage.fetchedAt} label="Codex usage" />
        )}
      </div>

      {viewKind && showPage && (
        <RoomPage
          kind={viewKind}
          client={client}
          roomId={roomId}
          typing={thinking}
          onTalk={() => { stopDictation(); setVoiceCtx(createVoiceAudioContext()) }}
        />
      )}

      {voiceCtx && (
        <VoiceMode
          client={client}
          roomId={roomId}
          roomName={roomName}
          audioContext={voiceCtx}
          onClose={() => setVoiceCtx(null)}
          endCloses={viewKind === 'jane'}
        />
      )}
      {showEditor &&<RoomEditor roomId={roomId} onClose={() => { setShowEditor(false); loadPills(client, roomId).then(setPills) }} onLeave={() => { setShowEditor(false); onBack() }} />}
      {approvalDialog && (
        <div className="room-editor-overlay" onClick={() => setApprovalDialog(null)}>
          <div className="room-editor" onClick={e => e.stopPropagation()}>
            <div className="room-editor-header">
              <span className="room-editor-title">{approvalDialog.title}</span>
              <button className="room-editor-close" onClick={() => setApprovalDialog(null)}>✕</button>
            </div>
            <div
              className="room-editor-body bot-text bot-text-rich approval-dialog-body"
              dangerouslySetInnerHTML={{ __html: sanitizeHtml(threadMd.parse(approvalDialog.body, { async: false }) as string) }}
            />
          </div>
        </div>
      )}
      {sheetMsg && (
        <MessageActionSheet
          msg={sheetMsg}
          subtitle={`${sheetMsg.isOwnMessage || !sheetMsg.authorName ? '' : `${sheetMsg.authorName} · `}${formatSentAt(sheetMsg.timestamp)}`}
          preview={sheetMsg.isOwnMessage ? sheetMsg.body : parseActions(sheetMsg.body).text}
          userId={userId}
          isPinned={pinnedEventIds.includes(sheetMsg.eventId)}
          pinInFlight={pinInFlight}
          onClose={closeActionSheet}
          onReact={sendReaction}
          onCopy={copyMessage}
          onSelectText={selectMessageText}
          onTogglePin={togglePinById}
          onInspect={inspectMessage}
          onReply={startReply}
        />
      )}

      {locationPickerRoom === roomId && (
        <LocationPicker onClose={() => setLocationPickerRoom(null)} onSend={sendLocation} />
      )}
      {lightbox && (
        <div className="lightbox-overlay" onClick={() => setLightbox(null)}>
          <button className="lightbox-close" aria-label="Close image" onClick={() => setLightbox(null)}>✕</button>
          <img className="lightbox-image" src={lightbox.url} alt={lightbox.alt} onClick={e => e.stopPropagation()} />
        </div>
      )}
      {toolDialog && (
        <div className="room-editor-overlay" onClick={() => { setToolDialog(null); setExpandedToolLine(null) }}>
          <div className="room-editor" onClick={e => e.stopPropagation()}>
            <div className="room-editor-header">
              <span className="room-editor-title">Tool activity</span>
              <button className="room-editor-close" onClick={() => { setToolDialog(null); setExpandedToolLine(null) }}>✕</button>
            </div>
            <div className="room-editor-body" style={{ padding: '12px 16px', display: 'flex', flexDirection: 'column', gap: 4 }}>
              {toolDialog.lines.map((l, idx) => {
                const key = `${idx}-${l.raw ?? l.tool}`
                const isExpanded = expandedToolLine === key
                return (
                  <div
                    key={idx}
                    className={`tool-dialog-line${l.content !== undefined ? ' tool-dialog-line-tappable' : ''}`}
                    onClick={() => l.content !== undefined && setExpandedToolLine(isExpanded ? null : key)}
                  >
                    <div className="tool-progress-line" style={{ fontSize: 13 }}>
                      <span className="tool-progress-emoji">{l.emoji}</span>
                      <span className="tool-progress-tool">{l.tool}</span>
                      {l.content !== undefined && <span className="tool-progress-content">{l.content}</span>}
                      {l.repeat !== undefined && <span className="tool-progress-repeat">×{l.repeat}</span>}
                    </div>
                    {isExpanded && l.raw && (
                      <div className="tool-dialog-raw">{l.raw}</div>
                    )}
                  </div>
                )
              })}
            </div>
          </div>
        </div>
      )}

      {pinnedEventIds.length > 0 && pinnedExpanded && (
        <div className="pinned-strip" role="region" aria-label="Pinned messages">
          <div className="pinned-strip-inner" id="pinned-messages-content" role="group" aria-labelledby="pinned-messages-button">
            {pinnedDisplay.length === 0 && (
              <p className="pinned-placeholder">This pinned message could not be loaded.</p>
            )}
            {pinnedDisplay.map((msg) => {
              const { text: plain } = parseActions(msg.body)
              const cleanHtml = msg.formattedBody
                ? stripActionMarkersInRichHtml(msg.formattedBody).trim()
                : undefined
              const imgUrl = msg.imageMxc ? (msg.imageUrl ?? imageUrls[msg.eventId]) : undefined
              return (
                <div
                  key={msg.eventId}
                  className={`message-pin-surface message-pin-surface--pinned pinned-body${cleanHtml ? ' pinned-body-rich' : ''}`}
                  onClick={cleanHtml ? onBotRichTextClick : undefined}
                  onPointerDown={cleanHtml ? onBotRichTextPointerDown : undefined}
                >
                  {imgUrl ? (
                    <>
                      <img
                        className="pinned-image"
                        src={imgUrl}
                        alt=""
                        onClick={e => { e.stopPropagation(); setLightbox({ url: imgUrl, alt: msg.body || 'image' }) }}
                      />
                      {(plain || msg.body)?.trim() ? (
                        <div className="pinned-caption">{plain || msg.body}</div>
                      ) : null}
                    </>
                  ) : cleanHtml ? (
                    <div className="rich-html" dangerouslySetInnerHTML={{ __html: cleanHtml }} />
                  ) : (
                    (plain || msg.body)
                  )}
                </div>
              )
            })}
          </div>
        </div>
      )}

      {initializing && (
        <div className="messages-init-loading">
          {loadError ? (
            <div className="messages-init-error">
              <p>Couldn't load messages</p>
              <button type="button" onClick={() => retryInitialLoadRef.current()}>Retry</button>
            </div>
          ) : (
            <span className="loading-dots"><span /><span /><span /></span>
          )}
        </div>
      )}
      <div
        className="messages"
        ref={messagesRef}
        onScroll={handleScroll}
        onPointerDown={handleMessagesPointerDown}
        onPointerMove={handleMessagesPointerMove}
        onPointerUp={cancelLongPress}
        onPointerCancel={cancelLongPress}
        onClickCapture={handleMessagesClickCapture}
        onContextMenu={handleMessagesContextMenu}
        style={initializing ? { visibility: 'hidden' } : undefined}
      >
        <div className="messages-inner">
          {loadingMore && (
            <div className="load-more">
              <span className="loading-dots"><span /><span /><span /></span>
            </div>
          )}

          {((() => {
            const { toolGroupId, collapsibleGroups } = toolGroups
            let lastOwnId: string | undefined
            return <>{visibleMessages.map((msg, i) => {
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
            const showDateDivider = i === 0 || !sameDay(visibleMessages[i - 1].timestamp, msg.timestamp)
            const imageUrl = msg.imageUrl ?? (msg.imageMxc ? imageUrls[msg.eventId] : undefined)
            const fileUrl = msg.fileMxc ? imageUrls[msg.eventId] : undefined
            const isTool = isBotToolProgress(msg)
            const prev = i > 0 ? visibleMessages[i - 1] : null
            const next = i + 1 < visibleMessages.length ? visibleMessages[i + 1] : null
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
                  visibleMessages
                    .filter(m => toolGroupId[m.eventId] === groupId)
                    .flatMap(m => parseToolProgressMessage(m.body, m)),
                )
              : ''
            const toolLive = isGroupStart && !collapsibleGroups.has(groupId)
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
                isPinned={pinnedEventIds.includes(msg.eventId)}
                pinInFlight={pinInFlight}
                selecting={selectingId === msg.eventId}
                liveRun={groupId === liveToolGroupId ? agentRun : null}
                botTyping={groupId === liveToolGroupId && typingUsers.length > 0}
                onLiveChange={setAgentActivity}
                onOpenToolDialog={openToolDialog}
                onOpenLightbox={openLightbox}
                onOpenApproval={setApprovalDialog}
                formAnswer={msg.form ? formAnswers[msg.eventId] : undefined}
                onSubmitForm={submitForm}
                choiceOpen={choiceLists[msg.eventId]?.open}
                choicePicked={choiceLists[msg.eventId]?.picked}
                onPickChoice={pickChoice}
                onRichClick={onBotRichTextClick}
                onRichPointerDown={onBotRichTextPointerDown}
                onReact={sendReaction}
                onCopy={copyMessage}
                onTogglePin={togglePinById}
                onInspect={inspectMessage}
                onReply={startReply}
                replyAuthor={replyAuthor}
                replyText={replyText}
                onJumpTo={jumpToQuoted}
              />
            )
            })}</>
          })()) as React.ReactNode}
          {/* A run with no tool history to hang off yet (thinking, or talking
              between tools): its step still belongs at the end of the chat. */}
          {agentRun && !liveToolGroupId && (
            <div className="message other">
              <div className="message-body">
                <AgentActivityBar run={agentRun} botTyping={typingUsers.length > 0} onLiveChange={setAgentActivity} />
              </div>
            </div>
          )}
          <div ref={bottomRef} />
        </div>
      </div>

      {cameraPrompt && (
        <div className="camera-prompt" onClick={() => { setCameraPrompt(false); cameraInputRef.current?.click() }}>
          <span className="material-icons camera-prompt-icon">photo_camera</span>
          <span className="camera-prompt-label">Tap to open camera</span>
        </div>
      )}

      {showScrollDown && (
        <button
          className="scroll-down-btn"
          onClick={scrollToBottom}
          aria-label="Scroll to bottom"
          style={{ bottom: (footerRef.current?.offsetHeight ?? 80) + 12 }}
        >↓</button>
      )}

      <div className="chat-footer" ref={footerRef}>
        {pageShown && thinking && (
          // A room's agent can take half a minute; the page has no chat to
          // show it working, so the strip does until the reply lands.
          <button type="button" className="room-peek room-peek--thinking" onClick={() => setShowPage(false)}>
            <span className="room-peek-who">{bot?.name ?? 'Bot'}</span>
            <span className="room-peek-body">
              Thinking…{thinkingSince ? ` ${Math.max(0, Math.round((Date.now() - thinkingSince) / 1000))}s` : ''}
            </span>
            <span className="material-symbols-outlined room-peek-open" aria-hidden>expand_less</span>
          </button>
        )}
        {pageShown && !thinking && (() => {
          // The page keeps the chat within reach: the latest line, which
          // opens the full chat, above the composer you add titles with.
          const last = [...messages].reverse().find((m) => m.body && !m.toolProgress)
          return last && (
            <button type="button" className="room-peek" onClick={() => setShowPage(false)}>
              <span className="room-peek-who">{last.isOwnMessage ? 'You' : (last.authorName ?? 'Bot')}</span>
              {/* Buttons are in the pill row already; the peek is the words. */}
              <span className="room-peek-body">{parseActions(last.body).text.trim().split('\n')[0]}</span>
              <span className="material-symbols-outlined room-peek-open" aria-hidden>expand_less</span>
            </button>
          )
        })()}

        {agentBlocked && (
          <div className="agent-blocked" aria-live="polite">
            <span className="agent-blocked-text">
              {blockedHeadline(agentBlocked.reason)}
              {agentBlocked.canContinue
                // Past the reset the clock is history; what matters is that the
                // room is waiting on you, not on the provider.
                ? (agentBlocked.resetsAt ? ' · window reset' : '')
                : formatResetsAt(agentBlocked.resetsAt)
                  ? ` · resets ${formatResetsAt(agentBlocked.resetsAt)}`
                  : ''}
            </span>
            {/* Before the window rolls over the button is only a way to spend
                a turn on the same refusal, so it appears at the reset — which
                the hook flips on its own, without waiting for the bot. */}
            {agentBlocked.canContinue && (
              <button
                type="button"
                className="agent-blocked-btn"
                // Same reasoning as the pills: a tap must not steal focus from
                // (or hand it to) the composer.
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => sendMessage('!continue')}
              >
                Continue working
              </button>
            )}
          </div>
        )}


        {pendingApproval && (
          <ApprovalBar
            key={pendingApproval.msg.eventId}
            card={pendingApproval.card}
            approve={pendingApproval.approve}
            deny={pendingApproval.deny}
            always={pendingApproval.always}
            session={pendingApproval.session}
            auto={pendingApproval.auto}
            onAnswer={(label) => { void sendMessage(label) }}
            onView={() => viewApprovalCard(pendingApproval.msg)}
          />
        )}
        {/* Hidden, not unmounted, while you type or while the approval bar
            stands in for it: the row would otherwise sit between you and the
            autocomplete, which offers the matching pills anyway. Kept in the
            DOM so a pill mid-drag or the add field keep their state. */}
        {/* With no saved pills and no reply buttons there is nothing to show
            but the lone "+", so the row goes; pills are still added from the
            room editor. */}
        <div ref={pillsRowRef} className={`pills${composing || pendingApproval || (!pills.length && !pillActions.length && !addingPill) ? ' pills--hidden' : ''}`} onWheel={(e) => { const el = e.currentTarget as HTMLDivElement; if (e.deltaY !== 0 && el.scrollWidth > el.clientWidth) el.scrollLeft += e.deltaY }}>
          {pillActions.map((action) => (
            <button
              key={`action-${action}`}
              className="pill pill-action"
              // Don't let the tap move focus: a focused composer stays focused
              // (keyboard up), a blurred one stays blurred.
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => { resetPillsScroll(); sendMessage(action, { follow: false }) }}
            >
              {actionLabel(action)}
            </button>
          ))}
          <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleDragEnd}>
            <SortableContext items={pills} strategy={horizontalListSortingStrategy}>
              {pills.map((pill) => {
                const paramIdx = pill.indexOf('<>')
                const hasParam = paramIdx !== -1
                const onActivate = () => {
                  resetPillsScroll()
                  if (hasParam) {
                    textareaRef.current?.focus()
                    setInput(pill.slice(0, paramIdx))
                  } else {
                    sendMessage(pill, { follow: false })
                  }
                }
                return <SortablePill key={pill} pill={pill} onActivate={onActivate} />
              })}
            </SortableContext>
          </DndContext>
          {addingPill ? (
            <input
              ref={newPillRef}
              className="pill pill-input"
              value={newPillInput}
              onChange={(e) => setNewPillInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault()
                  const raw = newPillInput.trim()
                  const val = raw.endsWith(':') ? raw.slice(0, -1) + ' <>' : raw
                  if (val && !pills.includes(val)) {
                    const next = [...pills, val]
                    setPills(next)
                    savePills(client, roomId, next)
                  }
                  setNewPillInput('')
                  setAddingPill(false)
                }
                if (e.key === 'Escape') { setAddingPill(false); setNewPillInput('') }
              }}
              onBlur={() => { setAddingPill(false); setNewPillInput('') }}
              placeholder="New reply…"
              enterKeyHint="done"
            />
          ) : pills.length > 0 && (
            <button className="pill pill-add" onClick={() => { setAddingPill(true); setTimeout(() => newPillRef.current?.focus(), 0) }}>
              +
            </button>
          )}
        </div>

        {suggestions.length > 0 && (
          <ul className="autocomplete">
            {suggestions.map((s) => (
              <li key={s} onMouseDown={(e) => { e.preventDefault(); sendMessage(s) }}>
                {s}
              </li>
            ))}
          </ul>
        )}

        {/* One line for whichever failed last, not a stack of three: each would
            push the composer's contents around as it came and went. */}
        {footerError && (
          <div className="send-error" role="alert">
            <span className="send-error-text">{footerError}</span>
            <button
              type="button"
              className="send-error-dismiss"
              aria-label="Dismiss"
              onMouseDown={(e) => e.preventDefault()}
              onClick={dismissFooterError}
            >
              <span className="material-symbols-outlined" aria-hidden>close</span>
            </button>
          </div>
        )}

        {showDictation && dictating && (
          <div className="dictation-voice-row" role="status" aria-live="polite">
            <span
              className={
                userSpeaking ? 'dictation-voice-dot dictation-voice-dot--on' : 'dictation-voice-dot'
              }
              aria-hidden
            />
            {dictationAutoSend
              ? (userSpeaking ? 'Hearing' : 'Silence — auto-send on pause')
              : (userSpeaking ? 'Hearing' : 'Silence')}
          </div>
        )}

        {replyMsg && (
          <div className="composer-reply">
            <span className="material-symbols-outlined composer-reply-icon" aria-hidden>reply</span>
            <button
              type="button"
              className="composer-reply-quote"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => jumpToQuoted(replyMsg.eventId)}
            >
              <span className="reply-quote-author">Replying to {quoteAuthor(replyMsg)}</span>
              <span className="reply-quote-text">{quoteText(replyMsg)}</span>
            </button>
            <button
              type="button"
              className="composer-attachment-remove"
              aria-label="Cancel reply"
              onMouseDown={(e) => e.preventDefault()}
              onClick={clearReply}
            >
              <span className="material-symbols-outlined" aria-hidden>close</span>
            </button>
          </div>
        )}

        {pending && (
          <div className="composer-attachment">
            {pending.previewUrl
              ? <img className="composer-attachment-thumb" src={pending.previewUrl} alt={pending.file.name} />
              : <span className="composer-attachment-thumb composer-attachment-file">
                  <span className="material-icons" aria-hidden>insert_drive_file</span>
                </span>}
            <span className="composer-attachment-name">{pending.file.name}</span>
            <button
              type="button"
              className="composer-attachment-remove"
              aria-label="Remove attachment"
              onMouseDown={(e) => e.preventDefault()}
              onClick={clearPending}
              disabled={sending}
            >
              <span className="material-symbols-outlined" aria-hidden>close</span>
            </button>
          </div>
        )}

        <div className="input-row-anchor">
        {/* Outside .input-row: a glass inside glass would blur only its parent. */}
        {attachMenuOpen && (
          <>
            <div className="model-menu-backdrop" onClick={() => setAttachMenuRoom(null)} />
            <div className="model-menu attach-menu glass" role="menu" aria-label="Attach">
              <button
                type="button"
                role="menuitem"
                className="model-menu-item attach-menu-item"
                style={{ '--i': 0 } as CSSProperties}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => { setAttachMenuRoom(null); fileInputRef.current?.click() }}
              >
                <span className="material-icons" aria-hidden>attach_file</span>
                Photo or file
              </button>
              <button
                type="button"
                role="menuitem"
                className="model-menu-item attach-menu-item"
                style={{ '--i': 1 } as CSSProperties}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => { setAttachMenuRoom(null); setLocationPickerRoom(roomId) }}
              >
                <span className="material-icons" aria-hidden>location_on</span>
                Location
              </button>
            </div>
          </>
        )}
        <div className="input-row glass">
          <input
            ref={cameraInputRef}
            type="file"
            accept="image/*"
            capture="environment"
            className="file-input-hidden"
            onChange={(e) => {
              const file = e.target.files?.[0]
              if (file) attachFile(file)
              e.target.value = ''
            }}
          />
          <input
            ref={fileInputRef}
            type="file"
            accept="*/*"
            className="file-input-hidden"
            onChange={(e) => {
              const file = e.target.files?.[0]
              if (file) attachFile(file)
              e.target.value = ''
            }}
          />
          <button
            type="button"
            className="attach-btn"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => { hapticTick(); setAttachMenuRoom(attachMenuOpen ? null : roomId) }}
            disabled={sending}
            title="Attach"
            aria-label="Attach"
            aria-haspopup="menu"
            aria-expanded={attachMenuOpen}
          >
            <span className="material-icons" aria-hidden>attach_file</span>
          </button>
          <textarea
            ref={textareaRef}
            rows={1}
            defaultValue={draft.get()}
            onChange={(e) => {
              draft.set(e.target.value)
              sizeComposer(e.target)
            }}
            onKeyDown={handleKeyDown}
            onPaste={handlePaste}
            placeholder={pageShown ? ROOM_VIEW_COMPOSER_HINT[viewKind] : paneIndex !== undefined && !isFocused && !panelFloats ? `Click or ${MOD_KEY === '⌘' ? '⌘' : 'Ctrl+'}${paneIndex + 1} to focus` : 'Message…'}
            enterKeyHint="enter"
            readOnly={dictating}
            aria-readonly={dictating || undefined}
          />
          {showDictation && !hasText && (
            <button
              type="button"
              className={
                dictating
                  ? `dictation-btn dictation-btn--on${userSpeaking ? ' dictation-btn--hearing' : ''}`
                  : 'dictation-btn'
              }
              onClick={() => {
                clearDictationError()
                hapticTick()
                if (dictating) {
                  stopDictation()
                } else {
                  if (!dictationSupported) {
                    setSendError('Dictation is not available in this browser.')
                    setTimeout(() => setSendError(''), 4000)
                    return
                  }
                  startDictation(draft.get(), dictationAutoSend ? { autoSend: true } : undefined)
                }
              }}
              disabled={sending}
              title={
                dictating
                  ? 'Stop dictation'
                  : dictationAutoSend
                    ? 'Dictate — auto-send after you pause (toggle in Settings)'
                    : 'Dictate — send with Send button (enable auto-send in Settings)'
              }
              aria-label={
                dictating
                  ? 'Stop dictation'
                  : dictationAutoSend
                    ? 'Start dictation with auto-send when done talking'
                    : 'Start dictation; send manually with Send'
              }
            >
              <span className="material-icons" aria-hidden>
                {dictating ? 'stop' : 'mic'}
              </span>
            </button>
          )}
          {(hasText || pending || !showDictation) && (
            <button className="send-btn" onClick={() => sendComposer(draft.get())} disabled={sending || (!hasText && !pending)}>
              {sending ? '…' : <><span className="send-btn-label">Send</span><span className="send-btn-icon">↑</span></>}
            </button>
          )}
        </div>
        </div>
      </div>
    </div>
    {roomMedia && (
      <RoomSidebar
        // Per room, so the Browser tab's history doesn't carry over.
        key={roomId}
        media={roomMedia}
        mediaUrls={imageUrls}
        hasMore={hasMore}
        loadingMore={loadingMore}
        onLoadMore={() => { void loadMore() }}
        onJump={jumpToMessage}
        onOpenImage={openLightbox}
        onClose={() => toggleSidebar(false)}
        motion={sidebarMotion}
        onMotionEnd={() => setSidebarMotion(null)}
        tab={sidebarTab}
        onTab={setSidebarTab}
        openArtifact={openArtifact}
        onOpenArtifact={setOpenArtifact}
        browserUrl={browserPage ?? latestSentPage}
        onBrowserUrl={changeBrowserPage}
        roomId={roomId}
        overview={roomOverview}
        details={roomDetails}
        active={isActive}
      />
    )}
    </div>
    </BrowserOpenContext.Provider>
    </ArtifactOpenContext.Provider>
  )
}

// Memoized so that when RoomsLayout re-renders (e.g. on navigation),
// the 1..N mounted ChatViews don't all re-render their entire message
// lists synchronously. That reconciliation was causing a ~1s main-thread
// stall on mobile when returning to the rooms screen.
export default memo(ChatView)

// See the .mac-app composer rule in index.css.
function composerSizesItself(): boolean {
  return document.documentElement.classList.contains('mac-app') && window.CSS.supports('field-sizing', 'content')
}
