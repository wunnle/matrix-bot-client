import { useLayoutEffect, useRef } from 'react'

/** On a small screen the room list starts scrolled just past its search bar, so
 *  pulling down reveals it, as in Mail. Tucks it again when the list comes back
 *  into view and when search closes. Styles: .room-list-body in room-list.css. */
export function useTuckedSearch(enabled: boolean, searchOpen: boolean) {
  const scrollerRef = useRef<HTMLDivElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)

  useLayoutEffect(() => {
    const scroller = scrollerRef.current
    const content = contentRef.current
    if (!enabled || searchOpen || !scroller || !content) return
    const tuck = () => {
      const offset = content.offsetTop - scroller.offsetTop
      if (scroller.scrollTop < offset) scroller.scrollTop = offset
    }
    tuck()
    // Hiding the list behind another tab drops its scroll position.
    let shown = scroller.clientHeight > 0
    const observer = new ResizeObserver(() => {
      const isShown = scroller.clientHeight > 0
      if (isShown && !shown) tuck()
      shown = isShown
    })
    observer.observe(scroller)
    return () => observer.disconnect()
  }, [enabled, searchOpen])

  return { scrollerRef, contentRef }
}
