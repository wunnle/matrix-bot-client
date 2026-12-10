import { useEffect, useRef, useState } from 'react'
import VoiceCards from './VoiceCards'
import { createPortal } from 'react-dom'
import type * as sdk from 'matrix-js-sdk'
import { useVoiceSession, type VoiceStatus } from '../hooks/useVoiceSession'
import { createVoiceAudioContext } from '../lib/voice/audio'
import type { Preroll } from '../lib/voice/preroll'
import { hapticTick } from '../lib/haptics'

// Full-screen voice mode for a room (BEN-390). Opened from the header's voice
// button, which creates the AudioContext inside its tap (iOS needs that) and
// hands it here.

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
  /** Made in the tap that opened voice mode. */
  audioContext: AudioContext
  onClose: () => void
}

export default function VoiceMode({ client, roomId, roomName, audioContext, onClose, getToken, idleMs, preroll, getSnapshot }: Props) {
  const {
    status, error, lines, elapsedMs, muted, setMuted, endReason, waitingSince, now, start, end, orbRef, sendText, cards,
  } = useVoiceSession({ client, roomId, roomName, getToken, idleMs, preroll, getSnapshot })
  const logRef = useRef<HTMLDivElement | null>(null)
  const [typing, setTyping] = useState(false)
  const [draft, setDraft] = useState('')
  const cardsOpen = cards.sections.some((s) => s.id === cards.focus.section)

  useEffect(() => { void start(audioContext) }, [start, audioContext])

  useEffect(() => {
    logRef.current?.scrollTo({ top: logRef.current.scrollHeight, behavior: 'smooth' })
  }, [lines])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const live = status !== 'ended' && status !== 'error'
  const statusText = status === 'waiting' && waitingSince
    ? `Asking the room · ${clock(now - waitingSince)}`
    : status === 'ended' && endReason === 'idle'
      ? 'Hung up after a minute of quiet'
      : STATUS_LABEL[status]

  return createPortal(
    <div className={`voice-mode${cardsOpen ? ' voice-mode--cards' : ''}`} role="dialog" aria-modal="true" aria-label={`Voice · ${roomName}`}>
      <div className="voice-mode-top">
        <div className="voice-mode-title">
          <span className="voice-mode-eyebrow">Voice</span>
          <span className="voice-mode-room">{roomName}</span>
        </div>
        <span className="voice-mode-clock" title="Minutes used in this session">
          {live && elapsedMs > 0 ? clock(elapsedMs) : ''}
        </span>
        <button type="button" className="voice-mode-close" aria-label="Close voice mode" onClick={onClose}>
          <span className="material-symbols-outlined" aria-hidden>close</span>
        </button>
      </div>

      <VoiceCards {...cards} />

      <div className="voice-mode-log" ref={logRef} aria-live="polite">
        {lines.length === 0 && live && (
          <p className="voice-mode-hint">Just talk. Interrupt whenever you like. Jane passes questions to this room's agent, Colonist, Data or Scruffy, and can mark Discord items done, add and complete tasks, and file Linear issues herself.</p>
        )}
        {lines.map((l) =>
          l.who === 'tool' ? (
            <div key={l.id} className={`voice-line voice-line--tool voice-line--${l.state}`}>
              <span className="material-symbols-outlined" aria-hidden>
                {l.state === 'pending' ? (l.agent === 'Jane' ? 'progress_activity' : 'forum') : l.state === 'answered' ? 'check' : l.state === 'refused' ? 'block' : l.state === 'error' ? 'error' : 'schedule'}
              </span>
              <span>{l.state === 'refused' ? `Not sent (not your words): ${l.text}` : l.agent && l.agent !== "the room's agent" ? `${l.agent}: ${l.text}` : l.text}</span>
            </div>
          ) : (
            <p key={l.id} className={`voice-line voice-line--${l.who}`}>{l.text}</p>
          ),
        )}
      </div>

      <div className="voice-mode-stage">
        <div
          ref={orbRef}
          className={`voice-orb voice-orb--${status}`}
          aria-hidden
        />
        <p className="voice-mode-status">{statusText}</p>
        {error && <p className="voice-mode-error">{error}</p>}
        {!live && elapsedMs > 0 && <p className="voice-mode-used">{clock(elapsedMs)} used</p>}
      </div>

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
          <button type="submit" className="voice-card-btn" aria-label="Send" disabled={!draft.trim()}>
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
            <button
              type="button"
              className="voice-btn voice-btn--end"
              onClick={() => { hapticTick(); end('user') }}
            >
              <span className="material-symbols-outlined" aria-hidden>call_end</span>
              <span>End</span>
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
