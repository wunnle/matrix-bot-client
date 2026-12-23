import assert from 'node:assert/strict'
import { parseNotice, pressingNotice, roomNotice } from '../src/lib/roomNotice.ts'
const MIN = 60_000
const own = (ts) => ({ own: true, ts, unread: false })
const msg = (ts, extra = {}) => ({ own: false, ts, unread: true, ...extra })

assert.equal(roomNotice([]), undefined)
// A plain reply keeps the dot, in one message or several; a later post is an update.
assert.equal(roomNotice([own(0), msg(1)]), undefined)
assert.equal(roomNotice([own(0), msg(30 * MIN), msg(31 * MIN)]), undefined)
assert.equal(roomNotice([own(0), msg(1, { unread: false }), msg(60 * MIN)]), 'update')
assert.equal(roomNotice([msg(1)]), 'update')
// The most pressing unread one wins, whatever came last.
assert.equal(roomNotice([msg(1, { tag: 'important' }), msg(2), msg(3, { tag: 'question' })]), 'important')
assert.equal(roomNotice([msg(1, { choices: true }), msg(2)]), 'question')
// Read clears everything but a question asked outright, which your message clears.
assert.equal(roomNotice([msg(1, { tag: 'important', unread: false })]), undefined)
assert.equal(roomNotice([msg(1, { choices: true, unread: false })]), undefined)
assert.equal(roomNotice([msg(1, { tag: 'question', unread: false })]), 'question')
assert.equal(roomNotice([msg(1, { form: true, unread: false })]), 'question')
assert.equal(roomNotice([msg(1, { tag: 'question', unread: false }), own(2)]), undefined)
// Other people's messages stay a dot.
assert.equal(roomNotice([msg(1, { peer: true })]), undefined)
assert.equal(parseNotice('urgent'), undefined)
// The widget shows the message behind the badge: the newest of the most pressing.
assert.deepEqual(pressingNotice([msg(1, { tag: 'important' }), msg(2)]), { kind: 'important', index: 0, open: false })
assert.deepEqual(pressingNotice([msg(1), msg(2)]), { kind: 'update', index: 1, open: false })
assert.deepEqual(pressingNotice([msg(1, { tag: 'question', unread: false }), msg(2)]), { kind: 'question', index: 0, open: true })
console.log('room notice: ranking, replies vs updates, and open questions OK')
