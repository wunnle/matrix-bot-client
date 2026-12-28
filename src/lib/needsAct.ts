/**
 * Ticking off a "Needs you" row: a Discord ping is marked done, a Linear
 * item's notifications are marked read. Done on the Pi (POST /voice-action,
 * kind "needs", then colonist-copilot src/needs-act.mjs), which also takes the
 * row out of the pinned list. Everything here can be undone.
 */
import { postAction, type ActionResult } from './voice/context'
import type { NeedsAct } from './needsYou'

export const NEEDS_ACT_WORDS: Record<NeedsAct['kind'], { button: string; done: string }> = {
  discord: { button: 'Mark done', done: 'Marked done' },
  linear: { button: 'Mark read', done: 'Marked read' },
}

/** An object so the dev harness can answer in the Pi's place. */
export const needsApi = {
  post: (act: NeedsAct, undo: boolean): Promise<ActionResult> => postAction({ kind: 'needs', act, undo }),
}
