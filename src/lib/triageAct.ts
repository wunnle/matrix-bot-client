/**
 * What a triage card does (its content is lib/triage.ts). Apply runs on the Pi
 * (POST /voice-action, kind "triage", then colonist-copilot src/triage.mjs),
 * which holds the change itself: only its id is sent.
 */
import { useSyncExternalStore } from 'react'
import { openWithSystem } from './frameHandoff'
import { TriageApplies, TriageFollower, type FollowEvent, type TriageApplyState } from './triage'
import { postAction, type ActionResult } from './voice/context'

/** An object so the design library can answer in the Pi's place. */
export const triageApi = {
  post: (proposal: string): Promise<ActionResult> => postAction({ kind: 'triage', proposal }),
}

const applies = new TriageApplies((proposal) => triageApi.post(proposal), () => localStorage)

export const applyTriage = (proposal: string) => applies.apply(proposal)

export const useTriageApply = (proposal: string | undefined): TriageApplyState =>
  useSyncExternalStore(applies.subscribe, () => applies.get(proposal))

// Follow along: per device, since it only makes sense where Linear sits beside.
const FOLLOW_KEY = 'construct:triage-follow'
const listeners = new Set<() => void>()
let following = (() => {
  try { return localStorage.getItem(FOLLOW_KEY) === '1' } catch { return false }
})()

export function setTriageFollow(on: boolean): void {
  following = on
  try { localStorage.setItem(FOLLOW_KEY, on ? '1' : '0') } catch { /* lasts until reload */ }
  for (const fn of listeners) fn()
}

const subscribeFollow = (fn: () => void) => {
  listeners.add(fn)
  return () => { listeners.delete(fn) }
}

export const useTriageFollow = (): boolean => useSyncExternalStore(subscribeFollow, () => following)

const follower = new TriageFollower()

/** Opens a new card's issue in Linear, when the switch is on and it is news. */
export function followTriage(how: 'arrived' | 'decrypted', event: FollowEvent, userId: string, watchingSince: number | null): void {
  const url = follower[how](event, { on: following, userId, watchingSince })
  if (url) openWithSystem(url)
}
