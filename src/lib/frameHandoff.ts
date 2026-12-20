import { useSyncExternalStore } from 'react'
import { flushSync } from 'react-dom'
import { Capacitor } from '@capacitor/core'
import { logConnection } from './connectionLog'

/**
 * The Mac app's link freeze: with a live page framed in the side panel (an
 * artifact's in-app copy, a Browser tab page), clicking a link that opens the
 * default browser hangs the web view. Scrolling still works, since UIKit
 * scrolls the last frame, but clicks and typing never reach the page again
 * until a restart. Reproduced Dec 20 2026: no frame, no freeze; a tiny framed
 * page with a ticking clock was enough, so it isn't the page's size (the
 * Dec 3 theory).
 *
 * So on native, a link that leaves the app first parks every side-panel frame
 * (unmounts it), lets WebKit tear it down, then opens the URL as a top-level
 * navigation, which Capacitor hands to the system browser. The frames come
 * back once the app is active again.
 */

// How long WebKit gets to drop the frames before the app loses focus.
const TEARDOWN_MS = 150
// After coming back, wait for the window to settle before framing again.
const RESUME_MS = 400
// If the app never lost focus (the URL didn't open), bring the frames back.
const FALLBACK_MS = 3000

let parked = false
const listeners = new Set<() => void>()

function setParked(value: boolean) {
  if (parked === value) return
  parked = value
  for (const fn of listeners) fn()
}

function subscribe(fn: () => void) {
  listeners.add(fn)
  return () => { listeners.delete(fn) }
}

/** True while side-panel frames must stay unmounted for a link handoff. */
export function useFramesParked(): boolean {
  return useSyncExternalStore(subscribe, () => parked)
}

function liveFrames(): number {
  return document.querySelectorAll('iframe.artifact-frame').length
}

function leavesApp(url: string): boolean {
  try {
    const u = new URL(url, location.href)
    return (u.protocol === 'http:' || u.protocol === 'https:') && u.origin !== location.origin
  } catch {
    return false
  }
}

let resumeTimer: ReturnType<typeof setTimeout> | undefined

function scheduleResume(ms: number) {
  clearTimeout(resumeTimer)
  resumeTimer = setTimeout(() => setParked(false), ms)
}

/** Park the frames, then open `url` in the system browser. */
function handOff(url: string) {
  const frames = liveFrames()
  flushSync(() => setParked(true))
  logConnection(`link handoff: parked ${frames} frame${frames === 1 ? '' : 's'}`)
  setTimeout(() => {
    // A top-level navigation off the app's origin: Capacitor's navigation
    // delegate cancels it and opens the URL with the system instead.
    window.location.assign(url)
    clearTimeout(resumeTimer)
    resumeTimer = setTimeout(() => { if (document.hasFocus()) setParked(false) }, FALLBACK_MS)
  }, TEARDOWN_MS)
}

// Injected into an artifact's in-app copy on native: its links report to the
// app instead of opening a popup from inside the frame, so the same handoff
// applies. Bubble phase, so the page's own handlers can still claim a click.
export const FRAME_LINK_SCRIPT =
  '<script>document.addEventListener("click",function(e){' +
  'if(e.defaultPrevented)return;' +
  'var a=e.target&&e.target.closest&&e.target.closest("a[href]");' +
  'if(!a||a.hasAttribute("download"))return;' +
  'var u=a.href;if(!/^https?:/i.test(u))return;' +
  'e.preventDefault();parent.postMessage({constructOpen:u},"*")});</script>'

export const injectsFrameLinks = () => Capacitor.isNativePlatform()

let installed = false

/** Call once at startup. Does nothing off native. */
export function installFrameHandoff() {
  if (installed || !Capacitor.isNativePlatform()) return
  installed = true

  // Window, bubble phase: after React's handlers, so a link that opens
  // something in-app (an artifact card, a Browser card) has already called
  // preventDefault and is left alone.
  window.addEventListener('click', (e) => {
    if (e.defaultPrevented || e.button !== 0) return
    const a = e.target instanceof Element ? e.target.closest('a[href]') : null
    if (!(a instanceof HTMLAnchorElement) || a.hasAttribute('download')) return
    if (!leavesApp(a.href) || liveFrames() === 0) return
    e.preventDefault()
    handOff(a.href)
  })

  window.addEventListener('message', (e) => {
    const url = (e.data as { constructOpen?: unknown } | null)?.constructOpen
    if (typeof url !== 'string' || !leavesApp(url)) return
    const fromFrame = Array.from(document.querySelectorAll('iframe.artifact-frame'))
      .some((f) => (f as HTMLIFrameElement).contentWindow === e.source)
    if (fromFrame) handOff(url)
  })

  // Back in the app: the native side says so on the Mac; focus covers the rest.
  window.addEventListener('construct:app-active', (e) => {
    if (parked && (e as CustomEvent<boolean>).detail) scheduleResume(RESUME_MS)
  })
  window.addEventListener('focus', () => { if (parked) scheduleResume(RESUME_MS) })
  window.addEventListener('blur', () => { if (parked) clearTimeout(resumeTimer) })
}
