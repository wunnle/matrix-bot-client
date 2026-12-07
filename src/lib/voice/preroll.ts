import { Capacitor, registerPlugin } from '@capacitor/core'
import { VOICE_RATE } from './audio'

// Mic audio the native side captured before this screen existed, so one press
// of the Action Button is already listening while the WebView, the Matrix
// client, the token and the socket come up. Implemented by VoicePrerollPlugin
// in ios/App/App/VoicePreroll.swift.
//
// The web app can be newer than the app it runs in (see CLAUDE.md), so every
// call here has to survive the plugin not existing: no pre-roll is a slower
// start, never a broken screen.

interface VoicePrerollPlugin {
  /** Hands over what the mic heard and stops capturing, so getUserMedia can have it. */
  take(): Promise<{ chunks: string[]; rate: number; capturedMs: number; droppedMs: number }>
  /** Throws the pre-roll away and gives the mic and the audio session back. */
  discard(): Promise<void>
}

const plugin = registerPlugin<VoicePrerollPlugin>('VoicePreroll')

export interface Preroll {
  /** 100 ms PCM16 chunks at VOICE_RATE, base64, oldest first. */
  chunks: string[]
  capturedMs: number
  /** Audio the native ring dropped because nobody collected it in time. */
  droppedMs: number
}

/**
 * Collect the pre-roll, which also hands the mic back for getUserMedia. Null
 * when there is nothing to collect: on the web, on a native build without the
 * plugin, or when voice mode was opened by hand rather than by the intent.
 */
export async function takePreroll(): Promise<Preroll | null> {
  if (!Capacitor.isNativePlatform()) return null
  try {
    const r = await plugin.take()
    if (!r?.chunks?.length) return null
    // A build recording at another rate would play back at the wrong pitch.
    if (r.rate !== VOICE_RATE) return null
    return { chunks: r.chunks, capturedMs: r.capturedMs ?? 0, droppedMs: r.droppedMs ?? 0 }
  } catch {
    return null // older build, or the mic was never granted
  }
}

/** Let a pre-roll nobody is going to use go, rather than hold the mic until it times out. */
export async function discardPreroll(): Promise<void> {
  if (!Capacitor.isNativePlatform()) return
  try {
    await plugin.discard()
  } catch {
    /* older build */
  }
}
