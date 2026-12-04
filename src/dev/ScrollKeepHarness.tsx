import { memo, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { visitRooms, type MountedRooms } from '../lib/panes'

// Dev only (main.tsx mounts it for ?scrollkeep under `vite`): RoomsLayout's
// mounting of visited rooms, with a stand-in for ChatView's scroll memory
// (remember scrollTop while visible, put it back when shown again), to check
// that switching rooms and focusing panes keeps each room's place.
// &old renders the rooms in MRU order, as before the fix, for comparison.
// Driven from page eval through window.__scrollKeep.
const old = new URLSearchParams(location.search).has('old')
const MAX_MOUNTED = 5

const Room = memo(function Room({ id, isActive }: { id: string; isActive: boolean }) {
  const ref = useRef<HTMLDivElement>(null)
  const last = useRef(0)
  const wasActive = useRef(false)
  useLayoutEffect(() => {
    if (!isActive) { wasActive.current = false; return }
    if (wasActive.current) return
    wasActive.current = true
    if (ref.current) ref.current.scrollTop = last.current
  }, [isActive])
  return (
    <div
      ref={ref}
      className="messages"
      data-room={id}
      style={{ flex: 1, overflow: 'auto' }}
      onScroll={(e) => { if (e.currentTarget.clientHeight) last.current = e.currentTarget.scrollTop }}
    >
      {Array.from({ length: 300 }, (_, i) => <div key={i} style={{ height: 24 }}>{id} message {i}</div>)}
    </div>
  )
})

declare global {
  interface Window { __scrollKeep?: { show: (panes: string[], focused?: number) => void } }
}

export default function ScrollKeepHarness() {
  const [panes, setPanes] = useState<string[]>(['A'])
  const [focused, setFocused] = useState(0)
  const [mounted, setMounted] = useState<MountedRooms>({ mru: [], order: [] })
  const active = panes[focused]
  const split = panes.length > 1

  useEffect(() => {
    window.__scrollKeep = { show: (p, f = 0) => { setPanes(p); setFocused(f) } }
  }, [])
  useEffect(() => {
    const want = [...panes.filter((id) => id !== active), active]
    setMounted((prev) => visitRooms(prev, want, MAX_MOUNTED))
  }, [active, panes])

  return (
    <main className={`main${split ? ' main--split' : ''}`} style={{ display: 'flex', height: '100vh' }}>
      {(old ? mounted.mru : mounted.order).map((id) => {
        const pane = panes.indexOf(id)
        const style = pane < 0 ? { display: 'none' } : split ? { order: pane * 2, flex: '1 1 0px', display: 'flex' } : { display: 'contents' }
        return (
          <div key={id} style={style}>
            <Room id={id} isActive={pane >= 0} />
          </div>
        )
      })}
    </main>
  )
}
