import { useEffect, useState, type ReactNode } from 'react'
import { DndContext } from '@dnd-kit/core'
import { SortableContext } from '@dnd-kit/sortable'
import type { Message } from '../types'
import { parseQuestion } from '../lib/question'
import { questionApi } from '../lib/questionActs'
import type { RoomSummary } from '../lib/matrix'
import type { RoomAgentState } from '../lib/roomAgentState'
import { collectRoomMedia } from '../lib/roomMedia'
import type { LinearInfo } from '../lib/linearInfo'
import { MessageRow, type MessageRowProps } from '../components/chat/MessageRow'
import { TriageCard } from '../components/chat/TriageCard'
import type { ConstructTriage, TriageApplyState } from '../lib/triage'
import ApprovalBar from '../components/ApprovalBar'
import { AgentActivityBar } from '../components/AgentActivityBar'
import RoomDetails from '../components/RoomDetails'
import RoomSidebar, { type RoomOverview } from '../components/RoomSidebar'
import { AgentRoomRow, InviteTile, RoomStrip, SortableRoomCard, SpawnTile } from '../components/RoomList'
import { agentTree } from '../lib/agentTree'
import { AVATAR_BG, CANDIDATES, SHADES, SPRITES, spriteSvg } from './sprites'
import './design.css'

/**
 * Construct's UI pieces in their states, rendered by the real components with
 * sample data: a design library at /design. No login, nothing links to it.
 */

const noop = () => {}
const svgUrl = (svg: string) => `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`
const avatar = (name: keyof typeof SPRITES, shade: keyof typeof SHADES = 'crail') => svgUrl(spriteSvg(SPRITES[name], SHADES[shade]))

const NOW = Date.now()
const ME = '@sinan:matrix.org'
let seq = 0
const bot = (body: string, extra: Partial<Message> = {}): Message =>
  ({ eventId: `$demo${seq++}`, sender: '@bot:matrix.org', body, timestamp: NOW - 60_000, isOwnMessage: false, ...extra })
const own = (body: string, extra: Partial<Message> = {}): Message =>
  ({ eventId: `$demo${seq++}`, sender: ME, body, timestamp: NOW - 30_000, isOwnMessage: true, isRead: true, ...extra })

const rowDefaults: Omit<MessageRowProps, 'msg'> = {
  userId: ME,
  showDateDivider: false,
  senderSwitch: true,
  showPeerSender: false,
  avatar: 'none',
  isTool: false,
  prevIsTool: false,
  nextIsTool: false,
  canPin: false,
  toolSummary: '',
  toolLive: false,
  isPinned: false,
  pinInFlight: false,
  selecting: false,
  liveRun: null,
  botTyping: false,
  onLiveChange: noop,
  onOpenToolDialog: noop,
  onOpenLightbox: noop,
  onOpenApproval: noop,
  onSubmitForm: noop,
  onShareLog: noop,
  onPickChoice: noop,
  onRichClick: noop,
  onRichPointerDown: noop,
  onReact: noop,
  onCopy: noop,
  onTogglePin: noop,
  onInspect: noop,
  onReply: noop,
  onJumpTo: noop,
}
// This page is public and has no server behind it.
const pretend = async () => { await new Promise((r) => setTimeout(r, 700)); return { ok: true } }
Object.assign(questionApi, { send: pretend, react: pretend, remind: pretend })
const Row = (props: Partial<MessageRowProps> & { msg: Message }) => <MessageRow {...rowDefaults} {...props} />

const CHOICES = '\n\n[[Plan the wake word training (BEN-263)]] [[Prep a checklist for the uhubctl udev setup]] [[Check what is left on the Live Activity branch]]'
const FORM = { question: 'What should the sidebar collect?', options: [{ label: 'Links', description: 'URLs from messages, grouped by site' }, { label: 'Images' }, { label: 'Files' }, { label: 'Places' }] }

const QUESTION_PICTURE = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="640" height="220"><g font-family="sans-serif" font-size="18" fill="#fff"><rect width="280" height="220" fill="#2b5c9e"/><rect y="110" width="280" height="110" fill="#2a2a2e"/><text x="16" y="34">Screen 1: chat hidden</text><text x="16" y="170">keyboard</text><rect x="360" width="280" height="220" fill="#2b5c9e"/><rect x="376" y="50" width="248" height="44" fill="#12294d"/><rect x="360" y="110" width="280" height="110" fill="#2a2a2e"/><text x="376" y="34">Screen 2: chat visible</text><text x="388" y="78">Hey</text><text x="376" y="170">keyboard</text><text x="306" y="118" font-size="30" fill="#ddd">→</text></g></svg>')}`
/** As the bot sends it, so the page also shows that it is read right. */
const ask = (raw: Record<string, unknown>, picture = false) => {
  const question = parseQuestion({ source: 'Linear', url: 'https://linear.app/', can_send: true, can_react: true, me: '@sinan', at: new Date(NOW - 2 * 3600_000).toISOString(), ...raw })!
  return bot('question', { authorName: 'Colonist', question: picture ? { ...question, pictures: [{ mxc: QUESTION_PICTURE, w: 640, h: 220 }] } : question })
}
const IPAD = {
  who: 'Efe', kind: 'replied', initials: 'EB', avatar_color: '#0b6fae', title: 'Fix the iPad keyboard covering the chat field', ref: 'ENG-2370', state: { name: 'Triage', type: 'triage', color: '#FC7840' },
  before: { who: 'You', text: 'Here is how it works with iPad mini. Especially bad exp on split keyboard which is relevant for ENG-1779', clip: 'Screen recording' },
  asked: 'To get it from screen 1 to 2 - did you just start typing on the keyboard?',
  full: 'Thats exactly what I needed - thanks!! Updated the issue\n\nTo get it from screen 1 to 2 - did you just start typing on the keyboard?',
  take: 'Probably yes: typing one letter moves the game up.',
  why: '- The steps in the issue say “Type one letter, whole game jumps up”.\n- I can’t see the video, so check that nothing else was tapped first.',
  reply: 'Yep, it moves up after typing one character.', remind: 'Answer Efe: how the game moves up on iPad',
}
const LONG = 'The blog is clean again and the spam links are out of the old posts. This is what we know about how they got in, and what is left to do before we can close it.'
const TRIAGE: ConstructTriage = {
  proposal: '0123456789abcdef',
  issue: 'ENG-2353',
  title: 'Map stays blank after coming back from the background',
  url: 'https://linear.app/',
  facts: [
    { label: 'Created by', text: 'Jônatas, 18 Dec (14 days ago)' },
    { label: 'In Triage', text: 'since 22 Dec (10 days ago)' },
    { label: 'Waiting for', text: 'Juan, since 29 Dec (3 days ago): prio?' },
    { label: 'Last comment', text: 'Sinan, 29 Dec (3 days ago)' },
    { label: 'Now', text: 'No priority · unassigned · Bug, Product Issue' },
  ],
  problem: 'On iOS the board is sometimes black when the app returns from the background. Restarting fixes it.',
  checks: [
    { label: 'Duplicates', state: 'ok', text: 'None open' },
    { label: 'Sentry', state: 'warn', text: '14 events this week, 9 players, all iOS 18' },
    { label: 'Regression', state: 'unknown', text: "Can't tell: no release tag on the first event" },
  ],
  recommendation: 'Real, but rare and with a workaround. Put it in Todo with low priority.',
  change: ['Todo', 'Low', '+Development', 'add to description'],
  adds: 'Sentry: 14 events, 9 players, iOS 18 only.\nWorkaround: restart the app.',
  draft: 'Seen in Sentry too, only on iOS 18. Moving it to Todo.',
}
const TRIAGE_STATES: TriageApplyState[] = [
  { step: 'working' },
  { step: 'applied', what: 'ENG-2353: Todo · Low · +Development' },
  { step: 'failed', error: 'ENG-2353 changed since this was proposed: its state is now In Progress and it is assigned to Dang. Nothing was applied; ask for a fresh look at the issue.' },
]

const MESSAGES = {
  plain: bot('Deployed: 1.0.440 is live. Hard-reload Construct to pick it up.'),
  rich: bot('rich', {
    formattedBody: '<h3>What changed</h3><ul><li><strong>Agent rows</strong> under the tiles</li><li>Wider sidebar from <code>1100px</code></li></ul><pre><code>vercel-wait\nREADY 2c4cb6b (site serves 1.0.440)</code></pre><table><thead><tr><th>Check</th><th>Result</th></tr></thead><tbody><tr><td>tsc</td><td>passes</td></tr><tr><td>lint</td><td>no new errors</td></tr></tbody></table>',
  }),
  ownMsg: own('Commit and deploy'),
  choicesOpen: bot(`Which should I build next?${CHOICES}`),
  choicesPicked: bot(`Which should I build next?${CHOICES}`),
  choicesFaded: bot(`Which should I build next?${CHOICES}`),
  formOpen: bot('Pick what applies.', { form: FORM }),
  formDone: bot('Pick what applies.', { form: FORM }),
  logRequest: bot('The Pi looks fine from here, so I need the app\'s side of it.', { logRequest: 'To see where the iPad\'s updates stopped' }),
  sharedLog: own('Construct log from ios 1180x820, v1.0.652\n\n--- connection ---\n# 2026-12-29\n09:00:12 sync SYNCING → RECONNECTING\n  ↑ 14× more, last at 09:02:31', { sharedLog: true }),
  card: bot('Here is the deploy.', {
    cards: [{ title: 'matrix-bot-client', subtitle: 'Production · 1.0.440', description: 'Built in 41s from 2c4cb6b.', fields: [{ label: 'Status', value: 'Ready' }, { label: 'Region', value: 'fra1' }], url: 'https://construct.kafagoz.com' }],
  }),
  place: bot('📍 Kronotrop Levent', { location: { lat: 41.08012, lon: 29.01145, description: 'Kronotrop Levent' } }),
  tool: bot('🔧 Bash: npm run build', { toolProgress: [{ emoji: '🔧', tool: 'Bash', content: 'npm run build' }] }),
  dated: bot('Good morning. Three things on the calendar today.', { timestamp: NOW - 86_400_000 }),
  reacted: { ...own('Ship it'), reactions: { '👍': ['@bot:matrix.org'], '🚀': ['@bot:matrix.org', ME] } },
  peer: bot('Can you add the Kadıköy one too?', { isPeerMessage: true, senderName: 'Deniz' }),
  machine: bot('📝 Note saved: Daily Notes/2026-10-20', { machine: { kind: 'notification', source: 'note-watcher' } }),
  failed: bot('🔒 Unable to decrypt', { isDecryptionFailure: true }),
  cards: bot('Two options under 3,000 TL.', {
    cards: [
      {
        title: 'Keychron K2 Pro',
        subtitle: 'Hepsiburada · in stock',
        description: 'Wireless, hot-swappable, brown switches.',
        image: svgUrl(spriteSvg(SPRITES.rocket, '#2a2a38', '#9ab')),
        price: '2,849 TL',
        actions: [{ label: 'Open', url: 'https://example.com' }, { label: 'Compare', url: 'https://example.com' }],
      },
      { title: 'Construct deploys', subtitle: 'vercel.com', description: 'A plain link card: the whole card is the link.', url: 'https://vercel.com' },
    ],
  }),
  artifact: bot('📄 Claude Code Integration: https://claude.ai/artifact/CPN1WCF3uQZ1Qu7viFLkQ9', {
    machine: { kind: 'notification', source: 'claude-artifact' },
    artifact: { url: 'https://claude.ai/artifact/CPN1WCF3uQZ1Qu7viFLkQ9', title: 'Claude Code Integration', description: 'Status of the project bringing subagents and artifacts into agent rooms.', version: 2 },
  }),
  subagent: bot('🤖 agent: Survey room list rendering (Explore) — working', {
    machine: { kind: 'notification', source: 'claude-subagent' },
    subagent: { id: 't1', description: 'Survey room list rendering', agentType: 'Explore', status: 'running', lines: [{ emoji: '📖', tool: 'read', content: 'src/components/RoomList.tsx' }], toolUses: 7, durationMs: 42000 },
  }),
  questionLinear: ask({ ...IPAD, id: 'demo-1' }, true),
  questionMention: ask({ id: 'demo-2', who: 'William', kind: 'mentioned', initials: 'W', avatar_color: '#7a5b12', title: 'Trade button hidden on small phones', ref: 'ENG-1779', state: { name: 'In Progress', type: 'started', color: '#f2c94c' }, yours: true,
    asked: 'can you check if this still happens on the iPhone SE?', full: '@sinan can you check if this still happens on the iPhone SE?', take: 'It should be fixed: the layout change went out on Tuesday.',
    why: '- `katan#8123` moved the button above the safe area and was released on 29 Dec.\n- Nobody has tried it on a real SE since.', reply: 'Should be fixed since Tuesday’s release, I’ll check on a real SE.', remind: 'Check the trade button on iPhone SE' }),
  questionLong: ask({ id: 'demo-3', who: 'Goku', initials: 'G', avatar_color: '#8a3b6b', title: 'Post-mortem: Blog hacked', ref: 'Document', at: new Date(NOW - 26 * 3600_000).toISOString(),
    asked: 'When do we plan to have the restore test done?', full: [LONG, '- Old admin account\n- No second factor\n- Backups never restored', LONG, '@sinan When do we plan to have the restore test done?', LONG, LONG].join('\n\n'),
    take: 'Only you can set the date; before the next release fits best.', why: '- The restore test is the last open action in the post-mortem.\n- The next release is planned for 12 January.', reply: 'I want it done by [date], before the next release.', remind: 'Answer Goku: date of the restore test' }),
  questionDiscord: ask({ id: 'demo-4', source: 'Discord', who: 'Andrew', kind: 'replied', url: 'https://discord.com/', can_send: false, can_react: false, title: 'Spam links in our blog', ref: '#team-engineering',
    before: { who: 'You', text: 'Can you change your Ghost password please?' }, asked: 'I will. Should I ask everyone else too?', take: 'Yes, ask everyone with a Ghost account.',
    why: '- Whoever got in could read the `admin` password hash and changed 11 posts.\n- Nobody has checked the other accounts, so changing all of them is the safe choice.', reply: 'Yes please, everyone with a Ghost account. Better safe than sorry.', remind: 'Answer Andrew: who changes their password' }),
  questionPull: ask({ id: 'demo-5', source: 'GitHub', who: 'Dang', kind: 'replied', url: 'https://github.com/', can_send: false, can_react: false, title: 'Keep the map after coming back from the background', ref: 'katan#8130', state: { name: 'Open' }, yours: true, place: 'src/map/renderer.ts:88',
    before: { who: 'You', text: 'This draws the map again when the app is back in front.' }, asked: 'Does this also run when only the keyboard closes?', take: 'No, it only runs when the app was in the background.',
    why: '- The call sits behind `wasHidden`, which only `visibilitychange` sets.', reply: 'No, only after the app was in the background. The keyboard doesn’t trigger it.', remind: 'Answer Dang: when the map is drawn again' }),
  questionSent: ask({ ...IPAD, id: 'demo-6', sent: IPAD.reply, liked: true, reminded: true }),
  alertsDigest: bot('🗂️ Colonist digest · 2 items', {
    authorName: 'Colonist',
    alerts: {
      title: 'Colonist digest',
      items: [
        { level: 'info', source: 'Sentry', context: 'react-native-general', title: 'ApplicationNotResponding: ANR for at least 5000 ms.', text: 'New production issue', meta: 'REACT-NATIVE-GENERAL-247 · 1 event · 1 user', url: 'https://sentry.io/issues/1/' },
        { level: 'info', source: 'Discord', context: '#team-engineering', title: 'William - Dec 20 - Jan 02 - Holiday vacation', text: "William: @Team Engineering Hey guys, I'm spending the holidays in the countryside. I'll still be somewhat working and reachable, but signal tends to go down sometimes. 🟡 Dec 20 - Jan 02 -> Available if urgent (have computer & ca", url: 'https://discord.com/channels/1/2/3' },
        { level: 'warning', source: 'New Relic', context: 'production', title: 'High memory usage', text: 'on game-server', meta: 'warning', url: 'https://one.newrelic.com/' },
      ],
    },
  }),
  alertUrgent: bot('🚨 **Linear · Urgent** · COL-512 Checkout fails on iOS 18\n\n[[Explain COL-512]] [[Mute Linear 1h]]', {
    authorName: 'Colonist',
    alerts: { items: [{ level: 'urgent', source: 'Linear', context: 'Urgent', title: 'COL-512 Checkout fails on iOS 18', meta: 'In Progress · Dang', url: 'https://linear.app/' }] },
  }),
  alertReview: bot('👀 **PR waiting on you** · katan#8123 Fix trade panel overlap', {
    authorName: 'Colonist',
    alerts: { items: [{ level: 'info', source: 'GitHub', context: 'katan#8123', title: 'Fix trade panel overlap on small screens', text: 'Waiting on your review', meta: 'dang · asked 5m ago · +120/-34 in 6 files', url: 'https://github.com/' }] },
  }),
  alertIncident: bot('🚨 New Relic', {
    authorName: 'Colonist',
    alerts: { items: [
      { level: 'urgent', source: 'New Relic', context: 'production', title: 'Active games dropped', text: 'on matchmaker', meta: 'critical', url: 'https://one.newrelic.com/' },
      { level: 'urgent', source: 'Sentry', context: 'web', title: 'TypeError: cannot read properties of undefined', text: 'New loud production error', meta: 'WEB-91 · 212 events · 80 users', url: 'https://sentry.io/issues/2/' },
      { level: 'urgent', source: 'Discord', context: '#oh-shit-urgent', title: 'Ben in #oh-shit-urgent', text: 'Ben: login is down', url: 'https://discord.com/channels/1/2/3' },
    ] },
  }),
  alertResolved: bot('✅ cleared', {
    authorName: 'Colonist',
    alerts: { items: [{ level: 'resolved', source: 'New Relic', context: 'production', title: 'Active games dropped', text: 'on matchmaker', meta: 'cleared after 12m' }] },
  }),
  triage: bot('ENG-2353', { authorName: 'Colonist', triage: TRIAGE }),
  triagePreview: bot('ENG-2353', { authorName: 'Colonist', triage: { ...TRIAGE, proposal: undefined, draft: undefined } }),
  triageNoChange: bot('ENG-2360', {
    authorName: 'Colonist',
    triage: {
      issue: 'ENG-2360', title: 'Trade button does nothing on the second tap', url: 'https://linear.app/',
      problem: 'One player says the trade button stops working. No steps, no device.',
      checks: [{ label: 'Repro', state: 'unknown', text: 'Not tried: the report names no platform' }],
      recommendation: 'Ask for the platform before moving it.',
      draft: 'Which device and app version is this on?',
    },
  }),
  threads: bot('threads', {
    threads: [
      { title: 'Why the build failed', summary: 'A type error in RoomList.tsx after the merge.', body: 'The merge kept both `agent` fields.\n\n```\nsrc/components/RoomList.tsx:88 TS2300 Duplicate identifier\n```\n\nFixed by dropping the older one.' },
      { title: 'What changed in the bot', summary: 'Avatar cast, per-room pick.', body: '- Five characters\n- Picked from the room id\n- Never replaces an avatar you set' },
    ],
  }),
}

const SHARED = collectRoomMedia([
  bot('📄 Claude Code Integration: https://claude.ai/artifact/CPN1WCF3uQZ1Qu7viFLkQ9', {
    eventId: '$art1',
    artifact: { url: 'https://claude.ai/artifact/CPN1WCF3uQZ1Qu7viFLkQ9', title: 'Claude Code Integration', description: 'Status of the project bringing subagents and artifacts into agent rooms.', version: 2 },
  }),
  bot('Draft is at https://claude.ai/artifact/Q3PlanDraft01', { formattedBody: 'Draft is at <a href="https://claude.ai/artifact/Q3PlanDraft01">Q3 plan</a>' }),
  bot('See https://interestingengineering.com/ai-robotics/xai-grok-bot-computer-agent and BEN-263.', {
    formattedBody: '<a href="https://interestingengineering.com/ai-robotics/xai-grok-bot-computer-agent">Grok Bot is xAI\'s new 24/7 coworker</a> and BEN-263.',
  }),
  bot('PR is up: https://github.com/wunnle/matrix-pwa/pull/42', { formattedBody: '<a href="https://github.com/wunnle/matrix-pwa/pull/42">Lettered lists</a>' }),
  bot('Review: https://www.layer3labs.io/guides/grok-bot-review', { formattedBody: '<a href="https://www.layer3labs.io/guides/grok-bot-review">Layer3 Labs review</a>' }),
  { ...bot('rocket.png'), imageMxc: 'mxc://demo/1', eventId: '$img1' },
  { ...bot('squid.png'), imageMxc: 'mxc://demo/2', eventId: '$img2' },
  { ...bot('report.pdf'), fileMxc: 'mxc://demo/3', fileName: 'grok-bot-notes.pdf', eventId: '$file1' },
  MESSAGES.place,
  bot('Saved to obsidian://open?vault=Obsidian&file=Bender%2FFunctionalities%2FGH%20Wrapper'),
  bot('This builds on [[Bender/Functionalities/Hermes Gateway]] and [[Daily Notes/2026-10-20|today]].'),
  bot('Filed BEN-336 in https://linear.app/wunnle/project/claude-code-integration-8915c40f6ab7; it waits on BEN-335 and BEN-999. BEN-311 shipped.'),
])
const SHARED_URLS = { $img1: avatar('rocket'), $img2: avatar('squid'), $file1: '#' }
const hoursAgo = (h: number) => new Date(NOW - h * 3600_000).toISOString()
// What /api/linear answers for SHARED; BEN-999 is left out, so its row looks as it does without data.
const LINEAR_SAMPLE: LinearInfo = {
  issues: {
    'BEN-336': { title: 'Sidebar: Linear issues and projects with live metadata', state: { name: 'In Progress', color: '#f2c94c', type: 'started' }, priority: 2, priorityLabel: 'High', assignee: 'Bender', project: '8915c40f6ab7', updatedAt: hoursAgo(0.2) },
    'BEN-335': { title: 'Sidebar: a Browser tab to open pages beside the chat', state: { name: 'In Review', color: '#26b5ce', type: 'started' }, assignee: 'Bender', project: '8915c40f6ab7', updatedAt: hoursAgo(3) },
    'BEN-311': { title: 'End-to-end encrypted agent rooms', state: { name: 'Done', color: '#5e6ad2', type: 'completed' }, priority: 2, priorityLabel: 'High', assignee: 'Bender', project: 'dd7fa7cb6ef3', updatedAt: hoursAgo(96) },
    'BEN-263': { title: 'Train a custom wake word for the Voice PE', state: { name: 'Backlog', color: '#bec2c8', type: 'backlog' }, priority: 4, priorityLabel: 'Low', assignee: 'Sinan', updatedAt: hoursAgo(24 * 40) },
  },
  projects: {
    '8915c40f6ab7': { name: 'Claude Code integration', url: 'https://linear.app/wunnle/project/claude-code-integration-8915c40f6ab7', status: { name: 'In Progress', color: '#f2c94c', type: 'started' }, progress: 61, lead: 'Sinan' },
    'dd7fa7cb6ef3': { name: 'Colonist Copilot', url: 'https://linear.app/wunnle/project/colonist-copilot-dd7fa7cb6ef3', status: { name: 'Planned', color: '#d7d8db', type: 'planned' }, progress: 50, targetDate: '2026-11-15' },
  },
}

const OVERVIEW_SAMPLES: RoomOverview[] = [
  {
    approval: { tool: 'Bash', target: 'git push origin agent/room-status', eventId: '$card' },
    blocked: null,
    plan: [
      { text: 'Publish the plan from the bot', state: 'done' },
      { text: 'Show it in the Room tab', state: 'now' },
      { text: 'Ship', state: 'todo' },
    ],
    issues: ['BEN-336'],
    issuesFrom: 'agent',
  },
  {
    approval: null,
    blocked: null,
    plan: [
      { text: 'Read how the sidebar collects issues', state: 'done' },
      { text: 'Group refs by project', state: 'done' },
      { text: 'Draw the progress ring', state: 'now' },
      { text: 'Add samples to the design library', state: 'todo' },
      { text: 'Deploy and check on the phone', state: 'todo' },
    ],
    issues: ['BEN-335', 'BEN-263'],
    issuesFrom: 'name',
  },
  {
    approval: null,
    blocked: 'Paused until 14:00',
    plan: null,
    issues: ['BEN-336'],
    issuesFrom: 'agent',
  },
  {
    approval: null,
    blocked: null,
    plan: null,
    issues: [],
    issuesFrom: null,
  },
]

const room = (name: string, extra: Partial<RoomSummary> = {}): RoomSummary =>
  ({ roomId: `!${name}`, name, unreadCount: 0, membership: 'join', ...extra })
const TILES = [
  room('Data', { unreadCount: 1, notice: 'important' }), room('Scruffy', { unreadCount: 1, notice: 'update' }),
  room('Kleiner', { notice: 'question' }), room('Finances', { unreadCount: 2 }), room('Jane'),
  room('Conrad'), room('Home', { unreadCount: 1 }), room('Matine', { notice: 'question' }),
]
const AGENTS: { room: RoomSummary; avatar: string; agent?: RoomAgentState; active?: boolean }[] = [
  { room: room('Discord Digest', { lastMessage: 'Approve: git push origin main' }), avatar: avatar('invader', 'brick'), agent: { kind: 'approval' } },
  { room: room('Grok Bot Lessons', { lastMessage: 'Agreed. For agent rooms the avatar is just…' }), avatar: avatar('saucer', 'amber'), active: true },
  { room: room('Push Room Names', { lastMessage: 'The change is live: Vercel shows commit 9f2…', unreadCount: 1 }), avatar: avatar('rocket') },
  { room: room('Jev Exploration', { lastMessage: 'Looking at the fast commands' }), avatar: avatar('crown', 'amber'), agent: { kind: 'working', label: 'Bash' } },
  { room: room('Voice PE Bender', { lastMessage: 'Which wake word model?' }), avatar: avatar('squid', 'brick'), agent: { kind: 'question' } },
  { room: room('Usage Limit', { lastMessage: 'Paused until 14:00' }), avatar: avatar('rocket', 'brick'), agent: { kind: 'blocked' } },
  { room: room('Jev Experiments'), avatar: avatar('invader') },
]
// Child agents of "Grok Bot Lessons", one with a child of its own.
AGENTS.splice(2, 0,
  { room: room('Lesson Notes', { lastMessage: 'Report sent to parent', parentAgentRoomId: '!Grok Bot Lessons' }), avatar: avatar('crown') },
  { room: room('Lesson Tests', { lastMessage: 'All 12 pass', parentAgentRoomId: '!Grok Bot Lessons' }), avatar: avatar('squid', 'amber') },
  { room: room('Flaky Test', { lastMessage: 'Retrying the timeout case', parentAgentRoomId: '!Lesson Tests' }), avatar: avatar('saucer') },
)
const AGENT_ROWS = agentTree(AGENTS.map((a) => a.room))
const agentSample = (roomId: string) => AGENTS.find((a) => a.room.roomId === roomId)!

const slug = (title: string) => title.toLowerCase().replace(/[^a-z0-9]+/g, '-')

function Section({ title, note, children, wide }: { title: string; note?: string; children: ReactNode; wide?: boolean }) {
  return (
    <section id={slug(title)} data-title={title} className={`dl-section${wide ? ' dl-section--wide' : ''}`}>
      <h2><a href={`#${slug(title)}`}>{title}<span aria-hidden="true"> #</span></a></h2>
      {note && <p className="dl-note">{note}</p>}
      {children}
    </section>
  )
}

// Links to every section, read from the page so a new section lists itself.
// The page renders after the browser has looked for the hash, so scroll to it here.
function SectionIndex() {
  const [titles, setTitles] = useState<string[]>([])
  useEffect(() => {
    const frame = requestAnimationFrame(() =>
      setTitles([...document.querySelectorAll<HTMLElement>('.dl-section')].map((s) => s.dataset.title!)))
    return () => cancelAnimationFrame(frame)
  }, [])
  useEffect(() => {
    if (titles.length && location.hash) document.getElementById(location.hash.slice(1))?.scrollIntoView()
  }, [titles])
  return (
    <nav className="dl-index" aria-label="Sections">
      {titles.map((t) => <a key={t} href={`#${slug(t)}`}>{t}</a>)}
    </nav>
  )
}

function Frame({ label, children, className = '' }: { label?: string; children: ReactNode; className?: string }) {
  return (
    <div className="dl-frame-wrap">
      {label && <div className="dl-label">{label}</div>}
      <div className={`dl-frame ${className}`}>{children}</div>
    </div>
  )
}

// A character at 72px, then at 36px on each tile it comes in.
function Sprite({ name, grid, shades }: { name: string; grid: string[]; shades: string[] }) {
  return (
    <figure className="dl-sprite">
      <img src={svgUrl(spriteSvg(grid, shades[0]))} alt="" width={72} height={72} />
      <div className="dl-sprite-shades">
        {shades.map((c) => <img key={c} src={svgUrl(spriteSvg(grid, c))} alt="" width={36} height={36} />)}
      </div>
      <figcaption>{name}</figcaption>
    </figure>
  )
}

export default function DesignLibrary() {
  return (
    <div className="dl">
      <header className="dl-header">
        <h1>Construct design library</h1>
        <p>The real components with sample data. Dark theme, as in the app.</p>
        <SectionIndex />
      </header>

      <Section title="Agent avatars" note="Each Claude room gets one character on one shade, picked from its room id. Then candidates, on the original orange." wide>
        <div className="dl-label">In use · {Object.keys(SHADES).join(', ')}</div>
        <div className="dl-sprites">
          {Object.entries(SPRITES).map(([n, g]) => <Sprite key={n} name={n} grid={g} shades={Object.values(SHADES)} />)}
        </div>
        <div className="dl-label">Candidates</div>
        <div className="dl-sprites">
          {Object.entries(CANDIDATES).map(([n, g]) => <Sprite key={n} name={n} grid={g} shades={[AVATAR_BG]} />)}
        </div>
      </Section>

      <Section title="Room list" note="Tiles for Hermes rooms, rows for agent rooms. Tile badges: important, update, question, unread. Row badges: approval, working, question, usage limit, unread.">
        <Frame className="dl-roomlist">
          <DndContext>
            <SortableContext items={TILES.map((r) => r.roomId)}>
              <RoomStrip>
                {TILES.map((r) => (
                  <SortableRoomCard key={r.roomId} room={r} isActive={false} hasNotification={false} onSelect={noop} />
                ))}
                <InviteTile room={room('Invite')} busy={false} onAccept={noop} />
              </RoomStrip>
            </SortableContext>
          </DndContext>
          <section className="room-rows">
            <h2 className="room-rows-title">Agents</h2>
            {AGENT_ROWS.map((r) => {
              const a = agentSample(r.roomId)
              return <AgentRoomRow key={r.roomId} room={r} isActive={!!a.active} avatar={a.avatar} hasNotification={false} agent={a.agent} onSelect={noop} />
            })}
            <SpawnTile provider="claude" busy={false} disabled={false} onSpawn={noop} />
            <SpawnTile provider="codex" busy={false} disabled={false} onSpawn={noop} />
          </section>
        </Frame>
      </Section>

      <Section title="Messages" note="Bot text, rich text, your message, a card, a place and the tool chip.">
        <Frame className="dl-chat">
          <div className="messages-inner">
            <Row msg={MESSAGES.plain} />
            <Row msg={MESSAGES.rich} />
            <Row msg={MESSAGES.ownMsg} />
            <Row msg={MESSAGES.card} />
            <Row msg={MESSAGES.place} />
            <Row msg={MESSAGES.tool} isTool toolSummary="Bash ×3 · Edit ×2" />
          </div>
        </Frame>
      </Section>

      <Section title="Replies" note="A reply quotes the message it answers above the bubble; tapping the quote scrolls to it.">
        <Frame>
          <Row msg={{ ...own('Is this one fixed now, or still happening?'), replyTo: { eventId: '$alert' } }}
            replyAuthor="Colonist" replyText={'🚨 Sentry: TypeError in board.ts\nhttps://sentry.io/issues/123\nLinear: BEN-412'} />
          <Row msg={{ ...bot('Fixed in 1.4.2 — the last event was before the deploy.'), replyTo: { eventId: '$q' } }}
            replyAuthor="You" replyText="Which version had the fix?" />
        </Frame>
      </Section>

      <Section title="Agent cards" note="A subagent at work, and a page an agent published to claude.ai.">
        <Frame className="dl-chat">
          <div className="messages-inner">
            <Row msg={MESSAGES.subagent} />
            <Row msg={MESSAGES.artifact} />
          </div>
        </Frame>
      </Section>

      <Section title="More messages" note="Date divider, reactions, someone else in the room, a machine notification, a message that would not decrypt.">
        <Frame className="dl-chat">
          <div className="messages-inner">
            <Row msg={MESSAGES.dated} showDateDivider />
            <Row msg={MESSAGES.reacted} />
            <Row msg={MESSAGES.peer} showPeerSender />
            <Row msg={MESSAGES.machine} />
            <Row msg={MESSAGES.failed} />
          </div>
        </Frame>
      </Section>

      <Section title="Several agents" note="A room with more than one agent at the top power level (the Lobby): each agent's run starts with its avatar and name.">
        <Frame className="dl-chat">
          <div className="messages-inner">
            <Row msg={own('dinner with irem 8pm today')} />
            <Row msg={bot('Added: Dinner with İrem, today 20:00–21:00 (assumed 1 h).', { sender: '@alfred:kafagoz.com', authorName: 'Alfred' })} avatar="first" agentTint="210 60%" />
            <Row msg={bot('Want me to add a place too?', { sender: '@alfred:kafagoz.com', authorName: 'Alfred' })} avatar="spacer" senderSwitch={false} agentTint="210 60%" />
            <Row msg={own('and turn off the bedroom lights')} />
            <Row msg={bot('Bedroom lights are off. Scruffy’s done.', { sender: '@scruffy:kafagoz.com', authorName: 'Scruffy' })} avatar="first" agentTint="25 65%" />
          </div>
        </Frame>
      </Section>

      <Section title="Cards" note="com.construct.cards: with image, price and actions; a plain link card.">
        <Frame className="dl-chat"><div className="messages-inner"><Row msg={MESSAGES.cards} /></div></Frame>
      </Section>

      <Section title="Alerts" note="com.construct.alerts: a pipeline's digest or a single alert as rows; the icon's shape is the kind (from the source), its colour the level. [[…]] buttons in the body still show.">
        <Frame label="Digest" className="dl-chat"><div className="messages-inner"><Row msg={MESSAGES.alertsDigest} /></div></Frame>
        <Frame label="Instant" className="dl-chat"><div className="messages-inner"><Row msg={MESSAGES.alertUrgent} choiceOpen /></div></Frame>
        <Frame label="Review request" className="dl-chat"><div className="messages-inner"><Row msg={MESSAGES.alertReview} /></div></Frame>
        <Frame label="Urgent, by kind" className="dl-chat"><div className="messages-inner"><Row msg={MESSAGES.alertIncident} /></div></Frame>
        <Frame label="Resolved" className="dl-chat"><div className="messages-inner"><Row msg={MESSAGES.alertResolved} /></div></Frame>
      </Section>

      <Section title="Questions" note="com.construct.question: somebody asked you something. Inside the card is what people wrote; outside it is the bot’s answer. Nothing is sent from this page.">
        <Frame label="In the room" className="dl-chat"><div className="messages-inner">{[MESSAGES.questionLinear, MESSAGES.questionMention, MESSAGES.questionDiscord].map((m) => <Row key={m.question!.id} msg={m} onOpenThread={noop} />)}</div></Frame>
        <Frame label="Its thread: Linear" className="dl-chat"><div className="messages-inner"><Row msg={MESSAGES.questionLinear} /></div></Frame>
        <Frame label="Discord: copies the reply and opens it there" className="dl-chat"><div className="messages-inner"><Row msg={MESSAGES.questionDiscord} /></div></Frame>
        <Frame label="Only a mention" className="dl-chat"><div className="messages-inner"><Row msg={MESSAGES.questionMention} /></div></Frame>
        <Frame label="A long comment, and a detail only you know" className="dl-chat"><div className="messages-inner"><Row msg={MESSAGES.questionLong} /></div></Frame>
        <Frame label="Pull request" className="dl-chat"><div className="messages-inner"><Row msg={MESSAGES.questionPull} /></div></Frame>
        <Frame label="Sent, 👍 and a reminder" className="dl-chat"><div className="messages-inner"><Row msg={MESSAGES.questionSent} onOpenThread={noop} /><Row msg={MESSAGES.questionSent} /></div></Frame>
      </Section>

      <Section title="Triage" note="com.construct.triage: one Linear issue to decide on, all plain text. States differ by shape and lightness, not colour. With a stored change Apply makes it; without one the changes can be ticked as a preview that sends nothing. A draft comment can only be copied.">
        <Frame label="With a change" className="dl-chat"><div className="messages-inner"><Row msg={MESSAGES.triage} /></div></Frame>
        <Frame label="Picking changes (not connected)" className="dl-chat"><div className="messages-inner"><Row msg={MESSAGES.triagePreview} /></div></Frame>
        <Frame label="Nothing to apply" className="dl-chat"><div className="messages-inner"><Row msg={MESSAGES.triageNoChange} /></div></Frame>
        {TRIAGE_STATES.map((state) => (
          <Frame key={state.step} label={state.step} className="dl-chat">
            <div className="messages-inner"><TriageCard triage={{ ...TRIAGE, checks: [], adds: undefined, draft: undefined }} state={state} onApply={noop} /></div>
          </Frame>
        ))}
      </Section>

      <Section title="Accordion" note="com.construct.threads: a title and summary that open into the full text.">
        <Frame className="dl-chat"><div className="messages-inner"><Row msg={MESSAGES.threads} /></div></Frame>
      </Section>

      <Section title="Agent activity" note="Above the composer while a run is on: thinking, then the tool in flight.">
        <Frame className="dl-footer">
          <AgentActivityBar run={{ phase: 'thinking', label: 'Thinking', startedAt: NOW - 4_000, lastSignalAt: NOW }} botTyping onLiveChange={noop} />
        </Frame>
        <Frame className="dl-footer">
          <AgentActivityBar run={{ phase: 'working', label: 'Running', detail: 'npm run build', startedAt: NOW - 73_000, lastSignalAt: NOW }} botTyping={false} onLiveChange={noop} />
        </Frame>
      </Section>

      <Section title="Answer lists" note="[[…]] options: open; answered (collapses to the pick); passed by (fades). Letter keys pick when the composer is not focused.">
        <Frame label="Open" className="dl-chat"><div className="messages-inner"><Row msg={MESSAGES.choicesOpen} choiceOpen /></div></Frame>
        <Frame label="Answered" className="dl-chat"><div className="messages-inner"><Row msg={MESSAGES.choicesPicked} choiceOpen={false} choicePicked="Prep a checklist for the uhubctl udev setup" /></div></Frame>
        <Frame label="Passed over, still tappable" className="dl-chat"><div className="messages-inner"><Row msg={MESSAGES.choicesFaded} choiceOpen={false} /></div></Frame>
      </Section>

      <Section title="Forms" note="```form blocks: pick any, then Submit. Same rows as the answer lists.">
        <Frame label="Open" className="dl-chat"><div className="messages-inner"><Row msg={MESSAGES.formOpen} /></div></Frame>
        <Frame label="Answered" className="dl-chat"><div className="messages-inner"><Row msg={MESSAGES.formDone} formAnswer={'Links\nPlaces'} /></div></Frame>
      </Section>

      <Section title="Log request" note="```log-request blocks: one tap sends this device's connection log, shown folded.">
        <Frame label="Open" className="dl-chat"><div className="messages-inner"><Row msg={MESSAGES.logRequest} /></div></Frame>
        <Frame label="Shared" className="dl-chat"><div className="messages-inner"><Row msg={MESSAGES.logRequest} formAnswer="Shared" /><Row msg={MESSAGES.sharedLog} /></div></Frame>
      </Section>

      <Section title="Approval bar" note="Stands in for the pills while an agent waits on a tool approval.">
        <Frame className="dl-footer">
          <ApprovalBar
            card={{ tool: 'Bash', target: 'git push origin main', reason: 'Pushes to the shared main branch', explanation: 'Push the merged fix to main and wait for the deploy' }}
            approve="Approve"
            deny="Deny"
            always="Always allow"
            auto="Approve + auto"
            onAnswer={async () => true}
            onView={noop}
          />
        </Frame>
      </Section>

      <Section title="Pills" note="Saved replies above the composer; bot commands like !model stay pills. In the thread of a question card: what you may want to ask the bot about it.">
        <Frame className="dl-footer">
          <div className="pills">
            <button className="pill pill-action">Opus 5.5</button>
            <button className="pill">!stop</button>
            <button className="pill">!continue</button>
            <button className="pill">deploy</button>
            <button className="pill pill-add">+</button>
          </div>
        </Frame>
      </Section>

      <Section title="Room panel" note="The side panel's first tab: an alert when the agent needs you (an approval, a usage-limit pause), the model and the topic, its plan (construct-plan), the issue it is working on, and the newest things it made. An approval mid-plan, a longer plan with the issue read from the room name, a pause, and an empty room.">
        {OVERVIEW_SAMPLES.map((overview, i) => (
          <Frame key={i} className="dl-shared">
            <RoomSidebar
              media={SHARED}
              mediaUrls={SHARED_URLS}
              hasMore={false}
              loadingMore={false}
              onLoadMore={noop}
              onJump={noop}
              onOpenImage={noop}
              onClose={noop}
              tab="room"
              onTab={noop}
              openArtifact={null}
              onOpenArtifact={noop}
              browserUrl={null}
              onBrowserUrl={noop}
              linearSample={LINEAR_SAMPLE}
              overview={overview}
              details={i < 2 && <RoomDetails model="claude-opus-5-5" topic="agent/room-status" onModel={noop} />}
            />
          </Frame>
        ))}
      </Section>

      <Section title="Shared panel" note="Links, images, files, places, Linear issues and projects and PRs from the loaded messages: with Linear's details, and without them (no key, or Linear down).">
        <Frame className="dl-shared">
          <RoomSidebar
            media={SHARED}
            mediaUrls={SHARED_URLS}
            hasMore
            loadingMore={false}
            onLoadMore={noop}
            onJump={noop}
            onOpenImage={noop}
            onClose={noop}
            tab="shared"
            onTab={noop}
            openArtifact={null}
            onOpenArtifact={noop}
            browserUrl={null}
            onBrowserUrl={noop}
            linearSample={LINEAR_SAMPLE}
          />
        </Frame>
        <Frame className="dl-shared">
          <RoomSidebar
            media={SHARED}
            mediaUrls={SHARED_URLS}
            hasMore
            loadingMore={false}
            onLoadMore={noop}
            onJump={noop}
            onOpenImage={noop}
            onClose={noop}
            tab="shared"
            onTab={noop}
            openArtifact={null}
            onOpenArtifact={noop}
            browserUrl={null}
            onBrowserUrl={noop}
            linearSample={{ issues: {}, projects: {} }}
          />
        </Frame>
      </Section>

      <Section title="Artifacts panel" note="Pages agents published to claude.ai: the list, and one opened (here without an in-app copy).">
        <Frame className="dl-shared">
          <RoomSidebar
            media={SHARED}
            mediaUrls={SHARED_URLS}
            hasMore={false}
            loadingMore={false}
            onLoadMore={noop}
            onJump={noop}
            onOpenImage={noop}
            onClose={noop}
            tab="artifacts"
            linearSample={LINEAR_SAMPLE}
            onTab={noop}
            openArtifact={null}
            onOpenArtifact={noop}
            browserUrl={null}
            onBrowserUrl={noop}
          />
        </Frame>
        <Frame className="dl-shared">
          <RoomSidebar
            media={SHARED}
            mediaUrls={SHARED_URLS}
            hasMore={false}
            loadingMore={false}
            onLoadMore={noop}
            onJump={noop}
            onOpenImage={noop}
            onClose={noop}
            tab="artifacts"
            linearSample={LINEAR_SAMPLE}
            onTab={noop}
            openArtifact={undefined}
            onOpenArtifact={noop}
            browserUrl={null}
            onBrowserUrl={noop}
          />
        </Frame>
      </Section>

      <Section title="Browser panel" note="A page beside the chat: empty, and a localhost address, which is the viewing device rather than the Pi.">
        {[null, 'http://localhost:5173/'].map((url) => (
          <Frame key={url ?? 'empty'} className="dl-shared">
            <RoomSidebar
              media={SHARED}
              mediaUrls={SHARED_URLS}
              hasMore={false}
              loadingMore={false}
              onLoadMore={noop}
              onJump={noop}
              onOpenImage={noop}
              onClose={noop}
              tab="browser"
              onTab={noop}
              openArtifact={null}
              onOpenArtifact={noop}
              browserUrl={url}
              onBrowserUrl={noop}
            />
          </Frame>
        ))}
      </Section>
    </div>
  )
}
