// A stalled or dead send is repeated under the same transaction id
// (src/lib/sendRetry.ts), and an answer that names its card can't settle
// another one (approval-queue.mjs).
import assert from 'node:assert/strict'
import { withSendRetry } from '../src/lib/sendRetry.ts'
import { approvalAnswer } from '../src/lib/approval.ts'
import { isStaleAnswer } from './approval-queue.mjs'

const SEND = 'https://hs.example:6443/_matrix/client/v3/rooms/!r%3Ahs/send/m.room.message/m1.2'
const FAST = { attemptMs: [30, 30, 30], pauseMs: [1, 1] }
const ok = () => new Response('{"event_id":"$e"}', { status: 200 })
const dead = () => { throw new TypeError('Load failed') }
// Never answers, like a request on a dead connection; ends only when aborted.
const hang = (init) => new Promise((_, reject) => {
  init.signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')))
})

// Plays `steps` in order, recording what was asked for.
function script(...steps) {
  const calls = []
  const fn = async (url, init) => { calls.push({ url, body: init?.body }); return steps[calls.length - 1](init) }
  return { fn, calls }
}
const put = (fetchFn, url = SEND, init = {}) => withSendRetry(fetchFn, FAST)(url, { method: 'PUT', body: '{"body":"Approve"}', ...init })

// Healthy: one request.
{
  const s = script(ok)
  assert.deepEqual(await (await put(s.fn)).json(), { event_id: '$e' })
  assert.equal(s.calls.length, 1)
}
// Failed, then hung, then through: the same URL (so the same transaction) and body each time.
{
  const s = script(dead, hang, ok)
  assert.equal((await put(s.fn)).status, 200)
  assert.equal(s.calls.length, 3)
  for (const c of s.calls) assert.deepEqual(c, { url: SEND, body: '{"body":"Approve"}' })
}
// The homeserver restarting behind the proxy.
{
  const s = script(() => new Response('', { status: 502 }), ok)
  assert.equal((await put(s.fn)).status, 200)
}
// A real refusal is the answer, not something to repeat.
for (const status of [403, 429, 500]) {
  const s = script(() => new Response('{}', { status }))
  assert.equal((await put(s.fn)).status, status)
  assert.equal(s.calls.length, 1)
}
// Out of attempts: an error, and not an AbortError, which the SDK takes for a cancel.
{
  const s = script(hang, hang, hang)
  await assert.rejects(put(s.fn), (e) => e.name === 'TypeError')
  assert.equal(s.calls.length, 3)
}
// Cancelled by the SDK: over at once.
{
  const s = script(hang)
  const stop = new AbortController()
  const p = put(s.fn, SEND, { signal: stop.signal })
  stop.abort()
  await assert.rejects(p, (e) => e.name === 'AbortError')
  assert.equal(s.calls.length, 1)
}
// Anything without a transaction id gets one attempt, as before.
for (const [method, path] of [['GET', '/sync'], ['POST', '/rooms/!r/read_markers'], ['PUT', '/rooms/!r/state/m.room.name/']]) {
  const s = script(dead)
  await assert.rejects(withSendRetry(s.fn, FAST)(`https://hs/_matrix/client/v3${path}`, { method }))
  assert.equal(s.calls.length, 1, `${method} ${path}`)
}

// An answer counts only for the card it names.
assert.equal(isStaleAnswer(approvalAnswer('$a'), { cardId: '$a' }), false)
assert.equal(isStaleAnswer(approvalAnswer('$a'), { cardId: '$b' }), true)
assert.equal(isStaleAnswer(approvalAnswer('$a'), {}), true)    // the next card, still being posted
assert.equal(isStaleAnswer(approvalAnswer('$a'), null), true)  // nothing waiting
assert.equal(isStaleAnswer({ body: 'approve' }, { cardId: '$b' }), false) // typed by hand
assert.equal(isStaleAnswer({ body: 'hello' }, null), false)

console.log('send retry: ok')
