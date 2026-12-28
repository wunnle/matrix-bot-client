#!/usr/bin/env node
// Pins a Markdown file to a room's side panel in Construct (Room tab), read-only.
// It sets the room state event com.construct.pinned_doc to the file's text;
// Construct renders it (src/hooks/usePinnedDoc.ts). Re-run it when the file
// changes; a systemd .path unit does that (see --help).
//
//   construct-pin <file.md> --room !id --account <accounts/x.json> [--title T]
//   construct-pin --clear --room !id --account <accounts/x.json>
//
// The account JSON is {homeserver, access_token} for a user allowed to set
// state in the room (power >= state_default). Unchanged text is not re-sent.
// Note: state events are not end-to-end encrypted.

import { readFile } from 'node:fs/promises'
import { basename } from 'node:path'

const EVENT = 'com.construct.pinned_doc'
const MAX = 60_000 // state events cap out at 64 KiB

const args = process.argv.slice(2)
if (!args.length || args.includes('--help') || args.includes('-h')) {
  console.log(`Usage: construct-pin <file.md> --room !id --account <account.json> [--title T]
       construct-pin --clear --room !id --account <account.json>

Keep it current with a user systemd .path unit:
  [Path] PathChanged=<file.md>
  [Service] ExecStart=construct-pin <file.md> --room … --account …`)
  process.exit(args.length ? 0 : 1)
}
function opt(name) {
  const i = args.indexOf(name)
  if (i < 0) return undefined
  const v = args[i + 1]
  if (!v || v.startsWith('--')) die(`${name} needs a value`)
  args.splice(i, 2)
  return v
}
const roomId = opt('--room') ?? die('--room is required')
const accountPath = opt('--account') ?? process.env.CONSTRUCT_PIN_ACCOUNT ?? die('--account is required')
let title = opt('--title')
const clear = args.includes('--clear')
const file = args.find((a) => a !== '--clear')
if (!clear && !file) die('Give a Markdown file, or --clear.')

const account = JSON.parse(await readFile(accountPath, 'utf8'))
const url = `${account.homeserver.replace(/\/$/, '')}/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/state/${EVENT}/`
const headers = { authorization: `Bearer ${account.access_token}`, 'content-type': 'application/json' }

let content = {}
if (!clear) {
  let markdown = await readFile(file, 'utf8')
  if (!title) {
    const h1 = markdown.match(/^#\s+(.+)$/m)
    title = h1 ? h1[1].trim() : basename(file).replace(/\.md$/i, '')
  }
  // The title is shown above the body already; drop a leading copy of it.
  markdown = markdown.replace(/^\s*#\s+.+\n+/, '')
  if (Buffer.byteLength(markdown) > MAX) {
    markdown = `${Buffer.from(markdown).subarray(0, MAX).toString('utf8').replace(/�$/, '')}\n\n_…cut off: the file is longer than a room can hold._`
  }
  const prev = await fetch(url, { headers }).then((r) => (r.ok ? r.json() : null)).catch(() => null)
  if (prev && prev.markdown === markdown && prev.title === title) {
    console.log(`Unchanged: ${title} in ${roomId}`)
    process.exit(0)
  }
  content = { title, markdown, updated: Date.now(), source: basename(file) }
}

const res = await fetch(url, { method: 'PUT', headers, body: JSON.stringify(content) })
if (!res.ok) die(`The homeserver refused it (${res.status}): ${await res.text()}`)
console.log(clear ? `Unpinned the document in ${roomId}` : `Pinned "${title}" in ${roomId}`)

function die(msg) {
  console.error(msg)
  process.exit(1)
}
