import { useState } from 'react'
import { AgentRoomRow } from '../components/RoomList'
import type { RoomSummary } from '../lib/matrix'
import type { RoomAgentState } from '../lib/roomAgentState'
import { agentStatusLabel } from '../lib/roomAgentState'
import { MOD_KEY } from '../lib/paletteKeys'

// Dev only (main.tsx mounts it for ?panes under `vite`): the split view's frame
// as RoomsLayout draws it — room list with pane badges, two panes with their
// headers, focus ring and divider — with stand-in chats, no Matrix login.
// &single shows one room, as below 1100px; &drop shows the "Open beside" zone.
const params = new URLSearchParams(location.search)

const room = (roomId: string, name: string, lastMessage: string): RoomSummary =>
  ({ roomId, name, lastMessage, lastTs: Date.now(), unreadCount: 0, membership: 'join' }) as unknown as RoomSummary

const ROOMS = [
  room('!a', 'BEN-412 Split panes', 'Divider width now persists per device.'),
  room('!b', 'Istanbul events', 'Refreshed for 3 December.'),
  room('!c', 'Home Assistant', 'Living room lights are off.'),
  room('!d', 'Morning digest', 'Three meetings today.'),
]
const AGENTS: Record<string, RoomAgentState> = {
  '!a': { kind: 'working', label: 'Editing RoomsLayout.tsx' },
  '!b': { kind: 'approval' },
}
const CHATS: Record<string, string[]> = {
  '!a': [
    'Pane state is an array of room ids, so a third pane is a small change later.',
    'Open the events room beside this one.',
    'Done: ⌘-click a room, drag it onto the right half, or press ⌘\\ to split.',
  ],
  '!b': [
    'Found 42 events between 3 and 10 December.',
    'Publish the page?',
    '🔐 Approve: vercel deploy --prod',
  ],
  '!c': [
    'Living room lights are off.',
    'Turn on the desk lamp',
    'Desk lamp is on at 60%.',
  ],
}

export default function PanesHarness() {
  const [panes, setPanes] = useState(
    params.has('single') ? ['!a'] : params.has('three') ? ['!a', '!b', '!c'] : ['!a', '!b'],
  )
  const [focused, setFocused] = useState(0)
  const [share, setShare] = useState(0.55)
  const split = panes.length > 1

  const startDrag = (e: React.PointerEvent<HTMLDivElement>) => {
    const main = e.currentTarget.parentElement!
    const rect = main.getBoundingClientRect()
    e.currentTarget.setPointerCapture(e.pointerId)
    const move = (ev: PointerEvent) => setShare(Math.min(0.75, Math.max(0.25, (ev.clientX - rect.left) / rect.width)))
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up) }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
  }

  const pane = (id: string, i: number) => {
    const r = ROOMS.find((x) => x.roomId === id)!
    const agent = AGENTS[id]
    const status = agent && agentStatusLabel(agent)
    return (
      <div
        key={id}
        className={split ? `pane${focused === i ? ' pane--focused' : ''}` : undefined}
        style={split
          ? { order: i * 2, flex: `${panes.length > 2 ? 1 : i === 0 ? share : 1 - share} 1 0px` }
          : { display: 'contents' }}
        onPointerDownCapture={() => setFocused(i)}
      >
        <div className="chat-shell">
          <div className="chat-view">
            <div className="chat-header">
              <div className="chat-header-inner">
                {split && <span className="pane-key">{MOD_KEY}{i + 1}</span>}
                <div className="chat-avatar chat-avatar-fallback">{r.name[0]}</div>
                <div className="chat-header-info">
                  <span className="chat-title-row">
                    {split && <span className={`pane-status-dot pane-status-dot--${agent?.kind ?? 'idle'}`} />}
                    <span className="chat-title">{r.name}</span>
                    {split && status && <span className={`pane-status pane-status--${agent!.kind}`}>{status}</span>}
                  </span>
                </div>
                <button type="button" className="header-sidebar">
                  <span className="material-symbols-outlined" aria-hidden>side_navigation</span>
                </button>
                {split && (
                  <>
                    <button type="button" className="pane-btn" title="Maximize" onClick={() => setPanes([id])}>
                      <span className="material-symbols-outlined" aria-hidden>open_in_full</span>
                    </button>
                    <button type="button" className="pane-btn" title="Close pane" onClick={() => { setPanes(panes.filter((p) => p !== id)); setFocused(0) }}>
                      <span className="material-symbols-outlined" aria-hidden>close</span>
                    </button>
                  </>
                )}
              </div>
            </div>
            <div className="messages">
              <div className="messages-inner">
                {(CHATS[id] ?? []).map((t, j) => (
                  <div key={t} className={`message ${j === 1 ? 'own' : 'other'}`}>
                    <div className="message-body">
                      <div className={`message-pin-surface${j === 1 ? ' message-pin-surface--own' : ''}`}>
                        <div className={j === 1 ? 'bubble' : 'bot-text'}>{t}</div>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </div>
            <div className="chat-footer">
              <div className="input-row glass">
                <button type="button" className="attach-btn"><span className="material-icons" aria-hidden>attach_file</span></button>
                <textarea rows={1} placeholder={!split || focused === i ? 'Message…' : `Click or ${MOD_KEY}${i + 1} to focus`} />
                <button className="send-btn"><span className="send-btn-label">Send</span><span className="send-btn-icon">↑</span></button>
              </div>
            </div>
          </div>
        </div>
      </div>
    )
  }

  return (
    <div className="layout room-open">
      <div className="layout-body">
        <aside className="sidebar">
          <div className="room-list">
            <div className="room-list-body">
              <div className="room-rows">
                {ROOMS.map((r) => {
                  const n = panes.indexOf(r.roomId)
                  return (
                    <AgentRoomRow
                      key={r.roomId}
                      room={r}
                      isActive={n >= 0}
                      hasNotification={false}
                      agent={AGENTS[r.roomId]}
                      paneNumber={split && n >= 0 ? n + 1 : undefined}
                      onSelect={(id) => setPanes(panes.map((p, i) => (i === focused ? id : p)))}
                      onOpenBeside={(id) => setPanes([panes[0], id].filter((p, i, a) => a.indexOf(p) === i))}
                    />
                  )
                })}
              </div>
            </div>
          </div>
        </aside>
        <main className={`main${split ? ' main--split' : ''}`}>
          {panes.map(pane)}
          {panes.slice(1).map((_, i) => (
            <div key={i} className="pane-divider" style={{ order: i * 2 + 1 }} onPointerDown={startDrag} />
          ))}
          {params.has('drop') && (
            <div className="pane-drop">
              <div className="pane-drop-zone" />
              <div className="pane-drop-zone pane-drop-zone--on">
                <span className="pane-drop-label"><span className="material-symbols-outlined" aria-hidden>vertical_split</span>Open beside</span>
              </div>
            </div>
          )}
        </main>
      </div>
    </div>
  )
}
