// Matrix replies: m.relates_to.m.in_reply_to plus the classic quote fallback in
// body. The fallback is not optional here: the Hermes Matrix adapter only reads
// what you replied to (reply_to_text, which becomes "[Replying to: …]" in the
// agent's turn) from a body that starts with "> ".

export interface ReplyRef {
  eventId: string
  /** From the fallback's "<@user:server>" pill, when the body carried one. */
  sender?: string
  /** The quoted text from the fallback, for a target outside the loaded window. */
  text?: string
}

/** The m.in_reply_to an event carries, ignoring a thread's falling-back one. */
export function inReplyToId(content: Record<string, any> | undefined): string | undefined {
  const rel = content?.['m.relates_to']
  if (!rel || typeof rel !== 'object') return undefined
  // A threaded message points m.in_reply_to at the thread root only so that
  // thread-unaware clients show something; it is not a reply to that message.
  if (rel.rel_type === 'm.thread' && rel.is_falling_back) return undefined
  const id = rel['m.in_reply_to']?.event_id
  return typeof id === 'string' && id ? id : undefined
}

/** The body you send: every line of the quoted message prefixed "> ", the
 *  first carrying its sender, then a blank line and your text. */
export function replyFallbackBody(targetSender: string, targetBody: string, text: string): string {
  const lines = targetBody.split('\n')
  const quoted = lines.map((line, i) => (i === 0 ? `> <${targetSender}> ${line}` : `> ${line}`))
  return `${quoted.join('\n')}\n\n${text}`
}

const PILL = /^> <(@[^>\s]+)> ?(.*)$/

/** Splits a reply's body into the quote fallback and what was actually said.
 *  Bodies without a leading quote come back unchanged with no quote. */
export function splitReplyFallback(body: string): { body: string, quote?: { sender?: string, text: string } } {
  if (!body.startsWith('> ')) return { body }
  const lines = body.split('\n')
  let i = 0
  const quoted: string[] = []
  let sender: string | undefined
  for (; i < lines.length; i++) {
    const line = lines[i]
    if (!(line.startsWith('> ') || line === '>')) break
    let content = line === '>' ? '' : line.slice(2)
    if (i === 0) {
      const m = PILL.exec(line)
      if (m) { sender = m[1]; content = m[2] }
    }
    quoted.push(content)
  }
  // The blank line that separates the quote from the reply.
  if (i < lines.length && lines[i] === '') i++
  return { body: lines.slice(i).join('\n'), quote: { sender, text: quoted.join('\n').trim() } }
}

/** Drops the <mx-reply> block a rich reply starts with. */
export function stripReplyHtml(html: string): string {
  return html.replace(/^\s*<mx-reply>[\s\S]*?<\/mx-reply>/i, '')
}
