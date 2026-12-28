import { Capacitor } from '@capacitor/core'
import { logConnection } from './connectionLog'

/**
 * Keeps a missing native bridge from hanging the app.
 *
 * On iOS and the Mac, Capacitor patches console.* to also send each line to
 * native. When that send throws, it reports the error with console.error, which
 * is the patched one, which sends to native, which throws... Every level of
 * the stack overflow is caught and retried, so it practically never ends: the
 * page spins at 100% CPU, UIKit still scrolls the last picture, and nothing
 * takes a click. A sample of the frozen Mac app on Dec 28 2026 showed exactly
 * that loop after a link had opened the browser, with
 * webkit.messageHandlers.bridge gone from the page. Why WebKit drops it isn't
 * known; the connection log says when it goes and whether it comes back.
 *
 * So a console call made while another is still being delivered is dropped.
 * Capacitor looks console.error up on each use, which is what lets this wrap
 * work from the web side, in builds already installed.
 */
const METHODS = ['debug', 'error', 'info', 'log', 'trace', 'warn'] as const
const POLL_MS = 1000

let installed = false
let delivering = false
let missingSince = 0

function bridgeThere(): boolean {
  try {
    const w = window as { webkit?: { messageHandlers?: { bridge?: unknown } } }
    return !!w.webkit?.messageHandlers?.bridge
  } catch {
    return false
  }
}

function noteMissing() {
  if (missingSince || bridgeThere()) return
  missingSince = Date.now()
  logConnection('native bridge: gone from the page')
  const timer = setInterval(() => {
    if (!bridgeThere()) return
    clearInterval(timer)
    logConnection(`native bridge: back after ${Date.now() - missingSince}ms`)
    missingSince = 0
  }, POLL_MS)
}

/** Call first thing at startup. Does nothing off iOS and the Mac app. */
export function installBridgeGuard() {
  if (installed || Capacitor.getPlatform() !== 'ios') return
  installed = true
  for (const method of METHODS) {
    const deliver = console[method].bind(console)
    console[method] = (...args: unknown[]) => {
      if (delivering) {
        noteMissing()
        return
      }
      delivering = true
      try {
        deliver(...args)
      } finally {
        delivering = false
      }
    }
  }
}
