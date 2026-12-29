// Lettered lists: which stay open, what a pick lights, and what it sends.
import assert from 'node:assert/strict'
import { CHOICE_KEY, choiceMessage, choicePickFromContent, choiceStates } from '../src/lib/choices.ts'
import { replyFallbackBody, splitReplyFallback } from '../src/lib/reply.ts'
import { createQuestionQueue } from './question-queue.mjs'

const list = (id, ...actions) => ({ id, actions })
const say = (id, said, extra = {}) => ({ id, said, ...extra })
const pick = (id, eventId, picked) => say(id, `→ ${picked}`, { pick: { eventId, picked } })

// A list waits however many come after it, and each takes its own pick.
let s = choiceStates([list('q1', 'Yes', 'No'), list('q2', 'Yes', 'Later')])
assert.deepEqual(s.lists, { q1: { open: true }, q2: { open: true } })
assert.equal(s.newestOpen, 'q2')
s = choiceStates([list('q1', 'Yes', 'No'), list('q2', 'Yes', 'Later'), pick('m', 'q1', 'Yes')])
assert.deepEqual(s.lists, { q1: { open: false, picked: 'Yes' }, q2: { open: true } })
assert.deepEqual([...s.replies], ['m'])
// Typing something else fades them; a faded one can still be picked, once.
s = choiceStates([list('q1', 'Yes', 'No'), say('m', 'wait, why?')])
assert.deepEqual(s.lists.q1, { open: false })
assert.equal(s.newestOpen, undefined)
s = choiceStates([list('q1', 'Yes', 'No'), say('m', 'wait, why?'), pick('n', 'q1', 'No'), pick('o', 'q1', 'Yes')])
assert.deepEqual(s.lists.q1, { open: false, picked: 'No' })
assert.deepEqual([...s.replies], ['n'])
// Untagged label: the newest open list that has it.
s = choiceStates([list('q1', 'Yes', 'No'), list('q2', 'Yes', 'Later'), say('m', 'yes')])
assert.equal(s.lists.q2.picked, 'Yes')
assert.deepEqual(s.lists.q1, { open: false })
// Forms, approvals and room commands leave the question waiting.
s = choiceStates([list('q1', 'Yes'), say('m', 'Approve', { aside: true }), say('n', '!model x')])
assert.deepEqual(s.lists.q1, { open: true })
s = choiceStates([list('q1', '!end', 'More'), say('m', '!end')])
assert.equal(s.lists.q1.picked, '!end')
// A pick whose list isn't loaded shows as the message it is.
assert.equal(choiceStates([pick('m', 'gone', 'Yes')]).replies.size, 0)

assert.deepEqual(choiceMessage('Q?', 'Yes', false), { text: 'Yes' })
assert.deepEqual(choiceMessage('Q?', '!end', true), { text: '!end' })
const late = choiceMessage('Deploy?', 'Yes', true)
assert.deepEqual(late, { text: '→ Yes', quote: 'Deploy?' })
assert.equal(splitReplyFallback(replyFallbackBody('@bot:x', late.quote, late.text)).body, '→ Yes')
assert.ok(choiceMessage('x'.repeat(2000), 'Yes', true).quote.length <= 501)
assert.deepEqual(choicePickFromContent({ [CHOICE_KEY]: { event_id: '$q', picked: 'Yes' } }), { eventId: '$q', picked: 'Yes' })
assert.equal(choicePickFromContent({ [CHOICE_KEY]: { event_id: '$q' } }), undefined)

// The bot: a pick for another card is not the waiting question's answer.
const q = createQuestionQueue({ timeoutMs: 1000, present: () => {} })
const question = { title: 'T', options: ['Yes'], allowOther: true }
const asked = q.ask('r', question)
assert.equal(q.takes('r', '$old'), true) // its card isn't posted yet
q.posted('r', {}, '$other') // a card already answered
assert.equal(q.takes('r', '$old'), true)
q.posted('r', question, '$card')
assert.equal(q.takes('r', '$old'), false)
assert.equal(q.takes('r', '$card'), true)
assert.equal(q.takes('r', undefined), true)
q.answer('r', 'Yes')
assert.equal(await asked, 'Yes')
console.log('choices: open, faded, picked, late picks OK')
