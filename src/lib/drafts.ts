/**
 * Unsent composer text, kept per room on this device, so it survives a reload,
 * iOS closing the app, and the room being unmounted to make space for others.
 *
 * Outside React state: as state it re-rendered all of ChatView (timeline,
 * header, bars) on every keystroke. The textarea is uncontrolled, the store
 * mirrors it, and the view subscribes only to whether there is any text.
 */
const PREFIX = 'construct:draft:'
const keyOf = (userId: string, roomId: string) => `${PREFIX}${userId}:${roomId}`

function load(key: string): string {
  try { return localStorage.getItem(key) ?? '' } catch { return '' }
}

function store(key: string, value: string) {
  try {
    if (value.trim()) localStorage.setItem(key, value)
    else localStorage.removeItem(key)
  } catch { /* storage full or blocked: the draft lives in memory only */ }
}

export function createDraftStore(userId: string, roomId: string) {
  const key = keyOf(userId, roomId)
  let value = load(key)
  const subs = new Set<() => void>()
  const change = (v: string) => {
    if (v === value) return
    value = v
    subs.forEach((f) => f())
  }
  return {
    get: () => value,
    set: (v: string) => {
      change(v)
      store(key, v)
    },
    /** Empties the composer for a message on its way out, keeping the saved
        copy until settle(): if the app dies mid-send the text is still there. */
    clearForSend: () => change(''),
    /** The send landed: save whatever is in the composer now. */
    settle: () => store(key, value),
    subscribe: (f: () => void) => {
      subs.add(f)
      return () => { subs.delete(f) }
    },
  }
}

/** Signing out: nothing typed stays behind on the device. */
export function clearDrafts(userId: string) {
  try {
    const mine = Object.keys(localStorage).filter((k) => k.startsWith(`${PREFIX}${userId}:`))
    for (const k of mine) localStorage.removeItem(k)
  } catch { /* no storage, nothing saved */ }
}
