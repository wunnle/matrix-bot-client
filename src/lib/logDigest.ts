/**
 * The connection log and hang recorder, squeezed into one message an agent can
 * read cheaply: days as headings, runs of the same lines folded, ids cut short,
 * and only the recorder's snapshots where something changed. When it is still
 * too long the oldest lines go first.
 *
 * Room names are left out, since the reader may be an agent with no access to
 * those rooms.
 */
export interface HangSnap { t: string; lag: number; dom: number; ev: number; rooms: number; vis: string; path: string; over: string }
export interface HangRecord { started: string; version: string; ended?: string; snaps: HangSnap[]; taps: string[] }

const MAX_LOG_CHARS = 10_000
const LAG_MS = 300
// Longest pattern of lines folded as one: a drop logs up to four in turn.
const MAX_CYCLE = 4

/** Matrix ids keep a few characters: enough to tell two apart. */
export function shortenIds(line: string): string {
  return line
    .replace(/%(21|24|3A|40)/gi, (m) => decodeURIComponent(m))
    .replace(/([!$])([\w-]{4})[\w-]{3,}(?::[\w.-]+(?::\d+)?)?/g, '$1$2…')
    .replace(/@[\w.=-]+:[\w.-]+/g, '@…')
    .replace(/\/m\d{10,}\.\d+/g, '/…')
}

// Lines are the same when only their numbers differ, and not by much: a 3s
// recovery never folds into a 32000s one.
const shape = (message: string) => message.replace(/\d+/g, (n) => '#'.repeat(n.length))

interface Line { time: string; text: string }

function foldRepeats(lines: Line[]): string[] {
  const shapes = lines.map((l) => shape(l.text))
  const out: string[] = []
  let i = 0
  while (i < lines.length) {
    let best = { size: 1, times: 1 }
    for (let size = 1; size <= MAX_CYCLE; size++) {
      let end = i + size
      while (end < lines.length && shapes[end] === shapes[end - size]) end++
      const times = Math.floor((end - i) / size)
      if (times > 1 && size * (times - 1) > best.size * (best.times - 1)) best = { size, times }
    }
    const { size, times } = best
    for (let k = 0; k < size; k++) out.push(`${lines[i + k].time} ${lines[i + k].text}`)
    i += size * times
    if (times > 1) out.push(`  ↑ ${size > 1 ? `these ${size} lines ` : ''}${times - 1}× more, last at ${lines[i - 1].time}`)
  }
  return out
}

export function digestConnectionLog(log: string, maxChars = MAX_LOG_CHARS): string {
  const days: { day: string; lines: Line[] }[] = []
  for (const raw of log.split('\n')) {
    const m = /^(\d{4}-\d\d-\d\d)T(\d\d:\d\d:\d\d)\S* (.*)$/.exec(raw)
    if (!m) continue
    if (days.at(-1)?.day !== m[1]) days.push({ day: m[1], lines: [] })
    days.at(-1)!.lines.push({ time: m[2], text: shortenIds(m[3]) })
  }
  const all = days.flatMap(({ day, lines }) => foldRepeats(lines).map((text) => ({ day, text })))
  if (!all.length) return 'empty'
  let from = all.length
  for (let used = 0; from > 0; from--) {
    used += all[from - 1].text.length + 1
    if (used > maxChars) break
  }
  const out = from ? [`(${from} older lines left out)`] : []
  let day = ''
  for (const line of all.slice(from)) {
    if (line.day !== day) out.push(`# ${day = line.day}`)
    out.push(line.text)
  }
  return out.join('\n')
}

export function digestHangRecord(label: string, r: HangRecord | null): string {
  if (!r) return `${label}: none`
  const seen = (s: HangSnap) => `${s.vis} ${s.path} ${s.over}`
  const kept = r.snaps.filter((s, i) => i === 0 || i === r.snaps.length - 1
    || s.lag >= LAG_MS || seen(s) !== seen(r.snaps[i - 1]))
  return [
    `${label}: v${r.version}, ${r.started} to ${r.ended ?? '(no clean exit)'}, ${kept.length} of ${r.snaps.length} snapshots`,
    ...kept.map((s) => `${s.t} lag ${s.lag} dom ${s.dom} ev ${s.ev} rooms ${s.rooms} ${s.vis} ${shortenIds(s.path)} ${s.over}`),
    ...(r.taps.length ? [`taps: ${r.taps.join('; ')}`] : []),
  ].join('\n')
}
