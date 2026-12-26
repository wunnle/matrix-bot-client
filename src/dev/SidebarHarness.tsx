import { useEffect, useState } from 'react'
import ModelMenu from '../components/ModelMenu'
import RoomDetails from '../components/RoomDetails'
import RoomSidebar, { type RoomOverview, type SidebarTab } from '../components/RoomSidebar'
import { collectRoomMedia } from '../lib/roomMedia'
import { useEdgeSwipes, useSwipe } from '../hooks/useSwipe'
import { parsePinnedDoc } from '../hooks/usePinnedDoc'
import { needsApi } from '../lib/needsAct'
import type { Message } from '../types'

// Dev only (main.tsx mounts it for ?sidebar under `vite`): the side panel
// opening and closing beside a stand-in chat, as ChatView drives it, no Matrix
// login. &closed starts it shut, &unseen shows the header's dot, &layout puts
// it in the app's frame with messages and a composer. For frames of the slide,
// &motion=in|out&t=ms holds the panel that far into it.
const params = new URLSearchParams(location.search)
const frozen = params.get('motion') as 'in' | 'out' | null
const layout = params.has('layout')

const at = Date.now() - 3_600_000
const message = (eventId: string, body: string, extra: Partial<Message> = {}): Message => ({
  eventId, sender: '@bot:example.org', body, timestamp: at, isOwnMessage: false, ...extra,
} as Message)
const MESSAGES = [
  message('$a1', 'Published', { artifact: { url: 'https://claude.ai/artifact/abc', title: 'Sidebar motion plan', description: 'Slide in, slide out, one rewrap.' } }),
  message('$a2', 'Published', { artifact: { url: 'https://claude.ai/artifact/def', title: 'Icon candidates' } }),
  message('$l1', 'See https://developer.mozilla.org/en-US/docs/Web/CSS/overflow for clip'),
]
const MODELS = ['claude-opus-5-5', 'claude-sonnet-5-6', 'claude-haiku-5-5']
const OVERVIEW: RoomOverview = {
  approval: null,
  blocked: null,
  plan: [
    { text: 'Slide the panel in', state: 'done' },
    { text: 'Tidy the header', state: 'now' },
    { text: 'Ship', state: 'todo' },
  ],
  issues: [],
  issuesFrom: null,
}
// &needs pins a made-up "Needs you" list, &needs=empty a finished one,
// &needs=fail one whose rows can't be ticked off.
needsApi.post = () => new Promise((done) => setTimeout(() => done(params.get('needs') === 'fail' ? { ok: false, error: "Sinan's server didn't answer in time." } : { ok: true }), 400))
const withAct = (kind: string) => <T extends object>(row: T, i: number) => ({ ...row, act: { kind, ids: [`${kind}-${i}`] } })
const H = 3_600_000
const item = (title: string, meta: string, hours: number, key?: string) => ({ title, meta, key, at: Date.now() - hours * H, url: 'https://example.org/' })
const NEEDS = {
  rest: '# Ideas\n\n## Triage tasks for trial candidates\n\nUse issues in triage as trial tasks.\n\n- [ABC-81](https://example.org) — Improve planner statistics',
  note: '29 older urgent errors still unresolved in Sentry · 10 kept for later · 7 quiet items (reactions, summaries, status changes)',
  sections: params.get('needs') === 'empty' ? [] : [
    { kind: 'error', label: 'Urgent', items: [item('QueryFailedError: null value in column "region_code" of relation "region" violates not-null constraint', 'app-static · 51 events · 0 users', 3), item('Background ANR', 'app-mobile · 1 event · 1 user', 9)] },
    { kind: 'review', label: 'Reviews', items: [item('Faster runs in CI', 'ada · Changes requested by you', 5, 'web#254'), item('QA review skill', 'grace', 124, 'web#255')] },
    { kind: 'message', label: 'Discord', failed: 'Sat 10:00', items: [item('Just FYI if you find it useful', 'Ada · #notifs › Detection increase', 2), item("I'll be travelling and working from there for a month. I may take a couple more days off while there but no plans yet", 'Grace · #engineering › Grace Jan 6-8', 60), item('We are redesigning the offer box', 'Linus · #foundation › Playtest', 124), item('The release has gone live', 'Dan · #deployments › v3', 126)].map(withAct('discord')) },
    { kind: 'issue', label: 'Linear', items: Array.from({ length: 16 }, (_, i) => item(i % 2 ? 'Trial kick-off' : 'Fail CI when a PR adds a critical dependency vulnerability', i % 2 ? 'Assigned to you · grace · Backlog' : 'Mentioned you · dan · In Review', 20 + i * 9, `ABC-${100 + i}`)).map(withAct('linear')) },
  ],
}
const CHAT = [
  'The panel slides in from the right and back out, the way the swipes move it on the phone.',
  'On a wide screen the chat takes its new width at once, so this paragraph rewraps a single time instead of on every frame of the animation. That is the part that looked jerky when the width itself was animated, because every line of every message reflowed sixty times a second.',
  'Dragging the left edge still resizes it immediately; only a transform moves during the slide.',
]

export default function SidebarHarness() {
  const media = collectRoomMedia(MESSAGES)
  const [tab, setTab] = useState<SidebarTab>('room')
  const [model, setModel] = useState('claude-opus-5-5')
  const [picking, setPicking] = useState(false)
  const [open, setOpen] = useState(!params.has('closed') || frozen === 'in')
  const [motion, setMotion] = useState<'in' | 'out' | null>(frozen)
  const toggle = () => {
    setMotion(window.matchMedia('(prefers-reduced-motion: reduce)').matches ? null : open ? 'out' : 'in')
    setOpen(!open)
  }
  useEffect(() => {
    if (!motion || frozen) return
    const timer = setTimeout(() => setMotion(null), 500)
    return () => clearTimeout(timer)
  }, [motion])
  const [listOpen, setListOpen] = useState(false)
  const listSwipe = useSwipe((direction) => { if (direction === 'left') setListOpen(false) })
  const edgeSwipes = useEdgeSwipes({ onLeftEdge: () => setListOpen(true), onRightEdge: () => { if (!open) toggle() } })
  const unseen = !open && params.has('unseen')
  const shell = (
    <div className="chat-shell" style={layout ? undefined : { height: '100vh' }}>
      {frozen && (
        <style>{`.room-sidebar--${frozen} { animation-play-state: paused; animation-delay: -${Number(params.get('t') ?? 0)}ms; }`}</style>
      )}
      <div className="chat-view" {...edgeSwipes}>
        <div className="chat-header">
          <div className="chat-header-inner">
            <button className="back" onClick={() => setListOpen(true)}>←</button>
            <div className="chat-avatar chat-avatar-fallback">B</div>
            <div className="chat-header-info">
              <span className="chat-title">Sidebar polish</span>
            </div>
            <button
              type="button"
              className={`header-sidebar${open ? ' header-sidebar--open' : ''}${unseen ? ' header-sidebar--unseen' : ''}`}
              aria-pressed={open}
              onClick={toggle}
            >
              <span className="material-symbols-outlined" aria-hidden>side_navigation</span>
            </button>
          </div>
        </div>
        {layout ? (
          <>
            <div className="messages">
              <div className="messages-inner">
                {CHAT.map((t, i) => (
                  <div key={t} className={`message ${i === 1 ? 'own' : 'other'}`}>
                    <div className="message-body">
                      <div className={`message-pin-surface${i === 1 ? ' message-pin-surface--own' : ''}`}>
                        <div className={i === 1 ? 'bubble' : 'bot-text'}>{t}</div>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </div>
            <div className="chat-footer">
              <div className="input-row glass">
                <button type="button" className="attach-btn"><span className="material-icons" aria-hidden>attach_file</span></button>
                <textarea rows={1} placeholder="Message…" />
                <button className="send-btn"><span className="send-btn-label">Send</span><span className="send-btn-icon">↑</span></button>
              </div>
            </div>
          </>
        ) : (
          <div style={{ padding: 20, display: 'grid', gap: 12 }}>
            {CHAT.map((t) => <div key={t} className="bot-text">{t}</div>)}
          </div>
        )}
      </div>
      {(open || motion === 'out') && (
        <RoomSidebar
          overview={params.has('needs') ? { ...OVERVIEW, plan: null, pinned: parsePinnedDoc({ title: 'Needs you', markdown: '-', updated: at, needs: NEEDS }, 0) } : OVERVIEW}
          details={
            <RoomDetails
              model={model}
              topic="agent/benderdev-209"
              onModel={() => setPicking(!picking)}
              menu={picking && (
                <ModelMenu
                  current={model}
                  options={MODELS.map((id) => `!model ${id}`)}
                  loading={false}
                  onPick={(option) => { setModel(option.replace('!model ', '')); setPicking(false) }}
                  onClose={() => setPicking(false)}
                />
              )}
            />
          }
          media={media}
          mediaUrls={{}}
          hasMore={false}
          loadingMore={false}
          onLoadMore={() => {}}
          onJump={() => {}}
          onOpenImage={() => {}}
          onClose={toggle}
          motion={motion}
          onMotionEnd={() => { if (!frozen) setMotion(null) }}
          tab={tab}
          onTab={setTab}
          openArtifact={null}
          onOpenArtifact={() => {}}
          browserUrl={null}
          onBrowserUrl={() => {}}
          roomId="!harness:example.org"
        />
      )}
    </div>
  )
  if (!layout) return shell
  // The app's frame around it, as RoomsLayout draws it: the room list, then the room.
  return (
    <div className={`layout room-open${listOpen ? ' room-list-open' : ''}`}>
      <div className="layout-body">
        <aside className="sidebar" {...listSwipe}>
          <div style={{ padding: 16, color: 'var(--text-muted)' }}>Room list</div>
        </aside>
        <div className="room-list-backdrop" onClick={() => setListOpen(false)} aria-hidden="true" />
        <main className="main">{shell}</main>
      </div>
    </div>
  )
}
