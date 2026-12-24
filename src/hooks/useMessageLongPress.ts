import { useCallback, useEffect, useRef } from 'react'
import { hapticPress } from '../lib/haptics'

/** Handlers for a list of messages: a long touch on one reports its event id. */
export function useMessageLongPress(onPress: (eventId: string) => void) {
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
        onPress(eventId)
      }, 450),
    }
  }, [cancelLongPress, onPress])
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

  return {
    onPointerDown: handleMessagesPointerDown,
    onPointerMove: handleMessagesPointerMove,
    onPointerUp: cancelLongPress,
    onPointerCancel: cancelLongPress,
    onClickCapture: handleMessagesClickCapture,
    onContextMenu: handleMessagesContextMenu,
  }
}
