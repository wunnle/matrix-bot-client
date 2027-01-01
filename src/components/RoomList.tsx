import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import * as sdk from 'matrix-js-sdk'
import { DndContext, MouseSensor, TouchSensor, closestCenter, useDraggable, useSensor, useSensors, type DragStartEvent, type Modifier } from '@dnd-kit/core'
import { SortableContext, arrayMove, rectSortingStrategy, useSortable } from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import type { AuthState } from '../types'
import { useMediaQuery } from '../hooks/useMediaQuery'
import { useTuckedSearch } from '../hooks/useTuckedSearch'
import { ONE_COLUMN_QUERY, ROOMS_IN_A_ROW_QUERY } from '../lib/layoutWidths'
import { fetchJoinedRooms, getCachedRooms, lastPreviewMessage, lastActivityTs, byRecentActivity, cacheRooms, getClient, getRoomOrder, getRemoteRoomOrder, setRoomOrder, cacheRoomOrder, applyRoomOrder, ROOM_ORDER_EVENT, roomUnread, pressingMessage, isInvite, acceptInvite, toRoomSummary, toRoomSummaries, listedRoomsKey, sendErrorMessage, type RoomSummary } from '../lib/matrix'
import { seedAgentPills, backfillAgentPills, ARCHIVED_EVENT, SCOPE_EVENT, isHiddenRoom } from '../lib/roomMeta'
import { canSpawnFrom, ensureSpawnHostRoom, spawnAgentRoom } from '../lib/spawnAgent'
import SpawnSheet from './SpawnSheet'
import { agentTree, needsYouFirst } from '../lib/agentTree'
import { createSpawnGate, scopeLabel, SPAWN_SCOPES, type AgentProvider } from '../lib/spawnCommand'
import { resolveMediaUrl } from '../lib/mediaUrl'
import { donateShareTargets, cacheRoomAvatars, indexRooms, setInbox, type InboxItem } from '../lib/liveActivity'
import { getDisabledShareRooms, isShareableRoom } from '../lib/shareRooms'
import NotificationCenter from './NotificationCenter'
import { hapticPress } from '../lib/haptics'
import { parseActions } from '../lib/actions'
import { useRoomAgentStates } from '../hooks/useRoomAgentStates'
import { noticeLabel, type RoomNotice } from '../lib/roomNotice'
import { extractFormBlock } from '../lib/form'
import { extractLogRequest } from '../lib/logRequest'
import { Capacitor } from '@capacitor/core'
import { agentStatusLabel, mostUrgent, needsYou, type NeedsYou, type RoomAgentState } from '../lib/roomAgentState'
import type { RoomNotification } from '../hooks/useRoomNotifications'
import CommandPalette, { type Command } from './CommandPalette'
import { MOD_KEY, isPaletteShortcut } from '../lib/paletteKeys'
import { LINEAR_INDEX_EVENT, parseLinearIndex } from '../hooks/useLinearIndex'
import { ROOM_DRAG_TYPE, type RoomDragOut } from '../lib/panes'
import type { Tab } from './TabBar'
import { searchLoadedMessages, shortWhen } from '../lib/messageSearch'

interface Props {
  auth: AuthState
  activeRoomId: string | null
  onSelectRoom: (roomId: string, roomName: string, eventId?: string) => void
  onReady: () => void
  notifications: RoomNotification[]
  onDismissNotification: (roomId: string) => void
  /** For the palette's tab actions. */
  onSelectTab: (tab: Tab) => void
  /** Closes the open room, back to the list. */
  onCloseRoom: () => void
  /** Every room on screen (both panes of a split): read, so never unread. */
  activeRoomIds?: string[]
  /** The rooms open in split-view panes, in pane order, for their badges.
      Empty when not split. */
  paneRooms?: string[]
  /** Open a room beside the current one. Only given where a split can show
      (a wide screen); it also makes rows draggable onto the chat area. */
  onOpenBeside?: (roomId: string, roomName: string) => void
  /** Carries a room out to the chat area by touch, where a split can show. */
  dragOut?: RoomDragOut
  /** Told which rooms' agents are paused on you, whenever that changes. */
  onNeedsYouChange?: (rooms: Record<string, NeedsYou>) => void
}

// A room row's click: ⌘/Ctrl-click opens it beside the current room.
function selectHandler(
  room: RoomSummary,
  onSelect: (roomId: string, name: string) => void,
  onOpenBeside?: (roomId: string, name: string) => void,
) {
  return (e: React.MouseEvent) => {
    if (onOpenBeside && (e.metaKey || e.ctrlKey)) { e.preventDefault(); onOpenBeside(room.roomId, room.name); return }
    onSelect(room.roomId, room.name)
  }
}

// Native HTML drag, so a row can be dropped on the chat area to open beside.
// Not on a tile's avatar: that is the reorder handle (dnd-kit), and a native
// drag starting there would swallow its pointer events.
let dragFromHandle = false
function dragOutProps(room: RoomSummary, enabled: boolean) {
  if (!enabled) return {}
  return {
    draggable: true,
    onPointerDownCapture: (e: React.PointerEvent) => {
      dragFromHandle = !!(e.target as HTMLElement).closest('.room-card:not(.room-row) .room-card-avatar')
    },
    onDragStart: (e: React.DragEvent) => {
      if (dragFromHandle) { e.preventDefault(); return }
      e.dataTransfer.setData(ROOM_DRAG_TYPE, room.roomId)
      e.dataTransfer.setData('text/plain', room.name)
      e.dataTransfer.effectAllowed = 'copyMove'
    },
  }
}

function PaneBadge({ n }: { n?: number }) {
  if (!n) return null
  return <span className="room-pane-badge" title={`Open in pane ${n}`} aria-label={`Pane ${n}`}>{n}</span>
}

// Where the tiles are one row, a dragged one only moves sideways.
const ALONG_THE_ROW: Modifier[] = [({ transform }) => ({ ...transform, y: 0 })]

// Exported, like the rows below, for the design library (src/design).
export const SortableRoomCard = memo(function SortableRoomCard({ room, isActive, avatar, hasNotification, agent, onSelect, paneNumber, onOpenBeside }: {
  room: RoomSummary
  isActive: boolean
  avatar?: string
  hasNotification: boolean
  agent?: RoomAgentState
  onSelect: (roomId: string, name: string) => void
  paneNumber?: number
  onOpenBeside?: (roomId: string, name: string) => void
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: room.roomId })
  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.5 : undefined,
  }
  const unread = room.unreadCount > 0 || hasNotification
  return (
    <button
      ref={setNodeRef}
      style={style}
      {...attributes}
      data-badge={badgeKind(agent, room.notice, unread)}
      className={`room-card${isActive ? ' active' : ''}`}
      onClick={selectHandler(room, onSelect, onOpenBeside)}
      {...dragOutProps(room, !!onOpenBeside)}
      aria-description={
        (agent && agentStatusLabel(agent)) ?? (room.notice ? noticeLabel(room.notice) : unread ? 'Unread' : undefined)
      }
    >
      <div className="room-card-avatar" {...listeners}>
        {avatar ? <img src={avatar} alt="" /> : <span>{roomInitial(room.name)}</span>}
        <RoomCardBadge agent={agent} notice={room.notice} unread={unread} />
      </div>
      <div className="room-card-name">{room.name}</div>
      <PaneBadge n={paneNumber} />
    </button>
  )
})

// An agent room is a conversation, not an app: a row with its newest message
// (or what the agent is doing) under the name, in a section of its own below
// the tiles. Same avatar and badge as a tile.
export const AgentRoomRow = memo(function AgentRoomRow({ room, isActive, avatar, hasNotification, agent, onSelect, paneNumber, onOpenBeside }: {
  room: RoomSummary
  isActive: boolean
  avatar?: string
  hasNotification: boolean
  agent?: RoomAgentState
  onSelect: (roomId: string, name: string) => void
  paneNumber?: number
  onOpenBeside?: (roomId: string, name: string) => void
}) {
  const unread = room.unreadCount > 0 || hasNotification
  const status = agent && agentStatusLabel(agent)
  const depth = room.agentTreeDepth ?? 0
  // Only starts inside a DndContext with sensors, i.e. where a split can show.
  const { listeners, setNodeRef, isDragging } = useDraggable({ id: room.roomId })
  return (
    <button
      ref={setNodeRef}
      {...listeners}
      className={`room-row${isDragging ? ' room-row--lifted' : ''}${isActive ? ' active' : ''}${unread ? ' room-row--unread' : ''}`}
      style={depth ? { '--tree-depth': depth } as CSSProperties : undefined}
      onClick={selectHandler(room, onSelect, onOpenBeside)}
      {...dragOutProps(room, !!onOpenBeside)}
      aria-description={status ?? (unread ? 'Unread' : undefined)}
    >
      {/* Tree lines: a child agent hangs off a line from its parent's avatar,
          which turns into the last child's. Lines of ancestors further up pass
          straight through. */}
      {room.agentTreeRails?.map((on, level) => on && (
        <span key={level} className="room-row-rail" style={{ '--tree-level': depth - level } as CSSProperties} aria-hidden />
      ))}
      {depth > 0 && !room.agentTreeLast && (
        <span className="room-row-rail" style={{ '--tree-level': 1 } as CSSProperties} aria-hidden />
      )}
      {depth > 0 && <span className="room-row-elbow" aria-hidden />}
      {room.agentTreeHasChildren && <span className="room-row-stem" aria-hidden />}
      <div className="room-card-avatar room-row-avatar">
        {avatar ? <img src={avatar} alt="" /> : <span>{roomInitial(room.name)}</span>}
        <RoomCardBadge agent={agent} unread={unread} />
      </div>
      <div className="room-row-text">
        <div className="room-row-name">{room.name}</div>
        <div className="room-row-preview">{status ?? previewLine(room.lastMessage)}</div>
      </div>
      <PaneBadge n={paneNumber} />
    </button>
  )
})

// The first line of a message as plain text: no [[buttons]], code blocks or
// markdown marks.
function previewLine(body?: string): string {
  if (!body) return ''
  return parseActions(body).text
    .replace(/```[\s\S]*?(?:```|$)/g, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[*_`#>]+/g, '')
    .split('\n').map((l) => l.trim()).find(Boolean) ?? ''
}

function sameUnread(r: RoomSummary, unread: Pick<RoomSummary, 'unreadCount' | 'notice'>): boolean {
  return r.unreadCount === unread.unreadCount && r.notice === unread.notice
}

function readNotice(roomId: string, userId: string): RoomNotice | undefined {
  try {
    const room = getClient().getRoom(roomId)
    return room ? roomUnread(room, userId, true).notice : undefined
  } catch { return undefined }
}

const INBOX_DELAY_MS = 1000
const SEARCH_INDEX_DELAY_MS = 3000

function inboxItems(rooms: RoomSummary[], userId: string, onScreen: string[]): InboxItem[] {
  return rooms.filter((r) => !r.agent && !r.archived && (r.notice || r.unreadCount > 0)).map((r) => {
    const room = r.notice ? getClient().getRoom(r.roomId) : null
    const message = room ? pressingMessage(room, userId, onScreen.includes(r.roomId)) : undefined
    const body = message?.body ?? r.lastMessage ?? ''
    const { form, body: prose } = extractFormBlock(body)
    return {
      roomId: r.roomId,
      name: r.name,
      kind: r.notice ?? 'unread',
      text: (form?.question ?? (previewLine(prose) || extractLogRequest(body).reason || '')).slice(0, 200),
      ts: message?.ts ?? r.lastTs ?? 0,
      open: message?.open ?? false,
    }
  })
}

// One iOS-style badge per tile, showing only what matters most: the agent is
// waiting on you, else it's working, else what it left you, else there's
// something unread. The count never mattered: a dot says "go look" as well.
type BadgeKind = Exclude<RoomAgentState['kind'], 'idle' | 'working'> | RoomNotice

// Drawn as one set, same stroke and caps, so no badge looks heavier than the
// next. The colour is in the icon; the disc only carries a tint of it.
const BADGE_ICON: Record<BadgeKind, ReactNode> = {
  approval: <><rect x="6" y="11" width="12" height="8.5" rx="1.5" /><path d="M8.500 11V8a3.500 3.500 0 0 1 7 0v3" /></>,
  question: <path d="M8 8a4 4 0 1 1 6 3.500c-1.300.8-2 1.300-2 2.500M12 19.500v.01" />,
  blocked: <path d="M7 4.500h10M7 19.500h10M8.500 4.500c0 4 7 11 7 15M15.500 4.500c0 4-7 11-7 15" />,
  important: <path d="M12 4v9.500M12 19.500v.01" />,
  update: <path d="M5 8.500h14M5 15.500h8" />,
}

function RoomCardBadge({ agent, notice, unread }: { agent?: RoomAgentState; notice?: RoomNotice; unread: boolean }) {
  if (agent?.kind === 'working') {
    // A CSS ring, not a glyph: a spinning font glyph wobbles off-centre by
    // however far the font's metrics put it from the middle of its box.
    return (
      <span className="room-card-badge room-card-badge--working" aria-hidden>
        <span className="room-card-badge-spinner" />
      </span>
    )
  }
  const kind = badgeKind(agent, notice, unread)
  return kind ? <BadgeMark kind={kind} /> : null
}

type StripBadge = BadgeKind | 'unread'

/** What a tile's badge asks you to look at. Undefined while the agent works:
 *  that badge is only a progress ring. */
function badgeKind(agent: RoomAgentState | undefined, notice: RoomNotice | undefined, unread: boolean): StripBadge | undefined {
  if (agent?.kind === 'working') return undefined
  return (agent && agent.kind !== 'idle' ? agent.kind : notice) ?? (unread ? 'unread' : undefined)
}

function BadgeMark({ kind }: { kind: StripBadge }) {
  return (
    <span className={`room-card-badge room-card-badge--${kind}`} aria-hidden>
      {kind !== 'unread' && <svg viewBox="0 0 24 24">{BADGE_ICON[kind]}</svg>}
    </span>
  )
}

// Most urgent first: the one badge an arrow has room for.
const STRIP_URGENCY: StripBadge[] = ['approval', 'important', 'question', 'blocked', 'update', 'unread']
type StripSide = 'left' | 'right'

/** Badged tiles scrolled out past each edge, nearest first. */
function hiddenTiles(strip: HTMLElement): Record<StripSide, HTMLElement[]> {
  const hidden: Record<StripSide, HTMLElement[]> = { left: [], right: [] }
  const box = strip.getBoundingClientRect()
  if (box.width === 0) return hidden // behind another tab
  for (const tile of strip.querySelectorAll<HTMLElement>('[data-badge]')) {
    const badge = tile.querySelector('.room-card-badge')?.getBoundingClientRect()
    if (!badge) continue
    const middle = badge.left + badge.width / 2
    if (middle > box.right) hidden.right.push(tile)
    else if (middle < box.left) hidden.left.unshift(tile)
  }
  return hidden
}

function topBadge(tiles: HTMLElement[]): StripBadge | undefined {
  return STRIP_URGENCY.find((kind) => tiles.some((t) => t.dataset.badge === kind))
}

/** The room tiles. Where they are one row that scrolls sideways, an arrow at
 *  either edge says a badge is out of sight there; tapping goes to the nearest. */
export function RoomStrip({ children }: { children: ReactNode }) {
  const stripRef = useRef<HTMLDivElement>(null)
  const [left, setLeft] = useState<StripBadge>()
  const [right, setRight] = useState<StripBadge>()

  const measure = useCallback(() => {
    if (!stripRef.current) return
    const hidden = hiddenTiles(stripRef.current)
    setLeft(topBadge(hidden.left))
    setRight(topBadge(hidden.right))
  }, [])

  // Every render: the tiles, their order and their badges come in as children.
  useLayoutEffect(measure)
  useEffect(() => {
    const strip = stripRef.current
    if (!strip) return
    const observer = new ResizeObserver(measure)
    observer.observe(strip)
    strip.addEventListener('scroll', measure, { passive: true })
    return () => { observer.disconnect(); strip.removeEventListener('scroll', measure) }
  }, [measure])

  const reveal = (side: StripSide) => {
    const strip = stripRef.current
    const tile = strip && hiddenTiles(strip)[side][0]
    if (!tile) return
    const box = strip.getBoundingClientRect()
    const at = tile.getBoundingClientRect()
    const smooth = !window.matchMedia('(prefers-reduced-motion: reduce)').matches
    strip.scrollBy({ left: at.left + at.width / 2 - (box.left + box.width / 2), behavior: smooth ? 'smooth' : 'auto' })
  }

  const arrow = (side: StripSide, kind: StripBadge | undefined) => kind && (
    <button type="button" className={`room-strip-arrow room-strip-arrow--${side}`} aria-label={`Show rooms with something new to the ${side}`} onClick={() => reveal(side)}>
      <span className="material-symbols-outlined" aria-hidden>{side === 'left' ? 'chevron_left' : 'chevron_right'}</span>
      <BadgeMark kind={kind} />
    </button>
  )

  return (
    <div className="room-strip">
      <div className="room-grid" ref={stripRef}>{children}</div>
      {arrow('left', left)}
      {arrow('right', right)}
    </div>
  )
}

// An invite renders as a faded version of the room tile it will become.
// Tapping accepts and opens it — the two-button card was a second visual
// language for what is really just "a room you have not opened yet".
export const InviteTile = memo(function InviteTile({ room, busy, onAccept }: {
  room: RoomSummary
  busy: boolean
  onAccept: (roomId: string, name: string) => void
}) {
  return (
    <button
      className="room-card room-card--invite"
      onClick={() => onAccept(room.roomId, room.name)}
      disabled={busy}
      title={room.invitedBy ? `Invite from ${shortUserId(room.invitedBy)}` : 'Invitation'}
    >
      <div className="room-card-avatar">
        {busy ? <span>…</span> : <span>{roomInitial(room.name)}</span>}
      </div>
      <div className="room-card-name">{room.name}</div>
    </button>
  )
})

// The ghost row that spawns a new agent room, at the end of the agent section:
// dashed like an invite, since what it produces *is* an invite, which it then
// accepts.
export const SpawnTile = memo(function SpawnTile({ provider, busy, disabled, onSpawn }: {
  provider: AgentProvider
  busy: boolean
  disabled: boolean
  onSpawn: (provider: AgentProvider) => void
}) {
  const label = provider === 'codex' ? 'Codex' : 'Claude Code'
  return (
    <button
      className="room-row room-row--spawn"
      onClick={() => onSpawn(provider)}
      disabled={disabled}
      title={`Start a new ${label} agent room`}
    >
      <div className="room-card-avatar room-row-avatar">
        <span>{busy ? '…' : '+'}</span>
      </div>
      <div className="room-row-text">
        <div className="room-row-name">{busy ? 'Spawning…' : `New ${label} room`}</div>
      </div>
    </button>
  )
})

export default function RoomList({
  auth,
  activeRoomId,
  onSelectRoom,
  onReady,
  notifications,
  onDismissNotification,
  onSelectTab,
  onCloseRoom,
  activeRoomIds,
  paneRooms,
  onOpenBeside,
  dragOut,
  onNeedsYouChange,
}: Props) {
  const cached = getCachedRooms(auth.userId)
  const savedOrder = getRoomOrder(auth.userId)
  const initialRooms = cached ? (savedOrder ? applyRoomOrder(cached, savedOrder) : cached) : []
  const [rooms, setRooms] = useState<RoomSummary[]>(initialRooms)
  const [loading, setLoading] = useState(cached === null)
  // The live-update subscriptions below need the client to exist, which happens
  // asynchronously inside fetchJoinedRooms. `loading` can't stand in for that:
  // with a warm cache it starts false, so effects keyed on it ran once before
  // the client existed, bailed, and — since it never changed — never re-ran,
  // leaving the list with no sync/membership listeners for the whole session.
  const [clientReady, setClientReady] = useState(false)
  const [error, setError] = useState('')
  // roomId -> the resolved URL and the mxc it came from, so a room whose avatar
  // changes while the app is open is re-resolved instead of keeping its old face.
  const [roomAvatars, setRoomAvatars] = useState<Record<string, { mxc: string; url: string }>>({})
  const [invitesBusy, setInvitesBusy] = useState<Record<string, boolean>>({})
  const [inviteError, setInviteError] = useState('')
  const [spawning, setSpawning] = useState<AgentProvider | null>(null)
  // The tile asks what the room is for before spawning it.
  const [askingSpawn, setAskingSpawn] = useState<AgentProvider | null>(null)
  const spawnGate = useRef(createSpawnGate())

  const invites = useMemo(() => rooms.filter(isInvite), [rooms])
  const joinedRooms = useMemo(() => rooms.filter((r) => !isInvite(r)), [rooms])
  const joinedRoomIds = useMemo(() => joinedRooms.map((r) => r.roomId), [joinedRooms])
  // Hermes and other rooms are tiles in the order you arranged; agent rooms
  // are chat rows below them: those that need you, then most recently active.
  const tileRooms = useMemo(() => joinedRooms.filter((r) => !r.agent), [joinedRooms])
  // Agent rooms are tabbed by scope (Personal, Colonist…, BEN-389). The tabs
  // show only once there is a second scope to switch to: every known scope,
  // plus any a room carries that this build doesn't know yet.
  const scopeTabs = useMemo(() => {
    const ids = SPAWN_SCOPES.map((s) => s.id)
    for (const r of joinedRooms) if (r.agent && r.scope && !ids.includes(r.scope)) ids.push(r.scope)
    return ids
  }, [joinedRooms])
  const [agentScope, setAgentScope] = useState(() => {
    try { return localStorage.getItem(AGENT_SCOPE_KEY) ?? 'personal' } catch { return 'personal' }
  })
  const activeScope = scopeTabs.includes(agentScope) ? agentScope : 'personal'
  const pickAgentScope = (id: string) => {
    setAgentScope(id)
    try { localStorage.setItem(AGENT_SCOPE_KEY, id) } catch { /* kept for this session only */ }
  }
  const inScope = (r: RoomSummary) => (r.scope ?? 'personal') === activeScope
  const agentStates = useRoomAgentStates(clientReady, joinedRoomIds, auth.userId)
  // Which rooms are paused on you, as a string so it only changes when they do,
  // not with every tool line. Archived rooms are done asking.
  const needsYouKey = joinedRooms
    .filter((r) => !r.archived && needsYou(agentStates[r.roomId]))
    .map((r) => `${r.roomId} ${needsYou(agentStates[r.roomId])}`)
    .sort().join('\n')
  const needsYouRooms = useMemo(
    () => Object.fromEntries(needsYouKey.split('\n').filter(Boolean).map((line) => line.split(' '))) as Record<string, NeedsYou>,
    [needsYouKey],
  )
  useEffect(() => { onNeedsYouChange?.(needsYouRooms) }, [needsYouRooms, onNeedsYouChange])
  const agentRooms = useMemo(
    () => agentTree(needsYouFirst(
      joinedRooms.filter((r) => r.agent && !r.archived && inScope(r)).sort(byRecentActivity),
      (id) => id in needsYouRooms,
    )),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [joinedRooms, activeScope, needsYouRooms],
  )
  // Archived with !end: out of the way, below the agents, folded by default.
  // A message in one brings it back up; left alone the bot ends it.
  const archivedRooms = useMemo(
    () => agentTree(joinedRooms.filter((r) => r.agent && r.archived && inScope(r)).sort(byRecentActivity)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [joinedRooms, activeScope],
  )
  const [showArchived, setShowArchived] = useState(false)
  const paneNumberOf = (roomId: string) => {
    const i = paneRooms?.indexOf(roomId) ?? -1
    return i >= 0 ? i + 1 : undefined
  }

  // Only offered when there is somewhere to send `!spawn` — the command needs a
  // room the bot is already in, and a dead button is worse than no button.
  // Derived on each render rather than memoised: the answer lives in the SDK's
  // room state, which `rooms` does not mirror, so there is no dependency list
  // that would keep a cached value honest.
  let canSpawn = false
  if (clientReady) {
    try { canSpawn = canSpawnFrom(getClient()) } catch { /* no client yet */ }
  }

  // ⌘N asks for a new Claude room from anywhere, as the Claude tile would. The
  // list stays mounted behind every tab and open room, so this always listens.
  // Only reaches the page where the host doesn't keep ⌘N for itself (the Mac
  // app does not; a desktop browser opens a window instead).
  useEffect(() => {
    if (!canSpawn || spawning !== null) return
    const onKey = (e: KeyboardEvent) => {
      if (!e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || e.repeat || e.isComposing) return
      if (e.key.toLowerCase() !== 'n') return
      e.preventDefault()
      setAskingSpawn('claude')
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [canSpawn, spawning])

  // ⌘K / Ctrl+K opens the palette from anywhere: like ⌘N, this list is
  // mounted behind every tab and open room. Capture phase, so a field that
  // stops its own keydowns can't swallow it. Once open, the palette's own
  // capture listener (added after this one) sees the next ⌘K and closes it.
  const [paletteOpen, setPaletteOpen] = useState(false)
  const roomsInARow = useMediaQuery(ROOMS_IN_A_ROW_QUERY)
  const searchTucks = useMediaQuery(ONE_COLUMN_QUERY)
  const { scrollerRef, contentRef } = useTuckedSearch(searchTucks, paletteOpen)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.repeat || !isPaletteShortcut(e)) return
      e.preventDefault()
      setPaletteOpen(true)
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [])

  const sensors = useSensors(
    // A mouse drags straight away; a finger has to hold first, so scrolling the
    // row never moves a room. (PointerSensor would answer to touch as well.)
    useSensor(MouseSensor, { activationConstraint: { distance: 8 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 400, tolerance: 8 } }),
  )

  // Agent rows aren't reordered, only carried out to the chat area. A mouse has
  // its native drag for that (dragOutProps) wherever onOpenBeside is given.
  const rowTouch = useSensor(TouchSensor, { activationConstraint: { delay: 400, tolerance: 8 } })
  const rowMouse = useSensor(MouseSensor, { activationConstraint: { distance: 8 } })
  const rowSensors = useSensors(dragOut ? rowTouch : null, dragOut && !onOpenBeside ? rowMouse : null)

  // dnd-kit's own coordinates are held to the row and follow its scrolling, so
  // where the finger really is comes from the events themselves.
  const dragPoint = useRef({ x: 0, y: 0 })
  const stopFollowing = useRef<(() => void) | null>(null)
  const [draggedOut, setDraggedOut] = useState(false)
  useEffect(() => () => stopFollowing.current?.(), [])
  function followDrag({ active, activatorEvent }: DragStartEvent, isTile: boolean) {
    hapticPress()
    const room = joinedRooms.find((r) => r.roomId === active.id)
    if (!dragOut || !room) return
    const carried = { roomId: room.roomId, name: room.name, avatar: roomAvatars[room.roomId]?.url }
    const follow = (e: Event) => {
      const at = 'touches' in e ? (e as TouchEvent).touches[0] : (e as MouseEvent)
      if (!at) return
      dragPoint.current = { x: at.clientX, y: at.clientY }
      setDraggedOut(dragOut.move(carried, at.clientX, at.clientY, isTile))
    }
    follow(activatorEvent)
    window.addEventListener('touchmove', follow, { capture: true, passive: true })
    window.addEventListener('mousemove', follow, true)
    stopFollowing.current = () => {
      window.removeEventListener('touchmove', follow, true)
      window.removeEventListener('mousemove', follow, true)
      stopFollowing.current = null
      setDraggedOut(false)
    }
  }
  function cancelDrag() {
    stopFollowing.current?.()
    dragOut?.cancel()
  }
  /** Whether the room was let go over the chat area, which opened it there. */
  function dropOut(roomId: string | number): boolean {
    stopFollowing.current?.()
    return dragOut?.drop(String(roomId), dragPoint.current.x, dragPoint.current.y) ?? false
  }

  useEffect(() => {
    fetchJoinedRooms(auth)
      .then((r) => {
        // Account data wins over the localStorage mirror: it is what another
        // device may have reordered since this one last ran.
        let order: string[] | null = null
        try { order = getRemoteRoomOrder(getClient()) } catch { /* fall back to the mirror */ }
        if (order) {
          cacheRoomOrder(auth.userId, order)
        } else {
          // Nothing on the server yet — migrate whatever this device already
          // had up, so an order set before this change follows the account.
          order = getRoomOrder(auth.userId)
          if (order) setRoomOrder(auth.userId, order)
        }
        setRooms(order ? applyRoomOrder(r, order) : r)
        setLoading(false)
        setClientReady(true)
        onReady()
      })
      .catch((e) => {
        setError(e.message)
        setLoading(false)
        onReady()
        // A failed *initial sync* (e.g. timeout) still leaves a live client
        // behind, and the SDK keeps retrying — so attach the listeners anyway
        // and let the list correct itself once a sync lands.
        try { getClient(); setClientReady(true) } catch {}
      })
  }, [auth])

  // Donate rooms as share-sheet direct-share targets (native iOS only), minus
  // any the user turned off in Settings. Only re-donate when the enabled set or
  // their names change — `rooms` also updates on every unread/timestamp change,
  // and re-donating each time hitches.
  const donatedSigRef = useRef('')
  // One pill backfill per app start; the recorded migration handles the rest.
  const backfilledRef = useRef(false)
  useEffect(() => {
    if (joinedRooms.length === 0) return
    const disabled = getDisabledShareRooms(auth.userId)
    // Invites are excluded: you cannot send to a room you have not joined.
    // Agent rooms are excluded too, and not as a default — see isShareableRoom.
    const agentRooms = joinedRooms.filter(r => !isShareableRoom(r.roomId)).map(r => r.roomId)
    const enabled = joinedRooms.filter(r => !disabled.has(r.roomId) && isShareableRoom(r.roomId))
    const sig = enabled.map(r => `${r.roomId}:${r.name}`).join('|')
    if (sig === donatedSigRef.current) return
    donatedSigRef.current = sig
    void donateShareTargets(
      enabled.map(r => ({ roomId: r.roomId, name: r.name, avatarMxc: r.avatarMxc })),
      // Dropping a room from the donated set does not retract it: `remove` is an
      // explicit list. Agent rooms donated before this rule existed would stay
      // in the share sheet forever without being named here.
      [...disabled, ...agentRooms],
    )
  }, [joinedRooms, auth.userId])

  // Cache every room's avatar for the Live Activity. Kept apart from the
  // share-target donation below, which is capped and filtered by the sharing
  // settings — a room excluded there still needs its picture on the lock screen.
  const avatarSigRef = useRef('')
  useEffect(() => {
    if (joinedRooms.length === 0) return
    const withAvatars = joinedRooms.filter(r => r.avatarMxc)
    const sig = withAvatars.map(r => `${r.roomId}:${r.avatarMxc}`).join('|')
    if (sig === avatarSigRef.current) return
    avatarSigRef.current = sig
    void cacheRoomAvatars(withAvatars.map(r => ({ roomId: r.roomId, avatarMxc: r.avatarMxc })))
  }, [joinedRooms])

  // Rooms in the system search. Waits for the live list, since the cached one
  // can name rooms that are gone, and debounced because names arrive in bursts
  // during sync. Archived rooms stay in: finding old work is half the point.
  // Keyed on what gets indexed, so streaming messages don't keep resetting the timer.
  const searchKey = useMemo(() => JSON.stringify(joinedRooms
    .map(r => ({
      roomId: r.roomId,
      name: r.name,
      detail: r.archived ? 'Archived agent room' : r.agent ? 'Agent room' : 'Room',
    }))
    .sort((x, y) => (x.roomId < y.roomId ? -1 : 1))), [joinedRooms])
  useEffect(() => {
    if (!clientReady || searchKey === '[]' || !Capacitor.isNativePlatform()) return
    const timer = setTimeout(() => void indexRooms(JSON.parse(searchKey)), SEARCH_INDEX_DELAY_MS)
    return () => clearTimeout(timer)
  }, [searchKey, clientReady])

  // Persist the live list so the next cold start paints what was last on screen
  // (invites included) instead of the previous launch's startup snapshot.
  useEffect(() => {
    if (!clientReady || rooms.length === 0) return
    cacheRooms(auth.userId, rooms)
  }, [rooms, clientReady, auth.userId])

  // Resolve room avatars
  useEffect(() => {
    if (rooms.length === 0) return
    let client: ReturnType<typeof getClient>
    try { client = getClient() } catch { return }
    const unresolved = rooms.filter(r => r.avatarMxc && roomAvatars[r.roomId]?.mxc !== r.avatarMxc)
    if (unresolved.length === 0) return
    Promise.all(unresolved.map(async r => {
      const mxc = r.avatarMxc!
      const url = await resolveMediaUrl(client, mxc, 80, 80, 'crop')
      return { roomId: r.roomId, mxc, url }
    })).then(results => {
      const updates: Record<string, { mxc: string; url: string }> = {}
      results.forEach(r => { if (r.url) updates[r.roomId] = { mxc: r.mxc, url: r.url } })
      if (Object.keys(updates).length > 0) {
        setRoomAvatars(prev => ({ ...prev, ...updates }))
        const existing = JSON.parse(localStorage.getItem('room_avatars') || '{}')
        const urls = Object.fromEntries(Object.entries(updates).map(([id, a]) => [id, a.url]))
        localStorage.setItem('room_avatars', JSON.stringify({ ...existing, ...urls }))
      }
    })
  }, [rooms, clientReady])

  // Keep active room in a ref so the timeline subscription below doesn't
  // tear down and re-subscribe every time the active room changes.
  const onScreen = activeRoomIds ?? (activeRoomId ? [activeRoomId] : [])
  const onScreenKey = onScreen.join('\n')
  const onScreenRef = useRef(onScreen)
  useEffect(() => { onScreenRef.current = onScreenKey ? onScreenKey.split('\n') : [] }, [onScreenKey])

  // The "What's new" widget: every Hermes room wearing a badge, with the
  // message behind it. Debounced, since a streamed reply edits by the second.
  const inboxSigRef = useRef('')
  useEffect(() => {
    if (!clientReady || !Capacitor.isNativePlatform()) return
    const timer = setTimeout(() => {
      const items = inboxItems(joinedRooms, auth.userId, onScreenRef.current)
      const sig = JSON.stringify(items)
      if (sig === inboxSigRef.current) return
      inboxSigRef.current = sig
      void setInbox(items)
    }, INBOX_DELAY_MS)
    return () => clearTimeout(timer)
  }, [joinedRooms, clientReady, auth.userId])

  // Update unread counts on new messages (no reorder)
  useEffect(() => {
    if (!clientReady) return
    let client: ReturnType<typeof getClient>
    try { client = getClient() } catch { return }

    // Agent rows also show the newest message, so it follows along too.
    const onEvent = (event: sdk.MatrixEvent, room: sdk.Room | undefined) => {
      if (!room) return
      const type = event.getType()
      if (type === 'com.construct.agent.lineage' || type === 'm.room.avatar' || type === ARCHIVED_EVENT || type === SCOPE_EVENT) {
        setRooms(prev => prev.map(r => r.roomId === room.roomId ? toRoomSummary(room, auth.userId) : r))
        return
      }
      if (type !== 'm.room.message' && type !== 'm.room.encrypted') return
      const unread = roomUnread(room, auth.userId, onScreenRef.current.includes(room.roomId))
      const last = lastPreviewMessage(room)
      const activeTs = lastActivityTs(room)
      setRooms((prev) => {
        let changed = false
        const next = prev.map((r) => {
          if (r.roomId !== room.roomId) return r
          if (sameUnread(r, unread) && r.lastMessage === last?.body && r.lastTs === last?.ts && r.activeTs === activeTs) return r
          changed = true
          return { ...r, ...unread, lastMessage: last?.body, lastTs: last?.ts, activeTs }
        })
        return changed ? next : prev
      })
    }
    // An encrypted message is only readable once it decrypts, after Timeline.
    const onDecrypted = (event: sdk.MatrixEvent) => {
      const room = client.getRoom(event.getRoomId() ?? '')
      if (room) onEvent(event, room)
    }

    const onReceipt = (_event: sdk.MatrixEvent, room: sdk.Room) => {
      const unread = roomUnread(room, auth.userId, onScreenRef.current.includes(room.roomId))
      setRooms((prev) => {
        let changed = false
        const next = prev.map((r) => {
          if (r.roomId !== room.roomId || sameUnread(r, unread)) return r
          changed = true
          return { ...r, ...unread }
        })
        return changed ? next : prev
      })
    }

    // A rename (agents retitle their rooms as work moves) used to ride along
    // on the per-sync rebuild; that rebuild now runs only when the room set
    // changes, so follow the SDK's computed name directly.
    const onName = (room: sdk.Room) => {
      setRooms((prev) => {
        let changed = false
        const next = prev.map((r) => {
          if (r.roomId !== room.roomId || r.name === room.name) return r
          changed = true
          return { ...r, name: room.name }
        })
        return changed ? next : prev
      })
    }

    client.on(sdk.RoomEvent.Timeline, onEvent)
    client.on(sdk.MatrixEventEvent.Decrypted, onDecrypted)
    client.on(sdk.RoomEvent.Receipt, onReceipt)
    client.on(sdk.RoomEvent.Name, onName)
    return () => {
      client.off(sdk.RoomEvent.Timeline, onEvent)
      client.off(sdk.MatrixEventEvent.Decrypted, onDecrypted)
      client.off(sdk.RoomEvent.Receipt, onReceipt)
      client.off(sdk.RoomEvent.Name, onName)
    }
  }, [clientReady])

  // Update unread count when a push notification arrives for a room
  useEffect(() => {
    if (!clientReady) return
    let client: ReturnType<typeof getClient>
    try { client = getClient() } catch { return }

    const onPush = (e: Event) => {
      const { roomId } = (e as CustomEvent<{ roomId: string }>).detail
      if (onScreenRef.current.includes(roomId)) return
      const room = client.getRoom(roomId)
      if (!room) return
      const unread = roomUnread(room, auth.userId)
      setRooms((prev) => {
        let changed = false
        const next = prev.map((r) => {
          if (r.roomId !== roomId || sameUnread(r, unread)) return r
          changed = true
          return { ...r, ...unread }
        })
        return changed ? next : prev
      })
    }

    window.addEventListener("matrix-push", onPush)
    return () => window.removeEventListener("matrix-push", onPush)
  }, [clientReady])

  // Clear unread when a room comes on screen
  useEffect(() => {
    if (!onScreenKey) return
    const ids = onScreenKey.split('\n')
    setRooms((prev) => {
      let changed = false
      const next = prev.map((r) => {
        if (!ids.includes(r.roomId)) return r
        // An open question outlives being read; the rest clears.
        const notice = r.notice === 'question' ? readNotice(r.roomId, auth.userId) : undefined
        if (r.unreadCount === 0 && r.notice === notice) return r
        changed = true
        return { ...r, unreadCount: 0, notice }
      })
      return changed ? next : prev
    })
  }, [onScreenKey, auth.userId])

  // Home-screen / dock icon count, kept current while the app is open; the
  // service worker sets it on each push. Rooms with unread, not messages — the
  // homeserver's `unread` it gets on a push counts rooms, so the two agree.
  // Feature-detected: absent in the native app's WebView, where APNs owns it.
  useEffect(() => {
    if (loading || !('setAppBadge' in navigator)) return
    const n = rooms.filter((r) => r.unreadCount > 0).length
    void (n > 0 ? navigator.setAppBadge(n) : navigator.clearAppBadge()).catch(() => {})
  }, [rooms, loading])

  // Keep the list in step with invites arriving, being accepted, or being
  // revoked while the app is open.
  useEffect(() => {
    if (!clientReady) return
    let client: ReturnType<typeof getClient>
    try { client = getClient() } catch { return }
    let lastKey: string | null = null

    const onMembership = (room: sdk.Room, membership: string) => {
      setRooms((prev) => {
        const without = prev.filter((r) => r.roomId !== room.roomId)
        if (membership !== 'join' && membership !== 'invite') return without
        if (isHiddenRoom(room)) return without
        // Anything new — joined or invited — appends, so it never displaces
        // rooms the user has already arranged.
        return [...without, toRoomSummary(room, auth.userId)]
      })
    }

    // MyMembership only reaches a listener that happens to be mounted when the
    // event lands. Recomputing on each sync makes the list self-correcting,
    // rather than depending on catching that one event.
    const onSync = (state: string) => {
      if (state !== 'SYNCING') return
      // A default pill added after a room was accepted never reaches it, since
      // seeding only happens on accept. Top those rooms up here — guarded so it
      // runs once per app start, and a no-op after the migration is recorded.
      if (!backfilledRef.current) {
        backfilledRef.current = true
        backfillAgentPills(client).catch(() => {})
      }
      // Syncs land every few seconds while agents stream. Rebuilding every
      // row reads every room's timeline, so do it on the first sync (to patch
      // a list painted from the cache) and then only when the set of rooms or
      // a membership changes; per-event listeners keep the rows current.
      const key = listedRoomsKey(client)
      if (key === lastKey) return
      lastKey = key
      const fresh = toRoomSummaries(client, auth.userId)
      setRooms((prev) => {
        // fresh is sorted by name and prev is in your order, so compare as sets.
        const had = new Set(prev.map((r) => `${r.roomId}|${r.membership}`))
        const changed = fresh.length !== prev.length
          || fresh.some((r) => !had.has(`${r.roomId}|${r.membership}`))
        if (!changed) {
          // Same rooms: refresh what a row shows, which a list painted from
          // the cache (or written before agent rows existed) may lack.
          const byId = new Map(fresh.map((r) => [r.roomId, r]))
          let patched = false
          const next = prev.map((r) => {
            const f = byId.get(r.roomId)
            if (!f || (f.name === r.name && f.agent === r.agent && f.archived === r.archived && f.lastMessage === r.lastMessage && f.lastTs === r.lastTs && f.activeTs === r.activeTs)) return r
            patched = true
            return { ...r, name: f.name, agent: f.agent, archived: f.archived, lastMessage: f.lastMessage, lastTs: f.lastTs, activeTs: f.activeTs }
          })
          return patched ? next : prev
        }
        // Keep every room already on screen exactly where it is; anything
        // new lands at the end. Re-deriving from saved order here would
        // reshuffle rooms that have no saved position.
        const seen = new Map(prev.map((r, i) => [r.roomId, i]))
        return [...fresh].sort((a, b) => {
          const ai = seen.get(a.roomId) ?? Infinity
          const bi = seen.get(b.roomId) ?? Infinity
          return ai - bi
        })
      })
    }

    // Reorder done on another device arrives as account data — apply it live.
    const onAccountData = (event: sdk.MatrixEvent) => {
      if (event.getType() !== ROOM_ORDER_EVENT) return
      const order = getRemoteRoomOrder(client)
      if (!order) return
      cacheRoomOrder(auth.userId, order)
      setRooms((prev) => applyRoomOrder(prev, order))
    }

    client.on(sdk.RoomEvent.MyMembership, onMembership)
    client.on(sdk.ClientEvent.Sync, onSync)
    client.on(sdk.ClientEvent.AccountData, onAccountData)
    return () => {
      client.off(sdk.RoomEvent.MyMembership, onMembership)
      client.off(sdk.ClientEvent.Sync, onSync)
      client.off(sdk.ClientEvent.AccountData, onAccountData)
    }
  }, [clientReady, auth.userId])

  /** Resolves to whether the join went through; failures show inline. */
  async function handleAcceptInvite(roomId: string, name: string): Promise<boolean> {
    setInviteError('')
    setInvitesBusy((p) => ({ ...p, [roomId]: true }))
    try {
      await acceptInvite(roomId)
      // Agent rooms ship with a standard command set. Seeded here rather than
      // by the bot, which cannot write pills — they live in this user's account
      // data. Not awaited: it polls for the room's state and makes two round
      // trips, which held up opening the room, and ChatView picks the pills up
      // from the account-data event whenever they land.
      void seedAgentPills(getClient(), roomId).catch(() => {})
      // Promote it locally rather than waiting for MyMembership: opening the
      // room unmounts this list, so the event can land with no listener
      // attached and the card would still read "invite" on the way back.
      setRooms((prev) => prev.map((r) => (
        r.roomId === roomId ? { ...r, membership: 'join' as const, invitedBy: undefined } : r
      )))
      onSelectRoom(roomId, name)
      return true
    } catch (e) {
      setInviteError((e as Error).message ?? 'Could not join room')
      return false
    } finally {
      setInvitesBusy((p) => ({ ...p, [roomId]: false }))
    }
  }

  async function handleSpawn(provider: AgentProvider, prompt: string | null = null, scope = 'personal') {
    if (!spawnGate.current.begin()) return
    setInviteError('')
    setSpawning(provider)
    try {
      const client = getClient()
      const host = await ensureSpawnHostRoom(client)
      if (!host) {
        setInviteError('No room to spawn from — open an agent room first.')
        return
      }
      const roomId = await spawnAgentRoom(client, host, provider, prompt, scope)
      // The invite's own name is what the bot chose (named from the prompt, or
      // BenderDev-N); accepting here rather than leaving the ghost invite tile
      // behind is the whole point of the button — one tap, one room.
      const name = client.getRoom(roomId)?.name ?? 'agent'
      // The prompt is not sent from here: the bot got it with `!spawn`, posts it
      // as the room's first message and starts on it.
      await handleAcceptInvite(roomId, name)
    } catch (e) {
      setInviteError(sendErrorMessage(e, 'Could not spawn a room'))
    } finally {
      spawnGate.current.end()
      setSpawning(null)
    }
  }

  function handleDragEnd(event: { active: { id: string | number }, over: { id: string | number } | null }) {
    const { active, over } = event
    if (dropOut(active.id)) return
    if (!over || active.id === over.id) return
    setRooms((prev) => {
      const oldIndex = prev.findIndex(r => r.roomId === active.id)
      const newIndex = prev.findIndex(r => r.roomId === over.id)
      const next = arrayMove(prev, oldIndex, newIndex)
      setRoomOrder(auth.userId, next.map(r => r.roomId))
      return next
    })
  }

  // Messages in what this device has loaded; stable so the palette's memo holds.
  const searchMessages = useCallback((query: string): Command[] => {
    if (!clientReady) return []
    let client: ReturnType<typeof getClient>
    try { client = getClient() } catch { return [] }
    const names = new Map(joinedRooms.map((r) => [r.roomId, r.name]))
    return searchLoadedMessages(client, [...names.keys()], query).map((hit) => {
      const roomName = names.get(hit.roomId) ?? ''
      return {
        id: `msg:${hit.eventId}`,
        kind: 'message' as const,
        title: hit.text,
        subtitle: `${roomName} · ${hit.sender}`,
        meta: shortWhen(hit.ts),
        avatar: roomAvatars[hit.roomId]?.url ?? roomInitial(roomName),
        run: () => onSelectRoom(hit.roomId, roomName, hit.eventId),
      }
    })
  }, [clientReady, joinedRooms, roomAvatars, onSelectRoom])

  // Built only while the palette is open; cheap, and always current.
  function paletteCommands(): Command[] {
    const commands: Command[] = []
    for (const room of joinedRooms) {
      const agent = agentStates[room.roomId]
      commands.push({
        id: `room:${room.roomId}`,
        kind: 'room',
        title: room.name,
        subtitle: (agent && agentStatusLabel(agent)) || (room.archived ? 'Archived' : previewLine(room.lastMessage)) || undefined,
        recency: room.lastTs ?? 0,
        avatar: roomAvatars[room.roomId]?.url ?? roomInitial(room.name),
        run: () => onSelectRoom(room.roomId, room.name),
      })
    }
    for (const room of invites) {
      commands.push({
        id: `invite:${room.roomId}`,
        kind: 'room',
        title: room.name,
        subtitle: 'Invitation — opening accepts it',
        recency: room.lastTs ?? 0,
        avatar: roomInitial(room.name),
        run: () => { void handleAcceptInvite(room.roomId, room.name) },
      })
    }
    // Linear issues from the bot's per-room index (scripts/linear-index.mjs):
    // each opens the room working on it — the one named after it, else the one
    // that mentioned it last. Left out when that room is named after it, since
    // the room's own row already answers the search.
    let client: ReturnType<typeof getClient> | null = null
    if (clientReady) { try { client = getClient() } catch { /* not started */ } }
    if (client) {
      const best = new Map<string, { room: RoomSummary; at: number; named: boolean }>()
      for (const room of joinedRooms) {
        const content = client.getRoom(room.roomId)?.currentState.getStateEvents(LINEAR_INDEX_EVENT, '')?.getContent()
        for (const { key, at } of parseLinearIndex(content)) {
          const named = room.name.toUpperCase().startsWith(key)
          const prev = best.get(key)
          if (!prev || (named && !prev.named) || (named === prev.named && at > prev.at)) best.set(key, { room, at, named })
        }
      }
      for (const [key, { room, at, named }] of best) {
        if (named) continue
        commands.push({
          id: `issue:${key}`,
          kind: 'issue',
          title: key,
          subtitle: `In ${room.name}`,
          recency: at,
          icon: 'tag',
          run: () => onSelectRoom(room.roomId, room.name),
        })
      }
    }
    if (canSpawn && spawning === null) {
      commands.push(
        { id: 'new-claude', kind: 'action', title: 'New Claude Code room', keywords: ['spawn', 'agent', 'create'], icon: 'add', shortcut: MOD_KEY === '⌘' ? '⌘N' : undefined, run: () => setAskingSpawn('claude') },
        { id: 'new-codex', kind: 'action', title: 'New Codex room', keywords: ['spawn', 'agent', 'create'], icon: 'add', run: () => setAskingSpawn('codex') },
      )
    }
    if (activeRoomId) {
      commands.push({ id: 'close-room', kind: 'action', title: 'Close room', subtitle: 'Back to the room list', keywords: ['back', 'list'], icon: 'arrow_back', run: onCloseRoom })
    }
    commands.push(
      { id: 'tab-chats', kind: 'action', title: 'Chats', subtitle: 'Tab', keywords: ['rooms', 'home'], icon: 'forum', run: () => onSelectTab('chats') },
      { id: 'tab-usage', kind: 'action', title: 'Usage', subtitle: 'Tab', keywords: ['limits', 'plan', 'quota'], icon: 'speed', run: () => onSelectTab('usage') },
      { id: 'tab-settings', kind: 'action', title: 'Settings', subtitle: 'Tab', keywords: ['preferences', 'account', 'sign out'], icon: 'settings', run: () => onSelectTab('settings') },
    )
    commands.push({ id: 'reload', kind: 'action', title: 'Reload Construct', keywords: ['refresh', 'update'], icon: 'refresh', run: () => window.location.reload() })
    return commands
  }

  return (
    <div className="room-list">

      <div className="room-list-body" ref={scrollerRef}>
        {/* The touch way in to ⌘K, for the phone. */}
        <button type="button" className="room-search" onClick={() => setPaletteOpen(true)}>
          <span className="material-symbols-outlined" aria-hidden>search</span>
          <span className="room-search-label">Search</span>
          <kbd className="room-search-keys" aria-hidden>{MOD_KEY === '⌘' ? '⌘K' : 'Ctrl K'}</kbd>
        </button>
        {paletteOpen && <CommandPalette commands={paletteCommands()} searchMessages={searchMessages} onClose={() => setPaletteOpen(false)} />}
        <div className="room-list-content" ref={contentRef}>
          {loading && (
            <div className="room-grid">
              {[...Array(6)].map((_, i) => (
                <div key={i} className="skeleton-card">
                  <div className="skeleton-avatar" />
                  <div className="skeleton-line narrow" />
                </div>
              ))}
            </div>
          )}
          {error && <p className="error">{error}</p>}

          {inviteError && <p className="error">{inviteError}</p>}

          <DndContext sensors={sensors} collisionDetection={closestCenter} modifiers={roomsInARow ? ALONG_THE_ROW : undefined} autoScroll={!draggedOut} onDragStart={(e) => followDrag(e, true)} onDragCancel={cancelDrag} onDragEnd={handleDragEnd}>
            <SortableContext items={tileRooms.map(r => r.roomId)} strategy={rectSortingStrategy}>
              <RoomStrip>
                {tileRooms.map((room) => (
                  <SortableRoomCard
                    key={room.roomId}
                    room={room}
                    isActive={onScreen.includes(room.roomId)}
                    avatar={roomAvatars[room.roomId]?.url}
                    hasNotification={notifications.some(n => n.roomId === room.roomId)}
                    agent={agentStates[room.roomId]}
                    onSelect={onSelectRoom}
                    paneNumber={paneNumberOf(room.roomId)}
                    onOpenBeside={onOpenBeside}
                  />
                ))}
                {/* Invites sit after the joined rooms: a room you have not opened
                    yet should never displace one you use. */}
                {invites.map((room) => (
                  <InviteTile
                    key={room.roomId}
                    room={room}
                    busy={invitesBusy[room.roomId] ?? false}
                    onAccept={handleAcceptInvite}
                  />
                ))}
              </RoomStrip>
            </SortableContext>
          </DndContext>
          <DndContext sensors={rowSensors} autoScroll={false} onDragStart={(e) => followDrag(e, false)} onDragCancel={cancelDrag} onDragEnd={(e) => dropOut(e.active.id)}>
          {(agentRooms.length > 0 || canSpawn) && (
            <section className="room-rows" aria-label="Agents">
              <div className="room-rows-head">
                <h2 className="room-rows-title">Agents</h2>
                {scopeTabs.length > 1 && (
                  <div className="agent-scope-tabs" role="tablist" aria-label="Agent scope">
                    {scopeTabs.map((id) => {
                      // The open tab's rows already say so themselves.
                      const waiting = activeScope === id ? undefined : mostUrgent(joinedRooms
                        .filter((r) => r.agent && (r.scope ?? 'personal') === id)
                        .map((r) => needsYouRooms[r.roomId]))
                      return <button
                        key={id}
                        type="button"
                        role="tab"
                        aria-selected={activeScope === id}
                        className={`agent-scope-tab${activeScope === id ? ' is-active' : ''}`}
                        aria-description={waiting && 'An agent needs you'}
                        onClick={() => pickAgentScope(id)}
                      >
                        {scopeLabel(id)}
                        {waiting && <span className={`needs-you-dot needs-you-dot--${waiting}`} aria-hidden />}
                      </button>
                    })}
                  </div>
                )}
              </div>
              {agentRooms.map((room) => (
                <AgentRoomRow
                  key={room.roomId}
                  room={room}
                  isActive={onScreen.includes(room.roomId)}
                  avatar={roomAvatars[room.roomId]?.url}
                  hasNotification={notifications.some(n => n.roomId === room.roomId)}
                  agent={agentStates[room.roomId]}
                  onSelect={onSelectRoom}
                  paneNumber={paneNumberOf(room.roomId)}
                  onOpenBeside={onOpenBeside}
                />
              ))}
              {/* Last: they create rooms rather than opening one, so they should
                  never sit above rooms that exist. */}
              {canSpawn && (
                <>
                  <SpawnTile
                    provider="claude"
                    busy={spawning === 'claude'}
                    disabled={spawning !== null}
                    onSpawn={setAskingSpawn}
                  />
                  {/* Scopes are Claude-only: a Codex room would be personal. */}
                  {activeScope === 'personal' && (
                    <SpawnTile
                      provider="codex"
                      busy={spawning === 'codex'}
                      disabled={spawning !== null}
                      onSpawn={setAskingSpawn}
                    />
                  )}
                </>
              )}
            </section>
          )}
          {archivedRooms.length > 0 && (
            <section className="room-rows room-rows--archived" aria-label="Archived">
              <button
                type="button"
                className="room-rows-title room-rows-toggle"
                aria-expanded={showArchived}
                onClick={() => setShowArchived((v) => !v)}
              >
                <span className="material-symbols-outlined" aria-hidden>{showArchived ? 'expand_more' : 'chevron_right'}</span>
                Archived · {archivedRooms.length}
              </button>
              {showArchived && archivedRooms.map((room) => (
                <AgentRoomRow
                  key={room.roomId}
                  room={room}
                  isActive={onScreen.includes(room.roomId)}
                  avatar={roomAvatars[room.roomId]?.url}
                  hasNotification={notifications.some(n => n.roomId === room.roomId)}
                  agent={agentStates[room.roomId]}
                  onSelect={onSelectRoom}
                  paneNumber={paneNumberOf(room.roomId)}
                  onOpenBeside={onOpenBeside}
                />
              ))}
            </section>
          )}
          </DndContext>
          {askingSpawn && (
            <SpawnSheet
              provider={askingSpawn}
              initialScope={activeScope}
              onClose={() => setAskingSpawn(null)}
              onStart={(prompt, scope) => {
                const provider = askingSpawn
                setAskingSpawn(null)
                void handleSpawn(provider, prompt, scope)
              }}
            />
          )}
          <NotificationCenter
            notifications={notifications}
            onDismiss={onDismissNotification}
            onNavigate={onSelectRoom}
          />
        </div>
      </div>
    </div>
  )
}


// The Agents tab last picked on this device.
const AGENT_SCOPE_KEY = 'construct.agentScope'

function roomInitial(name: string): string {
  return name.trim()[0]?.toUpperCase() ?? '#'
}

function shortUserId(userId: string): string {
  return userId.replace(/^@/, '').split(':')[0]
}
