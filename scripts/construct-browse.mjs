#!/usr/bin/env node
// Opens a web page beside the chat: in the Browser tab of the room's side
// panel in Construct (src/components/BrowserPanel.tsx). Posts a card into the
// room, which Construct opens at once on a wide screen and keeps as the room's
// page; on the phone it stays a card to tap.
//
//   construct-browse <url> [--title T] [--room !id]
//
// --default makes the page the room's home page instead: the room always opens
// on its Browser tab showing it (beside the chat on a wide screen; the default
// tab on the phone). It is room state, not a card:
//
//   PUT /_matrix/client/v3/rooms/{roomId}/state/com.construct.browser/
//   {"url": "https://…", "title": "…"}        ({} removes it)
//
// so it needs someone allowed to set state in the room. By default that is the
// bot (it must be in the room with the power to); --account <json> sends it as
// that account instead ({homeserver, access_token}, like construct-pin).
//
//   construct-browse <url> --default [--title T] [--room !id] [--account x.json]
//   construct-browse --default --clear [--room !id] [--account x.json]
//
// The page is shown on Sinan's phone or Mac, not on the Pi: localhost there is
// that device. For a dev server on the Pi, use construct-preview <port>.
// --room defaults to $AGENT_ROOM_ID, set for every Claude agent turn.
import { readFile } from 'node:fs/promises'
import { BROWSER_HOME_EVENT, browserHomeContent, browserUrl } from './browser-cards.mjs'

const USAGE = `Usage: construct-browse <url> [--title T] [--room !id]
       construct-browse <url> --default [--title T] [--room !id] [--account <account.json>]
       construct-browse --default --clear [--room !id] [--account <account.json>]`
const args = process.argv.slice(2)
if (!args.length || args.includes('--help') || args.includes('-h')) {
  console.log(USAGE)
  process.exit(args.length ? 0 : 1)
}
const flag = (name) => {
  const i = args.indexOf(name)
  if (i < 0) return undefined
  const v = args[i + 1]
  if (!v || v.startsWith('--')) die(`${name} needs a value`)
  args.splice(i, 2)
  return v
}
const has = (name) => {
  const i = args.indexOf(name)
  if (i >= 0) args.splice(i, 1)
  return i >= 0
}
const title = (flag('--title') ?? '').trim().slice(0, 200)
const roomId = flag('--room') ?? process.env.AGENT_ROOM_ID
const accountPath = flag('--account') ?? flag('--as')
const asDefault = has('--default')
const clear = has('--clear')
if (clear && !asDefault) die('--clear goes with --default.')
if (accountPath && !asDefault) die('--account goes with --default; cards are always sent by the bot.')
if (!roomId) die('No room: pass --room !id (AGENT_ROOM_ID is not set).')

let url = null
if (clear) {
  if (args.length) die('--default --clear takes no URL.')
} else {
  if (args.length !== 1) die('Give exactly one URL.')
  url = browserUrl(args[0])
  if (!url) die(`Not an http(s) URL: ${args[0]}`)
  const { hostname } = new URL(url)
  if (/^(localhost|127\.|0\.0\.0\.0|\[::1\])/.test(hostname)) {
    die(`${url} is localhost, which on Sinan's phone or Mac is that device, not this Pi. For a dev server here, use construct-preview <port>.`)
  }
}

if (asDefault && accountPath) {
  // Straight to the homeserver as that account.
  let account
  try { account = JSON.parse(await readFile(accountPath, 'utf8')) } catch (e) { die(`Can't read ${accountPath}: ${e.message}`) }
  if (!account?.homeserver || !account?.access_token) die(`${accountPath} needs homeserver and access_token.`)
  const endpoint = `${account.homeserver.replace(/\/$/, '')}/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/state/${BROWSER_HOME_EVENT}/`
  let res
  try {
    res = await fetch(endpoint, {
      method: 'PUT',
      headers: { authorization: `Bearer ${account.access_token}`, 'content-type': 'application/json' },
      body: JSON.stringify(browserHomeContent({ url, title })),
    })
  } catch (e) {
    die(`The homeserver is not reachable (${e.message}).`)
  }
  if (!res.ok) die(`The homeserver refused it (${res.status}): ${await res.text()}`)
  done()
} else {
  const port = Number(process.env.AGENT_APPROVAL_PORT ?? 8787)
  let res
  try {
    res = await fetch(`http://127.0.0.1:${port}/browse`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ roomId, url, title, ...(asDefault ? { default: true } : {}) }),
    })
  } catch (e) {
    die(`The bot is not reachable on 127.0.0.1:${port} (${e.message}).`)
  }
  if (!res.ok) {
    const hint = asDefault ? '\nIf the bot is not in that room or may not set state there, pass --account <account.json> for one that may.' : ''
    die(`The bot could not ${asDefault ? 'set it' : 'open it'} (${res.status}): ${await res.text()}${hint}`)
  }
  done()
}

function done() {
  if (!asDefault) console.log(`Opened ${url} beside the chat in ${roomId}`)
  else if (clear) console.log(`Removed the home page of ${roomId}`)
  else console.log(`${url} is now the home page of ${roomId}`)
}

function die(msg) {
  console.error(msg)
  process.exit(1)
}
