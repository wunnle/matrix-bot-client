/**
 * Split view: up to MAX_PANES rooms side by side on a wide screen.
 *
 * The URL holds them: the route's room is the first pane, and each `beside`
 * query param one more, in order — /rooms/A?beside=B. A single-room URL is
 * just the one-pane case, so every link that predates panes still works, and a
 * phone (which never splits) ignores `beside` entirely.
 */

export const MAX_PANES = 2
/** Below this the layout is exactly the single-room one. */
export const SPLIT_QUERY = '(min-width: 1100px)'
export const BESIDE_PARAM = 'beside'
/** dataTransfer type for a room dragged out of the room list. */
export const ROOM_DRAG_TYPE = 'application/x-construct-room'

/** /rooms/... for these panes, keeping any other query params given. */
export function paneUrl(panes: string[], extra?: URLSearchParams): string {
  if (panes.length === 0) return '/rooms'
  const params = new URLSearchParams()
  for (const id of panes.slice(1)) params.append(BESIDE_PARAM, id)
  extra?.forEach((value, key) => { if (key !== BESIDE_PARAM) params.append(key, value) })
  const query = params.toString()
  return `/rooms/${encodeURIComponent(panes[0])}${query ? `?${query}` : ''}`
}

/** Distinct rooms, first pane first, capped at MAX_PANES. */
export function normalizePanes(ids: (string | null | undefined)[]): string[] {
  const out: string[] = []
  for (const id of ids) {
    if (id && !out.includes(id)) out.push(id)
    if (out.length === MAX_PANES) break
  }
  return out
}

const SIZES_KEY = 'construct.paneSizes'

/** Relative pane widths, summing to 1. Remembered per device. */
export function loadPaneSizes(count: number): number[] {
  const even = Array.from({ length: count }, () => 1 / count)
  try {
    const raw = JSON.parse(localStorage.getItem(SIZES_KEY) ?? 'null') as unknown
    if (!Array.isArray(raw) || raw.length !== count) return even
    if (!raw.every((n) => typeof n === 'number' && n > 0)) return even
    const sum = raw.reduce((a: number, b: number) => a + b, 0)
    return raw.map((n: number) => n / sum)
  } catch {
    return even
  }
}

export function savePaneSizes(sizes: number[]) {
  try { localStorage.setItem(SIZES_KEY, JSON.stringify(sizes)) } catch { /* not remembered */ }
}

/** Narrowest a pane may be dragged, as a share of the split area. */
export const MIN_PANE_SHARE = 0.25
