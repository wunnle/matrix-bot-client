import { useRef, type TouchEvent } from 'react'

export type SwipeDirection = 'left' | 'right'

// How far a finger travels sideways to count, and how far it may drift.
const MIN_DISTANCE = 60
const MAX_DRIFT = 80
// How close to the window's edge a swipe starts to be about a sidebar. Well in
// from the edge itself, which iPadOS keeps for resizing the window.
const EDGE_ZONE = 96

/** Whether the touch is on something that scrolls sideways itself: a code
 *  block, a table, the pills. */
function scrollsSideways(target: Element, within: Element): boolean {
  for (let el: Element | null = target; el && el !== within; el = el.parentElement) {
    if (el.scrollWidth > el.clientWidth && /auto|scroll/.test(getComputedStyle(el).overflowX)) return true
  }
  return false
}

/** Touch handlers that report a one-finger sideways swipe and where it began. */
export function useSwipe(onSwipe: (direction: SwipeDirection, startX: number) => void) {
  const start = useRef<{ x: number; y: number } | null>(null)
  return {
    onTouchStart: (e: TouchEvent<Element>) => {
      // Dragging a resize handle is not a swipe, nor is a pinch.
      const target = e.target as Element
      const taken = !!target.closest('[role="separator"]') || scrollsSideways(target, e.currentTarget)
      start.current = e.touches.length > 1 || taken ? null : { x: e.touches[0].clientX, y: e.touches[0].clientY }
    },
    onTouchEnd: (e: TouchEvent) => {
      const from = start.current
      start.current = null
      if (!from) return
      const dx = e.changedTouches[0].clientX - from.x
      const dy = Math.abs(e.changedTouches[0].clientY - from.y)
      if (Math.abs(dx) <= MIN_DISTANCE || dy >= MAX_DRIFT) return
      onSwipe(dx > 0 ? 'right' : 'left', from.x)
    },
    onTouchCancel: () => { start.current = null },
  }
}

/** Swipes in from the window's edges: the left one for the room list, the
 *  right one for the room's side panel. */
export function useEdgeSwipes({ onLeftEdge, onRightEdge }: { onLeftEdge?: () => void; onRightEdge?: () => void }) {
  return useSwipe((direction, startX) => {
    if (direction === 'right' && startX < EDGE_ZONE) onLeftEdge?.()
    if (direction === 'left' && startX > window.innerWidth - EDGE_ZONE) onRightEdge?.()
  })
}
