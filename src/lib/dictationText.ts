// Turns iOS's running transcript into text that never loses words. The
// transcript is meant to cover the whole session, but after a pause iOS can
// start it over with only the new words, without saying so. Taken at face value
// that wipes everything said before the pause.

/** A result this long after the last one may belong to a new utterance. */
const PAUSE_MS = 800

function words(text: string): string[] {
  return text.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, '').split(/\s+/).filter(Boolean)
}

function join(a: string, b: string): string {
  return a && b ? `${a.trimEnd()} ${b.trimStart()}` : a || b
}

/** Did iOS start over, rather than extend or correct what it had? */
export function startedOver(prev: string, next: string, gapMs: number): boolean {
  const p = words(prev)
  const n = words(next)
  if (!p.length || !n.length) return false
  // Corrections change a word or two; they don't drop half the sentence.
  if (p.length >= 4 && n.length <= p.length / 2) return true
  return gapMs >= PAUSE_MS && (n.length < p.length || n[0] !== p[0])
}

export class DictationText {
  /** Text from before the current utterance: the draft, then each finished one. */
  private kept: string
  /** The finished utterances alone, to notice a transcript that repeats them. */
  private said = ''
  private current = ''
  private lastAt = 0
  private readonly draft: string

  constructor(draft: string) {
    this.draft = draft
    this.kept = draft
  }

  get text(): string {
    return join(this.kept, this.current)
  }

  /** A new transcript from iOS; returns the full text to show. */
  update(transcript: string, now: number): string {
    // An empty result (iOS sends one as it stops) must not erase anything.
    if (!transcript.trim()) return this.text
    if (startedOver(this.current, transcript, now - this.lastAt)) this.commit()
    const said = words(this.said)
    const next = words(transcript)
    if (said.length >= 3 && said.every((w, i) => w === next[i])) {
      // The whole session again after all: don't say it twice.
      this.kept = this.draft
      this.said = ''
    }
    this.current = transcript
    this.lastAt = now
    return this.text
  }

  /** The recogniser stopped or started over: what it heard so far is settled. */
  commit(): void {
    this.kept = this.text
    this.said = join(this.said, this.current)
    this.current = ''
  }
}
