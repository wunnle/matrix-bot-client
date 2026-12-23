// What an agent is allowed to do without asking a human.
//
// Extracted from the PreToolUse hook so the Codex path can apply the same rules.
// Codex gates differently — its sandbox only stops what it cannot do, so it asks
// far less often — but when it does ask, the question is the same one: is this
// command a read, or does it change something? Two implementations of that
// answer would drift, and the quiet direction to drift is towards allowing.
//
// Pure: no I/O, no process exit. The callers decide what to do with the verdict.
import * as path from 'node:path'

// Every agent room gets its own worktree under here. Writes that stay inside a
// worktree (or in scratch space) are cheap to undo and nobody but the agent
// sees them, so they are not worth a prompt on this machine.
const WORKTREES_ROOT = process.env.AGENT_WORKTREES_ROOT
  ?? path.join(process.env.HOME ?? '/home/wunnle', '.claude-bot-worktrees')
// The sandbox repo and anything else built by the newproject flow. Deliberately
// disposable: the work is experiments, the repo is one Sinan treats as
// throwaway, and prompting for every file written there made the room unusable.
// Note this is the one scratch root that is not private — pushing from here
// deploys to a public domain, which is why `git push` is gated separately below.
const PROJECTS_ROOT = process.env.AGENT_PROJECTS_ROOT
  ?? path.join(process.env.HOME ?? '/home/wunnle', 'projects')
const SCRATCH_ROOTS = ['/tmp', '/var/tmp', WORKTREES_ROOT, PROJECTS_ROOT]

// A plain GET is a read of the public internet, and `WebFetch` — which is in
// AUTO_ALLOW, unrestricted, any URL — already does exactly that. Holding curl to
// one allowlisted host while the more capable tool asks nobody was an
// inconsistency rather than a boundary: it only pushed the agent towards the
// tool with less scrutiny. So the host check is gone and the *method* check is
// what remains. Anything that sends a body, changes the method, uploads, or
// saves the response outside the sandbox still asks — `curl … | sh` is the shape
// this hook exists to stop, and that is caught by `sh` being an unknown program
// in the next segment, not by the URL.
// HEAD is a GET without the body, and `curl -I` already sends one unasked.
// The `(?!\s|…)` stops `\s*` backtracking to zero spaces, where the lookahead
// would see " GET" and so never match the exemption.
const HTTP_MUTATES = /(^|\s)(-X\s*(?!\s|(GET|HEAD)\b)|--request\s+(?!\s|(GET|HEAD)\b)|-d\b|--data\S*|-F\b|--form\b|-T\b|--upload-file\b|--config\b|-K\b|--post\S*|--method\s+(?!\s|(GET|HEAD)\b))/
// Where a download may land: discarded, stdout, or inside a sandbox root.
function outputTargetOk(target, effCwd, cwd) {
  if (!target) return false
  const t = target.replace(/^['"]|['"]$/g, '')
  return t === '/dev/null' || t === '-' || isSandboxPathFrom(t, effCwd, cwd)
}
function httpIsRead(tokens, effCwd, cwd) {
  const args = tokens.slice(1)
  if (HTTP_MUTATES.test(args.join(' '))) return false
  // -O/--remote-name writes a file named by the server into the working
  // directory. Predictable only when that directory is a sandbox root.
  if (args.some((a) => a === '-O' || a === '--remote-name')) {
    if (!isSandboxPathFrom('.', effCwd, cwd)) return false
  }
  for (let i = 0; i < args.length; i++) {
    if (['-o', '--output', '--output-document'].includes(args[i]) && !outputTargetOk(args[i + 1], effCwd, cwd)) return false
  }
  // wget writes to the current directory unless told otherwise, so it needs an
  // explicit destination — curl prints to stdout and needs none.
  if (tokens[0].split('/').pop() === 'wget') {
    const at = args.findIndex((a) => a === '-O' || a === '--output-document')
    if (at === -1 ? !isSandboxPathFrom('.', effCwd, cwd) : !outputTargetOk(args[at + 1], effCwd, cwd)) return false
  }
  // file:// is a local read with no secret check behind it — `curl
  // file:///home/…/.ssh/id_rsa` named no path the secret rules recognise.
  if (args.some((t) => /^['"]?file:/i.test(t))) return false
  // No URL at all is not a fetch — it is some other use of the tool. curl takes
  // a scheme-less `127.0.0.1:8796/api/x` as http, and that is how agents query
  // this Pi's own services; without it every such GET read as "sends data off
  // this machine". Only loopback and LAN-style IPs, so a stray argument such as
  // a user agent's `Mozilla/5.0` still doesn't count as a URL.
  return args.some((t) => /^['"]?([a-z]+:\/\/|(localhost|\d{1,3}(\.\d{1,3}){3})(:\d+)?(\/|['"]?$))/i.test(t))
}

// adb against the TV box. Reads are most of what agents do with it — dumpsys,
// logcat, package lists — and each one cost a tap. Everything that installs,
// pushes, reboots, sends keys or changes a setting still asks.
const ADB_GLOBAL_FLAGS_WITH_ARG = new Set(['-s', '-t', '-H', '-P', '-L'])
const ADB_READS = new Set(['devices', 'get-state', 'get-serialno', 'get-devpath', 'version'])
// `adb shell <verb>`: verb → which second word makes it a read (null: any).
const ADB_SHELL_READS = {
  getprop: null, ps: null, uptime: null, id: null, df: null, uname: null, ls: null, cat: null, getenforce: null,
  pm: ['list', 'path', 'dump'],
  appops: ['get', 'query-op'],
  settings: ['get', 'list'],
  content: ['query'],
  dumpsys: null,
  logcat: null,
  wm: ['size', 'density'],
}
// dumpsys hands its arguments to the service, and a few services take commands
// that way (`dumpsys battery set level 5`, `dumpsys deviceidle force-idle`).
const DUMPSYS_MUTATES = /^(set|reset|unplug|enable|disable|step|force\S*|whitelist|tempwhitelist|except-idle-whitelist|clear|add|remove|put|delete)$/
// Driving the TV box's UI — key presses, taps, launching an app, dumping the
// view tree — on the one device Sinan said to (approval audit, 2026-12). Only
// when the command names that device, so a phone plugged in later still asks.
const ADB_TV = /^192\.168\.1\.122(:\d+)?$/
const ADB_SHELL_UI = { input: ['keyevent', 'tap', 'swipe', 'text', 'press'], am: ['start'], uiautomator: ['dump'] }
function adbIsRead(tokens) {
  let at = 1
  let serial = null
  while (at < tokens.length && tokens[at].startsWith('-')) {
    if (tokens[at] === '-s') serial = tokens[at + 1]
    at += ADB_GLOBAL_FLAGS_WITH_ARG.has(tokens[at]) ? 2 : 1
  }
  const sub = tokens[at]
  if (ADB_READS.has(sub)) return true
  if (sub === 'connect') return tokens.length === at + 2 && ADB_TV.test(tokens[at + 1])
  if (sub === 'shell' && ADB_TV.test(serial ?? '')) {
    const rest = tokens.slice(at + 1)
    const ui = ADB_SHELL_UI[rest[0]]
    if (ui && ui.includes(rest[1]) && !rest.some((t) => /[;&|`$()<>"'\\]/.test(t))) return true
  }
  if (sub !== 'shell') return false
  const rest = tokens.slice(at + 1)
  // The remote side runs its own shell: a quote or metacharacter here would let
  // a second command ride along inside one argument.
  if (!rest.length || rest.some((t) => /[;&|`$()<>"'\\]/.test(t))) return false
  const [verb, second] = rest
  if (!(verb in ADB_SHELL_READS)) return false
  const allowed = ADB_SHELL_READS[verb]
  if (allowed && !allowed.includes(second)) return false
  if (verb === 'wm') return rest.length === 2           // `wm size 1080x1920` sets it
  if (verb === 'logcat') return rest.includes('-d') && !rest.some((t) => /^(-c|--clear|-G|-P|--prune|-f|--file)$/.test(t))
  if (verb === 'dumpsys') return !rest.slice(1).some((t) => DUMPSYS_MUTATES.test(t))
  return true
}

// User services Sinan said agents may bounce (approval audit, 2026-12): each is
// his own small daemon with nothing else depending on it. hermes-gateway and the
// selfhost-* stack stay out — restarting those drops every room.
const RESTARTABLE_USER_UNITS = new Set(['launcher-items', 'whatsapp-collector', 'whatsapp-viewer', 'boot-notice'])
function systemctlRestartIsSafe(tokens) {
  const args = tokens.slice(1)
  if (!args.includes('--user')) return false
  const words = args.filter((a) => a !== '--user' && a !== '--no-pager' && a !== '-q' && a !== '--quiet')
  const [verb, ...units] = words
  if (!['restart', 'start', 'stop', 'reload', 'try-restart'].includes(verb) || !units.length) return false
  return units.every((u) => RESTARTABLE_USER_UNITS.has(u.replace(/\.service$/, '')))
}

// ffmpeg reads anything (secrets are caught by the word check like any read)
// and writes its outputs: every word that looks like a file and is not an input
// must land in a sandbox root, and so must the last word, which is always one.
function ffmpegIsSafe(tokens, effCwd, cwd) {
  const args = tokens.slice(1)
  if (!args.length) return false
  const last = args[args.length - 1]
  if (last.startsWith('-') || !isSandboxPathFrom(last, effCwd, cwd)) return false
  return args.every((a, i) => args[i - 1] === '-i' || a.startsWith('-')
    || !/\/|\.[A-Za-z0-9]{2,4}$/.test(a) || isSandboxPathFrom(a, effCwd, cwd))
}

// A script that lives in the projects tree or a room's worktree, run by node or
// python. `npm test` there already runs whatever the package says, so a file
// run directly is no wider. /tmp stays out: it holds nothing worth running that
// could not be put in a worktree, and anything can be dropped there.
const NODE_FLAGS = /^(--test|--test-reporter=\S+|--test-name-pattern=\S+|--no-warnings|--experimental-[\w-]+|--enable-source-maps|--env-file=\S+|-u|-B|-X\S*)$/
function localScriptIsSafe(tokens, effCwd) {
  const args = tokens.slice(1)
  let i = 0
  while (i < args.length && args[i].startsWith('-')) {
    if (!NODE_FLAGS.test(args[i])) return false
    i++
  }
  const files = tokens[0].split('/').pop() === 'node' && args.includes('--test') ? args.slice(i).filter((a) => !a.startsWith('-')) : [args[i]]
  if (!files.length) return args.includes('--test') && inRunnableTree(effCwd)
  return files.every((f) => f && f !== '-' && !hasExpansion(f)
    && inRunnableTree(path.resolve(effCwd, f.replace(/^~(?=\/|$)/, HOME))))
}
function inRunnableTree(p) {
  const r = path.resolve(p)
  return inProjects(r) || r.startsWith(path.resolve(WORKTREES_ROOT) + path.sep)
}

// tailscale's read-only verbs, and the read-only half of the ones that also
// configure (`serve status` vs `serve --bg …`, `debug prefs` vs the rest).
const TAILSCALE_READS = new Set(['status', 'ip', 'version', 'netcheck', 'whois', 'ping'])
const TAILSCALE_SPLIT = { serve: ['status'], funnel: ['status'], dns: ['status', 'query'], debug: ['prefs', 'netmap'] }
function tailscaleIsRead(tokens) {
  const words = tokens.slice(1).filter((t) => !t.startsWith('-'))
  if (TAILSCALE_READS.has(words[0])) return true
  return Boolean(TAILSCALE_SPLIT[words[0]]?.includes(words[1]))
}

// True when the turn is running inside the projects tree, where the extra
// latitude below (installs, push) applies.
function inProjects(cwd) {
  const root = path.resolve(PROJECTS_ROOT)
  const here = path.resolve(cwd ?? '.')
  return here === root || here.startsWith(root + path.sep)
}

// `git worktree add` and `remove` are how every agent task starts and ends, and
// asked a human 16 times a week (approval audit, 2026-12). Allowed when the
// checkout lands somewhere made for throwaway checkouts: under the room
// worktrees root, at a repo's `.claude/worktrees/<name>`, or in the projects
// tree. Refused: any force (remove would drop uncommitted work, add would steal
// a branch checked out elsewhere), `-B` (resets an existing branch and loses
// its commits), and `move`/`prune`/`lock`, which no agent has needed.
const WORKTREE_ADD_FLAGS = new Set(['-q', '--quiet', '--no-track', '--track', '--detach', '-d',
  '--checkout', '--no-checkout', '--guess-remote', '--no-guess-remote'])
function gitWorktreeIsSafe(args, gitCwd) {
  const [verb, ...rest] = args.map((t) => t.replace(/^(['"])(.*)\1$/, '$2'))
  if (verb === 'list') return true
  if ((verb !== 'add' && verb !== 'remove') || gitCwd === null) return false
  const positional = []
  for (let i = 0; i < rest.length; i++) {
    const t = rest[i]
    if (verb === 'add' && t === '-b') { i++; continue }
    if (verb === 'add' && WORKTREE_ADD_FLAGS.has(t)) continue
    if (t.startsWith('-')) return false
    positional.push(t)
  }
  const target = positional[0]
  if (!target || hasExpansion(target)) return false
  if (verb === 'remove' && positional.length !== 1) return false
  const resolved = path.resolve(gitCwd, expandHome(target))
  if (resolved.startsWith(path.resolve(WORKTREES_ROOT) + path.sep)) return true
  const m = /^(.+)\/\.claude\/worktrees\/[^/]+$/.exec(resolved)
  if (m && m[1].startsWith(`${HOME}/`)) return true
  return inProjects(resolved) && resolved !== path.resolve(PROJECTS_ROOT)
}
// Read-only inspection of the local checkout — no side effects worth a prompt.
// ToolSearch only loads a deferred tool's schema into the turn; calling that
// tool afterwards is still judged on its own.
export const AUTO_ALLOW = new Set(['Read', 'Glob', 'Grep', 'TodoWrite', 'NotebookRead', 'WebSearch', 'WebFetch', 'ToolSearch'])
// Writes are fine in the room's own directory and in scratch space (see
// isSandboxPath); anywhere else they need a human.
export const PATH_SCOPED = new Set(['Edit', 'Write', 'NotebookEdit', 'MultiEdit'])
// Invoking one of these only loads its instructions into the turn — every tool
// call the skill then makes comes back through this hook on its own, so this
// grants nothing the skill's own calls would not have to earn separately.
// The artifact and chart skills are pure guidance, and the Artifact tool's own
// instructions say to load them before every page.
// The second line is the rest of the skills rooms load routinely (approval
// audit, 2026-12): each is instructions plus calls that come back through here.
// `deploy` stays out — it is the one whose whole purpose is going live.
// MCP tools that only read, from the servers an isolated scope wires in
// (~/scopes/colonist, BEN-389). The list lives here, not in the scope repo, so a
// repo can't grant itself tools. `colonist` is read-only end to end (Linear,
// GitHub, Metabase replica, Sentry, New Relic, notes, code); alerts_mute only
// writes its own local state. Of `discord`, only the reading tools: following
// channels and marking threads done still ask.
const READONLY_MCP = {
  colonist: '*',
  discord: ['thread_summaries', 'alerts', 'recent_messages', 'search_messages', 'find_threads',
    'read_thread', 'channel_levels', 'pending_list'],
}
export function mcpIsReadOnly(toolName) {
  const [prefix, server, tool, ...extra] = String(toolName ?? '').split('__')
  if (prefix !== 'mcp' || !tool || extra.length || !Object.hasOwn(READONLY_MCP, server)) return false
  const allowed = READONLY_MCP[server]
  return allowed === '*' || allowed.includes(tool)
}

export const SAFE_SKILLS = new Set(['linear', 'next', 'room-rename', 'ship', 'newproject',
  'artifact-design', 'artifact-capabilities', 'artifact-diagramming', 'dataviz',
  'home-assistant', 'events-page', 'obsidian', 'kafagoz-list', 'claude-api', 'simplify', 'code-review', 'run'])

// Subagents that can only read: web-fetch has nothing but WebFetch, Explore no
// tool that writes. Their own calls come back through this hook regardless, so
// starting one grants nothing; asking cost a tap per page read.
const SAFE_AGENT_TYPES = new Set(['web-fetch', 'Explore'])
export function agentIsSafe(input) {
  return SAFE_AGENT_TYPES.has(input?.subagent_type) && !input?.isolation
}

// Claude's Artifact tool publishes a page to Sinan's own claude.ai account,
// private until he shares it, and rooms are told to use it freely; a tap per
// publish would undo that. Still asked: delete (permanent, for everyone with
// the link), `force` (throws away a newer version someone saved), a page that
// asks for runtime capabilities (live data, devices, Claude calls), and any
// file that looks like a credential. ArtifactComments and ArtifactData are not
// covered: they write where other people read.
const ARTIFACT_FREE_ACTIONS = new Set(['publish', 'read', 'list', 'open', 'quickstart', 'pin', 'unpin'])
export function artifactIsSafe(input, cwd) {
  const action = input?.action ?? 'publish'
  if (!ARTIFACT_FREE_ACTIONS.has(action)) return false
  if (input.force) return false
  if (input.capabilities && Object.keys(input.capabilities).length > 0) return false
  const sources = [input.file_path, ...(Array.isArray(input.file_paths) ? input.file_paths : [])]
  const files = input.files
  if (Array.isArray(files)) sources.push(...files.map((f) => f?.path))
  else if (files && typeof files === 'object') {
    for (const v of Object.values(files)) sources.push(typeof v === 'string' ? v : v?.from)
  }
  return !sources.some((s) => typeof s === 'string' && isSecretPath(s, cwd))
}

// Bash commands that only read state run without a prompt. Anything unrecognised
// — or any sign of mutation (write redirects, sudo, command substitution, find
// -delete/-exec) — falls through to the human approval broker.
const SAFE_BASH_BINS = new Set([
  'ls', 'cat', 'head', 'tail', 'pwd', 'echo', 'printf', 'grep', 'egrep', 'fgrep',
  'rg', 'find', 'wc', 'which', 'type', 'whoami', 'id', 'date', 'env', 'sort',
  'uniq', 'cut', 'tr', 'diff', 'stat', 'file', 'du', 'df', 'tree', 'basename',
  'dirname', 'realpath', 'readlink', 'uname', 'hostname', 'sleep', 'true',
  'false', 'test', '[', '[[', 'jq', 'shasum', 'md5sum', 'cksum', 'column', 'xxd', 'strings',
  'nl', 'tac', 'comm',
  // Read-only inspection of the machine itself: processes, resources, network,
  // hardware, clock. None of these change state without a flag we reject below.
  'ps', 'pgrep', 'top', 'htop', 'free', 'uptime', 'w', 'last', 'lsof', 'ss',
  'netstat', 'ip', 'ifconfig', 'route', 'arp', 'lsblk', 'lscpu', 'lsusb',
  'lspci', 'mount', 'vmstat', 'iostat', 'nproc', 'groups', 'users',
  'getent', 'locale', 'dig', 'host', 'nslookup', 'ping', 'traceroute',
  'timedatectl', 'hostnamectl', 'localectl', 'vcgencmd', 'dmesg',
  // Stream editors used as filters. `sed -i` edits in place and `awk` can open
  // files for writing, so both are guarded below rather than trusted outright.
  'awk', 'gawk', 'seq',
  // Media inspection; prints and writes nothing.
  'ffprobe',
])
// Shell keywords that introduce a compound command. `for i in 1 2; do cmd; done`
// arrives as three segments — the header, `do cmd`, and `done` — and only the
// middle one names a program.
const KEYWORD_HEADS = new Set(['for', 'while', 'until', 'if', 'elif', 'case'])
// …except these, whose header *is* a command: `until git push; do` runs the
// push. Treating the header as a no-op let any command through as a condition.
const CONDITION_HEADS = new Set(['while', 'until', 'if', 'elif'])
const KEYWORD_NOOPS = new Set(['do', 'then', 'else', 'done', 'fi', 'esac', '{', '}', '!', 'time', 'break', 'continue'])

// The words of a segment with the shell keywords peeled off, leaving the
// command that actually runs (or nothing, for `done` or a `for … in` header).
function stripKeywords(tokens) {
  while (tokens.length && KEYWORD_NOOPS.has(tokens[0])) tokens = tokens.slice(1)
  if (tokens.length && KEYWORD_HEADS.has(tokens[0])) {
    const at = tokens.findIndex((t) => t === 'do' || t === 'then')
    if (at !== -1) tokens = tokens.slice(at + 1)
    else tokens = CONDITION_HEADS.has(tokens[0]) ? tokens.slice(1) : []
    while (tokens.length && KEYWORD_NOOPS.has(tokens[0])) tokens = tokens.slice(1)
  }
  return tokens
}
// Read-only by default, but each has flags/subcommands that mutate; the guards
// below reject those before the binary is accepted.
const GUARDED_BINS = {
  // find reads, except for the flags that run or delete things. Anchored to a
  // word boundary so an *argument* containing one of these — a path like
  // `cla119-spike-ok`, or `auto-delete.log` — is not mistaken for the flag.
  find: /(^|\s)-(delete|exec|execdir|ok|okdir|fprint|fprintf|fls)\b/,
  // journalctl reads logs; these flags delete, rotate or re-key them.
  journalctl: /--(vacuum-\w+|rotate|flush|sync|relinquish-var|setup-keys|update-catalog|header)\b/,
  // systemctl's read-only verbs are handled via SAFE_SUBCOMMANDS.
  // sed prints to stdout unless asked to rewrite the file under it — or, in GNU
  // sed, to run its pattern space as a command (`e`, `s///e`) or write a file
  // (`w`, `s///w`), which the quoted program hid from every other check.
  sed: /(^|\s)-[a-zA-Z]*i([a-zA-Z]*)?(\s|=|$)|--in-place\b|(^|[\s'";{}\d$!])[eEwW](\s|$|['";}])|[^\w\s\\-][gpiImM0-9]*[eEwW](\s|$|['";}])/,
  // An awk program can open files for writing and shell out. The program text is
  // quoted, so the segment-level redirect check never sees these.
  awk: /print[^|]*>|>>|\bsystem\s*\(|\bclose\s*\(|\|\s*&?\s*"/,
  gawk: /print[^|]*>|>>|\bsystem\s*\(|\bclose\s*\(|\|\s*&?\s*"/,
  // Only ever used here to make a scratch script runnable; the path check in
  // bashIsSafe keeps it inside the sandbox roots.
  chmod: /-R\b|--recursive\b/,
  // `crontab -l` prints the table; anything else (-r, -e, a file) replaces it.
  crontab: /^(?!\s*-l\s*$)/,
  // dmesg reads the kernel ring buffer; these clear it or change console logging.
  dmesg: /(^|\s)(-[a-zA-Z]*[cCDEn]|--(clear|read-clear|console-off|console-on|console-level))\b/,
}

// Hermes verbs that only print. The session-start note tells every agent to
// query these rather than recall them, so asking for each one was asking for
// the instruction to be followed. `--profile X` / `-p X` picks whose state.
const HERMES_READS = new Set(['status', 'version', 'cron list', 'webhook list', 'sessions list',
  'profile list', 'model list', 'skills list', 'memory status'])
function hermesIsReadOnly(args) {
  const words = []
  for (let i = 0; i < args.length; i++) {
    // `hermes status 2>&1 | head` — the redirect is not a verb.
    if (/^\d*>&?\d*$|^\d*>&?\S+$/.test(args[i])) continue
    if (args[i] === '--profile' || args[i] === '-p') { i++; continue }
    if (/^--profile=/.test(args[i])) continue
    words.push(args[i])
  }
  if (words.includes('--help') || words.includes('-h') || words.includes('--version')) return true
  const verbs = words.filter((w) => !w.startsWith('-'))
  return HERMES_READS.has(verbs.slice(0, 2).join(' ')) || (verbs.length === 1 && verbs[0] === 'status')
}
// Bins whose non-flag arguments are paths that must land in a sandbox root.
const PATH_ARG_BINS = new Set(['chmod', 'mkdir', 'touch', 'cp', 'ln'])
// For these only the destination is written; the sources are reads, and reading
// is unrestricted. `mv` is deliberately not here — it deletes its source too.
// `ln`'s source is only a name the link points at — `ln -s ~/matrix-pwa/
// node_modules node_modules` is how a worktree gets its dependencies. A link
// that points at a secret is still caught when something reads through it.
const DEST_ONLY_BINS = new Set(['cp', 'ln'])
// Run another program rather than doing anything themselves, so the wrapper's
// own name says nothing about what actually executes: `env rm -rf …` must be
// judged on `rm`, not on `env`.
const WRAPPERS = new Set(['env', 'command', 'nohup', 'stdbuf', 'xargs'])
// Like a wrapper, but the program is preceded by a duration: `timeout 180 node …`.
const DURATION_WRAPPERS = new Set(['timeout'])
// Not read-only, but pre-authorised: the Linear CLI only ever touches Sinan's
// own issue tracker, and prompting for every search made the bots unusable.
const PREAPPROVED_BINS = new Set(['linear', 'obsidian'])
// Sinan's own one-liner wrappers in ~/.local/bin. They exist *because* a
// compound command cannot be allowlisted, so making the agent ask for them
// defeats the reason they were written.
//
// Matched only when invoked as a bare name — no slash — so the shell resolves
// them through PATH to ~/.local/bin. A path token would be a bypass: /tmp is
// writable without a prompt, so `/tmp/wait-for` must not inherit this.
//
// `linear-gql` is here for a reason worth spelling out: prompting for it was
// making the tracker *less* safe, not more. The `linear` CLI has no project
// support, so a room that needs one reaches around it — and with the wrapper
// gated, the cheaper route was reading LINEAR_API_KEY out of .env inline and
// POSTing by hand, or writing a throwaway client in /tmp. Both prompt too, and
// both put the credential in the command line. linear-gql keeps the key inside
// itself. It reaches the same API as the already-pre-approved `linear`; raw
// mutations do go further than the CLI's verbs, which is the cost of closing
// the gap agents were routing around anyway.
// `page` drives a real headless Chromium (shot/text/dom/eval/errors). It is the
// widest of these by far — it fetches any URL and runs JS on it — and it is
// here anyway, for two reasons. WebFetch is already in AUTO_ALLOW for any URL,
// so the fetching half asks nobody today; and the browser it drives keeps its
// own throwaway profile in /tmp, logged out, so a page cannot act as Sinan.
// Driving a browser was the single worst category in the approval audit: 74% of
// browser-shaped calls prompted, against 51% overall, and a third of them were
// nothing but starting a browser or picking a port.
// `construct-activity` puts a Live Activity on Sinan's lock screen. That is the
// whole point of it, and a prompt asking whether to notify him would itself
// notify him. Its reach is his own phone and a message into a room he owns; the
// server caps it at three activities and rate-limits updates.
// `construct-browse` posts a page card into the agent's own room, and
// `construct-preview` puts a local port on Sinan's private tailnet with
// `tailscale serve` (never Funnel, so never the public internet) and opens it.
// `construct-rename` sets the name of the agent's own room, through the bot,
// and `construct-issue` the Linear issue its status names; `construct-plan` its plan.
// `construct-bench` times a local build signed in as the benchbot test account.
// Agents used to hand its login file to a throwaway script, a card per rerun; the
// tool keeps the token to itself and takes no path, host, account or room.
const HELPER_BINS = new Set(['construct-bench', 'wait-for', 'page-grep', 'page', 'linear-gql', 'construct-activity', 'construct-browse', 'construct-preview', 'construct-rename', 'construct-issue', 'construct-plan',
  // vercel-wait polls a deploy; wa reads the WhatsApp cache (its dismiss/done
  // only hide items in that cache); approval-audit replays this file over the log.
  'vercel-wait', 'wa', 'approval-audit'])
function isHelperBin(token) {
  return !token.includes('/') && HELPER_BINS.has(token)
}
// `construct-preview <port> … -- <command>` also starts the dev server, as a
// user service: it is a wrapper then, and what it runs is judged on its own
// (`construct-preview 5173 -- rm -rf ~` must be judged on `rm`). Returns the
// command after `--`, or the tokens unchanged when there is none.
function previewCommand(tokens) {
  if (tokens[0] !== 'construct-preview') return tokens
  const i = tokens.indexOf('--')
  return i < 0 ? tokens : tokens.slice(i + 1)
}
// Helper scripts an agent may run unprompted: the CLIs reached the long way
// round (`node /path/to/linear.js …`), and the ones a skill tells it to call.
//
// Matched on the **resolved absolute path**, never the basename. Basename
// matching would be a hole rather than a shortcut: /tmp is writable without a
// prompt, so an agent could write /tmp/room-rename.mjs and run it as itself.
//
// Each entry is a script whose blast radius is known: room-rename.mjs sets
// m.room.name on the room the turn is already in; linear.js reaches Sinan's own
// tracker; ha_helper.py reaches his own Home Assistant. Note the last one both
// reads and writes — a pre-approved ha_helper.py can turn lights and switches
// on and off without asking. send-image.mjs posts an image file into the room
// the turn is in, the same reach as room-rename.mjs; it was a tap per
// screenshot. agent-review/session.mjs only reads a Hermes state.db, opened
// read-only; the weekly reviewer opens every flagged conversation with it.
const HOME = process.env.HOME ?? '/home/wunnle'
const PREAPPROVED_SCRIPT_PATHS = new Set([
  `${HOME}/.openclaw/workspace/integrations/linear/linear.js`,
  `${HOME}/.hermes/scripts/ha_helper.py`,
  `${HOME}/matrix-pwa/scripts/room-rename.mjs`,
  `${HOME}/matrix-pwa/scripts/send-image.mjs`,
  `${HOME}/matrix-pwa/scripts/agent-review/session.mjs`,
])

// A headless Chromium that renders a page and exits: the screenshot half of the
// CSS loop. Its only writes are the flags below, so each must land in a sandbox
// root. A debugging port is refused — that leaves a browser running for anyone
// to drive, and 9222 already belongs to Hermes.
const CHROMIUM_BINS = new Set(['chromium', 'chromium-browser', 'google-chrome', 'chrome'])
const CHROMIUM_WRITE_FLAGS = ['--screenshot', '--print-to-pdf', '--user-data-dir', '--crash-dumps-dir']
function chromiumIsRender(tokens, effCwd, cwd) {
  const args = tokens.slice(1).map((a) => a.replace(/^['"]|['"]$/g, ''))
  if (!args.some((a) => a === '--headless' || a.startsWith('--headless='))) return false
  if (args.some((a) => /^--remote-debugging-(port|pipe|address)\b/.test(a))) return false
  for (const flag of CHROMIUM_WRITE_FLAGS) {
    for (const a of args) {
      if (a === flag) {
        // Bare --screenshot/--print-to-pdf write into the working directory.
        if (!isSandboxPathFrom('.', effCwd, cwd)) return false
      } else if (a.startsWith(`${flag}=`)) {
        if (!isSandboxPathFrom(a.slice(flag.length + 1), effCwd, cwd)) return false
      }
    }
  }
  return true
}
// Interpreters that run a *file*. `-c`/`-e` inline code is deliberately not
// covered: the argument has to be one of the paths above.
const SCRIPT_INTERPRETERS = new Set(['node', 'python3', 'python'])
// Programs safe only for specific read-only subcommands.
const SAFE_SUBCOMMANDS = {
  git: new Set(['status', 'diff', 'log', 'show', 'rev-parse', 'ls-files', 'describe',
    'blame', 'cat-file', 'shortlog', 'symbolic-ref', 'for-each-ref', 'branch', 'remote',
    'worktree', 'ls-tree', 'merge-base', 'tag']),
  // install/i/ci run package lifecycle scripts, i.e. arbitrary code, so they are
  // accepted only inside the projects tree (see the npm guard in bashIsSafe).
  npm: new Set(['test', 'ls', 'list', 'outdated', 'view', 'why', 'run', 'install', 'i', 'ci']),
  // --check parses a file and exits; it writes nothing.
  node: new Set(['--version', '-v', '--check', '-c']),
  // Type-checking and linting the checkout. Both only read source (tsc -b can
  // drop a .tsbuildinfo next to it, which stays inside the worktree).
  npx: new Set(['tsc', 'eslint', 'prettier', 'vitest']),
  systemctl: new Set(['status', 'show', 'cat', 'is-active', 'is-enabled', 'is-failed',
    'list-units', 'list-unit-files', 'list-timers', 'list-sockets', 'list-jobs',
    'show-environment', 'get-default']),
  hermes: new Set(['status']),
  loginctl: new Set(['show-session', 'show-user', 'show-seat', 'list-sessions', 'list-users', 'list-seats',
    'session-status', 'user-status', 'seat-status']),
  ddcutil: new Set(['detect', 'getvcp', 'capabilities', '--version', 'environment']),
}
const SAFE_NPM_SCRIPTS = new Set(['build', 'test', 'lint', 'typecheck'])
// Git commands that change only the agent's own worktree and the branch it is
// already on. Allowed when the turn is running inside a room worktree: the work
// is on a throwaway branch nobody else has, and the human reviews it at merge
// time. `push` is deliberately absent — that is the step that leaves the Pi.
// Branch and worktree deletion are absent too: refs are shared with the parent
// checkout, so those reach outside this room.
const GIT_WORKTREE_SUBCOMMANDS = new Set(['add', 'commit', 'stash', 'checkout', 'pull', 'fetch',
  'switch', 'restore', 'merge', 'rebase', 'cherry-pick', 'revert', 'tag', 'apply', 'mv'])

// Files that are credentials rather than code. Reading is otherwise unrestricted
// — a turn reads dozens of files and prompting for that would make the room
// unusable — but reading is exactly how a secret leaves, so these few are worth
// a question. The list is the credentials that actually exist on this machine,
// plus the usual shapes.
const SECRET_BASENAMES = new Set([
  'auth.json',          // ~/.codex — ChatGPT tokens, including the refresh token
  '.credentials.json',  // ~/.claude — Claude Code's own OAuth
  '.session.json',      // the bot's Matrix access token
  '.npmrc', '.netrc', '.pgpass',
])
const SECRET_PATTERNS = [
  // .env, .env.local — but not the committed templates, which hold no values.
  /(^|\/)\.env(\.(?!(example|sample|template)$)[^/]*)?$/,
  // The directory itself counts, not just a file inside it: `grep -r token
  // ~/.ssh` names no file and leaked every key past a `\.ssh/` pattern.
  // Unanchored on purpose, so `$OTHER/.ssh` and another user's home count too.
  /(^|\/)\.ssh(\/|$)/,
  /(^|\/)\.gnupg(\/|$)/,
  /(^|\/)\.aws(\/|$)/,
  /(^|\/)\.config\/gh(\/|$)/,
  // Any other `*.env` file: `bot.env`, `obsidian_note_watcher.env`. The rule
  // above only knew files named exactly `.env`.
  /(^|\/)[^/]+\.env$/,
  // Hermes keeps its keys in .env files (caught above), auth.json (caught
  // below) and these two directories: OAuth clients and tokens, and backups of
  // all of the above. The rest of ~/.hermes is scripts, skills, logs and room
  // config that agents read constantly, and counting the whole tree as a secret
  // made every Hermes job a run of taps.
  /(^|\/)\.hermes\/(credentials|backups)(\/|$)/,
  // ~/.hermes/state is mostly the agents' own bookkeeping — WhatsApp flows,
  // presence, card timestamps — and was a quarter of all prompts while it
  // counted as a secret. Only its OAuth session file holds a credential; any
  // future token or auth file dropped there is caught by name.
  /(^|\/)\.hermes\/state\/[^/]*(oauth|token|cred|secret|auth|session)[^/]*$/i,
  // auth.json and its backups (auth.json.bak-…), in ~/.codex and every Hermes profile.
  /(^|\/)auth\.json(\.[^/]*)?$/,
  // The bot's Matrix session, in every checkout and worktree. Its bot.log is
  // the one file left out: it is the only log on this Pi, agents debugging the
  // bot read it constantly, and a scan found no tokens in it — what it records
  // was already posted in a room. media/ is left out too: it holds only the
  // images and files Sinan sends, saved there for the agent to Read, so asking
  // to read one is asking permission to look at what he just sent. The store
  // directory itself still counts, so a recursive search of it asks.
  /(^|\/)\.claude-bot-store(\/(?!bot\.log$|media(\/[^/]+)?$)|$)/,
  // ~/.vercel-bender-token and any sibling token file.
  new RegExp(`^${HOME.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/\\.vercel[^/]*(/|$)`),
  // The self-hosted Matrix logins, Sinan's own among them, and the token that
  // registers new accounts on the server.
  /(^|\/)selfhost-matrix\/(accounts|reg_token)(\/|$)/,
  // Another process's environment — the bot's holds its tokens.
  /^\/proc\/[^/]+\/environ$/,
  /(^|\/)id_(rsa|dsa|ecdsa|ed25519)$/,
]

// `~`, `$HOME` and `${HOME}` all mean the same directory to the shell.
function expandHome(p) {
  return String(p).replace(/^(~|\$HOME|\$\{HOME\})(?=\/|$)/, HOME)
}

// The shell expands `{a,b}` before anything looks at the disk, so
// `~/.s{s,}h/id_rsa` is `~/.ssh/id_rsa` by the time `cat` sees it. Past a few
// groups the alternatives are not worth enumerating: each group becomes a `*`
// and the glob check below judges it.
function expandBraces(word) {
  const groups = [...word.matchAll(/\{([^{}]*)\}/g)].filter((m) => m[1].includes(','))
  if (!groups.length) return [word]
  if (groups.length > 4) return [word.replace(/\{[^{}]*\}/g, '*')]
  const m = groups[0]
  return m[1].split(',').flatMap((alt) => expandBraces(word.slice(0, m.index) + alt + word.slice(m.index + m[0].length)))
}

// A shell glob as a regex. `*`, `?` and `**` do not match a leading dot, as in
// bash — otherwise every `cat *` in a worktree would count as reading its .env.
const GLOB_CHARS = /[*?[]/
function globToRegex(glob) {
  let re = ''
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i]
    const noDot = i === 0 || glob[i - 1] === '/' ? '(?!\\.)' : ''
    if (c === '*' && glob[i + 1] === '*') {
      i++
      if (glob[i + 1] === '/') { i++; re += '(?:(?!\\.)[^/]*/)*' } else re += '(?:(?!\\.)[^/]*/?)*'
    } else if (c === '*') re += `${noDot}[^/]*`
    else if (c === '?') re += `${noDot}[^/]`
    else if (c === '[' && glob.indexOf(']', i + 2) !== -1) {
      const end = glob.indexOf(']', i + 2)
      re += `${noDot}[${glob.slice(i + 1, end).replace(/^!/, '^').replace(/\\/g, '\\\\')}]`
      i = end
    } else re += c.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')
  }
  try { return new RegExp(`^${re}$`) } catch { return null }
}
// A glob cannot be matched against the disk without I/O, so it is matched
// against where the secrets are: the fixed ones in $HOME, and the ones that can
// sit in any directory, placed under the glob's own literal prefix.
const HOME_SECRET_PROBES = ['.hermes/.env', '.hermes/profiles/p/.env', '.hermes/auth.json',
  '.hermes/profiles/p/auth.json', '.hermes/credentials/c.json', '.hermes/state/oauth-session.json','.ssh/id_rsa','.ssh/id_ed25519',
  '.gnupg/k', '.aws/credentials', '.config/gh/hosts.yml', '.netrc', '.vercel-bender-token',
  '.codex/auth.json', '.claude/.credentials.json', '.npmrc', '.pgpass'].map((p) => `${HOME}/${p}`)
const LOCAL_SECRET_PROBES = ['.env', '.env.local', 'x/.env', '.claude-bot-store/s.json',
  'scripts/.claude-bot-store/s.json', 'x/scripts/.claude-bot-store/s.json', '.session.json',
  '.credentials.json', '.npmrc', '.netrc']
function globMayBeSecret(glob) {
  const dir = glob.slice(0, glob.search(GLOB_CHARS)).replace(/[^/]*$/, '')
  const probes = [...HOME_SECRET_PROBES, ...LOCAL_SECRET_PROBES.map((p) => dir + p)]
  // Every secret probe and every secret directory above one, so `~/.s?h/x`
  // counts by the directory it reaches into even though no probe is named x.
  const targets = new Set()
  for (const p of probes) {
    for (let at = p.length; at > 0; at = p.lastIndexOf('/', at - 1)) {
      const candidate = p.slice(0, at)
      if (literalIsSecret(candidate)) targets.add(candidate)
    }
  }
  const segs = glob.split('/')
  for (let k = 2; k <= segs.length; k++) {
    const re = globToRegex(segs.slice(0, k).join('/'))
    // A word that will not translate is almost always a quoted jq or JS
    // program, not a path — and a bracket the shell cannot parse matches no
    // file either, so the word reaches the reader literally, where the literal
    // check above has already judged it.
    if (!re) return false
    for (const t of targets) if (re.test(t)) return true
  }
  return false
}

function literalIsSecret(resolved) {
  if (SECRET_BASENAMES.has(path.basename(resolved))) return true
  return SECRET_PATTERNS.some((re) => re.test(resolved))
}

// True when `target` names one of them. Resolved first, so `../../.ssh/id_rsa`
// and a bare `.env` are judged the same way as an absolute path.
export function isSecretPath(target, cwd) {
  if (!target) return false
  return expandBraces(expandHome(target)).some((one) => {
    const resolved = path.resolve(cwd ?? '.', expandHome(one))
    return literalIsSecret(resolved) || (GLOB_CHARS.test(resolved) && globMayBeSecret(resolved))
  })
}

// True for $HOME, every directory above it, and every directory that holds one
// of the fixed secrets (~/.hermes, ~/.hermes/profiles/x). Nothing there is a
// secret by itself, but a recursive search from one walks into them.
export function containsHomeSecrets(target, cwd) {
  const resolved = path.resolve(cwd ?? '.', expandHome(target))
  if (resolved === HOME || HOME.startsWith(resolved === '/' ? '/' : `${resolved}/`)) return true
  const profile = /^(.*\/\.hermes\/profiles)\/[^/]+$/.exec(resolved)
  return HOME_SECRET_PROBES.some((p) => p.startsWith(`${resolved}/`))
    || Boolean(profile && profile[1] === `${HOME}/.hermes/profiles`)
}

// Writes outside the sandbox that Sinan has approved standing: the Bender
// notes in the vault, Hermes skills, scripts and room config, and Claude's own
// memory. Each is text that agents are told to keep current, and a tap per
// edit was the most common card in the approval log.
const PREAPPROVED_WRITES = [
  `${HOME}/Documents/Obsidian/Bender/`,
  `${HOME}/.hermes/skills/`,
  `${HOME}/.hermes/scripts/`,
  // Sinan's own gateway plugins, by name: these are the ones ~/.hermes tracks in
  // git, so an edit can be undone. Installed plugins are not, and still ask, as
  // does the gateway restart that makes an edit live.
  /^\.hermes\/plugins\/(fast-commands|skill-shadow|platforms\/construct-matrix)\//,
  /^\.hermes\/profiles\/[^/]+\/skills\//,
  /^\.hermes\/(profiles\/[^/]+\/)?rooms\.yaml$/,
  /^\.claude\/projects\/[^/]+\/memory\//,
]
export function isPreapprovedWrite(target, cwd) {
  if (!target || isSecretPath(target, cwd)) return false
  const resolved = path.resolve(cwd ?? '.', expandHome(target))
  const rel = resolved.startsWith(`${HOME}/`) ? resolved.slice(HOME.length + 1) : null
  return PREAPPROVED_WRITES.some((p) => (typeof p === 'string' ? resolved.startsWith(p) : rel !== null && p.test(rel)))
}

// Symlinks need the filesystem, so the caller lends its realpath and the rules
// stay pure. Only literal paths are followed; a glob has no single target.
export function linksToSecret(targets, cwd, realpath) {
  return targets.some((t) => {
    if (!t || GLOB_CHARS.test(t)) return false
    const named = path.resolve(cwd ?? '.', expandHome(t))
    let real
    try { real = realpath(named) } catch { return false }
    // No link on the way: the path is what it says, and the rules have already
    // judged it as written — including a `cd` into a secret directory, which is
    // allowed when what runs there names only files that are not secret.
    if (real === named) return false
    // A link to a directory that holds secrets is a way for a search to walk
    // into them; reading the directory itself would be harmless, so the cost
    // of counting it is one prompt. Only for a link: naming ~ directly is
    // already judged by the recursive-search rules.
    return isSecretPath(real, '/') || (real !== named && containsHomeSecrets(real, '/'))
  })
}

// The words of a command the way the program will receive them: quotes and
// backslashes removed, not the quoted text dropped. Dropping it — what
// unquoted() does, rightly, for operators — let `cat "/home/x/.ssh/id_rsa"`
// through. The part after any `=` or `:` is a word too, for `--file=~/.netrc`,
// `KEY=~/.ssh/x` and `git show HEAD:.env`.
export function commandWords(command) {
  const s = String(command ?? '')
  const words = []
  let cur = ''
  let started = false
  let quote = null
  const push = () => { if (started) words.push(cur); cur = ''; started = false }
  for (let i = 0; i < s.length; i++) {
    const c = s[i]
    if (quote) {
      if (c === quote) quote = null
      else if (c === '\\' && quote === '"' && i + 1 < s.length) cur += s[++i]
      else cur += c
      continue
    }
    if (c === '"' || c === "'") { quote = c; started = true; continue }
    if (c === '\\' && i + 1 < s.length) { cur += s[++i]; started = true; continue }
    if (/[\s|;&<>()`]/.test(c)) { push(); continue }
    cur += c
    started = true
  }
  push()
  return words.flatMap((w) => [w, ...[...w.matchAll(/[=:]/g)].map((m) => w.slice(m.index + 1))]).filter(Boolean)
}

// Searches that read every file under the paths they are given.
const RECURSIVE_READERS = new Set(['rg', 'ag', 'ack'])
const GREP_BINS = new Set(['grep', 'egrep', 'fgrep'])
function recursesFromHome(words, effCwd) {
  const at = words.findIndex((w) => {
    const base = w.split('/').pop()
    return RECURSIVE_READERS.has(base) || (GREP_BINS.has(base)
      && words.some((f) => /^-[a-zA-Z]*[rR][a-zA-Z]*$|^--(dereference-)?recursive$|^--directories=recurse$/.test(f)))
  })
  if (at === -1) return false
  const args = words.slice(at + 1).filter((w) => !w.startsWith('-'))
  // With only a pattern, the search starts where the command runs.
  if (args.length < 2 && containsHomeSecrets('.', effCwd)) return true
  // A root held in a variable could be ~ itself.
  return args.some((a) => hasExpansion(a) || containsHomeSecrets(a, effCwd))
}

// The text the shell still expands: everything outside single quotes.
function outsideSingleQuotes(seg) {
  let out = ''
  let quote = null
  for (let i = 0; i < seg.length; i++) {
    const c = seg[i]
    if (quote === "'") { if (c === "'") quote = null; continue }
    if (c === '\\' && i + 1 < seg.length) { out += c + seg[++i]; continue }
    if (c === "'" && !quote) { quote = c; continue }
    if (c === '"') quote = quote ? null : '"'
    out += c
  }
  return out
}

// Programs that read only the files they are handed by name, or stdin.
const NAMED_READERS = new Set(['cat', 'head', 'tail', 'grep', 'egrep', 'fgrep', 'wc', 'cut', 'sort', 'uniq',
  'tr', 'jq', 'echo', 'printf', 'pwd', 'ls', 'stat', 'file', 'du', 'tree', 'date', 'sleep', 'true', 'false',
  'test', '[', '[[', 'nl', 'tac', 'comm', 'column', 'basename', 'dirname', 'awk', 'gawk', 'sed', 'diff'])
// Programs that open no file their caller names: they print system or service
// state. `cd ~ && hermes status` stands in a directory full of secrets, but
// hermes reads its own config, not `.env` because the shell is beside it. The
// cd is the one Hermes needs before `hermes chat`, and agents copied it onto
// everything after (22 cards in one week).
const OPENS_NO_NAMED_FILES = new Set(['hermes', 'systemctl', 'journalctl', 'ps', 'pgrep', 'free', 'uptime',
  'df', 'which', 'whoami', 'id', 'hostname', 'uname', 'git', 'linear', 'obsidian', 'tailscale', 'vcgencmd',
  'loginctl', 'ddcutil', 'timedatectl', 'nproc', 'crontab', 'ss', 'ip', 'lsblk', 'vercel-wait', 'wa',
  'approval-audit', 'construct-rename', 'construct-plan', 'construct-issue', 'construct-activity', 'construct-browse'])
// True when a segment, run inside a directory that holds secrets, could read a
// file it does not name. A named file is judged by the word checks; these are
// the ways round them: `ls | xargs cat`, `cat $(ls)`, `grep -r token`, an awk
// `getline` or a sed `r` reading a file named inside the program text.
function readsUnnamed(seg) {
  let words = stripKeywords(argWords(seg))
  while (words.length && ASSIGNMENT.test(words[0])) words = words.slice(1)
  // find lists names and opens nothing; GUARDED_BINS refuses the flags that run
  // or write. A `$s` is only a -name pattern or a start directory, so a loop
  // variable is fine; `$(…)` is still refused, as is -files0-from, which reads
  // a file and echoes its lines back in error messages.
  // `cd ~/.hermes; find skills -name x` used to ask.
  if (words[0] === 'find') {
    return /\$\(|`/.test(outsideSingleQuotes(seg)) || words.some((w) => w.startsWith('-files0-from'))
  }
  if (hasExpansion(outsideSingleQuotes(seg))) return true
  if (!words.length) return false
  if (words[0] === 'timeout' && /^\d+[smh]?$/.test(words[1] ?? '')) words = words.slice(2)
  const base = words[0]
  // A program without a slash, so PATH finds it rather than a script in cwd.
  if (OPENS_NO_NAMED_FILES.has(base)) return /(^|[^<])<(?![<(])/.test(unquoted(seg))
  if (!NAMED_READERS.has(base)) return true
  const args = words.slice(1)
  if ((GREP_BINS.has(base) || base === 'diff')
    && args.some((f) => /^-[a-zA-Z]*[rR][a-zA-Z]*$|^--(dereference-)?recursive$|^--directories=recurse$/.test(f))) return true
  if ((base === 'awk' || base === 'gawk') && args.some((a) => /\bgetline\b|(^|\s)-f\b/.test(a))) return true
  if (base === 'sed' && args.some((a) => /(^|[;{}\n\d$/!])\s*[rR]\s+\S/.test(a))) return true
  // Flags whose value is a file read alongside the operands.
  if (args.some((a) => /^(-f|--file|--from-file|--to-file|--rawfile|--slurpfile|--exclude-from)(=|$)/.test(a))) return true
  // `<` reads a file without naming it as an operand.
  if (/(^|[^<])<(?![<(])/.test(unquoted(seg))) return true
  return false
}

// The words of a segment that its program opens as files. Needed only inside a
// directory that holds secrets, where every relative word would otherwise be
// judged as a file in it — `grep 429 bot.log` would count `429` and `grep`.
// Errs towards counting: a flag's separate value (`head -n 5`) is dropped only
// when it is a number, so `cut -d , -f 1` counts `,` and asks.
const PROGRAM_FIRST = new Set(['grep', 'egrep', 'fgrep', 'sed', 'awk', 'gawk', 'jq'])
const NO_FILES = new Set(['echo', 'printf', 'pwd', 'date', 'sleep', 'true', 'false', 'test', '[', '[[', 'basename', 'dirname'])
function fileOperands(seg) {
  let words = stripKeywords(argWords(seg))
  while (words.length && ASSIGNMENT.test(words[0])) words = words.slice(1)
  const base = words[0]
  if (!base || NO_FILES.has(base)) return []
  // find's operands are its start directories, which end where the expression
  // begins; `-type d -name "$s"` names no file.
  if (base === 'find') {
    const end = words.slice(1).findIndex((w) => /^[-(!]/.test(w))
    return end === -1 ? words.slice(1) : words.slice(1, 1 + end)
  }
  let operands = []
  let endOfFlags = false
  const args = words.slice(1)
  for (let i = 0; i < args.length; i++) {
    const a = args[i]
    if (!endOfFlags && a === '--') { endOfFlags = true; continue }
    if (!endOfFlags && base === 'jq' && (a === '--arg' || a === '--argjson')) { i += 2; continue }
    if (!endOfFlags && a.length > 1 && a.startsWith('-')) continue
    operands.push(a)
  }
  // The pattern or program comes first, unless a flag supplied it.
  if (PROGRAM_FIRST.has(base) && !args.some((a) => /^(-e|--regexp|--expression)(=|$)/.test(a))) operands = operands.slice(1)
  return operands.filter((a) => !/^[+-]?\d+([,.:-]\d+)*$/.test(a))
}

// True when any word of a command names a secret. Deliberately blunt: it does
// not try to work out which argument is a path, because `grep -r foo ~/.ssh`
// and `cat ~/.codex/auth.json` both leak and neither is worth modelling
// precisely. A false positive costs one prompt. A `cd` moves where later
// relative words resolve, so `cd ~/.config && cat gh/hosts.yml` counts.
//
// The cd itself names no file: `cd ~/matrix-pwa/scripts/.claude-bot-store &&
// grep 429 bot.log` reads only bot.log. But once the command stands in a
// directory that holds secrets (or one it cannot name), every later segment
// must name what it reads — see readsUnnamed.
// The pattern or program text of grep/sed/awk/jq when it was quoted: never a
// file, but `grep "focus=.*"` gave the word `.*`, a glob that matches `.env`.
// Returned as commandWords would split it, so each can be taken out once.
function quotedPatternWords(seg) {
  const m = /^\s*(?:\S*\/)?(grep|egrep|fgrep|sed|awk|gawk|jq)\s+((?:-[A-Za-z]+\s+)*)(['"])/.exec(seg)
  if (!m) return []
  // A flag that takes a value (`-A 3`, `-f file`) would shift which word is the pattern.
  if (/(^|\s)-[A-Za-z]*[ABCmefd]\s/.test(m[2])) return []
  const q = m[3]
  const start = m.index + m[0].length
  const end = seg.indexOf(q, start)
  if (end === -1) return []
  return commandWords(seg.slice(start - 1, end + 1))
}
function withoutOnce(words, drop) {
  const out = [...words]
  for (const d of drop) { const i = out.indexOf(d); if (i !== -1) out.splice(i, 1) }
  return out
}

export function commandTouchesSecret(command, cwd) {
  let effCwd = cwd ?? '.'
  let prevCwd = null
  const blind = (dir) => dir === null || isSecretPath(dir, '/') || containsHomeSecrets(dir, '/')
  let inSecrets = blind(path.resolve(effCwd))
  // An unresolved `$NAME` could hold any path, so it is judged as a glob there.
  const secret = (w) => isSecretPath(w, effCwd ?? '.')
    || (hasExpansion(w) && isSecretPath(w.replace(/\$\{?[A-Za-z_][A-Za-z0-9_]*\}?/g, '*'), effCwd ?? '.'))
  return splitSegments(expandVariables(stripHeredocs(String(command ?? '')))).some((seg) => {
    const cd = cdTarget(seg, effCwd, prevCwd)
    if (cd && !cd.bad) {
      prevCwd = effCwd
      effCwd = cd.to
      inSecrets = blind(effCwd)
      return false
    }
    const all = withoutOnce(commandWords(seg), quotedPatternWords(seg))
    if (inSecrets) {
      if (readsUnnamed(seg)) return true
      // Paths spelled out in full are judged as anywhere else; relative words
      // only when the program opens them.
      if (all.filter((w) => /^[/~]/.test(w)).some(secret) || fileOperands(seg).some(secret)) return true
    } else if (all.some(secret)) {
      // Before the keywords come off: a `for f in ~/.ssh/*` header names no
      // program, but its words are what the loop body reads.
      return true
    }
    return recursesFromHome(stripKeywords(all), effCwd ?? '.')
  })
}

// Read-only tools whose target is a secret, judged on every field that names
// a path: a Glob's pattern is joined onto its directory, a Grep's file filter
// likewise, and a Grep rooted at $HOME or above walks into all of them.
export function toolReadsSecret(toolName, input, cwd) {
  const dir = cwd ?? '.'
  const i = input ?? {}
  if (toolName === 'Glob' || toolName === 'Grep') {
    const root = path.resolve(dir, expandHome(i.path ?? '.'))
    if (isSecretPath(root, dir)) return true
    const filter = toolName === 'Glob' ? i.pattern : i.glob
    if (filter && isSecretPath(path.resolve(root, expandHome(filter)), dir)) return true
    return toolName === 'Grep' && containsHomeSecrets(root, dir)
  }
  return isSecretPath(i.file_path ?? i.notebook_path ?? i.path, dir)
}

function isClaudeWorktreePath(resolved, home) {
  if (!resolved.startsWith(`${home}/`)) return false
  const m = /^(.+)\/\.claude\/worktrees\/([^/]+)\/./.exec(resolved)
  if (!m || m[1] === home || m[2] === '..' || m[2] === '.') return false
  // The checkout's own `.git` pointer stays out: rewriting it re-points the
  // worktree at another repo.
  const inside = resolved.slice(m[0].length - 1)
  return !/^\.git(\/|$)/.test(inside)
}

// True for paths the agent may write without asking: its own directory, the
// room worktrees, and scratch space.
export function isSandboxPath(target, cwd) {
  // `~/x` is not a relative path — left unexpanded it resolves to `<cwd>/~/x`
  // and every home-directory write would look like a write inside the worktree.
  const home = process.env.HOME ?? '/home/wunnle'
  const resolved = path.resolve(cwd, target.replace(/^~(?=\/|$)/, home))
  // Claude Code's own worktrees (EnterWorktree) live in the repo they branch
  // from, at `<repo>/.claude/worktrees/<name>/`. They are the same throwaway
  // branch checkouts as the room worktrees, just placed elsewhere. Not one at
  // $HOME/.claude, which is Claude's settings rather than a repo.
  if (isClaudeWorktreePath(resolved, home)) return true
  return [cwd, ...SCRATCH_ROOTS].some((rootIsh) => {
    const root = path.resolve(rootIsh)
    return resolved === root || resolved.startsWith(root + path.sep)
  })
}

// isSandboxPath treats the cwd it is given as a root of its own, so handing it
// `effCwd` after a `cd` answers "is this inside the directory we just cd'd
// into" — always yes, which quietly allowed `cd ~/.hermes && mkdir x`. Relative
// paths must resolve against where the command actually runs while still being
// judged against the roots of the directory the *turn* started in.
//
// Bash words arrive with their quotes, and `"/etc/x"` is not a relative path:
// left quoted it resolved inside the worktree and `mkdir "/etc/x"` passed. A word
// that still expands (`$D/x`, `$(…)/x`) could be anywhere, so it never counts.
export function isSandboxPathFrom(target, effCwd, cwd) {
  const word = String(target).replace(/['"]/g, '')
  if (effCwd === null || hasExpansion(word)) return false
  const resolved = path.resolve(effCwd, word.replace(/^~(?=\/|$)/, HOME))
  return isSandboxPath(resolved, cwd)
}

// Splits a command line on unquoted `|`, `||`, `&&`, `;` and newline. A naive
// regex split treats a `|` inside quotes as a pipeline, so `grep "a\|b" f` was
// judged as a call to `grep "a\` and denied — the operator is data there, not
// syntax. A single `&` separates too — `sleep 1 & rm -rf x` runs both, and
// treating it as part of the first segment let the second through as `sleep`'s
// arguments — except where it belongs to a redirect: `2>&1`, `&>`, `>&`.
export function splitSegments(cmd) {
  return splitWithSeparators(cmd).map((s) => s.text.trim()).filter(Boolean)
}

// splitSegments, keeping each segment's text untouched and the operator that
// ends it, so the command can be put back together after rewriting a segment.
// `nested` also keeps `$(…)` and backticks whole, for callers that run before
// the substitutions are resolved.
function splitWithSeparators(cmd, { nested = false } = {}) {
  const segs = []
  let cur = ''
  let quote = null
  let depth = 0
  for (let i = 0; i < cmd.length; i++) {
    const c = cmd[i]
    if (quote === "'") {
      cur += c
      if (c === "'") quote = null
      continue
    }
    if (c === '\\' && i + 1 < cmd.length) { cur += c + cmd[++i]; continue }
    if (nested && c === '$' && cmd[i + 1] === '(') { depth++; cur += '$('; i++; continue }
    if (nested && depth && c === ')') { depth--; cur += c; continue }
    if (nested && c === '`') { quote = quote === '`' ? null : (quote ?? '`'); cur += c; continue }
    if (quote) {
      cur += c
      if (c === quote) quote = null
      continue
    }
    if (c === '"' || c === "'") { quote = c; cur += c; continue }
    if (depth) { cur += c; continue }
    const background = c === '&' && cmd[i + 1] !== '&' && cmd[i + 1] !== '>' && !/[<>]$/.test(cur)
    if (c === ';' || c === '\n' || c === '|' || (c === '&' && cmd[i + 1] === '&') || background) {
      const sep = (c === '|' && cmd[i + 1] === '|') || (c === '&' && cmd[i + 1] === '&') ? c + cmd[++i] : c
      segs.push({ text: cur, sep })
      cur = ''
      continue
    }
    cur += c
  }
  segs.push({ text: cur, sep: '' })
  return segs
}

// ---------------------------------------------------------------------------
// Shell variables an agent sets for itself.
//
// `D=/tmp/…/scratchpad; ls $D` and `L=…/bot.log; grep 429 $L` were among the
// commonest prompts: the rules saw `$D` as a word, not as the path it is. So a
// variable assigned a plain value earlier in the same command is put back where
// it is used, and the command is judged as if it had been typed out in full.
// That cuts both ways — `D=/etc; echo x > $D/motd` used to pass, because `$D/motd`
// looked like a relative path inside the worktree.
//
// Only plain values are known: no quotes inside, no `$(…)`, no backslashes. A
// variable set any other way — from a substitution, by `read` or a `for` loop,
// inside an if/loop body, in a pipeline — is left as `$NAME`, and a path that
// still holds a `$` is never treated as inside the sandbox.
const PLAIN_VALUE = /^[\w@%+=:,./~^!*?[\] -]*$/
// Names whose value changes what a later program does rather than what it is
// handed: the loader, the search paths, git's and node's hooks, pagers, and the
// variables this file itself relies on to resolve paths.
const UNSAFE_ASSIGN = /^(LD_\w*|DYLD_\w*|PATH|IFS|CDPATH|HOME|PWD|OLDPWD|BASH_ENV|ENV|PS4|PROMPT_COMMAND|SHELLOPTS|BASHOPTS|GLOBIGNORE|SHELL|GIT_\w*|NODE_OPTIONS|NODE_PATH|PYTHON\w*|PERL5\w*|RUBY\w*|PAGER|MANPAGER|SYSTEMD_PAGER|LESS\w*|EDITOR|VISUAL|BROWSER|[nN][pP][mM]_[cC][oO][nN][fF][iI][gG]_\w*|XDG_\w*|TMPDIR)$/
const ASSIGNMENT = /^([A-Za-z_][A-Za-z0-9_]*)\+?=/
export function isUnsafeAssignment(word) {
  const m = ASSIGNMENT.exec(word)
  return Boolean(m && UNSAFE_ASSIGN.test(m[1]))
}
// Expansions whose value is only ever a number: the shell's pid, the last
// status, a random number. Harmless in a path (`/tmp/out-$$.txt`).
const NUMERIC_PARAMS = /\$(\$|\?|!|#|\{?RANDOM\}?(?!\w))/g
// True when a word still expands to something these rules could not see.
export function hasExpansion(word) {
  return /[$`]/.test(String(word).replace(/\\[\\$`]/g, '').replace(NUMERIC_PARAMS, ''))
}

// Replaces `$NAME` and `${NAME}` with known values, outside single quotes.
function substituteRefs(text, vars) {
  let out = ''
  let quote = null
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (quote === "'") { out += c; if (c === "'") quote = null; continue }
    if (c === '\\' && i + 1 < text.length) { out += c + text[++i]; continue }
    if (c === "'" && !quote) { quote = c; out += c; continue }
    if (c === '"') { quote = quote ? null : '"'; out += c; continue }
    if (c === '$') {
      const m = /^\$(?:([A-Za-z_][A-Za-z0-9_]*)|\{([A-Za-z_][A-Za-z0-9_]*)\})/.exec(text.slice(i))
      const name = m && (m[1] ?? m[2])
      if (name && typeof vars.get(name) === 'string') {
        out += vars.get(name)
        i += m[0].length - 1
        continue
      }
    }
    out += c
  }
  return out
}

// The value an assignment word gives its variable, or null when it is not plain.
function plainValue(word) {
  let v = word.replace(ASSIGNMENT, '')
  if (/^'[^']*'$/.test(v) || /^"[^"]*"$/.test(v)) v = v.slice(1, -1)
  else if (/^~(\/|$)/.test(v)) v = expandHome(v)
  return PLAIN_VALUE.test(v) ? v : null
}

// The command with every reference to a plainly-assigned variable replaced by
// its value. Runs before anything else looks at the command.
export function expandVariables(command) {
  const vars = new Map([['HOME', HOME]])
  let out = ''
  let prev = ''
  let depth = 0
  // `cd x && D=…` still assigns D when the cd succeeds, which is the same
  // assumption the cd tracking makes. After any other command, an `&&` makes the
  // assignment conditional, and an unset variable is not the value we saw.
  let chainPlain = true
  for (const { text, sep } of splitWithSeparators(command, { nested: true })) {
    const seg = substituteRefs(text, vars)
    out += seg + sep
    let words = argWords(seg)
    while (words.length && KEYWORD_NOOPS.has(words[0])) words = words.slice(1)
    if (KEYWORD_HEADS.has(words[0]) || words[0] === 'select') depth++
    const pure = words.length > 0 && words.every((w) => ASSIGNMENT.test(w))
    const conditional = depth > 0 || prev === '|' || prev === '||' || sep === '|' || sep === '&'
      || (prev === '&&' && !chainPlain)
    if (pure) {
      for (const w of words) {
        const name = ASSIGNMENT.exec(w)[1]
        vars.set(name, !conditional && !w.includes('+=') ? plainValue(w) : null)
      }
    } else {
      // Anything else that names a known variable may be setting it — `for D in`,
      // `read D`, `unset D`, `export D=…` — so its value is no longer known.
      for (const name of vars.keys()) {
        if (new RegExp(`(^|[^\\w$])${name}(?!\\w)`).test(seg)) vars.set(name, null)
      }
    }
    if (words.some((w) => w === 'done' || w === 'fi' || w === 'esac')) depth = Math.max(0, depth - 1)
    chainPlain = sep === '&&' ? chainPlain && (pure || words[0] === 'cd') : true
    prev = sep
  }
  return out
}

// Where a plain `cd` segment goes, or null when the segment is not one. `to` is
// null when the target is a variable that could not be resolved; `bad` marks a
// cd with more words than a directory. Redirects are dropped, so
// `cd ~/x 2>/dev/null` is a cd, and `cd -` returns to `prev`.
function cdTarget(seg, effCwd, prev) {
  const words = stripKeywords(argWords(seg))
  if (words[0] !== 'cd') return null
  const args = words.slice(1).filter((w) => w !== '--' && w !== '-P' && w !== '-L')
  if (args.length > 1) return { bad: true }
  const target = args[0] ?? '~'
  if (target === '-') return { to: prev }
  if (hasExpansion(target) || GLOB_CHARS.test(target) || effCwd === null) return { to: null }
  return { to: path.resolve(effCwd, expandHome(target)) }
}

// The parts of a segment that are outside quotes — where an operator is syntax
// rather than text. Used so a `>` inside a search pattern is not read as a
// redirect.
export function unquoted(seg) {
  let out = ''
  let quote = null
  for (let i = 0; i < seg.length; i++) {
    const c = seg[i]
    if (quote) {
      if (c === '\\' && quote === '"' && i + 1 < seg.length) i++
      else if (c === quote) quote = null
      continue
    }
    if (c === '"' || c === "'") { quote = c; continue }
    if (c === '\\' && i + 1 < seg.length) { i++; continue }
    out += c
  }
  return out
}

// Removes heredoc bodies, so the prose inside `git commit -F - <<'MSG' … MSG`
// is not split on newlines and judged as a run of unknown commands. The body is
// data for the program in the segment that opened it; that program is still
// checked normally.
export function stripHeredocs(cmd) {
  const lines = cmd.split('\n')
  const out = []
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    // Matched against the raw line: the delimiter is usually quoted (<<'EOF'),
    // and unquoted() would drop exactly the part that names it.
    const open = /<<-?\s*(['"]?)([A-Za-z_][A-Za-z0-9_]*)\1/.exec(line)
    out.push(line.replace(/<<-?\s*(['"]?)([A-Za-z_][A-Za-z0-9_]*)\1/g, ''))
    if (!open) continue
    const delim = open[2]
    while (++i < lines.length && lines[i].trim() !== delim) { /* body is data */ }
  }
  return out.join('\n')
}

// Replaces every `$(…)` and backtick substitution with an inert placeholder,
// after checking that the command inside it is itself safe. A blanket reject
// meant `P=$(readlink -f $(which linear))` — pure inspection — needed a human.
// Returns null when any inner command fails, so the caller can deny.
export function resolveSubstitutions(cmd, cwd) {
  if (/<\(|>\(/.test(cmd)) return null   // process substitution: not worth modelling
  let out = ''
  // Only a backtick the shell would run is a substitution. Markdown in a
  // `linear comment --body "… \`file.py\` …"` escapes them, and inside single
  // quotes they are plain text; both used to ask on every Linear comment.
  // Double quotes are tracked so a `'` inside them is not taken for a quote.
  let quote = null
  for (let i = 0; i < cmd.length; i++) {
    const c = cmd[i]
    if (quote === "'") {
      out += c
      if (c === "'") quote = null
      continue
    }
    if (quote === "$'") {
      // ANSI-C quoting: a backslash escapes, including the closing quote.
      if (c === '\\' && i + 1 < cmd.length) { out += c + cmd[++i]; continue }
      out += c
      if (c === "'") quote = null
      continue
    }
    if (c === '\\' && i + 1 < cmd.length) {
      // `\`` and `\$` are literal. The escaped character is dropped from the
      // rewritten command so nothing downstream mistakes it for syntax.
      const next = cmd[++i]
      out += next === '`' || next === '$' ? '_' : c + next
      continue
    }
    if (quote === '"' && c === '"') { quote = null; out += c; continue }
    if (!quote && c === '"') { quote = '"'; out += c; continue }
    if (!quote && c === '$' && cmd[i + 1] === "'") { quote = "$'"; out += "$'"; i++; continue }
    if (!quote && c === "'") { quote = "'"; out += c; continue }
    // `$((n+60))` is arithmetic, not a command. Inert unless it nests a real
    // substitution, which is then not worth picking apart.
    if (cmd.startsWith('$((', i)) {
      const end = cmd.indexOf('))', i + 3)
      if (end === -1 || /\$\(|`/.test(cmd.slice(i + 3, end))) return null
      out += '0'
      i = end + 1
      continue
    }
    const isDollar = cmd[i] === '$' && cmd[i + 1] === '('
    if (!isDollar && cmd[i] !== '`') { out += cmd[i]; continue }
    const open = isDollar ? i + 2 : i + 1
    let end = open
    let depth = 1
    while (end < cmd.length && depth > 0) {
      if (isDollar && cmd[end] === '(') depth++
      else if (isDollar && cmd[end] === ')') depth--
      else if (!isDollar && cmd[end] === '`') depth--
      if (depth > 0) end++
    }
    if (depth > 0) return null           // unterminated — cannot reason about it
    if (!bashIsSafe(cmd.slice(open, end), cwd)) return null
    // Stands in for the captured output, and still reads as an expansion: what
    // the command prints could be `../../.bashrc`, so a write into
    // `$(…)/x` must not look like a relative path inside the worktree.
    out += '$SUBST'
    i = end
  }
  return out
}

// Every write target named by a redirect in the segment. `>/dev/null` and fd
// merges (2>&1) are dropped first; what is left has to land in a sandbox root,
// resolved from where the segment runs: `cd ~ && echo x >> .bashrc` used to be
// judged as a write to the worktree's own .bashrc.
//
// Only a `>` outside quotes is a redirect, but its target is read as the shell
// reads it, quotes and all: `> "$D"/out.txt` names one path, which used to be
// dropped with the quotes and so always asked.
export function redirectTargetsAllowed(seg, cwd, effCwd = cwd) {
  const targets = []
  let quote = null
  for (let i = 0; i < seg.length; i++) {
    const c = seg[i]
    if (quote) {
      if (c === '\\' && quote === '"') i++
      else if (c === quote) quote = null
      continue
    }
    if (c === '"' || c === "'") { quote = c; continue }
    if (c === '\\') { i++; continue }
    if (c !== '>') continue
    if (seg[i + 1] === '>' || seg[i + 1] === '|') i++
    if (seg[i + 1] === '&') {
      // `>&2`, `2>&1`, `>&-`: a descriptor, not a file.
      const fd = /^&(\d+|-)/.exec(seg.slice(i + 1))
      if (fd) { i += fd[0].length; continue }
      i++
    }
    let j = i + 1
    while (seg[j] === ' ' || seg[j] === '\t') j++
    let word = ''
    let q = null
    for (; j < seg.length; j++) {
      const d = seg[j]
      if (q) {
        if (d === q) q = null
        else if (d === '\\' && q === '"' && j + 1 < seg.length) word += seg[++j]
        else word += d
        continue
      }
      if (d === '"' || d === "'") { q = d; continue }
      if (d === '\\' && j + 1 < seg.length) { word += seg[++j]; continue }
      if (/[\s<>|;&()]/.test(d)) break
      word += d
    }
    // Any `>` that could not be paired with a target is unexplained — deny.
    if (!word) return false
    targets.push(word)
    i = j - 1
  }
  return targets.every((t) => t === '/dev/null' || isSandboxPathFrom(t, effCwd, cwd))
}

// The text of a Linear comment or issue is prose, and prose names paths: a
// comment saying "backup in `~/.hermes/backups/x`" read as a read of a secret
// and asked. A quoted --body/--description/--title given to `linear` is blanked
// before the checks, unless it holds something the shell would run: `$(…)` or
// a live backtick in double quotes is how a secret would reach the comment.
const LINEAR_TEXT = /--(body|description|title)(=|\s+)("(?:[^"\\]|\\[\s\S])*"|'[^']*')/g
export function blankLinearText(cmd) {
  return cmd.replace(LINEAR_TEXT, (m, flag, sep, value, at) => {
    const before = cmd.slice(Math.max(0, cmd.lastIndexOf('\n', at)), at)
    const lead = before.split(/[;&|]/).pop()
    if (!/(^|[\s(])linear\s/.test(lead)) return m
    if (value[0] === '"' && /(^|[^\\])(\\\\)*(\$\(|`)/.test(value)) return m
    return `--${flag}${sep}"TEXT"`
  })
}

// `git branch`/`tag`/`remote` list, or create, delete and rename. Read only
// with listing flags; a bare word is a name to create unless a listing flag
// (`--list`, `--contains`) makes it a pattern or a commit.
const GIT_LIST_FLAGS = /^(-a|--all|-r|--remotes|-v|-vv|--verbose|--show-current|-l|--list|-n\d*|--no-color|--color(=\S+)?|--sort=\S+|--format=\S+|--column(=\S+)?|--no-column|--abbrev=\d+|--no-abbrev|-i|--ignore-case)$/
const GIT_LIST_VALUED = /^(--contains|--no-contains|--merged|--no-merged|--points-at|--sort|--format)$/
function gitListIsRead(sub, args) {
  if (sub === 'remote') {
    if (!args.length || args.every((a) => a === '-v' || a === '--verbose')) return true
    return (args[0] === 'get-url' || args[0] === 'show') && args.slice(1).every((a) => !a.startsWith('-') || a === '--all' || a === '-n')
  }
  let listing = false
  let names = 0
  for (let i = 0; i < args.length; i++) {
    const a = args[i]
    if (a === '--show-current') listing = true
    if (a === '-l' || a === '--list') { listing = true; continue }
    if (GIT_LIST_VALUED.test(a)) { listing = true; i++; continue }
    if (/^--(contains|no-contains|merged|no-merged|points-at)=/.test(a)) { listing = true; continue }
    if (GIT_LIST_FLAGS.test(a)) continue
    if (a.startsWith('-')) return false
    names++
  }
  return names === 0 || listing
}

export function bashIsSafe(command, cwd) {
  let cmd = (command ?? '').trim()
  if (!cmd) return false
  // Variables first, so every check below sees the paths and programs the shell
  // will actually use.
  cmd = blankLinearText(expandVariables(stripHeredocs(cmd)))
  // Reading is otherwise free, and `cat` is on the allowlist — so without this
  // every credential on the machine could be read with no prompt.
  if (commandTouchesSecret(cmd, cwd)) return false
  if (/(^|\s)sudo(\s|$)/.test(cmd)) return false               // privilege escalation
  // Substitution is checked against the raw string: `$(…)` and backticks still
  // expand inside double quotes, so quoting is no reason to trust them.
  const resolved = resolveSubstitutions(cmd, cwd)
  if (resolved === null) return false
  cmd = resolved
  // A turn runs from its worktree and reaches the projects tree by `cd`ing into
  // it, so the latitude granted there has to follow the `cd` rather than judging
  // every segment against the directory the turn started in.
  let effCwd = cwd
  let prevCwd = null
  // Every pipeline/sequence segment must be a recognised read-only program.
  return splitSegments(cmd).every((seg) => {
    if (!redirectTargetsAllowed(seg, cwd, effCwd)) return false
    // `cd somewhere && <command>` is judged on the command. The directory itself
    // is not a decision: reads are judged by commandTouchesSecret from wherever
    // the cd lands, and writes against the sandbox roots after resolving.
    const cd = cdTarget(seg, effCwd, prevCwd)
    if (cd) {
      // A cd into a directory we cannot name leaves every relative path below it
      // unresolvable, so it asks rather than guessing.
      if (cd.bad || !cd.to) return false
      prevCwd = effCwd
      effCwd = cd.to
      return true
    }
    // `A="adb -s host:5555"` on its own runs nothing, and expandVariables has
    // already put its value wherever `$A` is used. Split on spaces it looked
    // like a call to `-s`. Only a plain quoted value, nothing that expands.
    const lone = /^\s*([A-Za-z_][A-Za-z0-9_]*)=("[^"$`\\]*"|'[^']*')\s*$/.exec(seg)
    if (lone) return !UNSAFE_ASSIGN.test(lone[1])
    // Shell keywords: `done`/`fi` name no program, a `for` header names none
    // either, and a `while`/`until`/`if` header is judged as the command it runs.
    let tokens = stripKeywords(seg.split(/\s+/))
    if (!tokens.length) return true
    // `LD_PRELOAD=/tmp/x.so ls` runs whatever is in /tmp; `GIT_EXTERNAL_DIFF=…
    // git diff` likewise. Such a name asks whether it prefixes a command or sets
    // the variable for the commands after it.
    while (tokens.length && ASSIGNMENT.test(tokens[0])) {
      if (isUnsafeAssignment(tokens[0])) return false
      tokens = tokens.slice(1)
    }
    if (!tokens.length) return true      // assignment from an already-checked substitution
    let base = (tokens[0] ?? '').split('/').pop()
    // Unwrap to the program that really runs. Bail on flags (env -i, -S …)
    // rather than trying to model each wrapper's option grammar.
    if (previewCommand(tokens) !== tokens) {
      tokens = previewCommand(tokens)
      if (!tokens.length) return false
      base = tokens[0].split('/').pop()
    }
    while (WRAPPERS.has(base) || DURATION_WRAPPERS.has(base)) {
      const skip = DURATION_WRAPPERS.has(base) ? 2 : 1
      tokens = tokens.slice(skip)
      while (tokens.length && ASSIGNMENT.test(tokens[0])) {
        if (isUnsafeAssignment(tokens[0])) return false
        tokens = tokens.slice(1)
      }
      if (!tokens.length || tokens[0].startsWith('-')) return false
      base = tokens[0].split('/').pop()
    }
    if (base === 'curl' || base === 'wget') return httpIsRead(tokens, effCwd, cwd)
    if (base === 'adb') return adbIsRead(tokens)
    if (base === 'ffmpeg') return ffmpegIsSafe(tokens, effCwd, cwd)
    if (base === 'systemctl' && systemctlRestartIsSafe(tokens)) return true
    if (base === 'tailscale') return tailscaleIsRead(tokens)
    if (CHROMIUM_BINS.has(base)) return chromiumIsRender(tokens, effCwd, cwd)
    // construct-browse --account sends as whoever's token that file holds,
    // into any room they're in: Sinan's call, not the agent's.
    if (base === 'construct-browse' && tokens.some((t) => t === '--account' || t === '--as')) return false
    if (isHelperBin(tokens[0])) return true
    if (SAFE_BASH_BINS.has(base) || PREAPPROVED_BINS.has(base)) {
      const binGuard = GUARDED_BINS[base]
      return binGuard ? !binGuard.test(tokens.slice(1).join(' ')) : true
    }
    // Standing up a Python environment inside the sandbox, the counterpart of
    // the `npm install` latitude below. Both run third-party setup code, so both
    // are scoped to a directory whose contents are disposable — a venv is a
    // directory you throw away, and asking about every `pip install -r` made
    // Python work in a room cost a tap per dependency.
    if ((base === 'python3' || base === 'python') && tokens[1] === '-m' && tokens[2] === 'venv') {
      const target = tokens.slice(3).find((t) => !t.startsWith('-'))
      return Boolean(target) && isSandboxPathFrom(target, effCwd, cwd)
    }
    if (base === 'pip' || base === 'pip3') {
      const sub = tokens.slice(1).find((t) => !t.startsWith('-'))
      if (['list', 'show', 'freeze', 'check'].includes(sub)) return true
      if (sub === 'install' || sub === 'download') return isSandboxPathFrom('.', effCwd, cwd)
      return false
    }
    if (SCRIPT_INTERPRETERS.has(base)) {
      const arg = tokens[1]
      if (arg && !arg.startsWith('-')) {
        const script = path.resolve(effCwd, arg.replace(/^~(?=\/|$)/, HOME))
        // Belt and braces: a pre-approved path must not sit anywhere the agent
        // can write unprompted, or the entry becomes a bypass of itself.
        if (PREAPPROVED_SCRIPT_PATHS.has(script) && !isSandboxPath(script, cwd)) return true
      }
      if (localScriptIsSafe(tokens, effCwd)) return true
    }
    if (PATH_ARG_BINS.has(base)) {
      const guard = GUARDED_BINS[base]
      if (guard && guard.test(tokens.slice(1).join(' '))) return false
      const args = tokens.slice(1).filter((t) => !t.startsWith('-'))
      // chmod's first argument is a mode, not a path.
      const paths = base === 'chmod' ? args.slice(1)
        : DEST_ONLY_BINS.has(base) ? args.slice(-1)
        : args
      // A copy with only one argument names no destination; judge it as unknown
      // rather than treating the source as the thing being written.
      if (DEST_ONLY_BINS.has(base) && args.length < 2) return false
      return paths.length > 0 && paths.every((p) => isSandboxPathFrom(p, effCwd, cwd))
    }
    if (base === 'hermes') return hermesIsReadOnly(tokens.slice(1))
    const guard = GUARDED_BINS[base]
    if (guard) return !guard.test(tokens.slice(1).join(' '))
    const subs = SAFE_SUBCOMMANDS[base]
    if (!subs) return false
    // The subcommand is the first non-flag word — `systemctl --user status` used
    // to be judged on `--user` and so always asked. Flags that are themselves
    // the subcommand (`node --check`) still match.
    // `git -C <dir>` is `cd <dir> && git`, so the directory is skipped as a word
    // and stands in for where git runs.
    let at = 1
    let gitCwd = effCwd
    while (at < tokens.length && tokens[at].startsWith('-') && !subs.has(tokens[at])) {
      // ddcutil's display selectors take a value: `ddcutil --bus 3 getvcp 10`.
      if (base === 'ddcutil' && /^(-b|--bus|-d|--display|-n|--sn)$/.test(tokens[at])) at++
      if (base === 'git' && tokens[at] === '-C') {
        const dir = (tokens[at + 1] ?? '').replace(/['"]/g, '')
        gitCwd = dir && !hasExpansion(dir) ? path.resolve(gitCwd, expandHome(dir)) : null
        at++
      }
      at++
    }
    const sub = tokens[at]
    // A bare `systemctl [--user] [--failed] …` is list-units.
    if (base === 'systemctl' && sub === undefined) return true
    // A tag listing is read anywhere; creating one is judged with the worktree verbs.
    if (base === 'git' && sub === 'tag' && gitListIsRead(sub, tokens.slice(at + 1))) return true
    if (base === 'git' && GIT_WORKTREE_SUBCOMMANDS.has(sub)) {
      // Every -C is already folded into gitCwd, so it is judged with none left.
      return gitCwd !== null && (gitStaysInWorktree([base, sub], gitCwd) || inProjects(gitCwd))
    }
    // `push` still leaves the Pi, so it stays out of the worktree set above. In
    // the projects tree it is the whole point — the push *is* the deploy — and
    // the only thing reachable is a repo Sinan treats as disposable.
    if (base === 'git' && sub === 'push') return gitCwd !== null && inProjects(gitCwd)
    if (!subs.has(sub)) return false
    if (base === 'npm' && sub === 'run') return SAFE_NPM_SCRIPTS.has(tokens[at + 1])
    if (base === 'npm' && (sub === 'install' || sub === 'i' || sub === 'ci')) return inProjects(effCwd)
    if (base === 'git' && (sub === 'branch' || sub === 'remote' || sub === 'tag')) return gitListIsRead(sub, tokens.slice(at + 1))
    if (base === 'git' && sub === 'worktree') return gitWorktreeIsSafe(tokens.slice(at + 1), gitCwd)
    return true
  })
}

// ---------------------------------------------------------------------------
// Auto mode: the few things that still ask even when the human has stood down.
//
// `!auto on` makes a room approve its own tool calls. That is a deliberate
// loosening, not a blank cheque: the calls below are the ones whose damage is
// not contained by the room's worktree — they escalate privilege, leave the
// machine, publish, or touch something outside the sandbox roots. Those keep
// their card. Everything else the hook would have asked about is allowed and
// merely reported.
//
// Note the asymmetry with bashIsSafe: that function decides whether to ask at
// all and errs towards asking, so anything reaching here is already unsafe by
// its lights. This one only decides whether auto mode may answer for Sinan, so
// it errs towards keeping the human — an unrecognised command is auto-approved
// (it was judged worth a prompt, not worth a veto), but an unrecognised *shape*
// of danger is exactly what the explicit lists below are for.
const NEVER_AUTO_BINS = new Set([
  // Privilege escalation — the worktree stops mattering the moment these run.
  'sudo', 'doas', 'su', 'pkexec',
  // The machine itself. A Pi that reboots mid-turn cannot be asked about it.
  // (`systemctl --user` is judged separately below.)
  'shutdown', 'reboot', 'poweroff', 'halt', 'mkfs', 'fdisk', 'dd',
  // Leaving this machine: publishing, deploying, or reaching another host.
  // (`gh`'s read-only verbs are judged separately below.)
  'ssh', 'scp', 'rsync', 'vercel',
])
// Bins that destroy or relocate whatever they are pointed at. Allowed under auto
// mode only while every path argument stays in a sandbox root.
const PATH_DESTRUCTIVE_BINS = new Set(['rm', 'rmdir', 'mv', 'truncate'])
// Bins that create or change files without destroying a source. Under auto mode
// they may write wherever an Edit may (see autoMayWrite).
const PATH_WRITE_BINS = new Set(['cp', 'chmod', 'chown', 'ln', 'install'])

// The user's own services are this Pi's apps — dev previews, Hermes gateways,
// timers — and restarting one is the routine last step of changing it. Only the
// user manager is reachable without sudo, which auto mode never answers. The bot
// itself is the exception: restarting it cuts off every room's turn at once.
const SYSTEMCTL_POWER_VERBS = new Set(['poweroff', 'reboot', 'halt', 'kexec', 'suspend', 'hibernate', 'exit', 'soft-reboot'])
function systemctlVeto(tokens) {
  if (!tokens.includes('--user')) return '`systemctl` without --user reaches the whole machine'
  if (tokens.some((t) => SYSTEMCTL_POWER_VERBS.has(t))) return '`systemctl` would power off or exit the session'
  if (tokens.some((t) => /^claude-code-bot(\.service)?$/.test(t))
    && !tokens.some((t) => SAFE_SUBCOMMANDS.systemctl.has(t))) return 'restarting the bot cuts off every room'
  return null
}

// Reading GitHub is the same class of act as a curl GET, which auto mode
// already answers. Creating, editing, merging or downloading still asks.
const GH_READS = {
  repo: ['view', 'list'], release: ['view', 'list'], pr: ['view', 'list', 'diff', 'checks', 'status'],
  issue: ['view', 'list', 'status'], run: ['view', 'list'], workflow: ['view', 'list'], gist: ['view', 'list'],
  search: null, browse: null, status: null,
}
function ghIsRead(tokens) {
  const words = tokens.slice(1).filter((t) => !t.startsWith('-'))
  if (words[0] === 'api') {
    return !/(^|\s)(-X\s*(?!GET\b)|--method\s+(?!GET\b)|-f\b|-F\b|--field\b|--raw-field\b|--input\b)/.test(tokens.slice(1).join(' '))
  }
  if (!(words[0] in GH_READS)) return false
  const verbs = GH_READS[words[0]]
  return verbs === null || verbs.includes(words[1])
}

// Under auto mode a write may leave the sandbox for anywhere in $HOME, except
// the few files whose change outlives the room in a way nobody would review:
// Claude's own settings, shell startup files, Hermes' model config, the
// approval gate itself, and the helpers it lets run unprompted.
const AUTO_PROTECTED_WRITES = [
  /^\.claude\/(?!projects\/[^/]+\/memory\/)/,
  /^\.[^/]+$/,                                   // ~/.bashrc, ~/.profile, ~/.gitconfig
  /^\.hermes\/(profiles\/[^/]+\/)?config\.yaml$/,
  /^matrix-pwa\/scripts\/(approval-rules|claude-approval-hook|approval-queue|deploy-grant)\.mjs$/,
  /^\.config\/systemd\/user\/claude-code-bot\.service$/,
]
function autoMayWrite(target, cwd) {
  if (!target) return false
  if (isSandboxPath(target, cwd)) return true
  if (isSecretPath(target, cwd)) return false
  const resolved = path.resolve(cwd ?? '.', expandHome(target))
  if (!resolved.startsWith(`${HOME}/`)) return false
  const rel = resolved.slice(HOME.length + 1)
  if (rel.startsWith('.local/bin/') && HELPER_BINS.has(rel.slice('.local/bin/'.length))) return false
  if (PREAPPROVED_SCRIPT_PATHS.has(resolved)) return false
  return !AUTO_PROTECTED_WRITES.some((re) => re.test(rel))
}

// The file a write tool's summary names on its first line (`# edit <path>`),
// for callers that did not send the target on its own.
function summaryTarget(summary) {
  const first = String(summary ?? '').split('\n')[0]
  return /^# (?:edit|write|notebook \S+) (.+?)(?: \(all occurrences\)| \(cell .*\))?$/.exec(first)?.[1]
}

// The program a segment really runs, or null when it names none. Same unwrapping
// bashIsSafe does — keywords, VAR=val assignments, wrappers — kept separate
// because that function answers a different question and returns a boolean.
function segmentHead(seg) {
  let tokens = stripKeywords(unquoted(seg).trim().split(/\s+/).filter(Boolean))
  while (tokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[0])) tokens = tokens.slice(1)
  if (!tokens.length) return null
  tokens = previewCommand(tokens)
  if (!tokens.length) return { base: null, tokens }
  let base = tokens[0].split('/').pop()
  while (WRAPPERS.has(base) || DURATION_WRAPPERS.has(base)) {
    tokens = tokens.slice(DURATION_WRAPPERS.has(base) ? 2 : 1)
    while (tokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[0])) tokens = tokens.slice(1)
    // A flagged wrapper (`env -i …`) hides what runs; say so rather than guess.
    if (!tokens.length || tokens[0].startsWith('-')) return { base: null, tokens }
    base = tokens[0].split('/').pop()
  }
  return { base, tokens }
}

// Why this call still needs a human despite auto mode, or null if it does not.
// The string is shown in the room, so it reads as a reason and not a code.
export function requiresHuman({ toolName, summary, cwd, input, target } = {}) {
  const dir = cwd ?? '.'
  // A write is judged on the file it names, never on the text it writes: a
  // note that merely *mentions* ~/.hermes/.env is not a write to it.
  if (PATH_SCOPED.has(toolName)) {
    const file = target ?? summaryTarget(summary)
    if (file && isSecretPath(file, dir)) return 'it writes to a secret file'
    return autoMayWrite(file, dir) ? null : 'it writes to a protected file or outside your home directory'
  }

  // Credentials first, and for every tool: a secret leaving is the one mistake
  // that cannot be undone by throwing the worktree away. The read tools are
  // judged on their input where the caller sends it, since a Glob's summary
  // does not carry its pattern.
  if (AUTO_ALLOW.has(toolName) && input && toolReadsSecret(toolName, input, dir)) return 'it reads a secret file'
  if (commandTouchesSecret(summary ?? '', dir)) return 'it reads a secret file'

  if (toolName !== 'Bash') return null

  const cmd = stripHeredocs(String(summary ?? ''))
  for (const seg of splitSegments(cmd)) {
    const text = unquoted(seg).replace(/\d*>&\d+/g, '').replace(/[&\d]*>\s*\/dev\/null/g, '')
    const redirects = [...text.matchAll(/>>?\s*([^\s>|;&]+)/g)].map((m) => m[1])
    if (text.replace(/>>?\s*[^\s>|;&]+/g, '').includes('>') || !redirects.every((t) => autoMayWrite(t, dir))) {
      return 'it redirects output to a protected file or outside your home directory'
    }
    const head = segmentHead(seg)
    if (!head) continue
    const { base, tokens } = head
    if (!base) return 'the wrapper hides which program runs'
    if (NEVER_AUTO_BINS.has(base)) return `\`${base}\` reaches outside this room`
    if (base === 'systemctl') {
      const veto = systemctlVeto(tokens)
      if (veto) return veto
    }
    if (base === 'gh' && !ghIsRead(tokens)) return '`gh` would change something on GitHub'
    // `git push` is the step that leaves the Pi. Everything else git does is
    // either already allowed without asking or confined to the branch.
    if (base === 'git' && tokens.slice(1).some((t) => t === 'push')) return 'it pushes to a remote'
    if (base === 'npm' && tokens[1] === 'publish') return 'it publishes a package'
    // A plain GET is a read and auto mode may answer it; a request that carries
    // a body is data leaving the machine, which is the same class as a push.
    if ((base === 'curl' || base === 'wget') && !httpIsRead(tokens, dir, dir)) return 'it sends data off this machine'
    if (PATH_DESTRUCTIVE_BINS.has(base)) {
      // `mv` is judged on every argument because it deletes its source too.
      const paths = tokens.slice(1).filter((t) => !t.startsWith('-'))
      if (!paths.length || !paths.every((p) => isSandboxPath(p, dir))) {
        return `\`${base}\` is pointed outside the worktree`
      }
    }
    if (PATH_WRITE_BINS.has(base)) {
      const args = tokens.slice(1).filter((t) => !t.startsWith('-'))
      // Only the destination is written by a copy or a link, and reading is
      // unrestricted; chmod and chown take a mode or owner first.
      const paths = base === 'chmod' || base === 'chown' ? args.slice(1) : args.slice(-1)
      if (!paths.length || !paths.every((p) => autoMayWrite(p, dir))) {
        return `\`${base}\` is pointed at a protected file or outside your home directory`
      }
    }
  }
  return null
}

// ---------------------------------------------------------------------------
// Deploy grant: one tap on the deploy skill covers that deploy's own steps.
//
// The skill's steps — merge into ~/matrix-pwa, push, restart the bot — asked a
// card each, five in a minute, and every one was approved within seconds. A tap
// per step was not review, only latency. So approving the skill opens a short
// grant in that room (deploy-grant.mjs keeps it), and while it is open the
// shapes below run without a card. Only these: the grant names the steps of one
// skill, and anything else in the same command must still pass bashIsSafe on
// its own, from the directory it runs in.
const DEPLOY_REPO = path.join(HOME, 'matrix-pwa')
// The detached restart, exactly as the skill writes it. `$$` arrives literally:
// the hook sees the command before the shell expands it.
const DEPLOY_RESTART = ['systemd-run', '--user', '--collect', '--unit=deploy-restart-$$',
  'systemctl', '--user', 'restart', 'claude-code-bot.service']
// Flags each git step may carry. An allowlist, so `--force`, `-u`, `--amend`,
// `--no-verify` and `-c` ask because nothing here names them.
const DEPLOY_GIT_FLAGS = {
  pull: ['-q', '--quiet', '--ff-only', '--no-rebase', '--no-edit'],
  merge: ['-q', '--quiet', '--no-edit', '--no-ff', '--ff-only'],
  add: ['-A', '--all', '-u', '--update'],
  commit: ['-q', '--quiet', '--no-edit', '-a', '--all'],
  push: ['-q', '--quiet'],
}
// These take the next word as their value: a message, or a file holding one.
const COMMIT_MESSAGE_FLAGS = new Set(['-m', '--message', '-F', '--file'])

// The words a program receives from one segment, with redirections taken out —
// their targets are judged by redirectTargetsAllowed — so `git push -q 2>&1` is
// `git push -q`, and a quoted commit message stays one word.
function argWords(seg) {
  const words = []
  let cur = ''
  let started = false
  let quote = null
  let dropNext = false
  const push = () => {
    if (started) { if (dropNext) dropNext = false; else words.push(cur) }
    cur = ''
    started = false
  }
  for (let i = 0; i < seg.length; i++) {
    const c = seg[i]
    if (quote) {
      if (c === quote) quote = null
      else if (c === '\\' && quote === '"' && i + 1 < seg.length) cur += seg[++i]
      else cur += c
      continue
    }
    if (c === '"' || c === "'") { quote = c; started = true; continue }
    if (c === '\\' && seg[i + 1] === '\n') { i++; continue }  // line continuation
    if (c === '\\' && i + 1 < seg.length) { cur += seg[++i]; started = true; continue }
    if (c === '>' || c === '<') {
      // An fd glued to the operator is part of it: the 2 in `2>&1`.
      if (/^[\d&]*$/.test(cur)) { cur = ''; started = false } else push()
      while (seg[i + 1] === '>' || seg[i + 1] === '&') i++
      dropNext = true
      continue
    }
    if (/\s/.test(c)) { push(); continue }
    cur += c
    started = true
  }
  push()
  return words
}

function deployStep(words, effCwd) {
  if (words.length === DEPLOY_RESTART.length && words.every((w, i) => w === DEPLOY_RESTART[i])) return true
  // Polls Vercel and prints one line; nothing it is given changes what it reaches.
  if (words[0] === 'vercel-wait') return true
  if (words[0] !== 'git' || effCwd !== DEPLOY_REPO) return false
  const [sub, ...rest] = words.slice(1)
  // The merge conflict the version-bump hook causes every time, resolved the
  // one way the skill allows.
  if (sub === 'checkout') return ['--ours package.json', '--ours -- package.json'].includes(rest.join(' '))
  const flags = DEPLOY_GIT_FLAGS[sub]
  if (!flags) return false
  const args = []
  for (let i = 0; i < rest.length; i++) {
    const w = rest[i]
    if (sub === 'commit' && COMMIT_MESSAGE_FLAGS.has(w)) { i++; continue }
    if (sub === 'commit' && /^--(message|file)=/.test(w)) continue
    if (w.startsWith('-')) { if (!flags.includes(w)) return false; continue }
    args.push(w)
  }
  if (sub === 'merge') return args.length === 1 && /^agent\/[\w.\-/]+$/.test(args[0])
  if (sub === 'add') {
    return args.every((a) => {
      const p = path.resolve(effCwd, expandHome(a))
      return p === DEPLOY_REPO || p.startsWith(DEPLOY_REPO + path.sep)
    })
  }
  if (sub === 'commit') return args.length === 0
  // pull and push: the tracked branch, or origin main said out loud. ~/matrix-pwa
  // stays on main — nothing above can switch it — so both mean origin main.
  return args.length === 0 || (args.length === 2 && args[0] === 'origin' && args[1] === 'main')
}

// True when a deploy grant answers this command: at least one segment is a
// deploy step, and every other segment is one the hook allows anyway. The
// secret check runs first, as everywhere else.
export function deployGrantCovers(command, cwd) {
  let cmd = String(command ?? '').trim()
  if (!cmd || !cwd) return false
  if (commandTouchesSecret(cmd, cwd)) return false
  if (/(^|\s)sudo(\s|$)/.test(cmd)) return false
  cmd = stripHeredocs(cmd)
  const resolved = resolveSubstitutions(cmd, cwd)
  if (resolved === null) return false
  let effCwd = path.resolve(cwd)
  let deploys = false
  const ok = splitSegments(resolved).every((seg) => {
    if (!redirectTargetsAllowed(seg, cwd, effCwd)) return false
    const words = stripKeywords(argWords(seg))
    if (!words.length) return true
    if (words[0] === 'cd') {
      if (words.length !== 2) return false
      effCwd = path.resolve(effCwd, expandHome(words[1]))
      return true
    }
    if (deployStep(words, effCwd)) { deploys = true; return true }
    // Judged as if it ran alone from where it runs, with the turn's own roots.
    return !/\s/.test(effCwd) && bashIsSafe(`cd ${effCwd} && ${seg}`, cwd)
  })
  return ok && deploys
}

// A git write is pre-approved only when it acts on the room's own worktree: the
// turn has to be running inside one, and `-C <path>` must not point out of it.
export function gitStaysInWorktree(tokens, cwd) {
  const root = path.resolve(WORKTREES_ROOT)
  const here = path.resolve(cwd)
  if (here !== root && !here.startsWith(root + path.sep)) return false
  const at = tokens.indexOf('-C')
  if (at !== -1) {
    const target = tokens[at + 1]
    if (!target) return false
    const dir = path.resolve(cwd, target.replace(/^~(?=\/|$)/, process.env.HOME ?? '~'))
    if (dir !== root && !dir.startsWith(root + path.sep)) return false
  }
  return true
}
