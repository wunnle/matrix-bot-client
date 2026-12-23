/**
 * Split view: up to MAX_PANES rooms side by side on a wide screen.
 *
 * The URL holds them: the route's room is the first pane, and each `beside`
 * query param one more, in order — /rooms/A?beside=B&beside=C. A single-room
 * URL is just the one-pane case, so every link that predates panes still
 * works, and a phone (which never splits) ignores `beside` entirely.
 */

export const MAX_PANES = 3
/** Below this the layout is exactly the single-room one. */
export const SPLIT_QUERY = '(min-width: 1100px)'
/** Below this a split holds two panes; three chats need the room. */
export const THREE_PANES_QUERY = '(min-width: 1600px)'
/** A split on a tablet: its panes are too narrow for a side panel beside the
 *  chat, so there the panel floats over it. */
export const PANELS_FLOAT_IN_PANES_QUERY = '(pointer: coarse) and (max-width: 1799.98px)'
export const BESIDE_PARAM = 'beside'
/** dataTransfer type for a room dragged out of the room list. */
export const ROOM_DRAG_TYPE = 'application/x-construct-room'

/** A finger (or the reorder drag) carrying a room out of the list, where the
 *  native drag above can't go. The layout draws it and says where it lands. */
export interface RoomDragOut {
  /** The room is at this point. Returns whether that is over the chat area;
   *  `onlyOverChat` keeps it undrawn elsewhere, for a tile that shows itself. */
  move(room: { roomId: string; name: string; avatar?: string }, x: number, y: number, onlyOverChat: boolean): boolean
  /** Let go here: opens the room if this is over the chat area, and says so. */
  drop(roomId: string, x: number, y: number): boolean
  cancel(): void
}

/** /rooms/... for these panes, keeping any other query params given. */
export function paneUrl(panes: string[], extra?: URLSearchParams): string {
  if (panes.length === 0) return '/rooms'
  const params = new URLSearchParams()
  for (const id of panes.slice(1)) params.append(BESIDE_PARAM, id)
  extra?.forEach((value, key) => { if (key !== BESIDE_PARAM) params.append(key, value) })
  const query = params.toString()
  return `/rooms/${encodeURIComponent(panes[0])}${query ? `?${query}` : ''}`
}

/** Distinct rooms, first pane first, capped at `max`. */
export function normalizePanes(ids: (string | null | undefined)[], max = MAX_PANES): string[] {
  const out: string[] = []
  for (const id of ids) {
    if (out.length === max) break
    if (id && !out.includes(id)) out.push(id)
  }
  return out
}

// Two panes keep the key they always had, so saved widths survive.
const sizesKey = (count: number) => (count === 2 ? 'construct.paneSizes' : `construct.paneSizes.${count}`)

/** Relative pane widths for a split of `count`, summing to 1. Remembered per device. */
export function loadPaneSizes(count: number): number[] {
  const even = Array.from({ length: count }, () => 1 / count)
  try {
    const raw = JSON.parse(localStorage.getItem(sizesKey(count)) ?? 'null') as unknown
    if (!Array.isArray(raw) || raw.length !== count) return even
    if (!raw.every((n) => typeof n === 'number' && n > 0)) return even
    const sum = raw.reduce((a: number, b: number) => a + b, 0)
    return raw.map((n: number) => n / sum)
  } catch {
    return even
  }
}

export function savePaneSizes(sizes: number[]) {
  try { localStorage.setItem(sizesKey(sizes.length), JSON.stringify(sizes)) } catch { /* not remembered */ }
}

/**
 * The rooms kept mounted: `mru` is most recently used last (what gets evicted,
 * what ⌘\ reaches for), `order` is the order they sit in the DOM.
 *
 * The two are kept apart because moving an element in the DOM resets the
 * scroll position of every scroller inside it. If the DOM followed `mru`,
 * React would move a room's node each time you went back to it, and a visible
 * pane each time another pane took focus, putting it back at the top. So a
 * room keeps its place in `order` for as long as it stays mounted: new rooms
 * are appended and evicted ones dropped, and nothing already there ever moves.
 * Layout never depends on this order (hidden rooms are display: none; panes
 * are placed with CSS `order`).
 */
export type MountedRooms = { mru: string[]; order: string[] }

/** `want`: the rooms on screen, the focused one last. */
export function visitRooms(prev: MountedRooms, want: string[], max: number): MountedRooms {
  const tail = prev.mru.slice(-want.length)
  const atEnd = tail.length === want.length && tail.every((id, i) => id === want[i])
  if (atEnd && prev.mru.length <= max) return prev
  const mru = [...prev.mru.filter((id) => !want.includes(id)), ...want].slice(-max)
  const order = [
    ...prev.order.filter((id) => mru.includes(id)),
    ...mru.filter((id) => !prev.order.includes(id)),
  ]
  return { mru, order }
}

/** Narrowest a pane may be dragged, as a share of the split area. */
export const MIN_PANE_SHARE = 0.2
/** …and in pixels, where that share would be too narrow to read (an iPad). */
export const MIN_PANE_PX = 280
