// On-screen lists for what Jane is talking about (BEN-398): one catch-up
// section at a time, never the others or an order. The Pi sends items with
// each section (scripts/catchup.mjs); this file decides which section and item
// to show, from Jane's show calls and his taps (never from her words).
// Pure, so it's tested in scripts/test-voice-cards.mjs.

export interface CardItem {
  id: string
  title: string
  sub?: string
  url?: string
  group: string
  /** What a tap may do: discord done/pend/unpend, task complete. */
  acts?: CardAct[]
  /** Calendar events: ISO start/end, or allDay. */
  start?: string
  end?: string
  allDay?: boolean
}

export interface CardSection { id: string; label: string; count?: number; headline: string | null; items: CardItem[] }

/** The sections that get a screen. */
export const CARD_SECTIONS: Array<{ id: string; short: string }> = [
  { id: 'calendar', short: 'Calendar' },
  { id: 'discord', short: 'Discord' },
  { id: 'tasks', short: 'Tasks' },
  { id: 'linear_inbox', short: 'Inbox' },
  { id: 'triage', short: 'Triage' },
]

/** Groups left off the screen unless Jane is talking about one of their items. */
export const HIDDEN_GROUPS = new Set(['Not due yet', 'Kept pending', 'Personal Linear issues'])
/** Groups that, once in focus, are listed on their own. */
const OWN_GROUPS = new Set(['Personal Linear issues'])

/** The items a section's screen lists: the news, plus the hidden group Jane is in, if any. */
export function shownItems(items: CardItem[], focusItem: string | null, group?: string): CardItem[] {
  // A group asked for by name (the Issues button) is listed on its own.
  if (group) return items.filter((it) => it.group === group)
  const inFocus = items.find((it) => it.id === focusItem)?.group
  // Issues aren't tasks: on one of them, the list is just the issues.
  if (inFocus && OWN_GROUPS.has(inFocus)) return items.filter((it) => it.group === inFocus)
  return items.filter((it) => !HIDDEN_GROUPS.has(it.group) || it.group === inFocus)
}

/** The idle screen's topic buttons: what each one says to Jane as his words, and what it opens. */
export const STARTERS: Array<{ label: string; say: string; section?: string; group?: string }> = [
  { label: 'Catch me up', say: 'Catch me up.' },
  { label: 'Calendar', say: "What's on my calendar for the rest of today?", section: 'calendar' },
  { label: 'Tasks', say: 'Which of my tasks are due?', section: 'tasks' },
  { label: 'Issues', say: "What's open in my personal Linear issues?", section: 'tasks', group: 'Personal Linear issues' },
  { label: 'Discord', say: "What's waiting for me on Discord?", section: 'discord' },
  { label: 'Inbox', say: "What's new in my Linear inbox?", section: 'linear_inbox' },
  { label: 'Triage', say: "What's in triage?", section: 'triage' },
]

/** Where the "now" line goes in a day's events: the index of the first one not started yet. */
export function nowIndex(items: CardItem[], now: number): number {
  const i = items.findIndex((it) => !it.allDay && it.start != null && Date.parse(it.start) > now)
  return i < 0 ? items.length : i
}

/** "in 14 min", "in 2 h 5 min", "now", or null once it's over. */
export function untilText(item: CardItem, now: number): string | null {
  if (item.allDay || !item.start || !item.end) return null
  const s = Date.parse(item.start)
  if (Date.parse(item.end) <= now) return null
  if (s <= now) return 'now'
  const m = Math.ceil((s - now) / 60_000)
  return m < 60 ? `in ${m} min` : `in ${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''}`
}

/** The event to highlight when Jane hasn't pointed at one: the current or next one. */
export function nextEvent(items: CardItem[], now: number): CardItem | null {
  return items.find((it) => !it.allDay && it.end != null && Date.parse(it.end) > now) ?? null
}

/** No timed event of today is still going or ahead (BEN-399): the calendar moves on to tomorrow. */
export function todayDone(items: CardItem[], now: number): boolean {
  return !items.some((it) => it.group === 'Today' && !it.allDay && it.end != null && Date.parse(it.end) > now)
}

/** The calendar day on screen: the day of the event in focus, else today until it's done, then tomorrow. */
export function calendarDay(items: CardItem[], focusItem: string | null, now: number): 'Today' | 'Tomorrow' {
  const g = items.find((it) => it.id === focusItem)?.group
  if (g === 'Today' || g === 'Tomorrow') return g
  return todayDone(items, now) ? 'Tomorrow' : 'Today'
}

/** The items a section's screen lists; the calendar lists one day. */
export function sectionItems(section: string, items: CardItem[], focusItem: string | null, now: number, group?: string): CardItem[] {
  if (section !== 'calendar') return shownItems(items, focusItem, group)
  const day = calendarDay(items, focusItem, now)
  return items.filter((it) => (it.group === 'Tomorrow' ? 'Tomorrow' : 'Today') === day)
}

/** A topic button as it reads now: once today's events are over, Calendar asks about tomorrow. */
export function starterView(s: (typeof STARTERS)[number], sec: CardSection | undefined, now: number): { label: string; say: string; n: number | null } {
  if (s.section === 'calendar' && sec && todayDone(sec.items, now)) {
    return { label: 'Tomorrow', say: "What's on my calendar tomorrow?", n: sec.items.filter((it) => it.group === 'Tomorrow').length }
  }
  const n = !sec ? null : s.group ? sec.items.filter((it) => it.group === s.group).length : sec.count ?? null
  return { label: s.label, say: s.say, n }
}

export const itemKey =(section: string, id: string) => `${section}:${id}`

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

/**
 * The item Jane's show tool names: by id, then by title (exact, then one
 * containing the other), then by its words. null when nothing fits.
 */
export function resolveItem<T extends Pick<CardItem, 'id' | 'title' | 'sub'>>(items: T[], ref: string): T | null {
  const r = ref.trim().toLowerCase()
  if (!r) return null
  return items.find((it) => it.id.toLowerCase() === r)
    ?? items.find((it) => it.title.toLowerCase() === r)
    ?? items.find((it) => it.title.toLowerCase().includes(r) || r.includes(it.title.toLowerCase()))
    ?? matchItem(ref, items)
}

/** A pointer at a section (and maybe an item), and the transcript length when it was set. */
export interface Cue { section: string | null; item?: string; at: number; /** A hidden group to list anyway (the Issues button). */ group?: string }

export interface Focus { section: string | null; item: string | null; group?: string }

const fromCue = (cue: Cue | null): Focus =>
  cue ? { section: cue.section, item: cue.item ?? null, ...(cue.group ? { group: cue.group } : {}) } : { section: null, item: null }

/**
 * What the cards show: the explicit cue alone (her show tool, a tap, a
 * briefing she read, an action). Never her words, the transcript or the
 * audio: one small show call per item moves the screen (Sinan's call).
 */
export function focusFrom(cue: Cue | null): Focus {
  return fromCue(cue)
}

/** What a section lights when she shows it without naming an item: the calendar's current or next event, or a lone item. */
export function defaultItem(section: string, items: CardItem[], now: number): CardItem | null {
  if (section === 'calendar') return nextEvent(items, now)
  return items.length === 1 ? items[0] : null
}
