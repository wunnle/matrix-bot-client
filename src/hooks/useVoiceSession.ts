import { useCallback, useEffect, useRef, useState } from 'react'
import type * as sdk from 'matrix-js-sdk'
import { apiUrl } from '../lib/apiUrl'
import { intentCredential } from '../lib/matrix'
import {
  VOICE_RATE, addCaptureWorklet, analyserLevel, fromBase64PCM16, releaseAudioSession, toBase64PCM16,
} from '../lib/voice/audio'
import { ASK_TIMEOUT_MS, askRoom, type AskResult } from '../lib/voice/askRoom'

// Voice mode (BEN-390): xAI's Grok Voice Agent API is the ears and mouth, the
// room's own agent is the brain. One WebSocket, PCM16 @ 24 kHz both ways,
// server VAD decides turns, and playback is cut the instant the user starts
// talking. The socket and audio handling is a port of the sandbox's /voice
// page, which is proven fast on the phone.

const MODEL = 'grok-voice-latest'
const VOICE = 'eve'
/** No speech from either side for this long ends the session. */
export const IDLE_HANGUP_MS = 60 * 1000
/** First "still working" nudge while the agent is busy, then every NUDGE_EVERY_MS. */
const NUDGE_FIRST_MS = 20 * 1000
const NUDGE_EVERY_MS = 35 * 1000

export type VoiceStatus =
  | 'connecting' | 'listening' | 'hearing' | 'thinking' | 'speaking' | 'waiting' | 'ended' | 'error'

export type VoiceLine =
  | { id: string; who: 'you' | 'grok'; text: string }
  | { id: string; who: 'tool'; text: string; state: 'pending' | 'answered' | 'timeout' | 'error'; since: number }

export type EndReason = 'user' | 'idle' | 'error' | null

function instructions(roomName: string): string {
  return [
    `You are the voice of Construct, Sinan's chat app. Sinan is talking to you out loud from the chat room "${roomName}".`,
    "That room has its own agent, which does the real work and knows everything about it. You are the ears and mouth; the room's agent is the brain.",
    '',
    'When to answer yourself: greetings, small talk, and simple general questions that need no personal context.',
    "When to call ask_room: anything about this room's work or its project, Sinan's own data (files, notes, email, messages, accounts), his home (lights, AC, devices, who is home), his calendar or schedule, reminders, or any request to do something. When unsure, call ask_room.",
    "Before calling ask_room, say a very short acknowledgement first (\"Bakıyorum.\" / \"Let me check.\"). Pass Sinan's request faithfully, in his own words and language, with enough context from the conversation to stand on its own.",
    "When ask_room returns, say a spoken-friendly version of the agent's reply: short and natural, no markdown, no lists read out, don't spell out URLs, code or long IDs; summarise them instead. If it timed out, say the agent is still on it and the answer will be in the chat.",
    '',
    'Always reply in the language Sinan is speaking: Turkish or English. Keep replies to one to three sentences unless asked for more.',
  ].join('\n')
}

const TOOLS = [
  {
    type: 'function',
    name: 'ask_room',
    description:
      "Send Sinan's request to the chat room's agent and wait for its answer (can take a minute or more). Use for anything about the room's work, Sinan's data, home, calendar, or any action.",
    parameters: {
      type: 'object',
      properties: {
        request: { type: 'string', description: "The request as a chat message, in Sinan's words and language." },
      },
      required: ['request'],
    },
  },
]

async function mintSecret(): Promise<string> {
  const secret = intentCredential()
  if (!secret) throw new Error('Not signed in')
  let r: Response
  try {
    r = await fetch(apiUrl('/api/xai-token'), { method: 'POST', headers: { 'x-intent-secret': secret } })
  } catch {
    throw new Error('Could not reach the voice token service.')
  }
  const j = await r.json().catch(() => ({}))
  if (!r.ok || !j.value) throw new Error(j.error || `Voice token: ${r.status}`)
  return j.value
}

function toolOutput(res: AskResult): string {
  switch (res.status) {
    case 'answered':
      return JSON.stringify({ status: 'answered', reply: res.reply })
    case 'timeout':
      return JSON.stringify({
        status: 'timeout',
        note: "The agent hasn't finished after 3 minutes. Tell Sinan it's still working and the answer will be in the chat.",
        ...(res.partial ? { partial_reply: res.partial } : {}),
      })
    case 'error':
      return JSON.stringify({ status: 'error', error: res.error })
  }
}

interface Options {
  client: sdk.MatrixClient
  roomId: string
  roomName: string
  /** Where the xAI client secret comes from; the dev harness fakes it. */
  getToken?: () => Promise<string>
  /** Silence before hanging up; the dev harness shortens it. */
  idleMs?: number
}

export function useVoiceSession({ client, roomId, roomName, getToken = mintSecret, idleMs = IDLE_HANGUP_MS }: Options) {
  const [status, setStatus] = useState<VoiceStatus>('connecting')
  const [error, setError] = useState('')
  const [lines, setLines] = useState<VoiceLine[]>([])
  const [startedAt, setStartedAt] = useState<number | null>(null)
  const [endedAt, setEndedAt] = useState<number | null>(null)
  const [now, setNow] = useState(() => Date.now())
  const [muted, setMutedState] = useState(false)
  const [endReason, setEndReason] = useState<EndReason>(null)

  const wsRef = useRef<WebSocket | null>(null)
  const ctxRef = useRef<AudioContext | null>(null)
  const streamRef = useRef<MediaStream | null>(null)
  const outRef = useRef<GainNode | null>(null)
  const micAnRef = useRef<AnalyserNode | null>(null)
  const outAnRef = useRef<AnalyserNode | null>(null)
  const sourcesRef = useRef<Set<AudioBufferSourceNode>>(new Set())
  const cursorRef = useRef(0)
  const itemRef = useRef<{ id: string; start: number } | null>(null)
  const responseActive = useRef(false)
  const wantResponse = useRef<Record<string, unknown> | null>(null)
  const userSpeaking = useRef(false)
  const lastActivity = useRef(0)
  const nudgeAt = useRef(0)
  /** ask_room calls in flight: call id → abort + when it started + nudge bookkeeping. */
  const asks = useRef(new Map<string, { abort: AbortController; since: number; nextNudge: number; note?: string }>())
  const orbEl = useRef<HTMLDivElement | null>(null)

  const upsert = useCallback((id: string, who: 'you' | 'grok', text: string, append = false) => {
    setLines((ls) => {
      const i = ls.findIndex((l) => l.id === id)
      if (i === -1) return [...ls, { id, who, text }]
      const next = ls.slice()
      next[i] = { ...next[i], text: append ? next[i].text + text : text } as VoiceLine
      return next
    })
  }, [])

  const setToolState = useCallback((id: string, state: 'answered' | 'timeout' | 'error') => {
    setLines((ls) => ls.map((l) => (l.id === id && l.who === 'tool' ? { ...l, state } : l)))
  }, [])

  const send = useCallback((msg: unknown) => {
    const ws = wsRef.current
    if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg))
  }, [])

  /** Ask for a response now, or as soon as the one in progress is done. */
  const requestResponse = useCallback((response: Record<string, unknown> = {}) => {
    if (responseActive.current) {
      // A real follow-up (a tool result) outranks a queued nudge.
      if (!wantResponse.current || Object.keys(response).length === 0) wantResponse.current = response
      return
    }
    responseActive.current = true // the server's response.created confirms it
    send(Object.keys(response).length ? { type: 'response.create', response } : { type: 'response.create' })
  }, [send])

  // Drop everything queued for playback (barge-in), and tell the server how
  // much of the reply was actually heard so its context matches reality.
  const interrupt = useCallback(() => {
    const ctx = ctxRef.current
    for (const s of sourcesRef.current) {
      try { s.stop() } catch { /* already stopped */ }
    }
    sourcesRef.current.clear()
    if (ctx && itemRef.current) {
      const heard = Math.max(0, Math.round((ctx.currentTime - itemRef.current.start) * 1000))
      send({ type: 'conversation.item.truncate', item_id: itemRef.current.id, content_index: 0, audio_end_ms: heard })
    }
    if (responseActive.current) send({ type: 'response.cancel' })
    itemRef.current = null
    cursorRef.current = 0
  }, [send])

  const play = useCallback((b64: string, itemId: string) => {
    const ctx = ctxRef.current
    const out = outRef.current
    if (!ctx || !out) return
    const pcm = fromBase64PCM16(b64)
    const buf = ctx.createBuffer(1, pcm.length, VOICE_RATE)
    buf.copyToChannel(pcm, 0)
    const src = ctx.createBufferSource()
    src.buffer = buf
    src.connect(out)
    const at = Math.max(ctx.currentTime + 0.02, cursorRef.current)
    if (!itemRef.current || itemRef.current.id !== itemId) itemRef.current = { id: itemId, start: at }
    src.start(at)
    cursorRef.current = at + buf.duration
    sourcesRef.current.add(src)
    src.onended = () => {
      sourcesRef.current.delete(src)
      lastActivity.current = Date.now()
      if (sourcesRef.current.size === 0 && !responseActive.current) {
        setStatus((s) => (s === 'speaking' ? (asks.current.size ? 'waiting' : 'listening') : s))
      }
    }
  }, [])

  const teardown = useCallback(() => {
    const ws = wsRef.current
    wsRef.current = null
    ws?.close(1000)
    for (const a of asks.current.values()) a.abort.abort()
    asks.current.clear()
    streamRef.current?.getTracks().forEach((t) => t.stop())
    streamRef.current = null
    void ctxRef.current?.close().catch(() => {})
    ctxRef.current = null
    micAnRef.current = null
    outAnRef.current = null
    sourcesRef.current.clear()
    itemRef.current = null
    responseActive.current = false
    wantResponse.current = null
    userSpeaking.current = false
    releaseAudioSession()
  }, [])

  const end = useCallback((reason: Exclude<EndReason, null> = 'user', message = '') => {
    if (!ctxRef.current && !wsRef.current) return
    teardown()
    setEndReason(reason)
    setEndedAt(Date.now())
    if (message) setError(message)
    setStatus(reason === 'error' ? 'error' : 'ended')
  }, [teardown])

  const runAsk = useCallback((callId: string, args: string) => {
    let request = ''
    try { request = String(JSON.parse(args || '{}').request ?? '').trim() } catch { /* bad JSON */ }
    const reply = (output: string) => {
      send({ type: 'conversation.item.create', item: { type: 'function_call_output', call_id: callId, output } })
      requestResponse()
    }
    if (!request) {
      reply(JSON.stringify({ status: 'error', error: 'empty request' }))
      return
    }
    if (asks.current.size) {
      // Grok re-asking while the agent is still on the first one.
      reply(JSON.stringify({ status: 'already_waiting', note: 'Still waiting on the earlier request. Tell Sinan it is still working; do not call ask_room again for it.' }))
      return
    }
    const since = Date.now()
    const entry = { abort: new AbortController(), since, nextNudge: since + NUDGE_FIRST_MS, note: undefined as string | undefined }
    asks.current.set(callId, entry)
    setLines((ls) => [...ls, { id: callId, who: 'tool', text: request, state: 'pending', since }])
    setStatus((s) => (s === 'speaking' ? s : 'waiting'))
    void askRoom(client, roomId, request, {
      signal: entry.abort.signal,
      onProgress: (note) => { if (note) entry.note = note },
    }).then((res) => {
      if (!asks.current.delete(callId)) return // session ended
      lastActivity.current = Date.now()
      setToolState(callId, res.status === 'answered' ? 'answered' : res.status)
      setStatus((s) => (s === 'waiting' ? 'thinking' : s))
      reply(toolOutput(res))
    })
  }, [client, roomId, send, requestResponse, setToolState])

  const start = useCallback(async (ctx: AudioContext) => {
    teardown()
    setError('')
    setEndReason(null)
    setEndedAt(null)
    setStartedAt(null)
    setLines([])
    setMutedState(false)
    setStatus('connecting')
    ctxRef.current = ctx
    try {
      if (!navigator.mediaDevices?.getUserMedia) throw new Error('This browser has no microphone access.')
      if (!ctx.audioWorklet) throw new Error('This browser has no AudioWorklet support.')
      const [stream, token] = await Promise.all([
        navigator.mediaDevices.getUserMedia({
          audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
        }),
        getToken(),
      ])
      // Already asked for in the opening tap. Not awaited: where the browser
      // won't allow it the promise never settles, and the session should
      // still come up (and resume with the next tap) rather than hang.
      void ctx.resume().catch(() => {})
      if (ctxRef.current !== ctx) { stream.getTracks().forEach((t) => t.stop()); return } // ended meanwhile
      streamRef.current = stream

      await addCaptureWorklet(ctx)
      const mic = ctx.createMediaStreamSource(stream)
      const cap = new AudioWorkletNode(ctx, 'cap')
      const micAn = ctx.createAnalyser()
      micAn.fftSize = 512
      mic.connect(micAn)
      mic.connect(cap)
      micAnRef.current = micAn

      const out = ctx.createGain()
      const outAn = ctx.createAnalyser()
      outAn.fftSize = 512
      out.connect(outAn)
      outAn.connect(ctx.destination)
      outRef.current = out
      outAnRef.current = outAn

      const ws = new WebSocket(`wss://api.x.ai/v1/realtime?model=${MODEL}`, [`xai-client-secret.${token}`])
      wsRef.current = ws

      ws.onopen = () => {
        ws.send(JSON.stringify({
          type: 'session.update',
          session: {
            voice: VOICE,
            instructions: instructions(roomName),
            turn_detection: { type: 'server_vad' },
            audio: {
              input: { format: { type: 'audio/pcm', rate: VOICE_RATE } },
              output: { format: { type: 'audio/pcm', rate: VOICE_RATE } },
            },
            tools: TOOLS,
          },
        }))
        cap.port.onmessage = (e: MessageEvent<Float32Array>) => {
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'input_audio_buffer.append', audio: toBase64PCM16(e.data) }))
          }
        }
        const t = Date.now()
        lastActivity.current = t
        setStartedAt(t)
        setStatus('listening')
      }

      ws.onmessage = (e) => {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- server events, loosely shaped
        let ev: Record<string, any>
        try { ev = JSON.parse(e.data) } catch { return }
        switch (ev.type) {
          case 'input_audio_buffer.speech_started':
            userSpeaking.current = true
            lastActivity.current = Date.now()
            interrupt()
            setStatus('hearing')
            break
          case 'input_audio_buffer.speech_stopped':
            userSpeaking.current = false
            lastActivity.current = Date.now()
            setStatus('thinking')
            break
          case 'conversation.item.input_audio_transcription.completed':
          case 'conversation.item.input_audio_transcription.updated':
            if (ev.transcript) upsert(ev.item_id, 'you', ev.transcript)
            break
          case 'response.created':
            responseActive.current = true
            break
          case 'response.output_audio.delta':
            lastActivity.current = Date.now()
            setStatus('speaking')
            play(ev.delta, ev.item_id)
            break
          case 'response.output_audio_transcript.delta':
            upsert(ev.item_id, 'grok', ev.delta, true)
            break
          case 'response.function_call_arguments.done':
            if (ev.name === 'ask_room') runAsk(ev.call_id, ev.arguments)
            else {
              send({ type: 'conversation.item.create', item: { type: 'function_call_output', call_id: ev.call_id, output: JSON.stringify({ error: `unknown tool ${ev.name}` }) } })
              requestResponse()
            }
            break
          case 'response.done': {
            responseActive.current = false
            const queued = wantResponse.current
            wantResponse.current = null
            if (queued) requestResponse(queued)
            else if (sourcesRef.current.size === 0) {
              setStatus((s) => (s === 'thinking' || s === 'speaking' ? (asks.current.size ? 'waiting' : 'listening') : s))
            }
            break
          }
          case 'error': {
            const text = JSON.stringify(ev.error ?? ev)
            // Cancelling a finished response is harmless noise, and a nudge the
            // server won't take while a tool call is open is not worth a banner.
            const nudgeRefused = Date.now() - nudgeAt.current < 3000
            if (nudgeRefused) responseActive.current = false
            if (nudgeRefused || /cancel/i.test(text)) break
            setError(ev.error?.message ?? text)
            break
          }
        }
      }

      ws.onclose = (e) => {
        if (wsRef.current !== ws) return
        const clean = e.code === 1000 || e.code === 1005
        end(clean ? 'user' : 'error', clean ? '' : `Connection closed (${e.code}${e.reason ? `: ${e.reason}` : ''})`)
      }
    } catch (err) {
      if (ctxRef.current !== ctx) return
      const msg = err instanceof Error ? err.message : String(err)
      end('error', /denied|NotAllowed/i.test(msg) ? 'Microphone access was denied.' : msg)
    }
  }, [teardown, getToken, roomName, interrupt, upsert, play, runAsk, send, requestResponse, end])

  // One clock drives the timer display, idle hang-up and "still working" nudges.
  const live = status !== 'ended' && status !== 'error'
  useEffect(() => {
    if (!live) return
    const id = setInterval(() => {
      const t = Date.now()
      setNow(t)
      if (!wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) return
      const busy = responseActive.current || sourcesRef.current.size > 0 || userSpeaking.current
      for (const a of asks.current.values()) {
        if (t >= a.nextNudge && !busy && t - a.since < ASK_TIMEOUT_MS) {
          a.nextNudge = t + NUDGE_EVERY_MS
          nudgeAt.current = t
          requestResponse({
            instructions:
              `The room's agent is still working on Sinan's request${a.note ? ` (its latest note: "${a.note.slice(0, 200)}")` : ''}. ` +
              "In one short sentence, in the language Sinan is speaking, tell him it's still working. Do not call any tools.",
          })
        }
      }
      // Waiting on the agent is not silence: the user is waiting on us.
      if (asks.current.size || busy) { lastActivity.current = t; return }
      if (t - lastActivity.current >= idleMs) end('idle')
    }, 1000)
    return () => clearInterval(id)
  }, [live, idleMs, requestResponse, end])

  // The orb reacts to whichever side is louder; written straight to a CSS
  // variable so React doesn't re-render 60 times a second.
  useEffect(() => {
    let raf = 0
    let smooth = 0
    const data = new Uint8Array(256)
    const tick = () => {
      const l = Math.min(1, Math.max(analyserLevel(micAnRef.current, data), analyserLevel(outAnRef.current, data)) * 4)
      smooth = smooth * 0.8 + l * 0.2
      orbEl.current?.style.setProperty('--lvl', smooth.toFixed(3))
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [])

  useEffect(() => teardown, [teardown])

  const setMuted = useCallback((m: boolean) => {
    streamRef.current?.getAudioTracks().forEach((t) => { t.enabled = !m })
    setMutedState(m)
  }, [])

  const elapsedMs = startedAt ? (endedAt ?? now) - startedAt : 0
  const waitingSince = lines.reduce<number | null>((acc, l) => (l.who === 'tool' && l.state === 'pending' ? l.since : acc), null)

  return {
    status, error, lines, elapsedMs, muted, setMuted, endReason, waitingSince, now,
    start, end, orbRef: orbEl,
  }
}
