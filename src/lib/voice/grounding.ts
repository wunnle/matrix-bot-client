// ask_room only relays what Sinan himself said (BEN-390). Pure, so the
// grounding rules can be tested without a browser (scripts/test-voice-grounding.mjs).

/** Lowercased word stems: diacritics folded (Turkish ı too), short words
    dropped, and cut to 5 letters so Turkish suffixes still match
    ("ışıklarını" ~ "ışıkları", "kapatır" ~ "kapat"). */
export function stems(text: string): Set<string> {
  const folded = text.toLocaleLowerCase('tr').replace(/ı/g, 'i').normalize('NFKD').replace(/\p{M}+/gu, '')
  const out = new Set<string>()
  for (const w of folded.split(/[^\p{L}\p{N}]+/u)) {
    if (w.length >= 3 || /^\d+$/.test(w)) out.add(w.slice(0, 5))
  }
  return out
}

/** Share of the request's words that Sinan said; a request that's mostly
    his words is his. */
const MIN_OVERLAP = 0.5

export type Grounding = { ok: true } | { ok: false; reason: string }

/**
 * Is `request` grounded in what Sinan said? `turns` are his latest
 * transcribed turns, newest last; `freshTurn` says he has spoken since the
 * last ask_room call. A fast-command phrase is English by design (Grok maps
 * "salonun ışıklarını kapat" to "turn off the lights"), so for those it's
 * enough that he has just spoken; anything else has to be mostly his words.
 */
export function grounded(request: string, turns: string[], freshTurn: boolean, fastPhrases: string[]): Grounding {
  if (!turns.length) return { ok: false, reason: 'Sinan has not said anything yet' }
  const normalized = request.toLowerCase().replace(/[.!?]+$/, '').trim()
  if (fastPhrases.includes(normalized)) {
    return freshTurn ? { ok: true } : { ok: false, reason: 'Sinan has not asked for anything since the last request' }
  }
  const asked = stems(request)
  if (!asked.size) return { ok: false, reason: 'the request has no words' }
  const said = stems(turns.join(' '))
  let hit = 0
  for (const s of asked) if (said.has(s)) hit++
  if (hit / asked.size >= MIN_OVERLAP) return { ok: true }
  return { ok: false, reason: 'the request is not in Sinan\'s own words' }
}
