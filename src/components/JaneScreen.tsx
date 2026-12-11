import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import * as sdk from 'matrix-js-sdk'
import VoiceCards from './VoiceCards'
import { hapticTick } from '../lib/haptics'
import { isThinkingMessage } from '../lib/matrix'
import { fetchCards } from '../lib/voice/context'
import { STARTERS, starterView, type CardItem, type CardSection, type Focus } from '../lib/voice/cards'

// The Jane room's page (BEN-400): the voice screen, typed. Same orb, starters
// and section lists as voice mode, but what he types goes to TextJane (the
// `jane` Hermes profile answering in this room), and her latest reply is the
// line under the orb. The mic opens voice mode (VoiceJane) over it; ending
// that comes back here. TextJane doesn't drive the lists: they open from the
// starters and close from the orb.

interface Props {
  client: sdk.MatrixClient
  roomId: string
  /** The room's bot is typing. */
  typing: boolean
  /** Open voice mode; made inside the tap for iOS. */
  onTalk: () => void
  /** Dev harness only: fake catch-up items. */
  getCards?: (section?: string) => Promise<CardSection[]>
}

const CARDS_REFRESH_MS = 60_000
/** Past this, an unanswered message no longer counts as "she's thinking". */
const WAIT_MAX_MS = 4 * 60_000

/** Her reply as one plain line of text: no markdown marks, links as their text. */
function plainReply(body: string): string {
  return body
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/^\s*(#{1,6}|>)\s+/gm, '')
    .replace(/\*\*|__|`/g, '')
    .replace(/^\s*[-•]\s+/gm, '· ')
    .replace(/\n{2,}/g, '\n')
    .trim()
}

interface Last { jane: { text: string; ts: number } | null; mine: number }

/** Her latest answer and when he last wrote. Voice logs, tool progress and thinking lines aren't answers. */
function readLast(client: sdk.MatrixClient, roomId: string): Last {
  const room = client.getRoom(roomId)
  const events = room?.getLiveTimeline().getEvents() ?? []
  const me = client.getUserId()
  let jane: Last['jane'] = null
  let mine = 0
  for (let i = events.length - 1; i >= 0 && (!jane || !mine); i--) {
    const ev = events[i]
    if (ev.getType() !== 'm.room.message' || ev.isRedacted()) continue
    if (ev.getRelation()?.rel_type === 'm.replace') continue
    const c = (ev.replacingEvent()?.getContent()?.['m.new_content'] ?? ev.getContent()) as Record<string, unknown>
    const body = typeof c.body === 'string' ? c.body : ''
    if (ev.getSender() === me) { if (!mine) mine = ev.getTs(); continue }
    if (jane || !body.trim() || c['com.construct.voice_log'] || c['com.construct.machine'] || c['com.construct.tool_progress'] || isThinkingMessage(body)) continue
    jane = { text: plainReply(body), ts: ev.getTs() }
  }
  return { jane, mine }
}

function FollowText({ className, text }: { className: string; text: string }) {
  const ref = useRef<HTMLParagraphElement | null>(null)
  useLayoutEffect(() => {
    const el = ref.current
    if (el) el.scrollTop = 0
  }, [text])
  return <p ref={ref} className={className}>{text}</p>
}

export default function JaneScreen({ client, roomId, typing, onTalk, getCards = fetchCards }: Props) {
  const [sections, setSections] = useState<CardSection[]>([])
  const [focus, setFocus] = useState<Focus>({ section: null, item: null })
  const [last, setLast] = useState<Last>(() => readLast(client, roomId))
  const [draft, setDraft] = useState('')
  const [error, setError] = useState('')
  const [now, setNow] = useState(() => Date.now())

  useEffect(() => {
    let alive = true
    const load = () => { void getCards().then((got) => { if (!alive) return; setNow(Date.now()); if (got.length) setSections(got) }) }
    load()
    const t = window.setInterval(load, CARDS_REFRESH_MS)
    return () => { alive = false; window.clearInterval(t) }
  }, [getCards])

  useEffect(() => {
    const room = client.getRoom(roomId)
    const read = () => setLast(readLast(client, roomId))
    read()
    if (!room) return
    room.on(sdk.RoomEvent.Timeline, read)
    room.on(sdk.RoomEvent.Redaction, read)
    room.on(sdk.RoomEvent.LocalEchoUpdated, read)
    return () => {
      room.off(sdk.RoomEvent.Timeline, read)
      room.off(sdk.RoomEvent.Redaction, read)
      room.off(sdk.RoomEvent.LocalEchoUpdated, read)
    }
  }, [client, roomId])

  // A new answer may have changed a list (a task she added, an item marked done).
  const janeTs = last.jane?.ts
  useEffect(() => {
    if (!janeTs) return
    const t = window.setTimeout(() => { void getCards().then((got) => { if (got.length) setSections(got) }) }, 3000)
    return () => window.clearTimeout(t)
  }, [janeTs, getCards])

  const waiting = typing || (last.mine > (last.jane?.ts ?? 0) && now - last.mine < WAIT_MAX_MS)
  useEffect(() => {
    if (!waiting) return
    const t = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(t)
  }, [waiting])

  const say = useCallback((text: string) => {
    const body = text.trim()
    if (!body) return
    setError('')
    setNow(Date.now())
    client.sendMessage(roomId, {
      msgtype: 'm.text',
      body,
      'com.construct.client': 'construct-web',
    } as never).catch(() => setError("Couldn't send that. Check the connection and try again."))
  }, [client, roomId])

  const selectItem = useCallback((section: string, item: CardItem) => {
    hapticTick()
    setFocus((f) => ({ ...f, section, item: item.id }))
    const ref = section === 'discord' ? ` [id ${item.id}]` : section === 'tasks' && item.acts?.includes('complete') ? ` [uid ${item.id}]` : ''
    say([`Tell me about this one: ${item.title}${ref}`, item.sub].filter(Boolean).join('\n'))
  }, [say])

  const cardsOpen = sections.some((s) => s.id === focus.section)
  const waitText = waiting ? (last.mine && !typing ? `Thinking · ${Math.max(0, Math.round((now - last.mine) / 1000))}s` : 'Thinking') : ''
  const line = last.jane?.text ?? ''
  const status = waiting ? 'thinking' : 'listening'
  const orb = (
    <button
      type="button"
      className={`voice-orb voice-orb--${status} jane-orb`}
      aria-label={cardsOpen ? 'Close the list' : 'Jane'}
      onClick={() => { if (cardsOpen) { hapticTick(); setFocus({ section: null, item: null }) } }}
    />
  )

  return (
    <div className={`voice-mode jane-screen${cardsOpen ? ' voice-mode--cards' : ''}`} aria-label="Jane">
      {cardsOpen ? (
        <>
          <VoiceCards sections={sections} focus={focus} marks={{}} selectItem={selectItem} />
          <div className="voice-dock" aria-live="polite">
            {orb}
            <FollowText className="voice-dock-caption" text={waitText || line} />
          </div>
        </>
      ) : (
        <div className="voice-mode-stage" aria-live="polite">
          {orb}
          <p className="voice-mode-status">{waitText || (line ? 'Jane' : 'Type to Jane, or tap the mic to talk')}</p>
          {line && <FollowText className="voice-mode-line jane-line" text={line} />}
          {error && <p className="voice-mode-error">{error}</p>}
        </div>
      )}

      {!cardsOpen && (
        <div className="voice-starters" aria-label="Start with">
          {STARTERS.map((s) => {
            const sec = s.section ? sections.find((x) => x.id === s.section) : undefined
            const v = starterView(s, sec, now)
            return (
              <button
                key={s.label}
                type="button"
                className={`voice-starter${s.section ? '' : ' voice-starter--main'}`}
                onClick={() => {
                  hapticTick()
                  if (s.section) setFocus({ section: s.section, item: null, ...(s.group ? { group: s.group } : {}) })
                  say(v.say)
                }}
              >
                {v.label}
                {v.n != null && <span className="voice-starter-n">{v.n}</span>}
              </button>
            )
          })}
        </div>
      )}

      <form
        className="voice-mode-type jane-type"
        onSubmit={(e) => { e.preventDefault(); if (draft.trim()) { hapticTick(); say(draft); setDraft('') } }}
      >
        <input
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          placeholder="Type to Jane"
          aria-label="Type to Jane"
          enterKeyHint="send"
        />
        {draft.trim() ? (
          <button type="submit" className="voice-send" aria-label="Send">
            <span className="material-symbols-outlined" aria-hidden>arrow_upward</span>
          </button>
        ) : (
          <button type="button" className="voice-send" aria-label="Talk to Jane" onClick={() => { hapticTick(); onTalk() }}>
            <span className="material-symbols-outlined" aria-hidden>mic</span>
          </button>
        )}
      </form>
    </div>
  )
}
