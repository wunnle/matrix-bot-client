import { useEffect, useRef, useState } from 'react'
import { openOutside } from '../lib/browser'
import { hapticTick } from '../lib/haptics'
import { CARD_SECTIONS, FOLDED_GROUPS, itemKey, type CardAct, type CardItem, type CardSection, type Focus, type Mark } from '../lib/voice/cards'

// The catch-up on screen while Jane goes through it (BEN-398): a chip per
// section, and the section she's on as a list. The item she's talking about is
// highlighted; a tap on an item tells her "this one", the buttons open it or
// act on it straight away.

interface Props {
  sections: CardSection[]
  focus: Focus
  marks: Record<string, Mark>
  pointAt: (section: string | null, item?: string) => void
  selectItem: (section: string, item: CardItem) => void
  actOnItem: (section: string, item: CardItem, act: CardAct) => void
}

const UNDO: Partial<Record<Mark, CardAct>> = { done: 'undone', pending: 'unpend' }

export default function VoiceCards({ sections, focus, marks, pointAt, selectItem, actOnItem }: Props) {
  const listRef = useRef<HTMLDivElement | null>(null)
  const [openGroups, setOpenGroups] = useState<Record<string, boolean>>({})
  const active = sections.find((s) => s.id === focus.section) ?? null

  useEffect(() => {
    if (!focus.item) return
    const el = listRef.current?.querySelector<HTMLElement>('[data-focus="true"]')
    el?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  }, [focus.item, focus.section])

  if (!sections.length) return null

  const groups: Array<{ name: string; items: CardItem[] }> = []
  for (const it of active?.items ?? []) {
    const g = groups.find((x) => x.name === it.group)
    if (g) g.items.push(it)
    else groups.push({ name: it.group, items: [it] })
  }

  return (
    <div className={`voice-cards${active ? ' voice-cards--open' : ''}`}>
      <div className="voice-chips" role="tablist" aria-label="Catch-up sections">
        {CARD_SECTIONS.map((c) => {
          const s = sections.find((x) => x.id === c.id)
          if (!s) return null
          const on = active?.id === c.id
          return (
            <button
              key={c.id}
              type="button"
              role="tab"
              aria-selected={on}
              className={`voice-chip${on ? ' voice-chip--on' : ''}${s.count ? '' : ' voice-chip--empty'}`}
              onClick={() => { hapticTick(); pointAt(on ? null : c.id) }}
            >
              <span className="material-symbols-outlined" aria-hidden>{c.icon}</span>
              <span>{c.short}</span>
              {s.count != null && <span className="voice-chip-count">{s.count}</span>}
            </button>
          )
        })}
      </div>

      {active && (
        <div className="voice-card-list" ref={listRef}>
          {groups.length === 0 && <p className="voice-card-empty">{active.headline || 'Nothing here.'}</p>}
          {groups.map((g) => {
            const folded = FOLDED_GROUPS.has(g.name) && !openGroups[`${active.id}:${g.name}`] && !g.items.some((it) => it.id === focus.item)
            return (
              <section key={g.name} className="voice-card-group">
                <button
                  type="button"
                  className="voice-card-group-head"
                  aria-expanded={!folded}
                  onClick={() => setOpenGroups((o) => ({ ...o, [`${active.id}:${g.name}`]: folded }))}
                >
                  <span>{g.name}</span>
                  <span className="voice-card-group-count">{g.items.length}</span>
                  <span className="material-symbols-outlined" aria-hidden>{folded ? 'expand_more' : 'expand_less'}</span>
                </button>
                {!folded && g.items.map((it) => {
                  const mark = marks[itemKey(active.id, it.id)] ?? 'none'
                  const isFocus = it.id === focus.item
                  const undo = UNDO[mark]
                  const canUndo = active.id === 'discord' && undo
                  return (
                    <div
                      key={it.id}
                      data-focus={isFocus}
                      className={`voice-card${isFocus ? ' voice-card--focus' : ''} voice-card--${mark}`}
                    >
                      <button type="button" className="voice-card-main" onClick={() => { hapticTick(); selectItem(active.id, it) }}>
                        <span className="voice-card-title">{it.title}</span>
                        {it.sub && <span className="voice-card-sub">{it.sub}</span>}
                      </button>
                      <div className="voice-card-acts">
                        {mark === 'busy' && <span className="material-symbols-outlined voice-card-spin" aria-label="Working">progress_activity</span>}
                        {mark === 'error' && <span className="material-symbols-outlined voice-card-err" aria-label="Didn't go through">error</span>}
                        {canUndo ? (
                          <button type="button" className="voice-card-btn voice-card-btn--text" onClick={() => { hapticTick(); actOnItem(active.id, it, undo) }}>Undo</button>
                        ) : mark !== 'busy' && mark !== 'done' && (
                          <>
                            {it.acts?.includes('pend') && (
                              <button type="button" className="voice-card-btn" aria-label="Keep as pending" onClick={() => { hapticTick(); actOnItem(active.id, it, 'pend') }}>
                                <span className="material-symbols-outlined" aria-hidden>bookmark</span>
                              </button>
                            )}
                            {(it.acts?.includes('done') || it.acts?.includes('complete')) && (
                              <button type="button" className="voice-card-btn" aria-label="Mark done" onClick={() => { hapticTick(); actOnItem(active.id, it, it.acts?.includes('complete') ? 'complete' : 'done') }}>
                                <span className="material-symbols-outlined" aria-hidden>check</span>
                              </button>
                            )}
                          </>
                        )}
                        {mark === 'done' && !canUndo && <span className="material-symbols-outlined voice-card-ok" aria-label="Done">check_circle</span>}
                        {it.url && (
                          <button type="button" className="voice-card-btn" aria-label="Open" onClick={() => { hapticTick(); void openOutside(it.url!) }}>
                            <span className="material-symbols-outlined" aria-hidden>open_in_new</span>
                          </button>
                        )}
                      </div>
                    </div>
                  )
                })}
              </section>
            )
          })}
        </div>
      )}
    </div>
  )
}
