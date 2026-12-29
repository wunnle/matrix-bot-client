/**
 * Gives up on a reply that stops arriving halfway.
 *
 * The SDK's own request timeout ends when the headers are in, so a body that
 * iOS cut off by suspending the app is waited for forever. When that was a
 * /sync, no message arrived again until the page was reloaded, and nothing
 * looked wrong: no request had failed.
 *
 * The deadline is on silence, not on the whole download, so a big reply on a
 * slow network is left alone as long as some of it keeps coming.
 */
const IDLE_MS = 30_000

export type SyncStage = 'waiting for a reply' | 'reading the reply' | 'reply read, processing it' | 'request failed'

interface Options {
  log?: (message: string) => void
  /** Told how far the current /sync request is, also for every piece of its reply. */
  onSync?: (stage: SyncStage) => void
  idleMs?: number
}

export function withBodyDeadline(
  fetchFn: typeof fetch,
  { log, onSync, idleMs = IDLE_MS }: Options = {},
): typeof fetch {
  return async (input, init) => {
    if ((init?.method ?? 'GET') !== 'GET') return fetchFn(input, init)
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    const path = new URL(url).pathname
    const report = /^\/_matrix\/client\/v\d+\/sync$/.test(path) ? onSync : undefined

    report?.('waiting for a reply')
    let res: Response
    try {
      res = await fetchFn(input, init)
    } catch (e) {
      report?.('request failed')
      throw e
    }
    if (!res.body) return res
    report?.('reading the reply')

    const reader = res.body.getReader()
    const body = new ReadableStream<Uint8Array>({
      async pull(controller) {
        let timer: ReturnType<typeof setTimeout> | undefined
        const silence = new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            log?.(`reply stalled GET ${path.replace(/^\/_matrix\/client\/v\d+/, '')}: nothing for ${idleMs}ms`)
            reject(new TypeError('The reply stalled'))
          }, idleMs)
        })
        try {
          const { done, value } = await Promise.race([reader.read(), silence])
          if (done) {
            report?.('reply read, processing it')
            controller.close()
          } else {
            report?.('reading the reply')
            controller.enqueue(value)
          }
        } catch (e) {
          report?.('request failed')
          // Not awaited: on a dead connection this may never settle either.
          reader.cancel().catch(() => {})
          controller.error(e)
        } finally {
          clearTimeout(timer)
        }
      },
      cancel: (reason) => reader.cancel(reason),
    })
    return new Response(body, { status: res.status, statusText: res.statusText, headers: res.headers })
  }
}
