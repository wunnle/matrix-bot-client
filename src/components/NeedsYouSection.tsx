import { useState } from 'react'
import type { NeedsItem, NeedsSection, NeedsYou } from '../lib/needsYou'
import AlertGlyph from './AlertGlyph'

// A section shows this many; one more than that is shown rather than hidden.
const SHOWN = 3

function Row({ item, ago }: { item: NeedsItem; ago: (iso: string) => string }) {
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
  return item.url
    ? <a className="needs-row" href={item.url} target="_blank" rel="noopener noreferrer">{inner}</a>
    : <div className="needs-row">{inner}</div>
}

function Section({ section, ago }: { section: NeedsSection; ago: (iso: string) => string }) {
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
          {(long && !all ? items.slice(0, SHOWN) : items).map((item, i) => <Row key={`${item.url ?? item.title}:${i}`} item={item} ago={ago} />)}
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
  const open = needs.sections.reduce((n, s) => n + s.items.length, 0)
  const failed = needs.sections.some((s) => s.failed)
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
      {needs.sections.map((s) => <Section key={s.label} section={s} ago={ago} />)}
      {needs.note && <p className="needs-note">Not counted: {needs.note}</p>}
    </section>
  )
}
