// Triage cards: what parses, what Apply sends and says, that Jane can't reach
// it, and which arriving cards open Linear. The Pi's triage module is a fake
// here; nothing talks to Linear.
import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { parseTriage, TriageApplies, TriageFollower } from '../src/lib/triage.ts'
import { ACTION_TOOLS, proposalFor } from '../src/lib/voice/actions.ts'

const ID = '0123456789abcdef'
const card = {
  proposal: ID, issue: 'ENG-2353', title: 'Map is blank', url: 'https://linear.app/colonist/issue/ENG-2353/map-is-blank',
  facts: [{ label: 'Created by', text: 'Dang, 18 Dec' }],
  problem: 'The <b>map</b> is **blank**.', checks: [{ label: 'Sentry', state: 'ok', text: 'No errors' }],
  recommendation: 'Take it.', change: ['Todo', 'Low', '+Development'], adds: 'Seen on iOS.', draft: 'Looking.',
}
const { proposal: _p, facts: _f, change: _c, adds: _a, draft: _d, ...minimal } = card

// ── parsing ──
assert.deepEqual(parseTriage(card), card, 'all of it, text untouched')
assert.equal(parseTriage({ ...card, facts: [{ label: 'Created by' }] }), undefined, 'half a fact')
for (const k of ['proposal', 'facts', 'change', 'adds', 'draft']) assert.equal(parseTriage(minimal)[k], undefined)
assert.equal(parseTriage({ ...card, change: [] }).change, undefined, 'nothing to change is no change')
assert.deepEqual(parseTriage({ ...card, checks: [] }).checks, [])
for (const key of Object.keys(minimal)) {
  assert.equal(parseTriage({ ...card, [key]: undefined }), undefined, `${key} is required`)
  assert.equal(parseTriage({ ...card, [key]: 7 }), undefined, `${key} has a type`)
}
for (const [why, bad] of Object.entries({
  'not an object': 'x', none: null,
  'short id': { ...card, proposal: 'abc' }, 'upper-case id': { ...card, proposal: ID.toUpperCase() },
  'id with a newline': { ...card, proposal: `${ID}\n` }, 'empty id': { ...card, proposal: '' },
  'no such state': { ...card, checks: [{ label: 'a', state: 'bad', text: 'b' }] },
  'half a check': { ...card, checks: [{ label: 'a', state: 'ok' }] },
  'change as text': { ...card, change: 'Todo' }, 'empty change': { ...card, change: ['Todo', ' '] },
  'long change is not cut': { ...card, change: ['x'.repeat(201)] },
  'long addition is not cut': { ...card, adds: 'x'.repeat(10_001) },
  'reordered text': { ...card, change: ['‮odoT'] }, 'odd issue': { ...card, issue: 'ENG-2353 <b>' },
})) assert.equal(parseTriage(bad), undefined, why)
for (const url of ['http://linear.app/x', 'https://linear.app', 'https://linear.app.evil.com/x', 'https://evil.com/linear.app/',
  'https://linear.app@evil.com/', 'https://me@linear.app/x', 'https://linear.app:444/x', 'javascript:alert(1)', 'linear://x'])
  assert.equal(parseTriage({ ...card, url }), undefined, url)

// ── Apply on the Pi, with a fake module ──
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'triage-test-'))
const LONG = `Not applied: ${'ENG-2353 changed since. '.repeat(20)}`
try {
  fs.writeFileSync(path.join(dir, 'fake.mjs'), `
export const calls = []
export async function apply(...args) {
  calls.push(args)
  const fail = (status) => Object.assign(new Error(${JSON.stringify(LONG)}), status && { status })
  if (args[0].startsWith('a')) throw fail(409)
  if (args[0].startsWith('b')) throw fail()
  if (args[0].startsWith('c')) throw fail(200)
  return { done: args[0].startsWith('d') ? 'already' : 'applied', what: 'ENG-2353: Todo', url: 'https://linear.app/x', secret: 'no' }
}`)
  process.env.TRIAGE_MODULE = path.join(dir, 'fake.mjs')
  const { calls } = await import(process.env.TRIAGE_MODULE)
  const { voiceAction } = await import('./voice-actions.mjs')
  assert.deepEqual(await voiceAction({ kind: 'triage', proposal: ID, change: ['Done'], opts: { force: true } }),
    { done: 'applied', what: 'ENG-2353: Todo', url: 'https://linear.app/x' })
  assert.deepEqual(calls, [[ID]], 'only the id is passed on')
  assert.equal((await voiceAction({ kind: 'triage', proposal: `d${ID.slice(1)}` })).done, 'already')
  calls.length = 0
  for (const proposal of [undefined, null, 7, '', 'x', ID.toUpperCase(), `${ID}0`, `${ID}\n`, [ID], { toString: () => ID }])
    await assert.rejects(voiceAction({ kind: 'triage', proposal }), { status: 400 })
  assert.equal(calls.length, 0, 'a bad id never gets there')
  for (const [first, status] of [['a', 409], ['b', 502], ['c', 502]])
    await assert.rejects(voiceAction({ kind: 'triage', proposal: `${first}${ID.slice(1)}` }), { status, message: LONG })
} finally {
  fs.rmSync(dir, { recursive: true })
}

// ── Jane ──
const smuggled = { kind: 'triage', proposal: ID, id: '1315678901234567890', action: 'done', title: 't', uid: 'uid-123456' }
for (const tool of ACTION_TOOLS) {
  const p = proposalFor(typeof tool === 'string' ? tool : tool.name, smuggled)
  assert.ok(!('error' in p))
  assert.notEqual(p.payload.kind, 'triage')
  assert.ok(!('proposal' in p.payload))
}
for (const tool of ['triage', 'apply', 'apply_triage']) assert.ok('error' in proposalFor(tool, smuggled))

// ── the card's Apply state ──
const memory = () => {
  const m = new Map()
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v) }
}
{
  const store = memory()
  const sent = []
  let answer = { ok: false, error: LONG }
  const make = () => new TriageApplies(async (id) => { sent.push(id); return answer }, () => store)
  const a = make()
  assert.deepEqual(a.get(ID), { step: 'idle' })
  assert.equal(a.get(undefined), a.get('other'), 'a stable value for React')
  const first = a.apply(ID)
  assert.deepEqual(a.get(ID), { step: 'working' })
  await Promise.all([first, a.apply(ID)])
  assert.deepEqual(sent, [ID], 'a second tap while working sends nothing')
  assert.deepEqual(a.get(ID), { step: 'failed', error: LONG }, 'the message in full')
  assert.deepEqual(make().get(ID), { step: 'idle' }, 'a failure is not kept')
  answer = { ok: true, done: 'already', what: 'ENG-2353: Todo' }
  await a.apply(ID)
  assert.deepEqual(a.get(ID), { step: 'applied', what: 'ENG-2353: Todo' }, 'already is applied')
  assert.deepEqual(make().get(ID), { step: 'applied', what: 'ENG-2353: Todo' }, 'and survives reopening')
  await a.apply(ID)
  assert.equal(sent.length, 2, 'applied is not sent again')
  store.setItem('construct:triage-applied', '{broken')
  assert.deepEqual(make().get(ID), { step: 'idle' })
  const none = new TriageApplies(async () => answer, () => { throw new Error('blocked') })
  await none.apply(ID)
  assert.equal(none.get(ID).step, 'applied', 'works without storage')
}

// ── follow along ──
{
  const NOW = 1_800_000_000_000
  const ME = '@me:x'
  const view = { on: true, userId: ME, watchingSince: NOW - 600_000 }
  const event = (id, over = {}) => ({
    getId: () => id, getSender: () => over.sender ?? '@bot:x', getType: () => over.type ?? 'm.room.message',
    getRelation: () => (over.rel ? { rel_type: over.rel } : null),
    getContent: () => over.content ?? { 'com.construct.triage': card },
    isDecryptionFailure: () => over.failed ?? false, localTimestamp: over.at ?? NOW - 1000,
  })
  const f = new TriageFollower()
  assert.equal(f.arrived(event('$1'), view, NOW), card.url)
  assert.equal(f.arrived(event('$1'), view, NOW), undefined, 'once per event')
  assert.equal(f.decrypted(event('$1'), view, NOW), undefined)
  for (const [why, e, v] of [
    ['switch off', {}, { ...view, on: false }],
    ['room or app not in front', {}, { ...view, watchingSince: null }],
    ['sent before the room was opened', { at: NOW - 30_000 }, { ...view, watchingSince: NOW - 10_000 }],
    ['old', { at: NOW - 61_000 }, view],
    ['an edit', { rel: 'm.replace' }, view],
    ['an edit without its relation', { content: { 'com.construct.triage': card, 'm.new_content': {} } }, view],
    ['my own', { sender: ME }, view],
    ['not a card', { content: { body: 'https://linear.app/x' } }, view],
    ['an invalid card', { content: { 'com.construct.triage': { ...card, url: 'https://evil.com/' } } }, view],
    ['another event type', { type: 'm.sticker' }, view],
  ]) assert.equal(f.arrived(event(`$${why}`, e), v, NOW), undefined, why)

  // Encrypted: opens when it becomes readable, if it arrived live.
  assert.equal(f.arrived(event('$enc', { type: 'm.room.encrypted' }), view, NOW), undefined)
  assert.equal(f.decrypted(event('$enc', { failed: true }), view, NOW), undefined, 'still unreadable')
  assert.equal(f.decrypted(event('$enc'), view, NOW), card.url)
  assert.equal(f.decrypted(event('$enc'), view, NOW), undefined, 'once')
  assert.equal(f.decrypted(event('$history'), view, NOW), undefined, 'history decrypting is not news')
  f.arrived(event('$late', { type: 'm.room.encrypted' }), view, NOW)
  assert.equal(f.decrypted(event('$late'), { ...view, watchingSince: null }, NOW), undefined, 'left the room meanwhile')
}

console.log('triage: ok')
