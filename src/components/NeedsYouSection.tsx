import { useEffect, useRef, useState } from 'react'
import type { NeedsAct, NeedsItem, NeedsSection, NeedsYou } from '../lib/needsYou'
import { NEEDS_ACT_WORDS, needsApi } from '../lib/needsAct'
import { hapticTick } from '../lib/haptics'
import AlertGlyph from './AlertGlyph'

// A section shows this many; one more than that is shown rather than hidden.
const SHOWN = 3
// How long the bar that offers Undo stays.
const UNDO_MS = 7000

const actId = (act: NeedsAct) => `${act.kind}:${act.ids.join()}`

type Tick = (item: NeedsItem, act: NeedsAct) => void

function Row({ item, ago, onTick }: { item: NeedsItem; ago: (iso: string) => string; onTick: Tick }) {
  const { act } = item
  const inner = (
    <>
      <span className="needs-row-title">
        {item.key && <span className="needs-row-key">{item.key}</span>}
        {item.title}
      </span>
      {(item.meta || item.at) && (
        <span className="needs-row-meta">
          <span className="needs-row-meta-text">{item.meta}</span>
          {item.at && <time dateTime={new Date(item.at).toISOString()}>{ago(new Date(item.at).toISOString())}</time>}
        </span>
      )}
    </>
  )
  const name = act && `${NEEDS_ACT_WORDS[act.kind].button}: ${item.key ? `${item.key} ` : ''}${item.title}`
  return (
    <div className="needs-row">
      {item.url
        ? <a className="needs-row-main" href={item.url} target="_blank" rel="noopener noreferrer">{inner}</a>
        : <div className="needs-row-main">{inner}</div>}
      {act && (
        <button type="button" className="needs-tick" aria-label={name} title={NEEDS_ACT_WORDS[act.kind].button} onClick={() => onTick(item, act)}>
          <span className="material-symbols-outlined" aria-hidden="true">check_circle</span>
        </button>
      )}
    </div>
  )
}

function Section({ section, ago, onTick }: { section: NeedsSection; ago: (iso: string) => string; onTick: Tick }) {
  const [all, setAll] = useState(false)
  const { items, kind, label, failed } = section
  const long = items.length > SHOWN + 1
  return (
    <section className="needs-section" aria-label={label}>
      <h4 className="needs-section-head">
        <span className={`needs-section-icon needs-section-icon--${kind}`}><AlertGlyph kind={kind} size={15} /></span>
        {label}
        <span className="needs-count">{items.length}</span>
      </h4>
      {failed && <p className="needs-failed">Couldn't check since {failed}</p>}
      {items.length > 0 && (
        <div className="needs-card">
          {(long && !all ? items.slice(0, SHOWN) : items).map((item, i) => <Row key={item.act ? actId(item.act) : `${item.url ?? item.title}:${i}`} item={item} ago={ago} onTick={onTick} />)}
          {long && (
            <button type="button" className="needs-more" aria-expanded={all} onClick={() => setAll(!all)}>
              {all ? 'Show fewer' : `Show ${items.length - SHOWN} more`}
            </button>
          )}
        </div>
      )}
    </section>
  )
}

/** Everything waiting on you, by where it came from (see lib/needsYou.ts). */
export default function NeedsYouSection({ needs, updated, ago }: { needs: NeedsYou; updated: string; ago: (iso: string) => string }) {
  // Ticked-off rows go at once; the pinned list follows when the Pi has done it.
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set())
  const [bar, setBar] = useState<{ item: NeedsItem; act: NeedsAct; error?: string } | null>(null)
  // One at a time, so an Undo can't overtake what it undoes.
  const queue = useRef<Promise<unknown>>(Promise.resolve())
  // What the Pi has really done, to fall back to when a step fails.
  const saved = useRef(new Set<string>())

  useEffect(() => {
    if (!bar) return
    const timer = setTimeout(() => setBar(null), UNDO_MS)
    return () => clearTimeout(timer)
  }, [bar])

  const send = (item: NeedsItem, act: NeedsAct, undo: boolean) => {
    const show = (hidden: boolean) => setTicked((prev) => {
      const next = new Set(prev)
      if (hidden) next.add(actId(act))
      else next.delete(actId(act))
      return next
    })
    hapticTick()
    show(!undo)
    setBar(undo ? null : { item, act })
    queue.current = queue.current.then(async () => {
      const r = await needsApi.post(act, undo)
      if (r.ok) {
        if (undo) saved.current.delete(actId(act))
        else saved.current.add(actId(act))
        return
      }
      show(saved.current.has(actId(act)))
      setBar({ item, act, error: r.error || 'Something went wrong.' })
    })
  }

  const sections = needs.sections
    .map((s) => ({ ...s, items: s.items.filter((i) => !i.act || !ticked.has(actId(i.act))) }))
    .filter((s) => s.items.length > 0 || s.failed)
  const open = sections.reduce((n, s) => n + s.items.length, 0)
  const failed = sections.some((s) => s.failed)
  return (
    <section className="room-sidebar-section needs" aria-label="Needs you">
      <header className="needs-head">
        <h3 className="needs-title">Needs you</h3>
        {open > 0 && <span className="needs-total">{open}</span>}
        <span className="needs-updated">{updated}</span>
      </header>
      {open === 0 && !failed && (
        <div className="needs-done">
          <span className="material-symbols-outlined" aria-hidden="true">check_circle</span>
          You're caught up
        </div>
      )}
      {sections.map((s) => <Section key={s.label} section={s} ago={ago} onTick={(item, act) => send(item, act, false)} />)}
      {needs.note && <p className="needs-note">Not counted: {needs.note}</p>}
      <div className="needs-bar-slot" role="status">
        {bar && (
          <div className={`needs-bar${bar.error ? ' needs-bar--error' : ''}`}>
            <span className="needs-bar-text">
              {bar.error ? "Didn't work: " : `${NEEDS_ACT_WORDS[bar.act.kind].done}: `}
              {bar.error ?? (bar.item.key || bar.item.title)}
            </span>
            {!bar.error && <button type="button" onClick={() => send(bar.item, bar.act, true)}>Undo</button>}
          </div>
        )}
      </div>
    </section>
  )
}
