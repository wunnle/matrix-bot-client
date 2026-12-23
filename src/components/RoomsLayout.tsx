import { useLocation, useNavigate, useParams } from 'react-router-dom'
import { useCallback, useState, useEffect, useMemo, useRef, type CSSProperties } from 'react'
import * as sdk from 'matrix-js-sdk'
import { Capacitor } from '@capacitor/core'
import { App as CapacitorApp } from '@capacitor/app'
import type { AuthState } from '../types'
import RoomList from './RoomList'
import ChatView from './ChatView'
import ConnectionBanner from './ConnectionBanner'
import UpdateBanner from './UpdateBanner'
import RoomToast from './RoomToast'
import Usage from './Usage'
import Settings from './Settings'
import TabBar, { type Tab, type GaugeReading } from './TabBar'
import { STALE_MS, currentPercent, usageLevel, useMinuteClock, usePlanUsage } from '../hooks/usePlanUsage'
import { useRoomNotifications } from '../hooks/useRoomNotifications'
import { useVisualViewportVars } from '../hooks/useVisualViewport'
import { getClient, getCachedRooms, resyncNow, intentCredential } from '../lib/matrix'
import { getDictationAutoSend, setDictationAutoSend } from '../lib/clientSettings'
import { resolveRoomIdFromParam } from '../lib/roomAliases'
import { isAgentRoom } from '../lib/roomMeta'
import { startPresenceHeartbeat, setActiveRoom } from '../lib/presence'
import { clearRoomNotifications } from '../lib/clearRoomNotifications'
import { apiUrl } from '../lib/apiUrl'
import { JANE_ROOM_ID } from '../lib/voice/agents'
import { useSwipe } from '../hooks/useSwipe'
import { ONE_SIDE_QUERY, ROOM_LIST_FLOATS_QUERY } from '../lib/layoutWidths'
import { useMediaQuery } from '../hooks/useMediaQuery'
import { useRoomAgentStates } from '../hooks/useRoomAgentStates'
import { mostUrgent, type NeedsYou } from '../lib/roomAgentState'
import {
  BESIDE_PARAM, MIN_PANE_PX, MIN_PANE_SHARE, PANELS_FLOAT_IN_PANES_QUERY, ROOM_DRAG_TYPE, SPLIT_QUERY, THREE_PANES_QUERY,
  loadPaneSizes, normalizePanes, paneUrl, savePaneSizes, visitRooms, type MountedRooms, type RoomDragOut,
} from '../lib/panes'

interface Props {
  auth: AuthState
  onSignOut: () => void
}

const MAX_MOUNTED_ROOMS = 5

/** What a deep link asks the room to do on arrival: dictate, or open voice mode. */
type DeepLinkMode = 'listen' | 'voice'

// Per app launch, not per mount — see the getLaunchUrl call below.
let launchUrlConsumed = false

// The room the user last backed out of, and when. Ambient navigation (a stale
// room-intent) must not undo that. Module scope for the same reason as above:
// it is a property of the app session, not of any one mount.
let lastBack: { room: string, at: number } | null = null
const BACK_SUPPRESS_MS = 10_000

/** What ⌘\ opens beside: the room you were in last, else the latest active. */
function mostRecentOtherRoom(visited: string[], panes: string[]): string | null {
  for (let i = visited.length - 1; i >= 0; i--) {
    if (!panes.includes(visited[i])) return visited[i]
  }
  try {
    const rooms = getClient().getRooms()
      .filter((r) => r.getMyMembership() === 'join' && !panes.includes(r.roomId))
      .sort((a, b) => b.getLastActiveTimestamp() - a.getLastActiveTimestamp())
    return rooms[0]?.roomId ?? null
  } catch {
    return null
  }
}

export default function RoomsLayout({ auth, onSignOut }: Props) {
  useVisualViewportVars()
  const { roomId } = useParams<{ roomId: string }>()
  const { pathname, search } = useLocation()
  const navigate = useNavigate()
  // Split view only exists on a wide screen; below it, `beside` is ignored and
  // everything is exactly the one-room layout.
  const splitCapable = useMediaQuery(SPLIT_QUERY)
  const canDragOut = useMediaQuery('(pointer: fine)') && splitCapable
  const maxPanes = useMediaQuery(THREE_PANES_QUERY) ? 3 : 2
  const panelsFloat = useMediaQuery(PANELS_FLOAT_IN_PANES_QUERY)
  const maxPanesRef = useRef(maxPanes)
  useEffect(() => { maxPanesRef.current = maxPanes }, [maxPanes])
  const tab: Tab = pathname.startsWith('/usage') ? 'usage' : pathname.startsWith('/settings') ? 'settings' : 'chats'
  const [roomNames, setRoomNames] = useState<Record<string, string>>({})
  const [clientReady, setClientReady] = useState(false)
  // Rendered in `order`, which never reorders a mounted room: see visitRooms.
  const [mounted, setMounted] = useState<MountedRooms>({ mru: [], order: [] })
  const visitedRooms = mounted.order
  const visitedRoomsRef = useRef(mounted.mru)
  useEffect(() => { visitedRoomsRef.current = mounted.mru }, [mounted.mru])
  const [dictationAutoSend, setDictationAutoSendState] = useState(() =>
    getDictationAutoSend(auth.userId),
  )
  const roomsReady = getCachedRooms(auth.userId) !== null

  // The rooms on screen, left to right: the route's room, then each `beside`.
  // Narrowing the window past a breakpoint hides the last panes; the URL keeps
  // them, so widening it again brings them back.
  const routeRoomId = roomId
    ? resolveRoomIdFromParam(decodeURIComponent(roomId))
    : null
  const besideKey = splitCapable
    ? new URLSearchParams(search).getAll(BESIDE_PARAM).map(resolveRoomIdFromParam).join('\n')
    : ''
  const panesKey = routeRoomId
    ? normalizePanes([routeRoomId, ...(besideKey ? besideKey.split('\n') : [])], maxPanes).join('\n')
    : ''
  const panes = useMemo(() => (panesKey ? panesKey.split('\n') : []), [panesKey])
  const split = panes.length > 1
  // Which pane has the keyboard. Kept apart from the URL: focus moves far more
  // often than the pair changes, and needn't survive a reload.
  const [focusedPane, setFocusedPane] = useState(0)
  const focused = Math.min(focusedPane, Math.max(panes.length - 1, 0))
  // The focused room is what every single-room behaviour (the presence room,
  // back, the palette's "Close room") has always meant by the open room.
  const activeRoomId = panes[focused] ?? null

  // Read inside listeners that must not re-subscribe on every navigation.
  const activeRoomIdRef = useRef<string | null>(activeRoomId)
  useEffect(() => { activeRoomIdRef.current = activeRoomId }, [activeRoomId])
  const panesRef = useRef(panes)
  useEffect(() => { panesRef.current = panes }, [panes])
  const focusedRef = useRef(focused)
  useEffect(() => { focusedRef.current = focused }, [focused])
  // Rooms in the order their pane last had focus, most recent last: a full
  // split makes room by replacing the pane you've used least lately.
  const paneUseRef = useRef<string[]>([])
  useEffect(() => {
    if (!activeRoomId) return
    paneUseRef.current = [...paneUseRef.current.filter((id) => id !== activeRoomId), activeRoomId].slice(-20)
  }, [activeRoomId])

  const { notifications, toasts, dismiss, hold, respond } = useRoomNotifications(panes, clientReady, auth.userId)
  // Agents paused on you in rooms you don't have open, for the back arrow.
  const [needsYouRooms, setNeedsYouRooms] = useState<Record<string, NeedsYou>>({})
  const needsYouElsewhere = mostUrgent(Object.keys(needsYouRooms).filter((id) => !panes.includes(id)).map((id) => needsYouRooms[id]))
  const paneStates = useRoomAgentStates(clientReady && split, split ? panes : [], auth.userId)

  useEffect(() => {
    setDictationAutoSendState(getDictationAutoSend(auth.userId))
  }, [auth.userId])

  // getRoomName reads the live room object, but nothing re-renders this
  // component when a name changes — so a rename only appeared after navigating
  // away and back. Mirror it into state instead.
  useEffect(() => {
    if (!clientReady) return
    let client: ReturnType<typeof getClient>
    try { client = getClient() } catch { return }

    const onName = (room: sdk.Room) => {
      setRoomNames((prev) => (prev[room.roomId] === room.name ? prev : { ...prev, [room.roomId]: room.name }))
    }

    client.on(sdk.RoomEvent.Name, onName)
    return () => { client.off(sdk.RoomEvent.Name, onName) }
  }, [clientReady])

  // An agent room the bot has left is finished: it can never answer again.
  // Leave it too, so it disappears from the grid instead of lingering as a
  // room only you are still in, and step back to the list if it is open.
  useEffect(() => {
    if (!clientReady) return
    let client: ReturnType<typeof getClient>
    try { client = getClient() } catch { return }

    const reapIfFinished = (roomId: string) => {
      const room = client.getRoom(roomId)
      if (!room || room.getMyMembership() !== 'join') return
      if (!isAgentRoom(client, roomId)) return
      // Only when nobody else is left — a human joining the room shouldn't
      // trigger this when they later leave.
      const others = room.getMembersWithMembership('join').filter((m) => m.userId !== auth.userId)
      if (others.length > 0) return

      // In a split only its pane closes; the focused index clamps itself.
      if (panesRef.current.includes(roomId)) {
        const rest = panesRef.current.filter((id) => id !== roomId)
        navigate(rest.length ? paneUrl(rest) : '/', { replace: true })
      }
      client.leave(roomId).catch(() => {})
    }

    // The bot's leave lands as a live event only if we were running to see it.
    // End a room with the app closed and that event arrives folded into the
    // next initial sync, so sweep what we already have before listening.
    for (const room of client.getRooms()) reapIfFinished(room.roomId)

    const onMembership = (_event: sdk.MatrixEvent, member: sdk.RoomMember) => {
      if (member.userId === auth.userId) return
      if (member.membership !== 'leave' && member.membership !== 'ban') return
      reapIfFinished(member.roomId)
    }

    client.on(sdk.RoomMemberEvent.Membership, onMembership)
    return () => { client.off(sdk.RoomMemberEvent.Membership, onMembership) }
  }, [clientReady, auth.userId, navigate])

  const onDictationAutoSendChange = useCallback((value: boolean) => {
    setDictationAutoSendState(value)
    setDictationAutoSend(auth.userId, value)
  }, [auth.userId])

  // Every pane is mounted; most recently used last, the focused one last of all.
  useEffect(() => {
    if (!activeRoomId || !clientReady) return
    const want = [...panes.filter((id) => id !== activeRoomId), activeRoomId]
    setMounted((prev) => visitRooms(prev, want, MAX_MOUNTED_ROOMS))
  }, [activeRoomId, panes, clientReady])

  function getRoomName(id: string): string {
    try {
      return getClient().getRoom(id)?.name ?? roomNames[id] ?? id
    } catch {
      return roomNames[id] ?? id
    }
  }

  // Whether the floating room list is out (see listFloats).
  const [listOpen, setListOpen] = useState(false)
  // `eventId`: scroll to and flash that message once the room is open (⌘K hits).
  // In a split, a room you pick goes into the focused pane (or, if it is
  // already in one, focuses that pane); the other pane stays.
  const handleSelectRoom = useCallback((id: string, name: string, eventId?: string) => {
    setListOpen(false)
    setRoomNames((prev) => (prev[id] === name ? prev : { ...prev, [id]: name }))
    lastBack = null
    const current = panesRef.current
    if (current.length > 1) {
      const at = current.indexOf(id)
      const target = at >= 0 ? at : focusedRef.current
      setFocusedPane(target)
      if (at >= 0 && !eventId) return
      const next = [...current]
      next[target] = id
      navigate(paneUrl(next, eventId ? new URLSearchParams({ event: eventId }) : undefined))
      return
    }
    navigate(`/rooms/${encodeURIComponent(id)}${eventId ? `?event=${encodeURIComponent(eventId)}` : ''}`)
  }, [navigate])

  // Put a room in pane `index` (one past the end adds a pane). A room already
  // in another pane moves rather than showing twice.
  const placeInPane = useCallback((index: number, id: string) => {
    const current = panesRef.current
    if (current.length === 0) { navigate(paneUrl([id])); return }
    lastBack = null
    const next = current.filter((p) => p !== id)
    if (index < next.length) next[index] = id
    else next.push(id)
    const panesNext = normalizePanes(next, maxPanesRef.current)
    if (panesNext.join('\n') !== current.join('\n')) navigate(paneUrl(panesNext))
    setFocusedPane(Math.max(panesNext.indexOf(id), 0))
  }, [navigate])

  // ⌘-click: open beside. With every pane taken, it replaces the one used
  // least recently (never the focused one).
  const openBeside = useCallback((id: string, name: string) => {
    setRoomNames((prev) => (prev[id] === name ? prev : { ...prev, [id]: name }))
    const current = panesRef.current
    if (current.includes(id)) { setFocusedPane(current.indexOf(id)); return }
    if (current.length === 0) { handleSelectRoom(id, name); return }
    let index = current.length
    if (current.length >= maxPanesRef.current) {
      const used = paneUseRef.current
      const candidates = current
        .slice(0, maxPanesRef.current)
        .map((room, i) => ({ i, at: used.indexOf(room) }))
        .filter(({ i }) => i !== focusedRef.current)
      candidates.sort((a, b) => a.at - b.at)
      index = candidates[0]?.i ?? current.length - 1
    }
    placeInPane(index, id)
  }, [handleSelectRoom, placeInPane])

  const closePane = useCallback((id: string) => {
    const current = panesRef.current
    const at = current.indexOf(id)
    if (at < 0) return
    const next = current.filter((p) => p !== id)
    lastBack = { room: id, at: Date.now() }
    navigate(next.length ? paneUrl(next) : '/rooms', { replace: true })
    const f = focusedRef.current
    setFocusedPane(Math.max(0, Math.min(f > at ? f - 1 : f, next.length - 1)))
  }, [navigate])

  const maximizePane = useCallback((id: string) => {
    navigate(paneUrl([id]), { replace: true })
    setFocusedPane(0)
  }, [navigate])

  // Focus a pane and hand its composer the keyboard.
  const focusPane = useCallback((index: number) => {
    setFocusedPane(index)
    requestAnimationFrame(() => {
      document.querySelector<HTMLTextAreaElement>(`[data-pane="${index}"] .input-row textarea`)?.focus()
    })
  }, [])

  // Backing out of a room is a decision; nothing may undo it silently. The
  // room-intent slot lives in serverless module state, so a POST and the GET
  // that clears it can land on different instances and leave a live intent
  // behind — which then re-enters the room you just left, on the very next
  // foreground, and reads as "back does nothing".
  const suppressedByBack = useCallback((room: string) => {
    return lastBack !== null && lastBack.room === room && Date.now() - lastBack.at < BACK_SUPPRESS_MS
  }, [])

  // The Usage tab's icon is a live gauge of the Claude session window. A stale
  // reading (bot quiet for an hour) falls back to the plain icon rather than
  // showing a number that may no longer be true.
  let usageClient: sdk.MatrixClient | null = null
  if (clientReady) {
    try { usageClient = getClient() } catch { /* not started */ }
  }
  const planUsage = usePlanUsage(usageClient)
  const now = useMinuteClock()
  let gauge: GaugeReading | null = null
  if (planUsage?.session && now - planUsage.fetchedAt <= STALE_MS) {
    const used = currentPercent(planUsage.session, now)
    gauge = { used: Math.min(used, 100) / 100, level: usageLevel(used) }
  }

  // Tabs keep their place like iOS: coming back to Chats reopens the room the
  // sidebar layout had open. Replace, not push — back should leave the screen,
  // not replay tab taps.
  const lastChatsPath = useRef('/rooms')
  // With the query, so coming back keeps a split.
  useEffect(() => {
    if (tab !== 'chats') return
    const beside = new URLSearchParams(search).getAll(BESIDE_PARAM)
    lastChatsPath.current = beside.length && routeRoomId ? paneUrl([routeRoomId, ...beside]) : pathname
  }, [tab, pathname, search, routeRoomId])
  const handleSelectTab = useCallback((next: Tab) => {
    if (next === tab) {
      if (next === 'chats' && activeRoomIdRef.current) navigate('/rooms', { replace: true })
      return
    }
    navigate(next === 'chats' ? lastChatsPath.current : `/${next}`, { replace: true })
  }, [tab, navigate])

  // The palette's tab actions: go there, but unlike re-tapping the tab, never
  // close the open room on the way.
  const switchTab = useCallback((next: Tab) => {
    if (next !== tab) handleSelectTab(next)
  }, [tab, handleSelectTab])

  // A room's own back (← or leaving it) closes just its pane in a split; with
  // no room given (the palette's "Close room"), the focused one.
  const handleBack = useCallback((id?: string) => {
    if (panesRef.current.length > 1) {
      closePane(id ?? panesRef.current[focusedRef.current])
      return
    }
    if (activeRoomIdRef.current) lastBack = { room: activeRoomIdRef.current, at: Date.now() }
    navigate('/rooms', { replace: true })
  }, [navigate, closePane])
  const closeFocusedRoom = useCallback(() => handleBack(), [handleBack])

  // On half an iPad the room list floats over the open room: ← or a swipe from
  // the left edge brings it in; picking a room, a tap beside it or a swipe back
  // puts it away.
  const listFloats = useMediaQuery(ROOM_LIST_FLOATS_QUERY)
  const listShown = listOpen && listFloats && !!activeRoomId
  // On an iPad mini's full width, the list and the open room's side panel take
  // turns instead: opening either puts the other away, and closing the panel
  // brings the list back unless it was swiped away itself.
  const oneSide = useMediaQuery(ONE_SIDE_QUERY)
  const [panelOpen, setPanelOpen] = useState(false)
  const [listDismissed, setListDismissed] = useState(false)
  const panelTakesTurns = oneSide && !split
  const listAway = oneSide && !!activeRoomId && (listDismissed || (panelTakesTurns && panelOpen))
  const showRoomList = useCallback(() => {
    // The keyboard would otherwise stay up over the list.
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
    setListOpen(true)
    setListDismissed(false)
    setPanelOpen(false)
  }, [])
  const hideRoomList = useCallback(() => setListOpen(false), [])
  const listSwipe = useSwipe((direction) => { if (direction === 'left') hideRoomList() })
  // Not when the finger was carrying a room, which is put down before this runs.
  const touchCarried = useRef(false)
  const dismissSwipe = useSwipe((direction) => { if (direction === 'left' && !touchCarried.current) setListDismissed(true) })
  const listDismissSwipe = {
    ...dismissSwipe,
    onTouchStart: (e: React.TouchEvent) => { touchCarried.current = false; dismissSwipe.onTouchStart(e) },
  }
  const [listRoom, setListRoom] = useState(activeRoomId)
  if (listRoom !== activeRoomId) {
    setListRoom(activeRoomId)
    setListOpen(false)
  }

  const fetchIntent = useCallback(() => {
    const secret = intentCredential()
    if (!secret) return
    fetch(apiUrl('/api/room-intent'), { headers: { 'x-intent-secret': secret } })
      .then(r => r.json())
      .then(({ room, action, text }: { room: string | null, action: string | null, text: string | null }) => {
        if (!room) return
        if (suppressedByBack(room)) return
        const name = getClient().getRoom(room)?.name ?? room
        setRoomNames(prev => ({ ...prev, [room]: name }))
        const ts = Date.now()
        const query = action === 'voice' ? `?listen=${ts}` : action === 'camera' ? `?camera=${ts}` : action === 'send' && text ? `?send=${encodeURIComponent(text)}` : ''
        navigate(`/rooms/${encodeURIComponent(room)}${query}`, { replace: true })
      })
      .catch(() => {})
  }, [navigate, suppressedByBack])

  const handleReady = useCallback(() => {
    setClientReady(true)
    if (roomId) return
    fetchIntent()
  }, [roomId, fetchIntent])

  // Report foreground presence so the gateway can skip notifying a phone for a
  // message already on screen in whichever client you're using.
  useEffect(() => startPresenceHeartbeat(), [])
  useEffect(() => { setActiveRoom(activeRoomId, panes) }, [activeRoomId, panes])

  // Opening a room, or coming back to the app on one, clears its
  // notifications from this device — each pane's, in a split.
  useEffect(() => {
    if (panes.length === 0) return
    const clear = () => {
      if (document.visibilityState !== 'visible') return
      for (const id of panes) void clearRoomNotifications(id)
    }
    clear()
    document.addEventListener('visibilitychange', clear)
    return () => document.removeEventListener('visibilitychange', clear)
  }, [panes])

  // ⌘\ adds a pane (the most recent other room) until the split is full, then
  // goes back to the focused room alone; ⌘1–⌘3 focus a
  // pane; ⌘W closes the focused one. Only where a split can show, and only on
  // Chats. A desktop browser keeps ⌘W (and ⌘1–9) for its tabs; the Mac app
  // and an installed PWA hand them over.
  useEffect(() => {
    if (!splitCapable || tab !== 'chats') return
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey || e.repeat || e.isComposing) return
      const current = panesRef.current
      if (e.key === '\\' || e.code === 'Backslash') {
        if (current.length === 0) return
        e.preventDefault()
        if (current.length >= maxPanesRef.current) { maximizePane(current[focusedRef.current]); return }
        const other = mostRecentOtherRoom(visitedRoomsRef.current, current)
        if (other) openBeside(other, getClient().getRoom(other)?.name ?? other)
        return
      }
      if (current.length > 1 && /^[1-9]$/.test(e.key)) {
        const i = Number(e.key) - 1
        if (i >= current.length) return
        e.preventDefault()
        focusPane(i)
        return
      }
      if (current.length > 1 && e.key.toLowerCase() === 'w') {
        e.preventDefault()
        closePane(current[focusedRef.current])
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [splitCapable, tab, maximizePane, openBeside, focusPane, closePane])

  // Pane widths: shares of the split area, remembered per device.
  // A two-way split and a three-way one each keep their own widths.
  const [sizesByCount, setSizesByCount] = useState<Record<number, number[]>>(() => ({
    2: loadPaneSizes(2),
    3: loadPaneSizes(3),
  }))
  const paneSizes = useMemo(
    () => sizesByCount[panes.length] ?? panes.map(() => 1 / panes.length),
    [sizesByCount, panes],
  )
  const setPaneSizes = useCallback((sizes: number[]) => {
    setSizesByCount((prev) => ({ ...prev, [sizes.length]: sizes }))
  }, [])
  const mainRef = useRef<HTMLElement>(null)
  const startDividerDrag = useCallback((index: number, e: React.PointerEvent<HTMLDivElement>) => {
    const main = mainRef.current
    if (!main) return
    e.preventDefault()
    const handle = e.currentTarget
    handle.setPointerCapture(e.pointerId)
    const rect = main.getBoundingClientRect()
    const start = paneSizes.slice(0, index).reduce((a, b) => a + b, 0)
    const pair = paneSizes[index] + paneSizes[index + 1]
    const narrowest = Math.min(Math.max(MIN_PANE_SHARE, MIN_PANE_PX / rect.width), pair / 2)
    let latest = paneSizes
    document.documentElement.classList.add('pane-resizing')
    const onMove = (ev: PointerEvent) => {
      const at = (ev.clientX - rect.left) / rect.width - start
      const left = Math.min(Math.max(at, narrowest), pair - narrowest)
      latest = paneSizes.map((s, i) => (i === index ? left : i === index + 1 ? pair - left : s))
      setPaneSizes(latest)
    }
    const onUp = () => {
      handle.removeEventListener('pointermove', onMove)
      handle.removeEventListener('pointerup', onUp)
      handle.removeEventListener('pointercancel', onUp)
      document.documentElement.classList.remove('pane-resizing')
      savePaneSizes(latest)
    }
    handle.addEventListener('pointermove', onMove)
    handle.addEventListener('pointerup', onUp)
    handle.addEventListener('pointercancel', onUp)
  }, [paneSizes, setPaneSizes])
  const resetPaneSizes = useCallback(() => {
    const even = paneSizes.map(() => 1 / paneSizes.length)
    setPaneSizes(even)
    savePaneSizes(even)
  }, [paneSizes, setPaneSizes])

  // A room dragged from the list onto the chat area: the half (or pane) it is
  // over says where it goes. Over the right half of a single room, "Open beside";
  // over the right half of the last pane while there is room for one more, too.
  const [dropTarget, setDropTarget] = useState<number | null>(null)
  const canAddPane = split && panes.length < maxPanes
  const dropIndexAt = (clientX: number): number => {
    const main = mainRef.current
    if (!main) return 0
    const current = panesRef.current
    if (current.length === 0) return 0
    if (current.length === 1) {
      const rect = main.getBoundingClientRect()
      return clientX > rect.left + rect.width / 2 ? 1 : 0
    }
    const last = current.length - 1
    for (let i = 0; i < current.length; i++) {
      const el = main.querySelector<HTMLElement>(`[data-pane="${i}"]`)
      const r = el?.getBoundingClientRect()
      if (!r) continue
      if (i === last && current.length < maxPanesRef.current && clientX > r.left + r.width / 2) return current.length
      if (clientX < r.right) return i
    }
    return last
  }
  // The overlay's zones, as [pane index, flex share]: the panes, the last
  // halved when a new pane can go beside it.
  const dropZones: [number, number][] = !split
    ? (activeRoomId ? [[0, 1], [1, 1]] : [[0, 1]])
    : panes.flatMap((_, i): [number, number][] => {
        const share = paneSizes[i] ?? 1
        return canAddPane && i === panes.length - 1 ? [[i, share / 2], [i + 1, share / 2]] : [[i, share]]
      })
  const isRoomDrag = (e: React.DragEvent) => canDragOut && e.dataTransfer.types.includes(ROOM_DRAG_TYPE)
  const onMainDragOver = (e: React.DragEvent) => {
    if (!isRoomDrag(e)) return
    e.preventDefault()
    e.dataTransfer.dropEffect = 'copy'
    const index = dropIndexAt(e.clientX)
    if (index !== dropTarget) setDropTarget(index)
  }
  const onMainDragLeave = (e: React.DragEvent) => {
    if (dropTarget === null) return
    if (e.relatedTarget instanceof Node && mainRef.current?.contains(e.relatedTarget)) return
    setDropTarget(null)
  }
  const onMainDrop = (e: React.DragEvent) => {
    if (!isRoomDrag(e)) return
    e.preventDefault()
    const id = e.dataTransfer.getData(ROOM_DRAG_TYPE)
    const index = dropIndexAt(e.clientX)
    setDropTarget(null)
    if (id) placeInPane(index, id)
  }
  // The same, for a room carried out of the list by a finger. It is moved by
  // hand: a render per touchmove would redraw every room on screen.
  const [carried, setCarried] = useState<{ roomId: string; name: string; avatar?: string } | null>(null)
  const carriedRef = useRef<HTMLDivElement | null>(null)
  const carriedAt = useRef('')
  const isOverMain = (x: number, y: number) => {
    const r = mainRef.current?.getBoundingClientRect()
    return !!r && x >= r.left && x <= r.right && y >= r.top && y <= r.bottom
  }
  const putDown = () => { setCarried(null); setDropTarget(null) }
  const dragOut: RoomDragOut = {
    move(room, x, y, onlyOverChat) {
      touchCarried.current = true
      const over = isOverMain(x, y)
      carriedAt.current = `translate(${x}px, ${y}px)`
      if (carriedRef.current) carriedRef.current.style.transform = carriedAt.current
      const shown = over || !onlyOverChat
      setCarried((prev) => (shown ? (prev?.roomId === room.roomId ? prev : room) : null))
      setDropTarget(over ? dropIndexAt(x) : null)
      return over
    },
    drop(roomId, x, y) {
      putDown()
      if (!isOverMain(x, y)) return false
      placeInPane(dropIndexAt(x), roomId)
      return true
    },
    cancel: putDown,
  }
  // A drag that ends anywhere else (Escape, dropped outside) clears the overlay.
  useEffect(() => {
    if (dropTarget === null) return
    const clear = () => setDropTarget(null)
    window.addEventListener('dragend', clear)
    window.addEventListener('drop', clear)
    return () => {
      window.removeEventListener('dragend', clear)
      window.removeEventListener('drop', clear)
    }
  }, [dropTarget])

  useEffect(() => {
    if (!clientReady) return
    // On foreground, force a sync catch-up before anything else: iOS suspended
    // the WebView (killing the /sync long-poll), so without this the app shows
    // stale cached state for seconds while the SDK waits out its backoff.
    // Hooked to both signals — appStateChange is the reliable native one,
    // visibilitychange also fires for web/tab cases.
    const onForeground = () => { resyncNow(); fetchIntent() }
    const onVisible = () => {
      if (document.visibilityState === 'visible') onForeground()
    }
    document.addEventListener('visibilitychange', onVisible)
    const sub = CapacitorApp.addListener('appStateChange', ({ isActive }) => {
      if (isActive) onForeground()
    })
    return () => {
      document.removeEventListener('visibilitychange', onVisible)
      void sub.then((s) => s.remove())
    }
  }, [clientReady, fetchIntent])

  // Native deep links:
  // - construct://listen?room=... from the Control Center "Listen" control.
  // - construct://voice?room=... from the Action Button (ListenInLobbyIntent),
  //   always opened in Jane's room (BEN-396), whatever room it names,
  //   which has already started the mic natively (VoicePreroll.swift).
  // - construct://room?room=... from notification taps.
  // The listener attaches immediately (a cold launch from the control can
  // deliver the URL before the client is ready); the navigation is queued
  // in pendingDeepLinkRef and applied once clientReady flips true.
  const pendingDeepLinkRef = useRef<{ room: string, mode?: DeepLinkMode } | null>(null)
  const clientReadyRef = useRef(false)
  clientReadyRef.current = clientReady

  const goToRoom = useCallback((room: string, mode?: DeepLinkMode) => {
    // ChatView acts on the param once and strips it; the timestamp is what
    // makes a second press of the same control a new navigation.
    const query = mode ? `?${mode}=${Date.now()}` : ''
    // A deep link is a deliberate tap, so it overrides the back suppression.
    lastBack = null
    // Replace whatever we launched into with the room list, then push the room
    // on top: back from a notification tap lands on the list instead of
    // dropping straight out of the app.
    navigate('/rooms', { replace: true })
    navigate(`/rooms/${encodeURIComponent(room)}${query}`)
  }, [navigate])

  useEffect(() => {
    if (!Capacitor.isNativePlatform()) return

    const handleUrl = (url: string) => {
      const match = url.match(/^construct:\/\/(listen|room|voice)\?room=([^&]+)/)
      if (!match) return
      const action = match[1]!
      // The Action Button's voice link names the Lobby (native LobbyRoom.id);
      // voice's home is Jane's room now (BEN-396), without a native rebuild.
      const room = action === 'voice' ? JANE_ROOM_ID : decodeURIComponent(match[2]!)
      const mode = action === 'room' ? undefined : (action as DeepLinkMode)
      // Ready → navigate now (warm); otherwise queue for the drain effect (cold).
      if (clientReadyRef.current) goToRoom(room, mode)
      else pendingDeepLinkRef.current = { room, mode }
    }

    const sub = CapacitorApp.addListener('appUrlOpen', ({ url }) => handleUrl(url))
    // getLaunchUrl() keeps returning the URL the app was launched with for the
    // whole process lifetime, so any remount of this component would re-consume
    // it and throw you back into the launch room. The layout no longer remounts
    // on list ↔ room transitions, but keep the guard: it is what makes that
    // safe rather than a routing detail nobody may ever change back.
    if (!launchUrlConsumed) {
      launchUrlConsumed = true
      CapacitorApp.getLaunchUrl().then((launch) => {
        if (launch?.url) handleUrl(launch.url)
      }).catch(() => {})
    }
    return () => {
      sub.then((h) => h.remove())
    }
  }, [goToRoom])

  useEffect(() => {
    if (!clientReady || !pendingDeepLinkRef.current) return
    const { room, mode } = pendingDeepLinkRef.current
    pendingDeepLinkRef.current = null
    goToRoom(room, mode)
  }, [clientReady, goToRoom])

  return (
    <div className={`layout ${activeRoomId ? 'room-open' : ''}${listShown ? ' room-list-open' : ''}${listAway ? ' room-list-away' : ''}`}>
      <UpdateBanner />
      <ConnectionBanner />
      {activeRoomId && toasts.length > 0 && (
        <RoomToast
          toasts={toasts}
          onDismiss={dismiss}
          onNavigate={handleSelectRoom}
          onHold={hold}
          onRespond={respond}
        />
      )}
      <div className="layout-body">
        <aside className="sidebar" {...(listShown ? listSwipe : oneSide && activeRoomId ? listDismissSwipe : undefined)}>
          {/* The room list stays mounted behind the other tabs: it is what
              starts the client and holds the sync listeners. */}
          <div className="tab-pane" hidden={tab !== 'chats'}>
            <RoomList
              auth={auth}
              activeRoomId={activeRoomId}
              onSelectRoom={handleSelectRoom}
              onReady={handleReady}
              notifications={notifications}
              onDismissNotification={dismiss}
              onSelectTab={switchTab}
              onCloseRoom={closeFocusedRoom}
              activeRoomIds={panes}
              paneRooms={split ? panes : undefined}
              onOpenBeside={canDragOut ? openBeside : undefined}
              dragOut={splitCapable ? dragOut : undefined}
              onNeedsYouChange={setNeedsYouRooms}
            />
          </div>
          {tab === 'usage' && <Usage />}
          {tab === 'settings' && (
            <Settings
              auth={auth}
              clientReady={clientReady}
              dictationAutoSend={dictationAutoSend}
              onDictationAutoSendChange={onDictationAutoSendChange}
              onSignOut={onSignOut}
            />
          )}
          <TabBar active={tab} onSelect={handleSelectTab} gauge={gauge} />
        </aside>
        {carried && (
          <div
            className="room-carried"
            ref={(el) => { carriedRef.current = el; if (el) el.style.transform = carriedAt.current }}
            aria-hidden
          >
            <div className="room-carried-card">
              {carried.avatar ? <img src={carried.avatar} alt="" /> : <span className="room-carried-letter">{carried.name.trim()[0]?.toUpperCase() ?? '#'}</span>}
              <span className="room-carried-name">{carried.name}</span>
            </div>
          </div>
        )}
        <div className="room-list-backdrop" onClick={hideRoomList} aria-hidden="true" />

        <main
          ref={mainRef}
          className={`main${split ? ' main--split' : ''}`}
          onDragOver={canDragOut ? onMainDragOver : undefined}
          onDragLeave={canDragOut ? onMainDragLeave : undefined}
          onDrop={canDragOut ? onMainDrop : undefined}
        >
          {/* Mounted rooms stay in MRU order in the DOM, so opening or swapping
              a pane never remounts a ChatView; `order` lays the panes out. */}
          {visitedRooms.map((id) => {
            const pane = panes.indexOf(id)
            if (!split) {
              return (
                <div key={id} style={{ display: id === activeRoomId ? 'contents' : 'none' }}>
                  <ChatView
                    roomId={id}
                    isActive={id === activeRoomId}
                    roomName={getRoomName(id)}
                    userId={auth.userId}
                    onBack={handleBack}
                    onShowRooms={listFloats || oneSide ? showRoomList : undefined}
                    panelOpen={panelTakesTurns ? panelOpen : undefined}
                    onPanelOpen={setPanelOpen}
                    needsYouElsewhere={id === activeRoomId ? needsYouElsewhere : undefined}
                    dictationAutoSend={dictationAutoSend}
                  />
                </div>
              )
            }
            const style: CSSProperties = pane < 0
              ? { display: 'none' }
              : { order: pane * 2, flex: `${paneSizes[pane] ?? 1} 1 0px` }
            return (
              <div
                key={id}
                className={pane < 0 ? undefined : `pane${pane === focused ? ' pane--focused' : ''}`}
                data-pane={pane < 0 ? undefined : pane}
                style={style}
                onPointerDownCapture={pane < 0 || pane === focused ? undefined : () => setFocusedPane(pane)}
                onFocusCapture={pane < 0 || pane === focused ? undefined : () => setFocusedPane(pane)}
              >
                <ChatView
                  roomId={id}
                  isActive={pane >= 0}
                  isFocused={pane === focused}
                  roomName={getRoomName(id)}
                  userId={auth.userId}
                  onBack={handleBack}
                  onShowRooms={oneSide ? showRoomList : undefined}
                  dictationAutoSend={dictationAutoSend}
                  paneIndex={pane < 0 ? undefined : pane}
                  panelFloats={panelsFloat}
                  paneStatus={pane < 0 ? undefined : paneStates[id]}
                  onPaneMaximize={maximizePane}
                  onPaneClose={closePane}
                />
              </div>
            )
          })}
          {split && panes.slice(1).map((_, i) => (
            <div
              key={`divider-${i}`}
              className="pane-divider"
              style={{ order: i * 2 + 1 }}
              role="separator"
              aria-orientation="vertical"
              aria-label="Resize panes"
              title="Drag to resize · double-click to even out"
              onPointerDown={(e) => startDividerDrag(i, e)}
              onDoubleClick={resetPaneSizes}
            />
          ))}
          {dropTarget !== null && (
            <div className={`pane-drop${split ? ' pane-drop--split' : ''}${carried ? ' pane-drop--carried' : ''}`} aria-hidden>
              {dropZones.map(([i, share]) => {
                const beside = i === panes.length || (!split && i === 1)
                return (
                  <div
                    key={i}
                    className={`pane-drop-zone${i === dropTarget ? ' pane-drop-zone--on' : ''}`}
                    style={{ flex: `${share} 1 0px` }}
                  >
                    {i === dropTarget && (
                      <span className="pane-drop-label">
                        <span className="material-symbols-outlined" aria-hidden>{split || beside ? 'vertical_split' : 'open_in_browser'}</span>
                        {beside ? 'Open beside' : split ? `Open in pane ${i + 1}` : 'Open here'}
                      </span>
                    )}
                  </div>
                )
              })}
            </div>
          )}
          {!activeRoomId && (
            roomsReady ? (
              <div className="empty-state">
                <div className="empty-icon">💬</div>
                <p>Select a room to start chatting</p>
              </div>
            ) : (
              <div className="empty-state">
                <div className="loading-dots"><span /><span /><span /></div>
              </div>
            )
          )}
          {activeRoomId && !clientReady && visitedRooms.length === 0 && (
            <div className="empty-state">
              <div className="loading-dots"><span /><span /><span /></div>
            </div>
          )}
        </main>
      </div>
    </div>
  )
}
