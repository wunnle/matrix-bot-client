import { useState } from 'react'
import { createPortal } from 'react-dom'
import { SPAWN_SCOPES, type AgentProvider } from '../lib/spawnCommand'
import { sheetHost } from '../lib/roomView'
import { hapticTick } from '../lib/haptics'
import { useReloadHold } from '../lib/reloadHold'
import { useSpeechDictation } from '../hooks/useSpeechDictation'

const MOD_KEY = /Mac|iPhone|iPad/.test(navigator.userAgent) ? '⌘' : 'Ctrl'
const SCOPE_KEY = 'construct.spawnScope'

function rememberedScope(): string {
  try {
    const id = localStorage.getItem(SCOPE_KEY)
    if (id && SPAWN_SCOPES.some((s) => s.id === id)) return id
  } catch { /* storage blocked: fall back to the default */ }
  return 'personal'
}

/**
 * "What are we building?" before a new agent room is spawned. The answer
 * names the room (the bot asks Haiku for a short title) and is sent into it as
 * your first message once it opens, so the agent starts on it straight away.
 * Skipping it spawns a room the old way, named BenderDev-N until renamed.
 * Claude rooms also pick a scope (Personal, Colonist, see SPAWN_SCOPES); the
 * last one picked is remembered on this device.
 */
export default function SpawnSheet({ provider, initialScope, onStart, onClose }: {
  provider: AgentProvider
  /** The Agents tab it was opened from; preselected when it is a known scope. */
  initialScope?: string
  /** `prompt` is null when skipped. */
  onStart: (prompt: string | null, scope: string) => void
  onClose: () => void
}) {
  const [prompt, setPrompt] = useState('')
  const hasScopes = provider === 'claude'
  const [scope, setScope] = useState(() => {
    if (!hasScopes) return 'personal'
    if (initialScope && SPAWN_SCOPES.some((s) => s.id === initialScope)) return initialScope
    return rememberedScope()
  })
  const label = provider === 'codex' ? 'Codex' : 'Claude Code'
  const trimmed = prompt.trim()
  const pick = (id: string) => {
    setScope(id)
    try { localStorage.setItem(SCOPE_KEY, id) } catch { /* not remembered, still used */ }
  }
  const start = () => { if (trimmed) onStart(trimmed, scope) }

  // Closing or starting unmounts the sheet, which stops the mic.
  const {
    dictating,
    userSpeaking,
    start: startDictation,
    stop: stopDictation,
    error: dictationError,
    clearError: clearDictationError,
    supported: dictationSupported,
  } = useSpeechDictation(setPrompt)
  useReloadHold(dictating || !!trimmed)
  const toggleDictation = () => {
    clearDictationError()
    hapticTick()
    if (dictating) stopDictation()
    else startDictation(trimmed ? `${prompt.trimEnd()} ` : '')
  }

  // Portalled so it sits over the tab bar too (into #root, not <body>: see sheetHost).
  return createPortal(
    <div
      className="room-editor-overlay spawn-sheet-overlay"
      onClick={onClose}
      onKeyDown={(e) => { if (e.key === 'Escape') onClose() }}
    >
      <div className="room-editor spawn-sheet" role="dialog" aria-labelledby="spawn-prompt-title" onClick={(e) => e.stopPropagation()}>
        <div className="spawn-sheet-top">
          <span className="spawn-sheet-eyebrow">New {label} room</span>
          <button type="button" className="spawn-sheet-close" aria-label="Close" onClick={onClose}>
            <span className="material-symbols-outlined">close</span>
          </button>
        </div>
        <label id="spawn-prompt-title" className="spawn-sheet-title" htmlFor="spawn-prompt">What are we building?</label>
        {hasScopes && (
          <div className="spawn-sheet-scopes" role="radiogroup" aria-label="Scope">
            {SPAWN_SCOPES.map((s) => (
              <button
                key={s.id}
                type="button"
                role="radio"
                aria-checked={scope === s.id}
                className={`spawn-sheet-scope${scope === s.id ? ' is-active' : ''}`}
                onClick={() => pick(s.id)}
              >
                {s.label}
              </button>
            ))}
          </div>
        )}
        {/* A composer, not a form: the send button lives inside the field. */}
        <div className="spawn-sheet-composer">
          <textarea
            id="spawn-prompt"
            className="spawn-sheet-input"
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            onKeyDown={(e) => {
              // Enter is a new line, as in the composer on a phone; ⌘/Ctrl+Enter starts.
              if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); start() }
            }}
            placeholder={scope === 'colonist' ? 'Who is waiting on a review this week?' : 'Fix the calendar gap in the morning digest'}
            rows={3}
            autoFocus
            // The next result would overwrite anything typed meanwhile.
            readOnly={dictating}
          />
          <div className="spawn-sheet-composer-bar">
            {dictating || dictationError ? (
              <span className="spawn-sheet-voice" role="status">
                {dictating && <span className={`dictation-voice-dot${userSpeaking ? ' dictation-voice-dot--on' : ''}`} aria-hidden />}
                {dictating ? (userSpeaking ? 'Hearing you' : 'Listening') : dictationError}
              </span>
            ) : (
              <span className="spawn-sheet-keys" aria-hidden="true"><kbd>{MOD_KEY}</kbd><kbd>↵</kbd></span>
            )}
            {dictationSupported && (
              <button
                type="button"
                className={`spawn-sheet-mic${dictating ? ' is-on' : ''}`}
                aria-label={dictating ? 'Stop dictation' : 'Dictate'}
                title={dictating ? 'Stop dictation' : 'Dictate'}
                onClick={toggleDictation}
              >
                <span className="material-icons" aria-hidden>{dictating ? 'stop' : 'mic'}</span>
              </button>
            )}
            <button type="button" className="spawn-sheet-start" disabled={!trimmed} onClick={start}>
              Start
              <span className="material-symbols-outlined">arrow_forward</span>
            </button>
          </div>
        </div>
        <button type="button" className="spawn-sheet-skip" onClick={() => onStart(null, scope)}>or just open an empty room</button>
      </div>
    </div>,
    sheetHost(),
  )
}
