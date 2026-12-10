// On-screen cards for what Jane is going through (BEN-398): the catch-up
// sections as tappable lists. The Pi sends items with each section
// (scripts/catchup.mjs); this file decides which section and item to show,
// from Jane's tool calls, his taps, and what she is saying right now. Pure,
// so it's tested in scripts/test-voice-cards.mjs.

export interface CardItem {
  id: string
  title: string
  sub?: string
  url?: string
  group: string
  /** What a tap may do: discord done/pend/unpend, task complete. */
  acts?: CardAct[]
}

export interface CardSection { id: string; label: string; count?: number; headline: string | null; items: CardItem[] }

/** The sections that get cards, in chip order, with short labels. */
export const CARD_SECTIONS: Array<{ id: string; short: string; icon: string }> = [
  { id: 'discord', short: 'Discord', icon: 'forum' },
  { id: 'tasks', short: 'Tasks', icon: 'task_alt' },
  { id: 'linear_inbox', short: 'Inbox', icon: 'inbox' },
  { id: 'triage', short: 'Triage', icon: 'inventory_2' },
]

/** Groups shown folded until he opens them or Jane talks about one of their items. */
export const FOLDED_GROUPS = new Set(['Not due yet', 'Kept pending'])

export const itemKey = (section: string, id: string) => `${section}:${id}`

export type CardAct = 'done' | 'pend' | 'unpend' | 'undone' | 'complete'
/** What happened to an item this session; 'none' clears a mark (an undo). */
export type Mark = 'busy' | 'done' | 'pending' | 'error' | 'none'

/** The card one of Jane's writes is about (actions.ts payloads), and its mark once it worked. */
export function cardTarget(payload: Record<string, unknown>): { section: string; id: string; mark: Mark } | null {
  if (payload.kind === 'complete_task' && typeof payload.uid === 'string') return { section: 'tasks', id: payload.uid, mark: 'done' }
  if (payload.kind === 'discord' && typeof payload.id === 'string') {
    const mark: Mark = payload.action === 'done' ? 'done' : payload.action === 'pend' ? 'pending' : 'none'
    return { section: 'discord', id: payload.id, mark }
  }
  return null
}

const STOP = new Set([
  'about', 'after', 'again', 'also', 'been', 'before', 'from', 'have', 'here', 'into', 'just', 'like', 'mark', 'marked',
  'more', 'need', 'needs', 'next', 'only', 'open', 'other', 'over', 'some', 'that', 'their', 'them', 'then', 'there',
  'these', 'they', 'this', 'those', 'want', 'what', 'when', 'which', 'will', 'with', 'would', 'your', 'yours', 'today',
  'overdue', 'done', 'days', 'since', 'still', 'asking', 'asked', 'linear', 'issue', 'issues', 'task', 'tasks', 'thread',
  'threads', 'discord', 'triage', 'inbox', 'please', 'could', 'should', 'review', 'developer',
])

function words(text: string): string[] {
  return text.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').split(/[^a-z0-9]+/).filter(Boolean)
}

/** The words of an item worth listening for. */
export function itemTokens(item: Pick<CardItem, 'title' | 'sub'>): string[] {
  const ws = words(`${item.title} ${item.sub ?? ''}`)
  return [...new Set(ws.filter((w) => (/^\d+$/.test(w) ? w.length >= 3 : w.length >= 4 && !STOP.has(w))))]
}

const same = (a: string, b: string) => a === b || (a.length >= 4 && b.length >= 4 && (a.startsWith(b) || b.startsWith(a)))

/**
 * The item Jane is talking about in `text`: of the items with enough of their
 * words in it (two, or one number of four digits or more), the one mentioned
 * last, since she goes through them in order. null when none fits.
 */
export function matchItem<T extends Pick<CardItem, 'title' | 'sub'>>(text: string, items: T[]): T | null {
  const ws = words(text)
  if (!ws.length) return null
  let best: { item: T; pos: number; score: number } | null = null
  for (const item of items) {
    let score = 0
    let pos = -1
    let strong = false
    for (const t of itemTokens(item)) {
      let at = -1
      for (let i = ws.length - 1; i >= 0; i--) if (same(ws[i], t)) { at = i; break }
      if (at < 0) continue
      score++
      pos = Math.max(pos, at)
      if (/^\d{4,}$/.test(t)) strong = true
    }
    if (score < 2 && !strong) continue
    if (!best || pos > best.pos || (pos === best.pos && score > best.score)) best = { item, pos, score }
  }
  return best?.item ?? null
}

const SECTION_WORDS: Array<[string, RegExp]> = [
  ['discord', /\bdiscord\b/g],
  ['tasks', /\btasks?\b|\bpersonal (?:linear )?issues?\b/g],
  ['linear_inbox', /\binbox\b|\bnotifications?\b/g],
  ['triage', /\btriage\b/g],
]

/** The section Jane names last in `text`, if any. */
export function sectionFromText(text: string): string | null {
  const t = text.toLowerCase()
  let best: { id: string; at: number } | null = null
  for (const [id, re] of SECTION_WORDS) {
    for (const m of t.matchAll(re)) if (!best || m.index > best.at) best = { id, at: m.index }
  }
  return best?.id ?? null
}

/** A pointer at a section (and maybe an item), and the transcript length when it was set. */
export interface Cue { section: string | null; item?: string; at: number }

export interface Focus { section: string | null; item: string | null }

/**
 * What the cards show: the newest of the explicit cue (a tap, a briefing she
 * read, an action) and what her latest line is about.
 */
export function focusFrom(cue: Cue | null, lines: Array<{ who: string; text: string }>, sections: CardSection[]): Focus {
  let i = lines.length - 1
  while (i >= 0 && lines[i].who !== 'grok') i--
  const cueWins = cue && (i < 0 || cue.at > i)
  if (cueWins) return { section: cue.section, item: cue.item ?? null }
  const base: Focus = cue ? { section: cue.section, item: cue.item ?? null } : { section: null, item: null }
  if (i < 0) return base
  const text = lines[i].text
  const named = sectionFromText(text)
  const pool = sections.filter((s) => s.id === (named ?? base.section))
  const searched = pool.length ? pool : sections
  for (const s of searched) {
    const hit = matchItem(text, s.items)
    if (hit) return { section: s.id, item: hit.id }
  }
  return named ? { section: named, item: null } : base
}
