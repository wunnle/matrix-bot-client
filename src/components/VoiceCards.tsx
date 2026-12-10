import { useEffect, useRef, useState } from 'react'
import { hapticTick } from '../lib/haptics'
import { defaultItem, itemKey, nowIndex, sectionItems, untilText, type CardItem, type CardSection, type Focus, type Mark } from '../lib/voice/cards'

// The one section Jane is talking about, as a list (BEN-398). No titles,
// chips or buttons: the conversation says what it is. The item she's on is
// highlighted; a tap on a row tells her "this one".

interface Props {
  sections: CardSection[]
  focus: Focus
  marks: Record<string, Mark>
  selectItem: (section: string, item: CardItem) => void
}

const hm = (ms: number) => new Date(ms).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false })

function duration(it: CardItem): string | null {
  if (!it.start || !it.end) return null
  const m = Math.round((Date.parse(it.end) - Date.parse(it.start)) / 60_000)
  if (m <= 0) return null
  return m < 60 ? `${m} min` : m % 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m / 60} h`
}

/** The clock, ticking each minute, for the calendar's now line. */
function useMinute(on: boolean): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!on) return
    setNow(Date.now())
    const t = window.setInterval(() => setNow(Date.now()), 30_000)
    return () => window.clearInterval(t)
  }, [on])
  return now
}

export default function VoiceCards({ sections, focus, marks, selectItem }: Props) {
  const listRef = useRef<HTMLDivElement | null>(null)
  const active = sections.find((s) => s.id === focus.section) ?? null
  const isCal = active?.id === 'calendar'
  const now = useMinute(isCal)
  const items = active ? sectionItems(active.id, active.items, focus.item, now, focus.group) : []
  // Tomorrow's list (once today is over) has no now line and no "in 14 h".
  const ahead = isCal && items.some((it) => it.group === 'Tomorrow')
  const highlight = focus.item ?? (active ? defaultItem(active.id, items, now)?.id ?? null : null)

  useEffect(() => {
    const el = listRef.current?.querySelector<HTMLElement>('[data-focus="true"]')
    el?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  }, [highlight, focus.section])

  if (!active) return null

  const lineAt = isCal && !ahead ? nowIndex(items, now) : -1
  const timed = items.filter((it) => !it.allDay && it.end)
  const lastEnd = timed.length ? Math.max(...timed.map((it) => Date.parse(it.end!))) : null

  const nowLine = (
    <div key="now" className="voice-now" aria-label={`Now, ${hm(now)}`}>
      <span className="voice-now-time">{hm(now)}</span>
      <span className="voice-now-rule" />
    </div>
  )

  return (
    <div className={`voice-list${isCal ? ' voice-list--cal' : ''}`} ref={listRef}>
      {items.length === 0 && <p className="voice-list-empty">{active.headline || 'Nothing here.'}</p>}
      {items.map((it, i) => {
        const mark = marks[itemKey(active.id, it.id)] ?? 'none'
        const on = it.id === highlight
        const over = isCal && !it.allDay && it.end != null && Date.parse(it.end) <= now
        const tint = active.id === 'tasks' && /overdue/i.test(`${it.group} ${it.sub ?? ''}`)
        const sub = isCal
          ? it.allDay ? null : [duration(it), !ahead && untilText(it, now)].filter(Boolean).join(' · ') || null
          : it.sub
        return [
          i === lineAt && nowLine,
          <button
            key={it.id}
            type="button"
            data-focus={on}
            className={`voice-row${on ? ' voice-row--focus' : ''}${over ? ' voice-row--over' : ''}${tint ? ' voice-row--overdue' : ''} voice-row--${mark}`}
            onClick={() => { hapticTick(); selectItem(active.id, it) }}
          >
            {isCal && <span className="voice-row-time">{it.allDay || !it.start ? 'All day' : hm(Date.parse(it.start))}</span>}
            <span className="voice-row-text">
              <span className="voice-row-title">{it.title}</span>
              {sub && <span className="voice-row-sub">{sub}</span>}
            </span>
          </button>,
        ]
      })}
      {isCal && !ahead && items.length > 0 && lineAt === items.length && nowLine}
      {isCal && !ahead && lastEnd != null && lastEnd > now && <p className="voice-list-foot">Free after {hm(lastEnd)}</p>}
    </div>
  )
}
