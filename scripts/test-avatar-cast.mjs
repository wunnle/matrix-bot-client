#!/usr/bin/env node
import assert from 'node:assert/strict'
import { leastWorn, planAvatars } from './avatar-cast.mjs'

const cast = ['a', 'b', 'c', 'd']
assert.equal(leastWorn([], [], 'x'), undefined)
assert.equal(leastWorn(cast, ['a', 'b', 'd'], 'x'), 'c', 'takes the only free icon')
assert.equal(leastWorn(cast, ['a', 'a', 'b', 'c', 'd', 'd', 'c'], 'x'), 'b', 'repeats the least worn')
assert.equal(leastWorn(cast, ['photo', 'a', 'b', 'c'], 'x'), 'd', 'ignores icons outside the cast')

// Spawning one room after another uses every icon before repeating any.
const worn = []
for (let i = 0; i < 8; i++) worn.push(leastWorn(cast, worn, `!room${i}`))
assert.equal(new Set(worn.slice(0, 4)).size, 4)
for (const icon of cast) assert.equal(worn.filter((w) => w === icon).length, 2)

const rooms = [
  { id: '!archived', cast, current: 'head', archived: true },
  { id: '!keeps', cast, current: 'b' },
  { id: '!head1', cast, current: 'head' },
  { id: '!head2', cast, current: 'head' },
  { id: '!bare', cast, current: undefined },
  { id: '!chosen', cast, current: 'photo' },
  { id: '!codex', cast: ['cx'], current: 'cx' },
]
const known = ['head', 'cx', ...cast]
const changes = planAvatars(rooms, known)
const byId = Object.fromEntries(changes.map((c) => [c.id, c.icon]))
assert.deepEqual(Object.keys(byId).sort(), ['!archived', '!bare', '!head1', '!head2'])
assert.deepEqual([byId['!bare'], byId['!head1'], byId['!head2']].sort(), ['a', 'c', 'd'], 'open rooms get the free icons')

// A second pass, as on the next restart, changes nothing.
const after = rooms.map((r) => ({ ...r, current: byId[r.id] ?? r.current }))
assert.deepEqual(planAvatars(after, known), [])
console.log('avatar cast: ok')
