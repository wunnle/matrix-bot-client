/**
 * Notices when updates stop arriving while the app is open and the server is
 * fine, and gets them going again.
 *
 * The SDK's sync loop awaits the network, IndexedDB and the crypto store one
 * after the other. iOS can kill any of them under a suspended app, and a
 * promise that never settles stops the loop for good without an error: you can
 * still send, but every bot looks dead. Only a reload brings it back.
 *
 * A healthy loop reports in at least every 30s, the length of a quiet /sync.
 */
const TICK_MS = 5_000
const STALLED_MS = 45_000
const RECHECK_MS = 15_000
/** A tick this late means the app was suspended or the Mac slept. */
const GAP_MS = 15_000
const RELOAD_EVERY_MS = 5 * 60_000

export interface WatchdogDeps {
  now: () => number
  visible: () => boolean
  /** Does the server answer this session right now? */
  probe: () => Promise<boolean>
  /** Hurries a sync that is waiting to retry; false when there was none. */
  retry: () => boolean
  /** Is something on screen that a reload would lose? */
  held: () => boolean
  /** Where the sync loop was last seen, for the log. */
  stage: () => string
  lastReload: () => number
  reload: () => void
  log: (message: string) => void
}

export function createSyncWatchdog(deps: WatchdogDeps) {
  let quietSince = deps.now()
  let lastTick = deps.now()
  let nextCheck = 0
  let checking = false
  let said = ''

  const isStalled = () => deps.visible() && deps.now() - quietSince >= STALLED_MS
  // One line per stall and outcome, not one per check.
  const say = (outcome: string) => {
    if (said === outcome) return
    said = outcome
    const secs = Math.round((deps.now() - quietSince) / 1000)
    deps.log(`sync stalled: no updates for ${secs}s, server answers, last seen: ${deps.stage()}; ${outcome}`)
  }

  return {
    /** A sync landed, or a piece of one arrived. */
    progress() {
      quietSince = deps.now()
      said = ''
    },
    async tick() {
      const now = deps.now()
      const gap = now - lastTick
      lastTick = now
      // Time spent in the background doesn't count.
      if (!deps.visible() || gap > GAP_MS) {
        quietSince = now
        said = ''
        return
      }
      if (checking || now < nextCheck || !isStalled()) return
      checking = true
      nextCheck = now + RECHECK_MS
      try {
        // Offline or the server is down: the SDK is already retrying that.
        if (!await deps.probe() || !isStalled()) return
        if (deps.retry()) return say('retrying')
        if (deps.held()) return say('waiting to reload until what is on screen is finished')
        if (deps.now() - deps.lastReload() < RELOAD_EVERY_MS) return say('not reloading again so soon')
        say('reloading')
        deps.reload()
      } finally {
        checking = false
      }
    },
  }
}

export type SyncWatchdog = ReturnType<typeof createSyncWatchdog>

/** Runs it on a timer. Returns what stops it. */
export function runSyncWatchdog(dog: SyncWatchdog): () => void {
  const timer = setInterval(() => { void dog.tick() }, TICK_MS)
  return () => clearInterval(timer)
}
