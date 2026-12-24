/**
 * Retries a message send whose request stalled or died.
 *
 * The SDK makes one attempt with no deadline. On a phone that just woke up or
 * changed networks the request often goes out on a connection that is already
 * dead, so it either fails at once ("fetch failed") or hangs until iOS gives up
 * about a minute later.
 *
 * Only requests that carry a transaction id in the URL are repeated: the server
 * answers a second copy with the first one's event id, so a send that did
 * arrive, but whose reply was lost, is never posted twice.
 */
const SEND_PATH = /\/_matrix\/client\/v\d+\/(rooms\/[^/]+\/send\/[^/]+|sendToDevice\/[^/]+)\/[^/]+$/

/** How long each attempt gets. Later ones get longer, for a network that is slow rather than dead. */
const ATTEMPT_MS = [8_000, 12_000, 20_000]
/** The wait before each retry. */
const PAUSE_MS = [400, 1_500]

// The proxy's answers while the homeserver restarts.
const GATEWAY_DOWN = new Set([502, 503, 504])

interface Options {
  log?: (message: string) => void
  attemptMs?: number[]
  pauseMs?: number[]
}

export function withSendRetry(
  fetchFn: typeof fetch,
  { log, attemptMs = ATTEMPT_MS, pauseMs = PAUSE_MS }: Options = {},
): typeof fetch {
  return async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    if (init?.method !== 'PUT' || !SEND_PATH.test(new URL(url).pathname)) return fetchFn(input, init)

    const outer = init.signal
    for (let i = 0; ; i++) {
      const last = i === attemptMs.length - 1
      // Not AbortSignal.any: older iOS versions don't have it.
      const attempt = new AbortController()
      const stop = () => attempt.abort()
      if (outer?.aborted) stop()
      outer?.addEventListener('abort', stop)
      let timedOut = false
      const timer = setTimeout(() => { timedOut = true; stop() }, attemptMs[i])
      try {
        const res = await fetchFn(input, { ...init, signal: attempt.signal })
        if (last || !GATEWAY_DOWN.has(res.status)) {
          // Read here, so a reply that stalls halfway counts against the deadline too.
          const body = await res.arrayBuffer()
          return new Response(body, { status: res.status, statusText: res.statusText, headers: res.headers })
        }
      } catch (e) {
        // The SDK cancelled it (the client is stopping): not ours to repeat.
        if (outer?.aborted) throw e
        if (timedOut) log?.(`send timed out after ${attemptMs[i]}ms (attempt ${i + 1} of ${attemptMs.length})`)
        // An AbortError would read to the SDK as a deliberate cancel.
        if (last) throw timedOut ? new TypeError('The request timed out') : e
      } finally {
        clearTimeout(timer)
        outer?.removeEventListener('abort', stop)
      }
      await new Promise((r) => setTimeout(r, pauseMs[i] ?? 0))
    }
  }
}
