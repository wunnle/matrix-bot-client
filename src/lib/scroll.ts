/**
 * Scroll a container to its true end.
 *
 * scrollIntoView on the bottom sentinel aligns that zero-height div, which
 * leaves whatever sits below it — a collapsed bottom margin on the last block,
 * the container's own padding — still scrollable, so entering a room landed a
 * few pixels short. The arithmetic has no such gap.
 */
export function scrollToEnd(el: HTMLElement | null, behavior: ScrollBehavior = 'instant') {
  if (!el) return
  el.scrollTo({ top: el.scrollHeight - el.clientHeight, behavior })
}

// The scrollbar lives inside the block's border box but outside its client
// box, so a hit below/right of the client box is the bar, not the code.
export const isOnScrollbar = (block: HTMLElement, e: { clientX: number; clientY: number }) => {
  const rect = block.getBoundingClientRect()
  return (
    e.clientY >= rect.top + block.clientTop + block.clientHeight ||
    e.clientX >= rect.left + block.clientLeft + block.clientWidth
  )
}

/**
 * Where you left a room, kept across the room being unmounted (only the last
 * few rooms stay mounted) and across reloads. Stored as the first message row
 * on screen plus how far its top sat from the list's top, not as a scrollTop:
 * the list above that row grows and shrinks between visits (more history
 * paged in, images loading), so a raw offset would land somewhere else.
 * No entry means "at the end".
 */
export type ScrollAnchor = { eventId: string; offset: number }

const anchorKey = (roomId: string) => `construct.scroll.${roomId}`

export function loadScrollAnchor(roomId: string): ScrollAnchor | null {
  try {
    const v = JSON.parse(localStorage.getItem(anchorKey(roomId)) ?? 'null')
    return v && typeof v.eventId === 'string' && typeof v.offset === 'number' ? v : null
  } catch {
    return null
  }
}

export function saveScrollAnchor(roomId: string, anchor: ScrollAnchor | null) {
  try {
    if (anchor) localStorage.setItem(anchorKey(roomId), JSON.stringify(anchor))
    else localStorage.removeItem(anchorKey(roomId))
  } catch { /* storage unavailable */ }
}

/**
 * The first message row whose bottom is below the list's top edge. Rows are in
 * document order, so binary search: this runs on every scroll event.
 */
export function readScrollAnchor(list: HTMLElement): ScrollAnchor | null {
  const top = list.getBoundingClientRect().top
  const rows = list.querySelectorAll<HTMLElement>('[data-event-id]')
  let lo = 0
  let hi = rows.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (rows[mid].getBoundingClientRect().bottom > top) hi = mid
    else lo = mid + 1
  }
  const row = rows[lo]
  return row ? { eventId: row.dataset.eventId!, offset: row.getBoundingClientRect().top - top } : null
}

/** Put the anchor row back where it was. False when the row is not rendered. */
export function applyScrollAnchor(list: HTMLElement, anchor: ScrollAnchor): boolean {
  const row = list.querySelector<HTMLElement>(`[data-event-id="${window.CSS.escape(anchor.eventId)}"]`)
  if (!row) return false
  const delta = row.getBoundingClientRect().top - list.getBoundingClientRect().top - anchor.offset
  list.scrollTop += delta
  return true
}

/**
 * The rows at the top of the screen and how far down the list's content each
 * one sits. Measured in the content, not on screen, so comparing two readings
 * tells how much was added or removed above, whatever you scrolled meanwhile.
 * A few rows, because the first can vanish: older tool messages fold it into
 * their own group.
 */
export type KeptRow = { eventId: string; top: number }
const KEPT_ROWS = 6

export function readKeptRows(list: HTMLElement, first: ScrollAnchor | null = readScrollAnchor(list)): KeptRow[] {
  if (!first) return []
  const rows = [...list.querySelectorAll<HTMLElement>('[data-event-id]')]
  const from = rows.findIndex((row) => row.dataset.eventId === first.eventId)
  const shift = list.scrollTop - list.getBoundingClientRect().top
  return rows.slice(from, from + KEPT_ROWS)
    .map((row) => ({ eventId: row.dataset.eventId!, top: row.getBoundingClientRect().top + shift }))
}

/** Scroll by whatever was added or removed above the kept rows, so they stay
 *  where they were on screen. */
export function keepRowsInPlace(list: HTMLElement, kept: KeptRow[]) {
  const shift = list.scrollTop - list.getBoundingClientRect().top
  for (const { eventId, top } of kept) {
    const row = list.querySelector<HTMLElement>(`[data-event-id="${window.CSS.escape(eventId)}"]`)
    if (!row) continue
    const added = row.getBoundingClientRect().top + shift - top
    if (Math.abs(added) >= 1) list.scrollTop += added
    return
  }
}
