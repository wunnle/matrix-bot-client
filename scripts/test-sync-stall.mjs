// A reply that stops halfway is given up on (src/lib/bodyDeadline.ts), and a
// sync that stops for any other reason gets a reload (src/lib/syncWatchdog.ts).
import assert from 'node:assert/strict'
import * as sdk from 'matrix-js-sdk'
import { withBodyDeadline } from '../src/lib/bodyDeadline.ts'
import { createSyncWatchdog } from '../src/lib/syncWatchdog.ts'

const SYNC = 'https://hs.example/_matrix/client/v3/sync?timeout=30000'
const enc = new TextEncoder()
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
// Sends `parts` with a pause before each, then ends, or goes silent.
const reply = (parts, { pause = 0, hang = false } = {}) => new Response(new ReadableStream({
  async start(c) {
    for (const p of parts) { await wait(pause); c.enqueue(enc.encode(p)) }
    if (!hang) c.close()
  },
}), { status: 200, headers: { 'content-type': 'application/json' } })

// A whole reply passes through unchanged, stage by stage.
{
  const stages = []
  const f = withBodyDeadline(async () => reply(['{"next', '_batch":"s1"}']), { idleMs: 50, onSync: (s) => stages.push(s) })
  const res = await f(SYNC, { method: 'GET' })
  assert.equal(res.headers.get('content-type'), 'application/json')
  assert.deepEqual(await res.json(), { next_batch: 's1' })
  assert.equal(stages[0], 'waiting for a reply')
  assert.equal(stages.at(-1), 'reply read, processing it')
}
// Slow but moving: longer than the deadline in total, never silent for that long.
{
  const f = withBodyDeadline(async () => reply(['{"a"', ':', '1', '}'], { pause: 40 }), { idleMs: 100 })
  assert.deepEqual(await (await f(SYNC)).json(), { a: 1 })
}
// Stalled halfway: an error instead of waiting forever, and a line in the log.
{
  const log = []
  const f = withBodyDeadline(async () => reply(['{"next'], { hang: true }), { idleMs: 30, log: (l) => log.push(l) })
  await assert.rejects((await f(SYNC)).json(), /stalled/)
  assert.deepEqual(log, ['reply stalled GET /sync: nothing for 30ms'])
}
// Errors and other methods are left alone.
{
  const bad = withBodyDeadline(async () => { throw new TypeError('Load failed') })
  await assert.rejects(bad(SYNC), /Load failed/)
  const res = new Response('{}')
  assert.equal(await withBodyDeadline(async () => res)(SYNC, { method: 'PUT' }), res)
}
// With the real SDK: a /sync cut off halfway is asked for again from the same
// place, and what it carried still arrives.
{
  const since = []
  const json = (o) => reply([JSON.stringify(o)])
  const server = async (url, init) => {
    const u = new URL(url)
    if (u.pathname.endsWith('/versions')) return json({ versions: ['v1.11'] })
    if (u.pathname.endsWith('/filter')) return json({ filter_id: 'f' })
    if (!u.pathname.endsWith('/sync')) return json({})
    since.push(u.searchParams.get('since'))
    if (since.length === 1) return json({ next_batch: 's1' })
    if (since.length === 2) return reply(['{"next_batch":"s2"'], { hang: true })
    if (since.length === 3) return json({ next_batch: 's2', account_data: { events: [{ type: 'x.test', content: { ok: true } }] } })
    return new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError'))))
  }
  const quiet = { trace() {}, debug() {}, info() {}, warn() {}, error() {}, getChild: () => quiet }
  const client = sdk.createClient({
    baseUrl: 'https://hs.example', userId: '@a:hs.example', accessToken: 't', deviceId: 'D', logger: quiet,
    fetchFn: withBodyDeadline(server, { idleMs: 50 }),
  })
  await client.startClient()
  for (let i = 0; i < 100 && !client.getAccountData('x.test'); i++) await wait(100)
  client.stopClient()
  assert.deepEqual(since.slice(0, 3), [null, 's1', 's1'])
  assert.deepEqual(client.getAccountData('x.test')?.getContent(), { ok: true })
}

// The watchdog, on a pretend clock ticking every 5s.
function rig(over = {}) {
  const r = { t: 1_000_000, visible: true, up: true, retryable: false, held: false, last: 0, reloads: 0, probes: 0, log: [] }
  Object.assign(r, over)
  r.dog = createSyncWatchdog({
    now: () => r.t,
    visible: () => r.visible,
    probe: async () => { r.probes++; return r.up },
    retry: () => r.retryable,
    held: () => r.held,
    stage: () => 'reading the reply',
    lastReload: () => r.last,
    reload: () => { r.reloads++; r.last = r.t },
    log: (l) => r.log.push(l),
  })
  r.run = async (secs, { syncEvery } = {}) => {
    for (let s = 5; s <= secs; s += 5) {
      r.t += 5_000
      if (syncEvery && s % syncEvery === 0) r.dog.progress()
      await r.dog.tick()
    }
  }
  return r
}
// Quiet but healthy: never even asks the server.
{
  const r = rig()
  await r.run(600, { syncEvery: 30 })
  assert.equal(r.probes + r.reloads, 0)
}
// Stalled: reloads once at 45s, says where it was, and not again for 5 minutes.
{
  const r = rig()
  await r.run(40)
  assert.equal(r.reloads, 0)
  await r.run(10)
  assert.equal(r.reloads, 1)
  assert.match(r.log[0], /no updates for 45s.*last seen: reading the reply; reloading/)
  await r.run(240)
  assert.equal(r.reloads, 1)
  await r.run(90)
  assert.equal(r.reloads, 2)
}
// Server unreachable: a reload wouldn't help.
{
  const r = rig({ up: false })
  await r.run(600)
  assert.equal(r.reloads, 0)
  assert.equal(r.log.length, 0)
}
// The SDK is waiting to retry: hurry it, don't reload.
{
  const r = rig({ retryable: true })
  await r.run(120)
  assert.equal(r.reloads, 0)
  assert.equal(r.log.length, 1)
}
// Something unsaved on screen: waits for it, then reloads.
{
  const r = rig({ held: true })
  await r.run(300)
  assert.equal(r.reloads, 0)
  r.held = false
  await r.run(20)
  assert.equal(r.reloads, 1)
}
// In the background nothing happens, and coming back starts the count again.
{
  const r = rig({ visible: false })
  await r.run(600)
  r.visible = true
  await r.run(40)
  assert.equal(r.reloads, 0)
  // Suspended without a visibility change: same.
  r.t += 3_600_000
  await r.run(40)
  assert.equal(r.reloads, 0)
  await r.run(20)
  assert.equal(r.reloads, 1)
}
// An update landing while the server is being asked cancels the reload.
{
  const r = rig()
  await r.run(40)
  r.t += 5_000
  const ticking = r.dog.tick()
  r.dog.progress()
  await ticking
  assert.equal(r.reloads, 0)
}

console.log('sync stall: ok')
