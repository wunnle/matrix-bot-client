import { useCallback, useEffect, useRef, useState } from 'react'
import { Capacitor, registerPlugin } from '@capacitor/core'
import type { PluginListenerHandle } from '@capacitor/core'
import { DictationText } from '../lib/dictationText'
import { dictationWords } from '../lib/dictationWords'
import { getClient } from '../lib/matrix'

// Native SFSpeechRecognizer bridge (SpeechRecognitionPlugin in
// AppDelegate.swift). transcript is meant to be cumulative for the session, but
// iOS can start it over after a pause: DictationText keeps the earlier words.
interface NativeSpeechPlugin {
  available(): Promise<{ available: boolean }>
  /** An app built before `words` existed ignores it. */
  start(options?: { lang?: string; words?: string[] }): Promise<void>
  stop(): Promise<void>
  addListener(event: 'result', cb: (e: { transcript: string; isFinal: boolean }) => void): Promise<PluginListenerHandle>
  addListener(event: 'end', cb: () => void): Promise<PluginListenerHandle>
  removeAllListeners(): Promise<void>
}

const nativeSpeech: NativeSpeechPlugin | null = Capacitor.isNativePlatform()
  ? registerPlugin<NativeSpeechPlugin>('SpeechRecognition')
  : null

/** Names to listen for, the most recently used rooms' first. */
function expectedWords(): string[] {
  try {
    const rooms = getClient().getRooms().filter((r) => r.getMyMembership() === 'join')
    rooms.sort((a, b) => b.getLastActiveTimestamp() - a.getLastActiveTimestamp())
    return dictationWords(rooms.map((r) => r.name))
  } catch {
    return dictationWords([]) // no client yet
  }
}

type WebSttEvent = {
  resultIndex: number
  results: { length: number; [i: number]: { isFinal: boolean; 0: { transcript: string } } }
}
type WebSttError = { error: string; message: string }
type WebSpeechRecognition = {
  continuous: boolean
  interimResults: boolean
  lang: string
  onresult: ((e: WebSttEvent) => void) | null
  onerror: ((e: WebSttError) => void) | null
  onend: (() => void) | null
  onspeechstart: (() => void) | null
  onspeechend: (() => void) | null
  start: () => void
  stop: () => void
  abort: () => void
}
type SpeechRecCtor = new () => WebSpeechRecognition

function getSpeechRecognitionCtor(): SpeechRecCtor | null {
  if (typeof window === 'undefined') return null
  const w = window as unknown as {
    SpeechRecognition?: SpeechRecCtor
    webkitSpeechRecognition?: SpeechRecCtor
  }
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null
}

/**
 * How long with no onresult/onspeechstart before we show "Silence". WebKit
 * often does not fire onspeechend under continuous mode; this debounce fixes that.
 */
const HEARING_QUIET_MS = 1200
/** iOS ends a session by itself now and then; it is restarted until the user
    stops, or until nothing has been said for this long (a forgotten mic). */
const FORGOTTEN_MS = 60_000
/** Lets the old session's last events pass before the next one starts. */
const RESTART_DELAY_MS = 250
/** Sessions in a row that die at once without a word: give up after this many. */
const MAX_DEAD_STARTS = 3

/**
 * One-shot or continuous Web Speech → text, merged with a static prefix
 * (e.g. existing compose text when dictation started). Never sends: text only
 * goes out when the user taps Send.
 */
export function useSpeechDictation(
  onText: (full: string) => void,
) {
  const [dictating, setDictating] = useState(false)
  const [userSpeaking, setUserSpeaking] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const recRef = useRef<WebSpeechRecognition | null>(null)
  const prefixRef = useRef('')
  /** The native dictation in progress; a new one replaces it. */
  const textRef = useRef<DictationText | null>(null)
  const finalsRef = useRef('')
  /** Last onresult/onspeechstart. */
  const lastActivityAtRef = useRef(0)
  const hearingIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null)
  const lastHearingUIReturnedRef = useRef(false)

  const clearError = useCallback(() => {
    setError(null)
  }, [])

  const endHearingWatch = useCallback(() => {
    if (hearingIntervalRef.current) {
      clearInterval(hearingIntervalRef.current)
      hearingIntervalRef.current = null
    }
    lastActivityAtRef.current = 0
    lastHearingUIReturnedRef.current = false
    setUserSpeaking(false)
  }, [])

  const bumpSpeechActivity = useCallback(() => {
    lastActivityAtRef.current = Date.now()
    setUserSpeaking(true)
  }, [])

  const startHearingWatch = useCallback(() => {
    if (hearingIntervalRef.current) {
      clearInterval(hearingIntervalRef.current)
    }
    lastHearingUIReturnedRef.current = false
    hearingIntervalRef.current = setInterval(() => {
      const t = lastActivityAtRef.current
      const now = Date.now()
      if (t > 0) {
        const shouldHear = now - t < HEARING_QUIET_MS
        if (shouldHear !== lastHearingUIReturnedRef.current) {
          lastHearingUIReturnedRef.current = shouldHear
          setUserSpeaking(shouldHear)
        }
      }
    }, 100)
  }, [])

  const nativeActiveRef = useRef(false)
  const restartTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  const stop = useCallback(() => {
    setDictating(false)
    clearTimeout(restartTimerRef.current)
    restartTimerRef.current = undefined
    if (nativeSpeech && nativeActiveRef.current) {
      nativeActiveRef.current = false
      nativeSpeech.stop().catch(() => {})
      nativeSpeech.removeAllListeners().catch(() => {})
      endHearingWatch()
      return
    }
    const r = recRef.current
    recRef.current = null
    if (!r) {
      endHearingWatch()
      return
    }
    if (typeof navigator !== 'undefined' && /\bApple\b/.test(navigator.vendor)) {
      try {
        r.start()
      } catch {
        /* already running */
      }
    }
    try {
      r.stop()
    } catch {
      /* */
    }
    try {
      r.abort()
    } catch {
      /* */
    }
    endHearingWatch()
  }, [endHearingWatch])

  const start = useCallback(
    (prefix: string) => {
      // Native path: SFSpeechRecognizer via the SpeechRecognition plugin.
      if (nativeSpeech) {
        setError(null)
        stop()
        setDictating(true)
        nativeActiveRef.current = true

        const speech = nativeSpeech
        const text = new DictationText(prefix)
        const expected = expectedWords()
        let lastWordsAt = Date.now()
        let startedAt = 0
        let heard = false
        let deadStarts = 0

        const finish = () => {
          nativeActiveRef.current = false
          speech.removeAllListeners().catch(() => {})
          setDictating(false)
          endHearingWatch()
        }
        const listen = () => {
          startedAt = Date.now()
          heard = false
          return speech.start({
            lang: typeof navigator !== 'undefined' ? navigator.language : undefined,
            words: expected,
          })
        }
        const fail = (e: unknown) => {
          // Stopped (or started again) meanwhile: not this session's to end.
          if (!nativeActiveRef.current || textRef.current !== text) return
          finish()
          setError(e instanceof Error ? e.message : String(e))
        }
        textRef.current = text

        speech.addListener('result', ({ transcript }) => {
          if (!nativeActiveRef.current || textRef.current !== text) return
          if (transcript.trim()) {
            heard = true
            lastWordsAt = Date.now()
            bumpSpeechActivity()
          }
          onText(text.update(transcript, Date.now()))
        })
        speech.addListener('end', () => {
          if (!nativeActiveRef.current || textRef.current !== text) return
          if (restartTimerRef.current !== undefined) return // already restarting
          text.commit()
          const now = Date.now()
          deadStarts = !heard && now - startedAt < 1000 ? deadStarts + 1 : 0
          if (now - lastWordsAt >= FORGOTTEN_MS || deadStarts >= MAX_DEAD_STARTS) {
            finish()
            return
          }
          restartTimerRef.current = setTimeout(() => {
            restartTimerRef.current = undefined
            listen().catch(fail)
          }, RESTART_DELAY_MS)
        })
        listen()
          .then(() => {
            if (!nativeActiveRef.current || textRef.current !== text) return
            lastHearingUIReturnedRef.current = false
            setUserSpeaking(false)
            startHearingWatch()
          })
          .catch(fail)
        return
      }

      const Ctor = getSpeechRecognitionCtor()
      if (!Ctor) {
        setError('Speech recognition is not available in this context.')
        return
      }
      if (typeof window !== 'undefined' && !window.isSecureContext) {
        setError('Dictation needs HTTPS (or localhost).')
        return
      }
      setError(null)
      stop()
      setDictating(true)
      prefixRef.current = prefix
      finalsRef.current = ''

      const rec = new Ctor()
      recRef.current = rec
      rec.lang = typeof navigator !== 'undefined' && navigator.language ? navigator.language : 'en-US'
      rec.continuous = true
      rec.interimResults = true
      rec.onresult = (event: WebSttEvent) => {
        bumpSpeechActivity()
        let interim = ''
        for (let i = event.resultIndex; i < event.results.length; i++) {
          const piece = event.results[i]![0]!.transcript
          if (event.results[i]!.isFinal) {
            finalsRef.current += piece
          } else {
            interim += piece
          }
        }
        const full = prefixRef.current + finalsRef.current + interim
        onText(full)
      }
      rec.onerror = (e: WebSttError) => {
        if (e.error === 'aborted' || e.error === 'no-speech') return
        setError(e.message || e.error)
      }
      rec.onspeechstart = () => {
        bumpSpeechActivity()
      }
      rec.onend = () => {
        if (recRef.current === rec) {
          setDictating(false)
          recRef.current = null
          endHearingWatch()
        }
      }
      try {
        rec.start()
        lastHearingUIReturnedRef.current = false
        setUserSpeaking(false)
        startHearingWatch()
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e))
        recRef.current = null
        setDictating(false)
        endHearingWatch()
      }
    },
    [onText, stop, endHearingWatch, bumpSpeechActivity, startHearingWatch],
  )

  useEffect(() => () => stop(), [stop])

  return {
    dictating,
    userSpeaking,
    start,
    stop,
    error,
    clearError,
    supported: nativeSpeech !== null || getSpeechRecognitionCtor() !== null,
  }
}
