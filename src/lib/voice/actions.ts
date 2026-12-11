// Jane's own writes (BEN-395): mark a Discord alert done or pending, add or
// complete a Fastmail task, file a Linear issue. Small and exact, so she does them herself
// through the Pi (POST /voice-action, scripts/voice-actions.mjs) in a second
// instead of asking an agent for a minute.
//
// Discord marks run at once: they're small and undoable (Sinan's call). Tasks
// and issues are said back and confirmed out loud first. The first call only
// proposes: the app returns what to say and remembers the proposal. A second
// call with confirmed: true and the same arguments goes through only if
// Sinan has spoken since, and said yes. Pure, so the rules are tested in
// scripts/test-voice-actions.mjs; the network call is postAction in context.ts.

export const ACTION_TOOLS = ['discord_mark', 'create_task', 'complete_task', 'create_issue'] as const
export type ActionTool = (typeof ACTION_TOOLS)[number]

const CONFIRMED = {
  confirmed: {
    type: 'boolean',
    description: 'false the first time: the app answers with what to say back to Sinan. true only after he said yes to exactly that, with the same arguments.',
  },
}

export const actionToolDefs = [
  {
    type: 'function',
    name: 'discord_mark',
    description:
      "Mark a work Discord message from the discord briefing: done (handled, off every list: the home page, the morning card, the digests), pending (keep it for later), or undo either. Use the [id …] from read_briefing('discord'). Runs right away, no confirmation; it can be undone.",
    parameters: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'The message id, from "[id …]" in the discord briefing.' },
        action: { type: 'string', enum: ['done', 'pend', 'undone', 'unpend'], description: 'done; pend (keep as pending); undone or unpend take those back.' },
        about: { type: 'string', description: 'A few words naming it, as you described it to Sinan ("Marc\'s review request in v333").' },
      },
      required: ['id', 'action', 'about'],
    },
  },
  {
    type: 'function',
    name: 'create_task',
    description:
      'Add a task to his Fastmail tasks (what his phone shows as reminders). work: true puts it in the Colonist list, for work to-dos like reviewing a PR. Sinan confirms first.',
    parameters: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Short, in his words: "Review katan PR 25064".' },
        due: { type: 'string', description: 'Optional. YYYY-MM-DD, or YYYY-MM-DDTHH:MM in Istanbul time. Only if he gave a time.' },
        work: { type: 'boolean', description: 'true for a work task (Colonist list).' },
        note: { type: 'string', description: 'Optional detail or a link from the briefing.' },
        ...CONFIRMED,
      },
      required: ['title', 'confirmed'],
    },
  },
  {
    type: 'function',
    name: 'complete_task',
    description:
      "Mark one of his Fastmail tasks done. Use the [uid …] from read_briefing('tasks'). Sinan confirms first.",
    parameters: {
      type: 'object',
      properties: {
        uid: { type: 'string', description: 'The task uid, from "[uid …]" in the tasks briefing.' },
        about: { type: 'string', description: 'The task title as you said it to Sinan.' },
        ...CONFIRMED,
      },
      required: ['uid', 'about', 'confirmed'],
    },
  },
  {
    type: 'function',
    name: 'create_issue',
    description:
      'File an issue in his personal Linear team (BEN): his own software and home-automation projects, not work. Sinan confirms first.',
    parameters: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'The issue title.' },
        description: { type: 'string', description: 'Optional: what he said about it.' },
        ...CONFIRMED,
      },
      required: ['title', 'confirmed'],
    },
  },
]

export interface Proposal { key: string; kind: 'discord' | 'task' | 'complete_task' | 'issue'; payload: Record<string, unknown>; say: string; /** Said back and confirmed first (tasks and issues). */ confirm: boolean }

const s = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '')

/** The action a tool call asks for, or why it can't be one. */
export function proposalFor(tool: string, args: Record<string, unknown>): Proposal | { error: string } {
  if (tool === 'discord_mark') {
    const id = s(args.id, 40).replace(/^id\s*/i, '')
    const action = s(args.action, 10)
    if (!/^\d{5,25}$/.test(id)) return { error: 'id must be the number in "[id …]" from the discord briefing' }
    if (!['done', 'pend', 'undone', 'unpend'].includes(action)) return { error: 'action is done, pend, undone or unpend' }
    const about = s(args.about, 120) || 'that message'
    const verb = { done: 'mark as done', pend: 'keep as pending', undone: 'take the done back on', unpend: 'take off pending' }[action]
    const payload = { kind: 'discord', id, action }
    return { key: JSON.stringify(payload), kind: 'discord', payload, say: `${verb}: ${about}`, confirm: false }
  }
  if (tool === 'create_task') {
    const title = s(args.title, 200)
    if (!title) return { error: 'title is required' }
    const due = s(args.due, 30)
    const payload = { kind: 'task', title, ...(due ? { due } : {}), ...(args.work === true ? { work: true } : {}), ...(s(args.note, 2000) ? { note: s(args.note, 2000) } : {}) }
    return { key: JSON.stringify(payload), kind: 'task', payload, say: `add a ${args.work === true ? 'work ' : ''}task "${title}"${due ? `, due ${due}` : ''}`, confirm: true }
  }
  if (tool === 'complete_task') {
    const uid = s(args.uid, 200).replace(/^uid\s*/i, '')
    if (!/^[\w.@:+-]{6,200}$/.test(uid)) return { error: 'uid must be the value in "[uid …]" from the tasks briefing' }
    const about = s(args.about, 120) || 'that task'
    const payload = { kind: 'complete_task', uid }
    return { key: JSON.stringify(payload), kind: 'complete_task', payload, say: `mark the task done: ${about}`, confirm: true }
  }
  if (tool === 'create_issue') {
    const title = s(args.title, 200)
    if (!title) return { error: 'title is required' }
    const description = s(args.description, 4000)
    const payload = { kind: 'issue', title, ...(description ? { description } : {}) }
    return { key: JSON.stringify(payload), kind: 'issue', payload, say: `file a Linear issue "${title}"`, confirm: true }
  }
  return { error: `unknown tool ${tool}` }
}

const YES = /\b(yes|yeah|yep|yup|sure|ok|okay|correct|right|go ahead|do it|please|sounds good|perfect|exactly|evet|olur|tamam|tamamd[ıi]r|yap|aynen|peki|ta?bii|do[ğg]ru)\b/i
const NO = /\b(no|nope|nah|don'?t|do not|wait|stop|cancel|hold on|not yet|never ?mind|hay[ıi]r|yok|dur|iptal|vazge[çc]|yapma|bekle)\b/i

export type Gate =
  | { go: true }
  | { go: false; why: 'propose' | 'no_answer' | 'declined' | 'unclear' }

/**
 * May a confirmed call go through? `pending` is the last proposal and the
 * length of the transcript when it was made; `lines` is the transcript. His
 * answer is what he said after Jane spoke following the proposal (so a late
 * transcript of the request itself, "ok, create a task", can't count as the
 * yes). A different action, or no proposal, is a new proposal.
 */
export function gate(
  p: Proposal, confirmed: boolean, pending: { key: string; at: number } | null,
  lines: { who: string; text: string }[],
): Gate {
  if (!p.confirm) return { go: true }
  if (!confirmed || !pending || pending.key !== p.key) return { go: false, why: 'propose' }
  const asked = lines.findIndex((l, i) => i >= pending.at && l.who === 'grok' && l.text.trim())
  const since = asked < 0 ? [] : lines.slice(asked + 1).filter((l) => l.who === 'you' && l.text.trim())
  if (!since.length) return { go: false, why: 'no_answer' }
  const answer = since[since.length - 1].text.trim()
  if (NO.test(answer)) return { go: false, why: 'declined' }
  if (YES.test(answer)) return { go: true }
  return { go: false, why: 'unclear' }
}
