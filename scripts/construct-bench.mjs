#!/usr/bin/env node
/**
 * construct-bench — time a local Construct build, signed in as benchbot.
 *
 *   construct-bench run [--port 4179[,4180]] [--runs 1] [--cpu 4] [--stream] [--profile] [--trace]
 *   construct-bench login [--port 4179]     sign the test browser in; `page eval` and CDP scripts then are too
 *   construct-bench stream [--seconds 30]   a bot streaming a reply into the bench room
 *   construct-bench seed [--turns 120]      make a fresh bench room
 *
 * It is pre-approved in approval-rules.mjs, so what it can reach is fixed here:
 * only the benchbot/benchstream test accounts, only pages on localhost, only
 * rooms named "Bench …", and files only under its own fresh /tmp directory. It
 * never prints a token. Keep it that way: no option may take a path, a host, an
 * account or a room.
 */
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { marked } from 'marked'

const HS = 'http://127.0.0.1:6167'
const PUBLIC_HS = 'https://bender.tale-bellatrix.ts.net:6443'
const CDP = 'http://127.0.0.1:9333'
const ACCOUNTS = join(homedir(), 'projects/selfhost-matrix/accounts')
const STATE = join(homedir(), '.local/state/construct-bench')
const LOGIN = join(STATE, 'auth.json')   // the name the approval rules protect

const usage = () => {
  console.error(readFileSync(new URL(import.meta.url), 'utf8').split('\n').slice(2, 8).map((l) => l.slice(3)).join('\n'))
  process.exit(2)
}
let parsed
try {
  parsed = parseArgs({
    allowPositionals: true,
    options: {
      port: { type: 'string', default: '4179' }, runs: { type: 'string', default: '1' }, cpu: { type: 'string', default: '4' },
      seconds: { type: 'string', default: '30' }, turns: { type: 'string', default: '120' },
      stream: { type: 'boolean' }, profile: { type: 'boolean' }, trace: { type: 'boolean' }, help: { type: 'boolean' },
    },
  })
} catch (e) { console.error(e.message); usage() }
const { values: opt, positionals } = parsed
const command = positionals[0]
if (opt.help || positionals.length !== 1 || !['run', 'login', 'stream', 'seed'].includes(command)) usage()
const int = (name, value, max) => {
  if (!/^\d+$/.test(value) || Number(value) < 1 || Number(value) > max) { console.error(`--${name}: a number from 1 to ${max}`); process.exit(2) }
  return Number(value)
}
const ports = opt.port.split(',').map((p) => int('port', p, 65535))
const runs = int('runs', opt.runs, 20)
const cpu = int('cpu', opt.cpu, 20)
const seconds = int('seconds', opt.seconds, 300)
const turns = int('turns', opt.turns, 500)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

// ---- Matrix

async function api(token, method, route, body) {
  for (;;) {
    const r = await fetch(`${HS}/_matrix/client/v3${route}`, {
      method, body: body && JSON.stringify(body),
      headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    })
    const data = await r.json().catch(() => ({}))
    if (r.status === 429) { await sleep(data.retry_after_ms ?? 500); continue }
    if (!r.ok) throw Object.assign(new Error(`${method} ${route.split('?')[0]}: ${r.status} ${data.errcode ?? ''}`), { status: r.status })
    return data
  }
}

// One device, kept between runs: logging in every time would pile up devices.
async function benchLogin() {
  if (existsSync(LOGIN)) {
    const auth = JSON.parse(readFileSync(LOGIN, 'utf8'))
    try { await api(auth.accessToken, 'GET', '/account/whoami'); return auth } catch (e) { if (e.status !== 401) throw e }
  }
  const account = JSON.parse(readFileSync(join(ACCOUNTS, 'benchbot.json'), 'utf8'))
  const r = await api(null, 'POST', '/login', {
    type: 'm.login.password', identifier: { type: 'm.id.user', user: account.user_id },
    password: account.password, initial_device_display_name: 'construct-bench',
  })
  const auth = { homeserver: PUBLIC_HS, accessToken: r.access_token, userId: r.user_id, deviceId: r.device_id }
  mkdirSync(STATE, { recursive: true, mode: 0o700 })
  writeFileSync(LOGIN, JSON.stringify(auth), { mode: 0o600 })
  chmodSync(LOGIN, 0o600)
  return auth
}

const roomPath = (room) => `/rooms/${encodeURIComponent(room)}`

// The newest "Bench <timestamp>" room. The name check is the guard that keeps
// this out of real rooms, should benchbot ever be invited to one.
async function benchRoom(token) {
  const { joined_rooms: joined } = await api(token, 'GET', '/joined_rooms')
  const named = await Promise.all(joined.map(async (id) => {
    const { name = '' } = await api(token, 'GET', `${roomPath(id)}/state/m.room.name`).catch(() => ({}))
    return { id, name }
  }))
  const room = named.filter((r) => /^Bench \d{4}-/.test(r.name)).sort((a, b) => b.name.localeCompare(a.name))[0]
  if (!room) throw new Error('no bench room yet: run `construct-bench seed`')
  return room.id
}

let txn = Date.now()
const sendMessage = async (token, room, content) =>
  (await api(token, 'PUT', `${roomPath(room)}/send/m.room.message/cb${txn++}`, content)).event_id
const toolLine = (tool, content) => {
  const line = { emoji: '⏺', tool, content }
  return { msgtype: 'm.notice', body: `⏺ ${tool}: ${content}`, 'com.construct.tool_progress': [line], 'com.construct.machine': { kind: 'notification', source: 'claude-progress' } }
}
const edit = (id, body, extra = {}) => ({
  msgtype: 'm.text', body: `* ${body}`, 'm.new_content': { msgtype: 'm.text', body, ...extra },
  'm.relates_to': { rel_type: 'm.replace', event_id: id },
})

// Bot messages render differently from your own, so stream as a second account
// when there is one; benchbot itself otherwise.
async function streamToken(auth, room) {
  const file = join(ACCOUNTS, 'benchstream.json')
  if (!existsSync(file)) return auth.accessToken
  const account = JSON.parse(readFileSync(file, 'utf8'))
  const { joined_rooms: joined } = await api(account.access_token, 'GET', '/joined_rooms')
  if (!joined.includes(room)) {
    await api(auth.accessToken, 'POST', `${roomPath(room)}/invite`, { user_id: account.user_id })
    await api(account.access_token, 'POST', `${roomPath(room)}/join`, {})
  }
  return account.access_token
}

async function stream(token, room, ms, signal) {
  const words = 'The streamed reply keeps growing with **bold** text, `code`, and a list:\n\n- one\n- two\n\n'.split(' ')
  const end = Date.now() + ms
  let body = 'Working on it'
  const id = await sendMessage(token, room, { msgtype: 'm.text', body })
  for (let tick = 0; Date.now() < end && !signal?.aborted; tick++) {
    body += tick % 6 === 5
      ? '\n\n```ts\nconst store = new IndexedDBStore({ dbName })\nawait store.startup()\n```\n\n'
      : (tick % 4 === 3 ? '\n\n' : ' ') + words.slice(0, 6 + (tick % 8)).join(' ')
    await sendMessage(token, room, edit(id, body, { format: 'org.matrix.custom.html', formatted_body: marked.parse(body) }))
    if (tick % 3 === 0) await sendMessage(token, room, toolLine('Bash', `npm test -- run ${tick}`))
    await sleep(330)
  }
}

async function seed(token) {
  const { room_id: room } = await api(token, 'POST', '/createRoom', { name: `Bench ${new Date().toISOString().slice(0, 16)}`, preset: 'private_chat' })
  for (let i = 0; i < turns; i++) {
    const reply = `Here is what I found for step ${i}.\n\n## Summary\n\n- The **boot chain** runs the store, crypto and \`/versions\` in turn\n- Each streamed edit re-renders the bubble\n\n\`\`\`ts\nconst store = new sdk.IndexedDBStore({ dbName: 'construct:store' })\nawait Promise.all([store.startup(), client.initRustCrypto()])\n\`\`\`\n\n| Phase | Median | p90 |\n|---|---|---|\n| store | 120ms | 300ms |\n| crypto | 480ms | 900ms |\n\n${'Lorem ipsum dolor sit amet, consectetur adipiscing elit. '.repeat(6)}`
    await sendMessage(token, room, { msgtype: 'm.text', body: `Can you check item ${i}? Also look at the logs.` })
    for (let t = 0; t < 3 + (i % 5); t++) await sendMessage(token, room, toolLine(['Read', 'Bash', 'Grep', 'Edit'][t % 4], `"src/components/File${t}.tsx"`))
    const id = await sendMessage(token, room, { msgtype: 'm.text', body: reply.slice(0, 200) })
    if (i % 3 === 0) await sendMessage(token, room, edit(id, reply.slice(0, 600)))
    await sendMessage(token, room, edit(id, reply))
  }
  return room
}

// ---- Browser (the page tool's Chromium)

async function openTab(port) {
  const base = `http://localhost:${port}`
  await fetch(base).catch(() => { throw new Error(`nothing is serving on localhost:${port}`) })
  const up = await fetch(`${CDP}/json/version`).then(() => true, () => false)
  if (!up) execFileSync('page', ['text', `${base}/design`], { stdio: 'ignore', timeout: 60_000 })
  const target = await (await fetch(`${CDP}/json/new?about:blank`, { method: 'PUT' })).json()
  const ws = new WebSocket(target.webSocketDebuggerUrl)
  await new Promise((res, rej) => { ws.addEventListener('open', res, { once: true }); ws.addEventListener('error', rej, { once: true }) })
  let id = 0
  const pending = new Map()
  const listeners = new Map()
  ws.addEventListener('message', (m) => {
    const msg = JSON.parse(m.data)
    if (msg.id) { const p = pending.get(msg.id); pending.delete(msg.id); msg.error ? p?.rej(new Error(msg.error.message)) : p?.res(msg.result) }
    else listeners.get(msg.method)?.(msg.params)
  })
  const cdp = (method, params = {}) => new Promise((res, rej) => { pending.set(++id, { res, rej }); ws.send(JSON.stringify({ id, method, params })) })
  const evaluate = async (expression) => {
    const r = await cdp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
    // Never echo the expression: the sign-in one holds the token.
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text)
    return r.result.value
  }
  const waitFor = async (expression, timeout = 30_000) => {
    const t0 = Date.now()
    while (Date.now() - t0 < timeout) { if (await evaluate(expression)) return Date.now() - t0; await sleep(50) }
    throw new Error(`timed out waiting for ${expression}`)
  }
  const goto = (route) => cdp('Page.navigate', { url: base + route })
  await cdp('Page.enable'); await cdp('Runtime.enable')
  const close = async () => { ws.close(); await fetch(`${CDP}/json/close/${target.id}`).catch(() => {}) }
  return { cdp, evaluate, waitFor, goto, close, listeners, base }
}

async function signIn(tab, auth) {
  await tab.goto('/design')
  await tab.waitFor(`location.origin === ${JSON.stringify(tab.base)} && document.readyState === 'complete'`)
  await tab.evaluate(`localStorage.clear(); localStorage.setItem('matrix_auth', ${JSON.stringify(JSON.stringify(auth))});
    indexedDB.databases().then((ds) => Promise.all(ds.map((d) => new Promise((r) => { const q = indexedDB.deleteDatabase(d.name); q.onsuccess = q.onerror = q.onblocked = r })))).then(() => 1)`)
}

async function traced(tab, file, work) {
  const events = []
  tab.listeners.set('Tracing.dataCollected', (p) => events.push(...p.value))
  await tab.cdp('Tracing.start', { traceConfig: { includedCategories: ['devtools.timeline', 'disabled-by-default-devtools.timeline', 'disabled-by-default-devtools.timeline.frame', 'blink', 'v8'] }, transferMode: 'ReportEvents' })
  const result = await work()
  const done = new Promise((r) => tab.listeners.set('Tracing.tracingComplete', r))
  await tab.cdp('Tracing.end'); await done
  writeFileSync(file, JSON.stringify(events))
  return result
}

const INSTRUMENT = `
  window.__b = { lt: [], kf: [] };
  addEventListener('keydown', () => { const t = performance.now(); requestAnimationFrame(() => { const mc = new MessageChannel(); mc.port1.onmessage = () => __b.kf.push(Math.round(performance.now() - t)); mc.port2.postMessage(0) }) }, true);
  new PerformanceObserver((l) => { for (const e of l.getEntries()) __b.lt.push(Math.round(e.duration)) }).observe({ type: 'longtask', buffered: true });
`
const LOADED = `document.querySelectorAll('.messages-inner .message').length >= 2`
const STALL = `__b.lt.reduce((a, b) => a + b, 0)`

async function bench(port, auth, room, out, label) {
  const tab = await openTab(port)
  const { cdp, evaluate, waitFor, goto } = tab
  const streaming = new AbortController()
  let streamer
  try {
    await cdp('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true })
    await cdp('Emulation.setTouchEmulationEnabled', { enabled: true })
    await signIn(tab, auth)
    // A warm-up launch fills the sync cache; the second one is measured.
    await goto(roomPath(room)); await waitFor(LOADED, 60_000); await sleep(7000)
    await cdp('Emulation.setCPUThrottlingRate', { rate: cpu })
    await cdp('Page.addScriptToEvaluateOnNewDocument', { source: INSTRUMENT })
    const t0 = Date.now()
    await goto(roomPath(room)); await waitFor(`window.__b && ${LOADED}`, 60_000)
    const open = Date.now() - t0
    await sleep(1500)

    if (opt.stream) {
      const token = await streamToken(auth, room)
      streamer = stream(token, room, 120_000, streaming.signal).catch((e) => console.error(`stream: ${e.message}`))
      await sleep(1500)
    }
    const maybeTrace = (name, work) => (opt.trace ? traced(tab, join(out, `${label}-${name}.trace.json`), work) : work())

    await evaluate(`__b.lt = []; __b.kf = []; document.querySelector('textarea').focus(); 1`)
    if (opt.profile) { await cdp('Profiler.enable'); await cdp('Profiler.setSamplingInterval', { interval: 200 }); await cdp('Profiler.start') }
    const text = `bench ${Date.now()} the quick brown fox jumps over the lazy dog`
    await maybeTrace('typing', async () => {
      for (const ch of text) {
        await cdp('Input.dispatchKeyEvent', { type: 'keyDown', text: ch, key: ch, unmodifiedText: ch })
        await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: ch })
        await sleep(60)
      }
    })
    if (opt.profile) {
      const { profile } = await cdp('Profiler.stop')
      writeFileSync(join(out, `${label}-typing.cpuprofile`), JSON.stringify(profile))
      const nodes = new Map(profile.nodes.map((n) => [n.id, n.callFrame]))
      const self = new Map()
      profile.samples.forEach((s, i) => {
        const f = nodes.get(s); const k = `${f.functionName || '(anon)'} ${f.url.split('/').pop()}:${f.lineNumber}:${f.columnNumber}`
        self.set(k, (self.get(k) ?? 0) + (profile.timeDeltas[i] ?? 0) / 1000)
      })
      for (const [k, ms] of [...self].sort((a, b) => b[1] - a[1]).slice(0, 20)) console.log(`${ms.toFixed(0).padStart(6)}ms  ${k}`)
    }
    await sleep(300)
    const typing = await evaluate(`(() => { const k = __b.kf.slice().sort((a, b) => a - b); return { p50: k[k.length >> 1], p90: k[Math.floor(k.length * 0.9)], max: k.at(-1), stall: ${STALL} } })()`)

    const sent = Date.now()
    await cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' })
    await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 })
    const echo = await waitFor(`document.querySelector('.messages-inner').textContent.includes(${JSON.stringify(text)})`, 15_000).then(() => Date.now() - sent, () => null)
    await sleep(1500)

    await evaluate(`__b.lt = []; window.__f = []; (function f(t) { __f.push(t); if (__f.length < 100000) requestAnimationFrame(f) })(performance.now()); 1`)
    await maybeTrace('scroll', async () => {
      for (let i = 0; i < 6; i++) await cdp('Input.synthesizeScrollGesture', { x: 195, y: 400, yDistance: 1500, speed: 3000, gestureSourceType: 'touch' })
    })
    const scroll = await evaluate(`(() => { const g = __f.slice(1).map((t, i) => t - __f[i]).sort((a, b) => a - b); return { p50: Math.round(g[g.length >> 1]), p95: Math.round(g[Math.floor(g.length * 0.95)]), max: Math.round(g.at(-1)), jank: g.filter((x) => x > 34).length, stall: ${STALL} } })()`)
    return { open, 'key p50': typing.p50, 'key p90': typing.p90, 'key max': typing.max, 'key stall': typing.stall, echo, 'scroll p50': scroll.p50, 'scroll p95': scroll.p95, 'scroll max': scroll.max, jank: scroll.jank, 'scroll stall': scroll.stall }
  } catch (e) {
    const shot = await cdp('Page.captureScreenshot', { format: 'png' }).catch(() => null)
    if (shot) { const f = join(out, `${label}-failed.png`); writeFileSync(f, Buffer.from(shot.data, 'base64')); e.message += ` (screenshot: ${f})` }
    throw e
  } finally {
    streaming.abort(); await streamer
    await tab.close()
  }
}

const median = (xs) => { const s = xs.filter((x) => x != null).sort((a, b) => a - b); return s.length ? s[s.length >> 1] : null }

try {
  const auth = await benchLogin()
  if (command === 'seed') console.log(await seed(auth.accessToken))
  else if (command === 'login') {
    for (const port of ports) { const tab = await openTab(port); try { await signIn(tab, auth) } finally { await tab.close() } }
    console.log(`signed in as ${auth.userId} on localhost:${ports.join(',')} · room ${await benchRoom(auth.accessToken)}`)
  } else if (command === 'stream') {
    const room = await benchRoom(auth.accessToken)
    await stream(await streamToken(auth, room), room, seconds * 1000)
    console.log(`streamed ${seconds}s into ${room}`)
  } else {
    const room = await benchRoom(auth.accessToken)
    const out = mkdtempSync(join(tmpdir(), 'construct-bench-'))
    const results = new Map(ports.map((p) => [p, []]))
    // Alternate the builds, so drift on the Pi hits both alike.
    for (let i = 1; i <= runs; i++) for (const port of ports) results.get(port).push(await bench(port, auth, room, out, `${port}-${i}`))
    const table = {}
    for (const [port, rows] of results) table[port] = Object.fromEntries(Object.keys(rows[0]).map((k) => [k, median(rows.map((r) => r[k]))]))
    console.log(`ms, median of ${runs} run(s), CPU ${cpu}x slower${opt.stream ? ', while a bot streams' : ''}`)
    const keys = Object.keys(Object.values(table)[0])
    for (const k of keys) console.log(k.padEnd(13) + ports.map((p) => String(table[p][k] ?? '-').padStart(8)).join(''))
    if (ports.length > 1) console.log(`columns: ${ports.map((p) => `:${p}`).join('  ')}`)
    if (opt.profile || opt.trace) console.log(`files: ${out}`)
  }
  process.exit(0)
} catch (e) { console.error(`construct-bench: ${e.message}`); process.exit(1) }
