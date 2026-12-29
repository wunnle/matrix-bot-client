import assert from 'node:assert/strict'
import { dictationWords, spokenName, MAX_DICTATION_WORDS } from '../src/lib/dictationWords.ts'

assert.equal(spokenName('BEN-359 + BEN-364 Captures'), 'Captures')
assert.equal(spokenName('🎙️ Kadıköy events'), 'Kadıköy events')
assert.equal(spokenName('Wake-word training'), 'Wake-word training')
assert.equal(spokenName('BEN-12'), '')

const words = dictationWords(['bender', 'Finances', 'BEN-1', 'a room name that is far too long'])
assert.equal(words.filter((w) => w.toLowerCase() === 'bender').length, 1, 'no duplicates')
assert.ok(words.includes('Finances'))
assert.ok(!words.includes(''))
assert.ok(!words.some((w) => w.includes('far too long')))

const many = dictationWords(Array.from({ length: 300 }, (_, i) => `Room ${i}`))
assert.equal(many.length, MAX_DICTATION_WORDS)
assert.ok(many.includes('Room 0'), 'the first rooms win')

console.log('dictation words: ok')
