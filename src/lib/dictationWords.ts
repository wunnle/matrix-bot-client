// Names the speech recogniser should expect (SFSpeechRecognizer's
// contextualStrings): ones it would otherwise swap for everyday words. They are
// hints, not a dictionary. Apple asks for at most 100 short phrases.

export const MAX_DICTATION_WORDS = 100
/** Longer room names are sentences, not names. */
const MAX_WORDS_IN_NAME = 4

const NAMES = [
  // Bots
  'Bender', 'Scruffy', 'Colonist', 'Jane', 'Conrad', 'Kleiner', 'Hermes',
  // Projects and tools
  'Construct', 'Matine', 'Immich', 'Linear', 'Vercel', 'Tailscale', 'Obsidian', 'Claude', 'Codex',
  'Matrix', 'Home Assistant', 'Awtrix', 'Fastmail', 'worktree', 'Live Activity',
  // Places and people
  'Sinan', 'Kadıköy', 'Kafagöz',
]

/** A room name as it would be said: no issue ids, emoji or punctuation. */
export function spokenName(name: string): string {
  return name
    .replace(/\b[A-Z]{2,}-\d+\b/g, ' ')
    .replace(/[^\p{L}\p{N}\s'’-]/gu, ' ')
    .replace(/(^|\s)[-'’]+(?=\s|$)/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

/** The fixed names first, then room names in the order given, up to the limit. */
export function dictationWords(roomNames: string[]): string[] {
  const out = new Map(NAMES.map((n) => [n.toLowerCase(), n]))
  for (const room of roomNames) {
    if (out.size >= MAX_DICTATION_WORDS) break
    const name = spokenName(room)
    if (!/\p{L}/u.test(name) || name.split(' ').length > MAX_WORDS_IN_NAME) continue
    if (!out.has(name.toLowerCase())) out.set(name.toLowerCase(), name)
  }
  return [...out.values()]
}
