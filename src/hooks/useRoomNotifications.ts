import { useState, useEffect, useRef, useCallback } from 'react'
import * as sdk from 'matrix-js-sdk'
import type { IRoomTimelineData } from 'matrix-js-sdk'
import { getClient, getRoomUnreadCount, isThinkingMessage, recentEvents } from '../lib/matrix'
import { parseActions } from '../lib/actions'
import { approvalAnswer } from '../lib/approval'
import { threadRelation } from '../lib/threads'

// How long a toast stays up. One offering [[pills]] is waiting on an answer,
// so it gets long enough to actually be answered. Approvals have no timer at
// all: one that scrolls away unseen times out as a denial.
const TOAST_TTL_MS = 4000
const TOAST_TTL_ACTIONS_MS = 30_000
// Only a message that just arrived pops a toast. The catch-up /sync after a
// reload or a foreground delivers everything missed as "live" events too, and
// toasting those buries the screen; they go to the notification center only.
const TOAST_MAX_AGE_MS = 60_000

const FENCE = /```([^\n`]*)\n?([\s\S]*?)(?:```|$)/g

function toastBody(raw: string): string {
  const text = raw.replace(/```[\s\S]*?```/g, '[code]')
  const firstLine = text.split('\n').map(l => l.trim()).find(l => l.length > 0) ?? text.trim()
  return firstLine.slice(0, 120)
}

/** The toast's richer view of a message: a few lines of prose, the first code
    block as a snippet, and the [[CTA]] buttons. */
function toastParts(raw: string): Pick<RoomNotification, 'lines' | 'code' | 'actions'> {
  const { text, actions } = parseActions(raw)
  FENCE.lastIndex = 0
  const fence = FENCE.exec(text)
  const code = fence
    ? fence[2].replace(/\n+$/, '').split('\n').slice(0, 4).join('\n')
    : undefined
  const lines = text
    .replace(FENCE, '')
    .split('\n')
    .map(l => l.trim())
    .filter(Boolean)
    .slice(0, 3)
    .map(l => l.slice(0, 160))
  return { lines, code: code || undefined, actions: actions.slice(0, 3) }
}

/** An agent asking to run a tool: the bot posts these with a 🔐 heading, plus
    the full change as com.construct.approval when the card clips it. */
function approvalInfo(content: Record<string, unknown>, body: string): RoomNotification['approval'] {
  const full = content['com.construct.approval'] as { lines?: unknown } | undefined
  if (!full && !body.trimStart().startsWith('🔐 Approve')) return undefined
  const lines = Number(full?.lines)
  return { lines: Number.isFinite(lines) && lines > 0 ? lines : undefined }
}

function toNotification(room: sdk.Room, event: sdk.MatrixEvent, receivedAt: number): RoomNotification | null {
  const content = event.getContent()
  // Machine messages are plumbing, not someone talking.
  if (content?.['com.construct.machine']) return null
  // Nor are tool lines — and one arriving behind an approval card must not
  // replace that card's toast. The body check below only catches the old
  // plain-text format; this catches the structured one whatever its wording.
  if (Array.isArray(content?.['com.construct.tool_progress'])) return null
  const body = content?.body as string | undefined
  if (!body || isThinkingMessage(body)) return null
  const sender = event.getSender() ?? ''
  const member = room.getMember(sender)
  const rel = event.getRelation()
  return {
    roomId: room.roomId,
    threadId: rel?.rel_type === 'm.thread' ? rel.event_id : undefined,
    eventId: event.getId() ?? `${room.roomId}-${receivedAt}`,
    roomName: room.name,
    senderName: member?.name ?? sender.split(':')[0].replace('@', ''),
    body: toastBody(body),
    ...toastParts(body),
    approval: approvalInfo(content, body),
    avatarMxc: room.getMxcAvatarUrl() ?? undefined,
    receivedAt,
  }
}

function notifFromRoom(room: sdk.Room, userId: string): RoomNotification | null {
  const lastMsg = recentEvents(room).findLast(
    e => (e.getType() === 'm.room.message') && !e.isDecryptionFailure() && e.getSender() !== userId
  )
  if (!lastMsg) return null
  return toNotification(room, lastMsg, lastMsg.getTs())
}

export interface RoomNotification {
  roomId: string
  /** Root of the thread the message is in, if it is in one. */
  threadId?: string
  eventId: string
  roomName: string
  senderName: string
  /** One-line summary, for the sidebar notification center. */
  body: string
  /** Up to three lines of prose for the toast, [[CTA]] markers removed. */
  lines: string[]
  /** First few lines of the message's first code block. */
  code?: string
  /** [[CTA]] labels, sent back verbatim when tapped. */
  actions: string[]
  /** Set when this is a tool-approval request. */
  approval?: { lines?: number }
  avatarMxc?: string
  receivedAt: number
}

/** activeRoomIds: every room on screen — one, or each pane of a split. */
export function useRoomNotifications(activeRoomIds: string[], clientReady: boolean, userId: string) {
  // A stable key, so a new array with the same rooms re-runs nothing.
  const activeKey = activeRoomIds.join('\n')
  const [notifications, setNotifications] = useState<RoomNotification[]>([])
  const [toastRoomIds, setToastRoomIds] = useState<Set<string>>(new Set())
  const toastTimers = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map())
  const activeRoomIdsRef = useRef(activeRoomIds)
  const notificationsRef = useRef(notifications)
  useEffect(() => { notificationsRef.current = notifications }, [notifications])
  // Rooms whose toast just sent an answer. Its echo must not clear the toast
  // mid-checkmark; the card dismisses itself once it has shown it.
  const answeringRef = useRef<Set<string>>(new Set())
  const toastRoomIdsRef = useRef(toastRoomIds)
  useEffect(() => { toastRoomIdsRef.current = toastRoomIds }, [toastRoomIds])

  useEffect(() => { activeRoomIdsRef.current = activeKey ? activeKey.split('\n') : [] }, [activeKey])

  const clearTimer = useCallback((roomId: string) => {
    const t = toastTimers.current.get(roomId)
    if (t) { clearTimeout(t); toastTimers.current.delete(roomId) }
  }, [])

  const hideToast = useCallback((roomId: string) => {
    clearTimer(roomId)
    setToastRoomIds(prev => {
      if (!prev.has(roomId)) return prev
      const s = new Set(prev); s.delete(roomId); return s
    })
  }, [clearTimer])

  /** (Re)start the auto-hide timer for a room's toast. Approvals get none. */
  const armTimer = useCallback((n: RoomNotification) => {
    clearTimer(n.roomId)
    if (n.approval) return
    const ms = n.actions.length ? TOAST_TTL_ACTIONS_MS : TOAST_TTL_MS
    toastTimers.current.set(n.roomId, setTimeout(() => hideToast(n.roomId), ms))
  }, [clearTimer, hideToast])

  // Seed from existing unread rooms on initial ready
  useEffect(() => {
    if (!clientReady) return
    let client: ReturnType<typeof getClient>
    try { client = getClient() } catch { return }

    const initial: RoomNotification[] = []
    for (const room of client.getRooms()) {
      if (activeRoomIdsRef.current.includes(room.roomId)) continue
      if (getRoomUnreadCount(room, userId) === 0) continue
      const n = notifFromRoom(room, userId)
      if (n) initial.push(n)
    }
    // Sort oldest first so newest appears at bottom
    initial.sort((a, b) => a.receivedAt - b.receivedAt)
    setNotifications(initial)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clientReady])

  // Clear notification when its room comes on screen
  useEffect(() => {
    if (!activeKey) return
    const ids = activeKey.split('\n')
    setNotifications(prev => prev.some(n => ids.includes(n.roomId)) ? prev.filter(n => !ids.includes(n.roomId)) : prev)
    for (const id of ids) hideToast(id)
  }, [activeKey, hideToast])

  // Dismiss = remove notification + send read receipt so badge clears too
  const dismiss = useCallback((roomId: string) => {
    answeringRef.current.delete(roomId)
    setNotifications(prev => prev.filter(n => n.roomId !== roomId))
    hideToast(roomId)

    try {
      const client = getClient()
      const room = client.getRoom(roomId)
      if (!room) return
      const events = room.getLiveTimeline().getEvents()
      const lastEvent = [...events].reverse().find(e =>
        e.getType() === 'm.room.message' || e.getType() === 'm.room.encrypted'
      )
      if (lastEvent) client.sendReadReceipt(lastEvent).catch(() => {})
    } catch {}
  }, [hideToast])

  /** Hovering a toast holds it; leaving starts its timer over. */
  const hold = useCallback((roomId: string, held: boolean) => {
    if (held) { clearTimer(roomId); return }
    const n = notificationsRef.current.find(x => x.roomId === roomId)
    if (n) armTimer(n)
  }, [clearTimer, armTimer])

  /** A toast button: send its label to that room, exactly as tapping the pill
      in the chat would. The card confirms and dismisses itself; this throws
      so it can show the failure and stay up instead. */
  const respond = useCallback(async (roomId: string, label: string) => {
    const client = getClient()
    answeringRef.current.add(roomId)
    // Asked in a thread, answered in it.
    const asked = notificationsRef.current.find(n => n.roomId === roomId)
    // Same content as ChatView's sendMessage. The com.construct.* keys aren't
    // in the SDK's content type, hence the cast.
    await client.sendMessage(roomId, {
      msgtype: 'm.text',
      body: label,
      'com.construct.capabilities': ['actionable'],
      'com.construct.client': 'construct-web',
      'com.construct.version': __CONSTRUCT_VERSION__,
      ...(asked?.approval ? approvalAnswer(asked.eventId) : {}),
      ...(asked?.threadId ? { 'm.relates_to': threadRelation(asked.threadId, asked.eventId) } : {}),
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any).catch((err) => { answeringRef.current.delete(roomId); throw err })
    // No timer may close it mid-checkmark; the card's own dismiss follows.
    clearTimer(roomId)
  }, [clearTimer])

  // Live event listener
  useEffect(() => {
    if (!clientReady) return
    let client: ReturnType<typeof getClient>
    try { client = getClient() } catch { return }

    const onEvent = (
      event: sdk.MatrixEvent,
      room: sdk.Room | undefined,
      _toStart: boolean | undefined,
      _removed: boolean,
      data: IRoomTimelineData,
    ) => {
      if (!data?.liveEvent) return
      if (!room) return
      if (activeRoomIdsRef.current.includes(room.roomId)) return
      if (event.getType() !== 'm.room.message') return
      if (event.isDecryptionFailure()) return

      // You answered in that room — from the other device, or the chat itself.
      // Whatever the toast was asking has been dealt with.
      if (event.getSender() === client.getUserId()) {
        if (answeringRef.current.has(room.roomId)) return
        setNotifications(prev => prev.filter(n => n.roomId !== room.roomId))
        hideToast(room.roomId)
        return
      }

      // A streamed reply arrives as edits of one message. An edit refreshes the
      // toast still showing that message; it never pops a new one.
      const rel = event.getRelation()
      if (rel?.rel_type === 'm.replace') {
        const target = rel.event_id
        const newContent = event.getContent()['m.new_content']
        const shown = notificationsRef.current.find(n => n.eventId === target)
        if (!target || !newContent || !shown || !toastRoomIdsRef.current.has(room.roomId)) return
        const fake = new sdk.MatrixEvent({
          type: 'm.room.message', sender: event.getSender(), event_id: target, content: newContent,
        })
        const updated = toNotification(room, fake, shown.receivedAt)
        // An edit's new content doesn't repeat the thread.
        if (updated) setNotifications(prev => prev.map(n => (n.eventId === target ? { ...updated, threadId: n.threadId } : n)))
        return
      }

      const stale = Date.now() - event.getTs() > TOAST_MAX_AGE_MS
      const notification = toNotification(room, event, stale ? event.getTs() : Date.now())
      if (!notification) return

      setNotifications(prev => {
        const filtered = prev.filter(n => n.roomId !== room.roomId)
        return [...filtered, notification]
      })
      if (stale) return
      setToastRoomIds(prev => new Set([...prev, room.roomId]))
      armTimer(notification)
    }

    client.on(sdk.RoomEvent.Timeline, onEvent)
    return () => {
      client.off(sdk.RoomEvent.Timeline, onEvent)
      toastTimers.current.forEach(clearTimeout)
    }
  }, [clientReady, armTimer, hideToast])

  const toasts = notifications.filter(n => toastRoomIds.has(n.roomId))
  return { notifications, toasts, dismiss, hold, respond }
}
