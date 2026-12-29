import { useEffect } from 'react'

/**
 * Things on screen that a reload would lose (a picked photo, a voice session).
 * The sync watchdog waits for them; composer text isn't one, drafts.ts saves it.
 */
const holds = new Set<symbol>()

export const reloadHeld = () => holds.size > 0

/** Holds off automatic reloads while `active`, for at most `maxMs` if given. */
export function useReloadHold(active: boolean, maxMs?: number) {
  useEffect(() => {
    if (!active) return
    const hold = Symbol()
    holds.add(hold)
    const release = () => { holds.delete(hold) }
    const timer = maxMs === undefined ? undefined : setTimeout(release, maxMs)
    return () => {
      clearTimeout(timer)
      release()
    }
  }, [active, maxMs])
}
