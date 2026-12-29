// An agent's ```log-request block (src/lib/logRequest.ts) and the squeezed log
// a tap on it sends (src/lib/logDigest.ts).
import assert from 'node:assert/strict'
import { extractLogRequest } from '../src/lib/logRequest.ts'
import { digestConnectionLog, digestHangRecord, shortenIds } from '../src/lib/logDigest.ts'
import { noticeFor } from '../api/_push.js'

// ── The block ─────────────────────────────────────────────────────────────
const block = '```log-request\n{"reason": "To see the drop"}\n```'
assert.deepEqual(
  extractLogRequest(`Need more.\n\n${block}`, '<p>Need more.</p>\n<pre><code class="language-log-request">{&quot;reason&quot;}\n</code></pre>\n'),
  { reason: 'To see the drop', body: 'Need more.', html: '<p>Need more.</p>\n' },
)
for (const bad of ['```log-request\nnope\n```', '```log-request\n{}\n```', '```log-request\nnull\n```', '```logs\n{"reason":"x"}\n```', 'plain'])
  assert.deepEqual(extractLogRequest(bad), { reason: undefined, body: bad, html: undefined })
assert.deepEqual(noticeFor({ body: block }), { notice: 'question', noticeOpen: true, noticeText: 'To see the drop' })

// ── The log ───────────────────────────────────────────────────────────────
const at = (s, day = '29') => new Date(Date.parse(`2026-12-${day}T10:00:00.000Z`) + s * 1000).toISOString()
// A flapping connection: three lines over and over, folded into one cycle.
const flap = Array.from({ length: 30 }, (_, i) => [
  `${at(i * 9)} fetch failed GET /sync after ${100 + i}ms: TypeError Load failed`,
  `${at(i * 9 + 1)} sync SYNCING → RECONNECTING`,
  `${at(i * 9 + 5)} sync recovered (RECONNECTING → SYNCING) after 4s`,
]).flat()
const folded = digestConnectionLog([`${at(0, '28')} app start v1.0.651 native online`, ...flap, `${at(400)} sync recovered (ERROR → SYNCING) after 32000s`].join('\n'))
assert.deepEqual(folded.split('\n'), [
  '# 2026-12-28',
  '10:00:00 app start v1.0.651 native online',
  '# 2026-12-29',
  '10:00:00 fetch failed GET /sync after 100ms: TypeError Load failed',
  '10:00:01 sync SYNCING → RECONNECTING',
  '10:00:05 sync recovered (RECONNECTING → SYNCING) after 4s',
  '  ↑ these 3 lines 29× more, last at 10:04:26',
  '10:06:40 sync recovered (ERROR → SYNCING) after 32000s',
])
// Too long: the newest lines survive.
const words = ['alpha', 'beta', 'gamma', 'delta', 'epsilon', 'zeta', 'eta']
const long = Array.from({ length: 600 }, (_, i) => `${at(i)} ${words[i % 7]} ${words[(i * i) % 5]} ${'x'.repeat(i % 11)}`)
const cut = digestConnectionLog(long.join('\n'), 1000)
assert.ok(cut.length < 1100 && /^\(\d+ older lines left out\)/.test(cut))
assert.ok(cut.endsWith(long.at(-1).slice(11, 19) + long.at(-1).slice(24)))
assert.equal(digestConnectionLog(''), 'empty')

assert.equal(shortenIds('PUT /rooms/!d3vfga46kBWik5qgO3%3Akafagoz.com/send/m.room.message/m1798570567155.281'),
  'PUT /rooms/!d3vf…/send/m.room.message/…')
assert.equal(shortenIds('GET /user/%40me%3Akafagoz.com/filter/3'), 'GET /user/@…/filter/3')

// ── The hang recorder ─────────────────────────────────────────────────────
const snap = (t, more) => ({ t, lag: 0, dom: 900, ev: 50, rooms: 9, vis: 'v', path: '/', over: 'div.chat', top: 'Secret room:12', ...more })
const rec = {
  started: at(0), version: '1.0.651', taps: ['10:00:08 button.x @1,2'],
  snaps: [snap('10:00:00'), snap('10:00:03'), snap('10:00:06', { lag: 4000 }), snap('10:00:09'), snap('10:00:12', { over: 'div.veil' }), snap('10:00:15', { over: 'div.veil' }), snap('10:00:18', { over: 'div.veil' })],
}
const hang = digestHangRecord('this session', rec)
assert.match(hang, /no clean exit\), 4 of 7 snapshots/)
assert.match(hang, /lag 4000/)
assert.match(hang, /taps: 10:00:08/)
assert.ok(!hang.includes('Secret'), 'room names stay on the device')
assert.equal(digestHangRecord('previous session', null), 'previous session: none')

console.log('log request: ok')
