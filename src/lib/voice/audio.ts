// PCM16 @ 24 kHz plumbing for xAI's realtime voice API (BEN-390). Ported
// from the sandbox's /voice page, which is proven on the phone.

export const VOICE_RATE = 24000

// Mic capture runs in an AudioWorklet so the main thread can't stutter it.
// 2400 samples = 100 ms per chunk.
const WORKLET = `
class Cap extends AudioWorkletProcessor {
  constructor() { super(); this.buf = new Float32Array(2400); this.n = 0; }
  process(inputs) {
    const ch = inputs[0][0];
    if (!ch) return true;
    for (let i = 0; i < ch.length; i++) {
      this.buf[this.n++] = ch[i];
      if (this.n === this.buf.length) { this.port.postMessage(this.buf.slice()); this.n = 0; }
    }
    return true;
  }
}
registerProcessor("cap", Cap);
`

export async function addCaptureWorklet(ctx: AudioContext): Promise<void> {
  const url = URL.createObjectURL(new Blob([WORKLET], { type: 'text/javascript' }))
  try {
    await ctx.audioWorklet.addModule(url)
  } finally {
    URL.revokeObjectURL(url)
  }
}

export function toBase64PCM16(f32: Float32Array): string {
  const bytes = new Uint8Array(f32.length * 2)
  const view = new DataView(bytes.buffer)
  for (let i = 0; i < f32.length; i++) {
    const s = Math.max(-1, Math.min(1, f32[i]))
    view.setInt16(i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true)
  }
  let bin = ''
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(bin)
}

export function fromBase64PCM16(b64: string): Float32Array<ArrayBuffer> {
  const bin = atob(b64)
  const n = bin.length >> 1
  const out = new Float32Array(n)
  for (let i = 0; i < n; i++) {
    let v = bin.charCodeAt(i * 2) | (bin.charCodeAt(i * 2 + 1) << 8)
    if (v >= 0x8000) v -= 0x10000
    out[i] = v / 0x8000
  }
  return out
}

/** RMS of an analyser's current frame, 0..~1. */
export function analyserLevel(an: AnalyserNode | null, scratch: Uint8Array<ArrayBuffer>): number {
  if (!an) return 0
  an.getByteTimeDomainData(scratch)
  let sum = 0
  for (const v of scratch) sum += ((v - 128) / 128) ** 2
  return Math.sqrt(sum / scratch.length)
}

/**
 * The AudioContext has to be created and resumed inside the tap that opens
 * voice mode, or iOS keeps it suspended. Callers make it here, synchronously
 * in the click handler, and hand it to the session.
 */
export function createVoiceAudioContext(): AudioContext {
  // Safari 16.4+: tell WebKit this page records and plays at once, so output
  // goes to the speaker rather than the earpiece. Absent elsewhere.
  try {
    const nav = navigator as Navigator & { audioSession?: { type: string } }
    if (nav.audioSession) nav.audioSession.type = 'play-and-record'
  } catch { /* not supported */ }
  const ctx = new AudioContext({ sampleRate: VOICE_RATE })
  void ctx.resume().catch(() => {})
  return ctx
}

/** Hand the page's audio session back to plain playback once voice ends. */
export function releaseAudioSession(): void {
  try {
    const nav = navigator as Navigator & { audioSession?: { type: string } }
    if (nav.audioSession) nav.audioSession.type = 'auto'
  } catch { /* not supported */ }
}
