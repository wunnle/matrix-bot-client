import type { CardSection } from '../lib/voice/cards'

// Test Jane (BEN-398): a scripted catch-up for the voice harness
// (?voice&script=catchup). Fake items for every section, and the lines and
// show calls Jane would make, one step per tap on "Next" or __voice.next().
// Steps alternate between show-before-speaking (the client has to ask for the
// spoken follow-up) and speaking-then-show (it must not).

const MIN = 60_000

/** `late` (?voice&late): the evening, with today's events all over, so the calendar shows tomorrow (BEN-399). */
export function fakeCards(now = Date.now(), late = false): CardSection[] {
  const at = (m: number) => new Date(Math.round((now + m * MIN) / MIN) * MIN).toISOString()
  const shift = late ? -400 : 0
  const ev = (id: string, title: string, from: number, len: number, group = 'Today') => ({ id, title, group, start: at(from + (group === 'Today' ? shift : 0)), end: at(from + (group === 'Today' ? shift : 0) + len) })
  return [
    {
      id: 'calendar', label: 'Calendar (today)', count: late ? 0 : 3, headline: late ? 'nothing more on the calendar today; tomorrow 2 events, first 09:30 Dentist' : '3 events still ahead today', items: [
        { id: 'cal-0', title: "Mom's birthday", group: 'Today', sub: 'All day', allDay: true },
        ev('cal-1', 'Standup', -90, 15),
        ev('cal-2', 'Design review with Elif', 14, 30),
        ev('cal-3', '1:1 with Mert', 75, 30),
        ev('cal-4', 'Gym', 200, 60),
        ev('cal-t-0', 'Dentist', 900, 30, 'Tomorrow'),
        ev('cal-t-1', 'Standup', 960, 15, 'Tomorrow'),
      ],
    },
    {
      id: 'discord', label: 'Discord (work)', count: 2, headline: '2 need you, 1 kept pending', items: [
        { id: '111', title: 'Alice in #frontend', sub: 'Can you review the lobby timer PR before the release?', group: 'Needs you' },
        { id: '222', title: 'Bob in #backend', sub: 'Matchmaking queue is stuck again on staging, any idea?', group: 'Needs you' },
        { id: '333', title: 'Cem in #design', sub: 'New lobby mockups are up', group: 'Kept pending' },
      ],
    },
    {
      id: 'tasks', label: 'My tasks', count: 2, headline: '1 overdue, 1 due today', items: [
        { id: 'u1', title: 'Renew car insurance', sub: 'overdue · 2026-12-08', group: 'Due' },
        { id: 'u2', title: 'Call the plumber', sub: 'today', group: 'Due' },
        { id: 'u3', title: 'Renew passport', sub: '2026-12-20', group: 'Not due yet' },
        { id: 'BEN-398', title: 'Jane: screen while she talks', sub: 'BEN-398 · In Progress', group: 'Personal Linear issues' },
        { id: 'BEN-397', title: 'Jane: remember what he skipped', sub: 'BEN-397 · Backlog', group: 'Personal Linear issues' },
      ],
    },
    {
      id: 'linear_inbox', label: 'Linear inbox (work)', count: 2, headline: '2 new', items: [
        { id: 'https://linear.app/x/1', title: 'COL-4821 Trade dialog freezes on mobile', sub: 'Deniz assigned you · 2 h ago', group: 'Inbox' },
        { id: 'https://linear.app/x/2', title: 'COL-4790 Lobby timer drift', sub: 'Alice commented · 5 h ago', group: 'Inbox' },
      ],
    },
    {
      id: 'triage', label: 'Triage (work Linear)', count: 1, headline: '1 in triage', items: [
        { id: 'COL-4830', title: 'Crash when trading resources', sub: 'COL-4830 · Bug · 1d', group: 'Triage' },
      ],
    },
  ]
}

export interface Step {
  say: string
  /** more: another item of this section follows, so the app tells her to go on. */
  show?: { section: string; item?: string; more?: boolean }
  /** Call show before speaking (default) or after. */
  order?: 'show-first' | 'speak-first'
}

export const CATCHUP_STEPS: Step[] = [
  { say: "Morning. You've got meetings ahead, two Discord threads and an overdue task. Want the rundown?" },
  { show: { section: 'calendar', more: true }, say: "Three things still ahead today. Next is the design review with Elif in about fourteen minutes." },
  { show: { section: 'calendar', item: 'Design review with Elif', more: true }, say: 'The design review is thirty minutes, so you are free again before lunch.', order: 'speak-first' },
  { show: { section: 'calendar', item: '1:1 with Mert' }, say: 'Then your one-on-one with Mert, and the gym this evening.' },
  { show: { section: 'discord', more: true }, say: 'On Discord, two threads need you.' },
  { show: { section: 'discord', item: 'Alice in #frontend', more: true }, say: 'Alice wants a review of the lobby timer PR before the release.' },
  { show: { section: 'discord', item: 'Bob' }, say: 'And Bob says the matchmaking queue is stuck on staging again.', order: 'speak-first' },
  { show: { section: 'tasks', item: 'Renew car insurance', more: true }, say: 'One task is overdue: renew your car insurance. It was due on Tuesday.' },
  { show: { section: 'tasks', item: 'Renew passport' }, say: "Your passport isn't due until the twentieth, so no rush there." },
  { show: { section: 'linear_inbox', item: 'COL-4821' }, say: 'In your inbox, Deniz assigned you the trade dialog freeze on mobile.' },
  { show: { section: 'triage' }, say: 'One bug in triage: a crash when trading resources.' },
  { show: { section: 'tasks', item: 'BEN-398' }, say: "On your own issues, the Jane screen work is in progress, and remembering what you skipped is still in the backlog.", order: 'speak-first' },
  { show: { section: 'none' }, say: "That's everything. Anything you want to dig into?" },
]

/** Test Jane's answer to something he typed or a topic button: the first step on that topic. */
export function replyFor(text: string): number {
  const t = text.toLowerCase()
  const topic = /calendar/.test(t) ? 'calendar' : /issue/.test(t) ? 'BEN-' : /task/.test(t) ? 'tasks'
    : /discord/.test(t) ? 'discord' : /inbox/.test(t) ? 'linear_inbox' : /triage/.test(t) ? 'triage' : null
  if (!topic) return 0
  const i = CATCHUP_STEPS.findIndex((s) => topic === 'BEN-' ? s.show?.item?.startsWith('BEN-') : s.show?.section === topic)
  return Math.max(0, i)
}
