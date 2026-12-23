/**
 * A launch waits for /_matrix/client/versions before the SDK replays the saved
 * rooms, one to two seconds on a phone's network. What the server supports
 * changes only when it is upgraded, so the last answer is kept on the device
 * and served straight away, and the real one is fetched behind it for the next
 * launch.
 */
const KEY = 'construct:server-versions'
const PATH = '/_matrix/client/versions'

// The answer can differ per account (MSC4026), so it is only reused for the
// same one on the same server.
const ownerOf = (homeserver: string, userId: string) => `${homeserver}|${userId}`

function isVersions(v: unknown): boolean {
  return Array.isArray((v as { versions?: unknown } | null)?.versions)
}

function read(owner: string): string | null {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? 'null') as { owner?: string, body?: unknown } | null
    return saved?.owner === owner && isVersions(saved.body) ? JSON.stringify(saved.body) : null
  } catch {
    return null
  }
}

async function save(owner: string, res: Response) {
  try {
    if (!res.ok) return
    const body: unknown = await res.json()
    if (isVersions(body)) localStorage.setItem(KEY, JSON.stringify({ owner, body }))
  } catch { /* the next launch asks again */ }
}

/**
 * Wraps the client's fetch so its first /versions request is answered from the
 * saved copy. Only the first: later ones are the SDK checking whether the
 * server is reachable again, which a saved answer would get wrong.
 */
export function withSavedVersions(
  fetchFn: typeof fetch,
  auth: { homeserver: string, userId: string },
  onSaved?: () => void,
): typeof fetch {
  const owner = ownerOf(auth.homeserver, auth.userId)
  let first = true
  return async (input, init) => {
    if (!first) return fetchFn(input, init)
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    if (new URL(url).pathname !== PATH) return fetchFn(input, init)
    first = false
    const saved = read(owner)
    if (!saved) {
      const res = await fetchFn(input, init)
      void save(owner, res.clone())
      return res
    }
    onSaved?.()
    fetchFn(input, init).then((res) => save(owner, res), () => {})
    return new Response(saved, { status: 200, headers: { 'content-type': 'application/json' } })
  }
}
