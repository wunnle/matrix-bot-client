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
 * back once the app has been left and is active again. Not on any focus event:
 * removing a frame that had the focus (the link was clicked inside it) may give
 * the window one while the browser is still opening, and on the Mac
 * document.hasFocus() may stay true with the app in the background. Neither is
 * confirmed on a Mac; the connection log (Settings) says which signal came when.
 */

// How long WebKit gets to drop the frames before the app loses focus.
const TEARDOWN_MS = 150
// After coming back, wait for the window to settle before framing again.
const RESUME_MS = 400
// If the app never lost focus (the URL didn't open), bring the frames back.
const FALLBACK_MS = 3000

let parked = false
// This handoff: when it began, and whether the app has been left since.
let handedAt = 0
let left = false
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

const isMac = () => document.documentElement.classList.contains('mac-app')

function resume(why: string) {
  if (!parked) return
  logConnection(`link handoff: frames back after ${Date.now() - handedAt}ms (${why})`)
  setParked(false)
}

function onLeave(why: string) {
  if (!parked) return
  if (!left) logConnection(`link handoff: app left after ${Date.now() - handedAt}ms (${why})`)
  left = true
  clearTimeout(resumeTimer)
}

function onReturn(why: string) {
  if (!parked || (!left && Date.now() - handedAt < FALLBACK_MS)) return
  clearTimeout(resumeTimer)
  resumeTimer = setTimeout(() => resume(why), RESUME_MS)
}

/** Park the frames, then open `url` in the system browser. */
function handOff(url: string) {
  const frames = liveFrames()
  clearTimeout(resumeTimer)
  handedAt = Date.now()
  left = false
  flushSync(() => setParked(true))
  logConnection(`link handoff: parked ${frames} frame${frames === 1 ? '' : 's'}`)
  setTimeout(() => {
    // A top-level navigation off the app's origin: Capacitor's navigation
    // delegate cancels it and opens the URL with the system instead.
    window.location.assign(url)
    clearTimeout(resumeTimer)
    resumeTimer = setTimeout(() => { if (!left && document.hasFocus()) resume('never left') }, FALLBACK_MS)
  }, TEARDOWN_MS)
}

/**
 * For a button that opens a page outside. On the Mac the in-app browser sheet
 * is the default browser too, so it needs the same handoff. False: not needed.
 */
export function handOffOnMac(url: string): boolean {
  if (!installed || !isMac() || liveFrames() === 0 || !leavesApp(url)) return false
  handOff(url)
  return true
}

/**
 * Opens a URL as a tapped link does, but without a tap: on native the same
 * top-level navigation, which goes to the system and so to the app that owns
 * the link. In a browser it is a new tab, which a popup blocker may stop.
 */
export function openWithSystem(url: string): void {
  if (!leavesApp(url)) return
  if (!Capacitor.isNativePlatform()) window.open(url, '_blank', 'noopener,noreferrer')
  else if (installed && liveFrames() > 0) handOff(url)
  else window.location.assign(url)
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

  // Leaving and coming back. The Mac's native side reports both, and its page
  // focus events only say what the frame's removal did; elsewhere focus and
  // visibility are the signal.
  window.addEventListener('construct:app-active', (e) => {
    if ((e as CustomEvent<boolean>).detail) onReturn('app active')
    else onLeave('app inactive')
  })
  window.addEventListener('blur', () => { if (!isMac()) onLeave('blur') })
  window.addEventListener('focus', () => { if (!isMac() || !left) onReturn('focus') })
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') onLeave('hidden')
    else onReturn('visible')
  })
  // Using the app means it's back, whatever signal went missing.
  window.addEventListener('pointerdown', () => onReturn('click'), true)
}
