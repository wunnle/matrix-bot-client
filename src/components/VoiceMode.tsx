import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import VoiceCards from './VoiceCards'
import { createPortal } from 'react-dom'
import type * as sdk from 'matrix-js-sdk'
import { useVoiceSession, type VoiceStatus } from '../hooks/useVoiceSession'
import { createVoiceAudioContext } from '../lib/voice/audio'
import type { Preroll } from '../lib/voice/preroll'
import { hapticTick } from '../lib/haptics'
import { useReloadHold } from '../lib/reloadHold'
import { STARTERS, starterView, type CardSection } from '../lib/voice/cards'

/** Her line in a fixed-height box that keeps the newest words in view as it grows. */
function FollowText({ className, text }: { className: string; text: string }) {
  const ref = useRef<HTMLParagraphElement | null>(null)
  useLayoutEffect(() => {
    const el = ref.current
    if (el) el.scrollTop = el.scrollHeight
  }, [text])
  return <p ref={ref} className={className}>{text}</p>
}

// Full-screen voice mode for a room (BEN-390). Opened from the header's voice
// button, which creates the AudioContext inside its tap (iOS needs that) and
// hands it here. No header: with nothing on screen it's the orb and Jane's last
// line; when she talks about a section, that section's list and a dock
// (BEN-398).

const STATUS_LABEL: Record<VoiceStatus, string> = {
  connecting: 'Connecting…',
  listening: 'Listening',
  hearing: 'Hearing you',
  thinking: 'Thinking',
  speaking: 'Speaking',
  waiting: 'Asking the room',
  ended: 'Ended',
  error: 'Something broke',
}

function clock(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

interface Props {
  client: sdk.MatrixClient
  roomId: string
  roomName: string
  /** Dev harness only: a fake xAI client secret. */
  getToken?: () => Promise<string>
  idleMs?: number
  /** Dev harness only: fake mic audio from before the screen opened. */
  preroll?: () => Promise<Preroll | null>
  /** Dev harness only: a fake context snapshot instead of the Pi's. */
  getSnapshot?: () => Promise<string>
  /** Dev harness only: fake catch-up items for the screen. */
  getCards?: (section?: string) => Promise<CardSection[]>
  /** Made in the tap that opened voice mode. */
  audioContext: AudioContext
  onClose: () => void
  /** End closes voice mode at once (the Jane room, whose page is the text side: BEN-400). Unmounting ends and logs the session. */
  endCloses?: boolean
}

export default function VoiceMode({ client, roomId, roomName, audioContext, onClose, endCloses, getToken, idleMs, preroll, getSnapshot, getCards }: Props) {
  const {
    status, error, lines, elapsedMs, muted, setMuted, endReason, waitingSince, now, start, end, orbRef, sendText, cards,
  } = useVoiceSession({ client, roomId, roomName, getToken, idleMs, preroll, getSnapshot, getCards })
  useReloadHold(status !== 'ended' && status !== 'error')
  const [typing, setTyping] = useState(false)
  const [draft, setDraft] = useState('')
  useEffect(() => { void start(audioContext) }, [start, audioContext])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const live = status !== 'ended' && status !== 'error'
  // Once it's over, back to the plain screen so the error and minutes show.
  const cardsOpen = live && cards.sections.some((s) => s.id === cards.focus.section)
  const statusText = status === 'waiting' && waitingSince
    ? `Asking the room · ${clock(now - waitingSince)}`
    : status === 'ended' && endReason === 'idle'
      ? 'Hung up after a minute of quiet'
      : STATUS_LABEL[status]
  const lastLine = [...lines].reverse().find((l) => l.who === 'grok')?.text ?? ''
  const orb = <div ref={orbRef} className={`voice-orb voice-orb--${status}`} aria-hidden />

  return createPortal(
    <div className={`voice-mode${cardsOpen ? ' voice-mode--cards' : ''}`} role="dialog" aria-modal="true" aria-label={`Voice · ${roomName}`}>
      {cardsOpen ? (
        <>
          <VoiceCards sections={cards.sections} focus={cards.focus} marks={cards.marks} selectItem={cards.selectItem} />
          <div className="voice-dock" aria-live="polite">
            {orb}
            <FollowText className="voice-dock-caption" text={lastLine && status !== 'waiting' && status !== 'connecting' ? lastLine : statusText} />
          </div>
        </>
      ) : (
        <div className="voice-mode-stage" aria-live="polite">
          {orb}
          <p className="voice-mode-status">{statusText}</p>
          {lastLine && <FollowText className="voice-mode-line" text={lastLine} />}
          {error && <p className="voice-mode-error">{error}</p>}
          {!live && elapsedMs > 0 && <p className="voice-mode-used">{clock(elapsedMs)} used</p>}
        </div>
      )}

      {live && !cardsOpen && (
        <div className="voice-starters" aria-label="Start with">
          {STARTERS.map((s) => {
            const sec = s.section ? cards.sections.find((x) => x.id === s.section) : undefined
            const { label, say, n } = starterView(s, sec, Date.now())
            return (
              <button
                key={s.label}
                type="button"
                className={`voice-starter${s.section ? '' : ' voice-starter--main'}`}
                onClick={() => { hapticTick(); if (s.section) cards.pointAt(s.section, undefined, s.group); sendText(say) }}
              >
                {label}
                {n != null && <span className="voice-starter-n">{n}</span>}
              </button>
            )
          })}
        </div>
      )}

      {live && typing && (
        <form
          className="voice-mode-type"
          onSubmit={(e) => { e.preventDefault(); if (draft.trim()) { hapticTick(); sendText(draft); setDraft('') } }}
        >
          <input
            autoFocus
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder="Type to Jane"
            aria-label="Type to Jane"
            enterKeyHint="send"
            disabled={status === 'connecting'}
          />
          <button type="submit" className="voice-send" aria-label="Send" disabled={!draft.trim()}>
            <span className="material-symbols-outlined" aria-hidden>arrow_upward</span>
          </button>
        </form>
      )}

      <div className="voice-mode-controls">
        {live ? (
          <>
            <button
              type="button"
              className={`voice-btn${typing ? ' voice-btn--on' : ''}`}
              aria-pressed={typing}
              aria-label={typing ? 'Hide keyboard' : 'Type instead'}
              onClick={() => { hapticTick(); setTyping(!typing) }}
            >
              <span className="material-symbols-outlined" aria-hidden>keyboard</span>
            </button>
            <button
              type="button"
              className={`voice-btn${muted ? ' voice-btn--on' : ''}`}
              aria-pressed={muted}
              aria-label={muted ? 'Unmute' : 'Mute'}
              onClick={() => { hapticTick(); setMuted(!muted) }}
              disabled={status === 'connecting'}
            >
              <span className="material-symbols-outlined" aria-hidden>{muted ? 'mic_off' : 'mic'}</span>
            </button>
            <span className="voice-mode-clock" title="Minutes used in this session">{elapsedMs > 0 ? clock(elapsedMs) : ''}</span>
            <button
              type="button"
              className="voice-btn voice-btn--end"
              onClick={() => { hapticTick(); if (endCloses) onClose(); else end('user') }}
            >
              End
            </button>
          </>
        ) : (
          <>
            <button type="button" className="voice-btn voice-btn--wide" onClick={onClose}>Done</button>
            <button
              type="button"
              className="voice-btn voice-btn--wide voice-btn--primary"
              onClick={() => { hapticTick(); void start(createVoiceAudioContext()) }}
            >
              Talk again
            </button>
          </>
        )}
      </div>
    </div>,
    document.body,
  )
}
