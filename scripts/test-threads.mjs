// m.thread grouping: what leaves the main chat, and what the row under a
// thread's root says (count, newest verdict, unread).
import assert from 'node:assert/strict'
import { parseSeen, parseVerdict, shortAgo, ThreadIndex, threadRelation, VERDICT_KEY, VERDICT_MAX, withSeen } from '../src/lib/threads.ts'
import { noteTap, notificationUrl, takeTapThread } from '../src/lib/notificationTap.ts'

const ME = '@me:x'
const BOT = '@bot:x'
const ev = (id, ts, sender, content = {}, type = 'm.room.message') => ({
  getId: () => id, getTs: () => ts, getSender: () => sender, getType: () => type,
  getContent: () => content, getRelation: () => content['m.relates_to'] ?? null,
})
const reply = (id, ts, sender, extra = {}, root = '$card') => ev(id, ts, sender, { body: id, ...extra, 'm.relates_to': threadRelation(root) })
const edit = (id, ts, sender, target, content = {}) => ev(id, ts, sender, { 'm.new_content': content, 'm.relates_to': { rel_type: 'm.replace', event_id: target } })

// The relation: a fallback to the newest reply, or a real reply inside the thread.
assert.deepEqual(threadRelation('$r'), { rel_type: 'm.thread', event_id: '$r', is_falling_back: true, 'm.in_reply_to': { event_id: '$r' } })
assert.equal(threadRelation('$r', '$last')['m.in_reply_to'].event_id, '$last')
assert.deepEqual(threadRelation('$r', '$last', '$that'), { rel_type: 'm.thread', event_id: '$r', is_falling_back: false, 'm.in_reply_to': { event_id: '$that' } })

// Verdicts come from a bot: plain text, one line, short.
assert.equal(parseVerdict('  safe\n to\tmerge '), 'safe to merge')
assert.equal(parseVerdict('a‮b'), 'a b')
assert.equal([...parseVerdict('x'.repeat(500))].length, VERDICT_MAX)
for (const bad of [undefined, null, 3, {}, ['x'], '', ' \n ']) assert.equal(parseVerdict(bad), undefined)

// A room without threads: nothing is known, ordinary messages and replies stay.
{
  const index = new ThreadIndex()
  assert.equal(index.add(ev('$a', 1, BOT)), false)
  assert.equal(index.add(ev('$b', 2, ME, { 'm.relates_to': { 'm.in_reply_to': { event_id: '$a' } } })), false)
  assert.equal(index.any, false)
  assert.equal(index.rootFor('$b'), undefined)
  assert.equal(index.summary('$a', ME), undefined)
}

// Grouping: replies belong to their root, edits and reactions to where their target is.
{
  const index = new ThreadIndex()
  index.add(ev('$card', 1, BOT))
  index.add(edit('$e1', 12, BOT, '$r1', { body: 'edited' })) // before its target
  assert.equal(index.rootFor('$e1'), undefined)
  index.add(reply('$r2', 20, BOT))
  index.add(reply('$r1', 10, BOT))
  index.add(reply('$other', 15, BOT, {}, '$card2'))
  index.add(edit('$e0', 30, BOT, '$card', { body: 'card edited' }))
  assert.equal(index.add(reply('$r1', 10, BOT)), false, 'the same reply twice is no news')
  assert.equal(index.rootFor('$r1'), '$card')
  assert.equal(index.rootFor('$e1'), '$card')
  assert.equal(index.rootFor('$card'), undefined)
  assert.equal(index.rootFor('$e0'), undefined, 'an edit of the root stays in the main chat')
  assert.deepEqual(index.eventsIn('$card').map((e) => e.getId()), ['$r1', '$e1', '$r2'])
  assert.equal(index.summary('$card', ME).count, 2)
  assert.equal(index.summary('$card', ME).lastTs, 20)
  // Deleted: no longer counted, still not the main chat's.
  index.remove('$r2')
  assert.equal(index.summary('$card', ME).count, 1)
  assert.equal(index.rootFor('$r2'), '$card')
}

// The newest verdict wins; a later reply without one, or with rubbish, leaves it.
{
  const index = new ThreadIndex()
  index.add(reply('$1', 10, BOT, { [VERDICT_KEY]: 'needs a look', 'com.construct.check': true }))
  index.add(reply('$2', 20, BOT, { [VERDICT_KEY]: 'safe to merge' }))
  index.add(reply('$3', 30, BOT, { [VERDICT_KEY]: { html: '<b>' } }))
  index.add(reply('$4', 40, ME))
  assert.equal(index.summary('$card', ME).verdict, 'safe to merge')
  index.add(edit('$x', 45, '@evil:x', '$2', { [VERDICT_KEY]: 'forged' }))
  assert.equal(index.summary('$card', ME).verdict, 'safe to merge', "someone else's edit doesn't count")
  index.add(edit('$5', 50, BOT, '$2', { [VERDICT_KEY]: 'fix first' }))
  assert.equal(index.summary('$card', ME).verdict, 'fix first')
}

// Unread: others' replies after what you saw or said; a bot's tool steps are
// neither counted nor unread.
{
  const index = new ThreadIndex()
  index.add(reply('$1', 10, BOT))
  assert.equal(index.summary('$card', ME).unread, true)
  assert.equal(index.summary('$card', ME, 10).unread, false)
  index.add(reply('$2', 20, ME))
  assert.equal(index.summary('$card', ME).unread, false)
  index.add(reply('$step', 25, BOT, { 'com.construct.tool_progress': [{}] }))
  assert.equal(index.summary('$card', ME).unread, false)
  assert.equal(index.summary('$card', ME).count, 2)
  index.add(reply('$3', 30, BOT))
  assert.equal(index.summary('$card', ME, 10).unread, true)
}

// A root whose replies aren't loaded: the server's count, until all are here.
{
  const index = new ThreadIndex()
  assert.equal(index.setBundle('$card', { count: 3, latestId: '$3', latestTs: 30 }), true)
  index.add(reply('$3', 30, BOT))
  assert.equal(index.isPartial('$card'), true)
  assert.equal(index.summary('$card', ME).count, 3)
  index.add(reply('$4', 40, BOT))
  assert.equal(index.summary('$card', ME).count, 4, 'one newer than the count it came with')
  for (const [id, ts] of [['$1', 10], ['$2', 20]]) index.add(reply(id, ts, BOT))
  index.setComplete('$card')
  assert.equal(index.isPartial('$card'), false)
  assert.equal(index.summary('$card', ME).count, 4)
}

// A sent message changes its local id for the server's.
{
  const index = new ThreadIndex()
  index.add(reply('~local', 10, ME))
  index.rename('~local', reply('$real', 10, ME))
  assert.equal(index.rootFor('$real'), '$card')
  assert.equal(index.summary('$card', ME).count, 1)
}

// Seen marks only move forward, and anything malformed is dropped.
assert.deepEqual(parseSeen({ seen: { $a: 5, $b: 'x', $c: -1 } }), { $a: 5 })
assert.deepEqual(parseSeen(undefined), {})
assert.equal(withSeen({ $a: 9 }, '$a', 5).$a, 9)
assert.equal(Object.keys(withSeen(Object.fromEntries(Array.from({ length: 200 }, (_, i) => [`$${i}`, i + 1])), '$new', 999)).length, 200)

assert.equal(shortAgo(0, 30_000), 'now')
assert.equal(shortAgo(0, 5 * 60_000), '5m ago')
assert.equal(shortAgo(0, 3 * 3_600_000), '3h ago')

// A tapped notification: the thread if the message is in one, and on iOS the
// room link that follows the same tap doesn't lose it.
assert.equal(notificationUrl('!r:x'), '/rooms/!r%3Ax')
assert.equal(notificationUrl('!r:x', '$a/b'), '/rooms/!r%3Ax?thread=%24a%2Fb')
for (const bad of [null, 7, '', 'x', '$'.repeat(300)]) assert.equal(notificationUrl('!r:x', bad), '/rooms/!r%3Ax')
noteTap('!r:x', '$a', 0)
assert.equal(takeTapThread('!r:x', 1000), '$a')
assert.equal(takeTapThread('!r:x', 1000), undefined, 'one use')
noteTap('!r:x', '$a', 0)
assert.equal(takeTapThread('!other:x', 1000), undefined)
noteTap('!r:x', '$a', 0)
assert.equal(takeTapThread('!r:x', 61_000), undefined, 'stale')
noteTap('!r:x', '$a', 0); noteTap('!r:x', undefined, 1)
assert.equal(takeTapThread('!r:x', 2), undefined, 'a later tap outside a thread')

console.log('threads: ok')
