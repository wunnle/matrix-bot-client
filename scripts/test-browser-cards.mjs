import assert from 'node:assert/strict'
import { BROWSER_HOME_EVENT, browserContent, browserHomeContent, browserUrl } from './browser-cards.mjs'
import { verdict } from '../api/frameable.js'
import { BROWSER_HOME_EVENT as CLIENT_HOME_EVENT, newestPage, parseBrowserPage, roomEntry } from '../src/lib/browserPage.ts'

// A room's home page: what construct-browse --default writes, the client reads.
assert.equal(BROWSER_HOME_EVENT, CLIENT_HOME_EVENT, 'script and client agree on the event type')
assert.deepEqual(browserHomeContent({ url: 'https://home.wunnle.com/finances/', title: 'Finances' }), { url: 'https://home.wunnle.com/finances/', title: 'Finances' })
assert.deepEqual(browserHomeContent({ url: 'https://home.wunnle.com/finances/', title: '' }), { url: 'https://home.wunnle.com/finances/' })
assert.deepEqual(browserHomeContent({ url: null }), {}, '--clear writes empty content')
assert.deepEqual(parseBrowserPage(browserHomeContent({ url: 'https://home.wunnle.com/finances/', title: 'Finances' })), { url: 'https://home.wunnle.com/finances/', title: 'Finances' }, 'round trip')
assert.equal(parseBrowserPage({}), undefined, 'cleared: no home page')
assert.equal(parseBrowserPage(null), undefined)
assert.equal(parseBrowserPage({ url: 'javascript:alert(1)' }), undefined, 'only http(s)')
assert.equal(parseBrowserPage({ url: 42 }), undefined)
assert.deepEqual(parseBrowserPage({ url: 'https://a.com', title: '  ' }), { url: 'https://a.com/', title: undefined }, 'normalised, blank title dropped')

// Which tab and page a room opens with.
const home = { url: 'https://home.wunnle.com/finances/' }
assert.deepEqual(roomEntry(home, null, true), { tab: 'browser', page: home.url, open: true }, 'wide: panel open on the home page')
assert.deepEqual(roomEntry(home, null, false), { tab: 'browser', page: home.url }, 'phone: Browser is the default tab, sheet left closed')
assert.deepEqual(roomEntry(home, 'https://elsewhere.com/', true), { tab: 'browser', page: home.url, open: true }, 'the home page wins over where this device last was')
assert.deepEqual(roomEntry(undefined, 'https://elsewhere.com/', true), { tab: 'room', page: 'https://elsewhere.com/' }, 'no home page: as before')
assert.deepEqual(roomEntry(undefined, null, false), { tab: 'room', page: null })

// The Browser tab's page: the later of the one opened here and the one sent.
const opened = { url: 'https://a.com/design', at: 100 }
assert.equal(newestPage(opened, { url: 'https://a.com/design#questions', at: 200 }), 'https://a.com/design#questions', 'a page sent since replaces it')
assert.equal(newestPage(opened, { url: 'https://b.com/', at: 50 }), opened.url, 'an older card does not')
assert.equal(newestPage({ ...opened, at: 0 }, { url: 'https://b.com/', at: 50 }), 'https://b.com/', 'stored before times were kept')
assert.equal(newestPage(null, { url: 'https://b.com/', at: 50 }), 'https://b.com/')
assert.equal(newestPage(opened, null), opened.url)
assert.equal(newestPage(null, null), null)

// The card.
const c = browserContent({ url: 'https://example.com/a?b=<c>', title: 'Docs <x>' })
assert.equal(c.body, '🌐 Docs <x>: https://example.com/a?b=<c>', 'other clients get the link')
assert.equal(c.formatted_body, '🌐 <a href="https://example.com/a?b=&lt;c&gt;">Docs &lt;x&gt;</a>', 'escaped')
assert.deepEqual(c['com.construct.browser'], { url: 'https://example.com/a?b=<c>', title: 'Docs <x>' })
assert.ok(c['com.construct.machine'], 'the agent\'s reply already notifies')
const bare = browserContent({ url: 'https://example.com/', title: '' })
assert.deepEqual(bare['com.construct.browser'], { url: 'https://example.com/' }, 'no empty title')
assert.equal(bare.body, '🌐 example.com: https://example.com/', 'the host stands in for a title')

assert.equal(browserUrl('https://bender.tale-bellatrix.ts.net:5173'), 'https://bender.tale-bellatrix.ts.net:5173/')
assert.equal(browserUrl('javascript:alert(1)'), null)
assert.equal(browserUrl('file:///etc/passwd'), null)
assert.equal(browserUrl('example.com'), null, 'a bare host is not a URL here')

// Reading the framing headers.
const h = (o) => new Headers(o)
assert.deepEqual(verdict(h({})), { frameable: true }, 'no headers, no refusal')
assert.equal(verdict(h({ 'x-frame-options': 'DENY' })).frameable, false)
assert.equal(verdict(h({ 'x-frame-options': 'sameorigin' })).frameable, false)
assert.equal(verdict(h({ 'x-frame-options': 'ALLOW-FROM https://construct.kafagoz.com' })).frameable, false, 'ALLOW-FROM is ignored by browsers')
assert.equal(verdict(h({ 'content-security-policy': "default-src 'self'; frame-ancestors 'self'" })).frameable, false)
assert.equal(verdict(h({ 'content-security-policy': "frame-ancestors 'none'" })).frameable, false)
assert.equal(verdict(h({ 'content-security-policy': 'frame-ancestors *' })).frameable, true)
assert.equal(verdict(h({ 'content-security-policy': 'frame-ancestors https:' })).frameable, true)
assert.equal(verdict(h({ 'content-security-policy': 'frame-ancestors https://construct.kafagoz.com' })).frameable, true)
assert.equal(verdict(h({ 'content-security-policy': 'frame-ancestors https://*.kafagoz.com' })).frameable, true)
assert.equal(verdict(h({ 'content-security-policy': 'frame-ancestors https://other.com' })).frameable, false)
assert.equal(verdict(h({ 'content-security-policy': 'frame-ancestors *', 'x-frame-options': 'DENY' })).frameable, true, 'frame-ancestors wins over X-Frame-Options')
assert.equal(verdict(h({ 'content-security-policy': "script-src 'self'", 'x-frame-options': 'DENY' })).frameable, false, 'a CSP without frame-ancestors leaves X-Frame-Options in charge')
// Two policies (two headers, joined with a comma): both must allow it.
assert.equal(verdict(h({ 'content-security-policy': "frame-ancestors *, frame-ancestors 'self'" })).frameable, false)

console.log('browser cards ok')
