// When Jane's show call reaches the screen (2026-12-12). Grok often calls show
// for item N+1 at the END of the response where she said item N, so lighting
// it "where her audio queued so far ends" ran one item ahead of her voice.
// Instead a show waits for the next audio item she produces after the call
// (this response or the next) and lights at that item's start. A later show
// before any new audio replaces the pending one. With no new audio, it still
// applies once what was queued has played and a short grace has passed (a
// section switch while she's silent). Pure, so it's tested in
// scripts/test-voice-cards.mjs.

export class ShowAnchor<A> {
  private p: { action: A; known: Set<string>; at: number } | null = null

  readonly graceMs: number

  constructor(graceMs: number) { this.graceMs = graceMs }

  get pending(): boolean { return this.p !== null }

  /** A show call at `now`; `known` are the audio items already queued, which don't count as "next". */
  call(action: A, known: Iterable<string>, now: number): void {
    this.p = { action, known: new Set(known), at: now }
  }

  /** Audio for `itemId` arrived: the pending action, to run at that item's start, if it's a new item. */
  audio(itemId: string): A | null {
    if (!this.p || this.p.known.has(itemId)) return null
    const a = this.p.action
    this.p = null
    return a
  }

  /** When the grace runs out (ms clock), given her queued audio plays until `playingUntil`; null if nothing's pending. */
  deadline(playingUntil: number): number | null {
    return this.p ? Math.max(this.p.at, playingUntil) + this.graceMs : null
  }

  /** The pending action if no new audio came in time; it's then cleared. */
  expire(now: number, playingUntil: number): A | null {
    const d = this.deadline(playingUntil)
    if (d === null || now < d) return null
    const a = this.p!.action
    this.p = null
    return a
  }

  /** Forget it (barge-in, tap, socket gone). */
  clear(): void { this.p = null }
}
