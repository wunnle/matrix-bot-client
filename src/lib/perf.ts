import { Capacitor } from '@capacitor/core'
import { piApiBase } from './apiUrl'
import { logConnection } from './connectionLog'
import { intentCredential } from './matrix'

/**
 * Field timings from the real devices: how long a launch takes, phase by
 * phase, and how quickly a tap gets a frame on screen. Sent to the Pi
 * (scripts/construct-api.mjs → /perf), where `construct-perf` summarises them,
 * so "it feels slow" can be answered with numbers from the phone instead of
 * from a desktop browser. One small POST per launch and one per session end.
 *
 * Phases are milliseconds since the page started loading (performance.now()).
 */

type Phase =
  | 'js'          // main.tsx evaluated: the shell and bundle are in
  | 'init'        // fetchJoinedRooms started building the client
  | 'store'       // the sync store (IndexedDB) is open and loaded
  | 'crypto'      // the Rust crypto WASM and its store are ready
  | 'versions'    // /_matrix/client/versions answered
  | 'prepared'    // the cached sync is replayed: rooms can open
  | 'live'        // the first network sync landed

const phases: Partial<Record<Phase, number>> = {}

export function mark(phase: Phase) {
  if (phases[phase] === undefined) phases[phase] = Math.round(performance.now())
}

// ── Taps ───────────────────────────────────────────────────────────────────
// Time from a tap to the frame after its handlers ran: what "the app is slow to
// respond" feels like. Safari has no Event Timing API, so this is measured by
// hand: the click's timestamp to the second animation frame after it.
const taps: number[] = []
const slowTaps: string[] = []
const SLOW_TAP_MS = 150

function describe(el: EventTarget | null): string {
  if (!(el instanceof Element)) return '-'
  const hit = el.closest('button, a, [role="button"], li, input, textarea, [class]') ?? el
  const cls = typeof hit.className === 'string' ? hit.className.trim().split(/\s+/).slice(0, 2).join('.') : ''
  const label = (hit.getAttribute('aria-label') ?? '').slice(0, 30)
  return `${hit.tagName.toLowerCase()}${cls ? `.${cls}` : ''}${label ? `[${label}]` : ''}`
}

function onTap(e: Event) {
  const t0 = e.timeStamp
  const target = describe(e.target)
  requestAnimationFrame(() => requestAnimationFrame(() => {
    const ms = Math.round(performance.now() - t0)
    if (ms < 0 || ms > 30_000) return
    taps.push(ms)
    if (taps.length > 500) taps.shift()
    if (ms >= SLOW_TAP_MS && slowTaps.length < 30) slowTaps.push(`${ms}ms ${target}`)
  }))
}

// ── Stalls ─────────────────────────────────────────────────────────────────
// A timer that should fire every 250ms; when it fires late, the main thread
// was busy for that long and nothing on screen could respond.
let stalls = 0
let worstStall = 0
let stallMs = 0

function watchStalls() {
  const STEP = 250
  let last = performance.now()
  setInterval(() => {
    const now = performance.now()
    const late = now - last - STEP
    last = now
    // Hidden pages get throttled timers; that is not a stall.
    if (document.visibilityState !== 'visible' || late < 100 || late > 20_000) return
    stalls++
    stallMs += late
    worstStall = Math.max(worstStall, Math.round(late))
  }, STEP)
}

// ── Resumes ────────────────────────────────────────────────────────────────
// Coming back from the background: how long until the first sync after it.
const resumes: number[] = []
let hiddenAt = 0
let resumeAt = 0

export function syncLanded() {
  mark('live')
  if (resumeAt) {
    resumes.push(Math.round(performance.now() - resumeAt))
    resumeAt = 0
  }
}

// ── Reporting ──────────────────────────────────────────────────────────────
let platform = Capacitor.isNativePlatform() ? Capacitor.getPlatform() : 'web'
export function setPlatform(p: string) { platform = p }

const extra: Record<string, number | string> = {}
/** Sizes worth reading next to the timings (rooms, events in the store). */
export function note(key: string, value: number | string) { extra[key] = value }

function pct(sorted: number[], p: number): number {
  return sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))] : 0
}

function navTimings(): Record<string, number> {
  const nav = performance.getEntriesByType?.('navigation')?.[0] as PerformanceNavigationTiming | undefined
  if (!nav) return {}
  return {
    // The shell request: network-first through the service worker.
    shellStart: Math.round(nav.requestStart),
    shellEnd: Math.round(nav.responseEnd),
    domReady: Math.round(nav.domContentLoadedEventEnd),
  }
}

function send(kind: 'boot' | 'session', body: Record<string, unknown>) {
  const base = piApiBase()
  if (!base) return
  const secret = intentCredential()
  fetch(`${base}/perf`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(secret ? { 'x-intent-secret': secret } : {}) },
    body: JSON.stringify({ kind, version: __CONSTRUCT_VERSION__, platform, ...body }),
    keepalive: true,
  }).catch(() => {})
}

let bootSent = false
function sendBoot() {
  if (bootSent || phases.prepared === undefined) return
  bootSent = true
  const line = (Object.entries(phases) as [Phase, number][]).sort((a, b) => a[1] - b[1]).map(([k, v]) => `${k} ${v}`).join(' · ')
  logConnection(`boot: ${line}`)
  send('boot', { phases, nav: navTimings(), extra })
}

let lastSessionSend = 0
function sendSession() {
  if (taps.length === 0 && stalls === 0 && resumes.length === 0) return
  if (Date.now() - lastSessionSend < 30_000) return
  lastSessionSend = Date.now()
  const sorted = [...taps].sort((a, b) => a - b)
  send('session', {
    taps: { n: sorted.length, p50: pct(sorted, 0.5), p90: pct(sorted, 0.9), max: sorted.at(-1) ?? 0 },
    slowTaps: slowTaps.splice(0),
    stalls: { n: stalls, totalMs: Math.round(stallMs), worst: worstStall },
    resumes: resumes.splice(0),
    extra,
  })
  taps.length = 0
  stalls = 0
  stallMs = 0
  worstStall = 0
}

let started = false
export function startPerf() {
  if (started) return
  started = true
  mark('js')
  window.addEventListener('click', onTap, { capture: true, passive: true })
  watchStalls()
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      hiddenAt = performance.now()
      sendSession()
    } else if (hiddenAt && performance.now() - hiddenAt > 30_000) {
      resumeAt = performance.now()
    }
  })
  // Give the first network sync a moment so 'live' is usually in the report.
  const t = setInterval(() => {
    if (phases.live !== undefined || performance.now() > 60_000) { clearInterval(t); sendBoot() }
  }, 1000)
}
