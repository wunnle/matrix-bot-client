// How an agent asks for this device's connection log: a fenced block in its
// reply, rendered as a card with one button.
//   ```log-request
//   {"reason": "To see where the iPad's updates stopped"}
//   ```
// Nothing is read until you tap. The tap sends the log as an ordinary message,
// squeezed by lib/logDigest.ts, and tagged like a form's answer so the card
// closes. Text like ```form, so any agent can ask from a plain reply.
const FENCE = /```log-request[ \t]*\r?\n([\s\S]*?)```[ \t]*\r?\n?/
const HTML = /<pre><code class="language-log-request">[\s\S]*?<\/code><\/pre>\s*/
const MAX_REASON = 200

function parseReason(json: string): string | undefined {
  try {
    const reason = (JSON.parse(json) as { reason?: unknown } | null)?.reason
    return typeof reason === 'string' && reason.trim() ? reason.trim().slice(0, MAX_REASON) : undefined
  } catch { return undefined }
}

// The request in a message, and its body and HTML with the block taken out. A
// block that doesn't parse stays, so a mistake shows up as text.
export function extractLogRequest(body: string, html?: string) {
  const m = body.includes('```log-request') ? FENCE.exec(body) : null
  const reason = m ? parseReason(m[1]) : undefined
  if (!m || !reason) return { reason: undefined, body, html }
  return {
    reason,
    body: (body.slice(0, m.index) + body.slice(m.index + m[0].length)).trim(),
    html: html?.replace(HTML, ''),
  }
}

// Marks a message as a shared log, so it shows as one line you can open.
export const SHARED_LOG_KEY = 'com.construct.shared_log'
export const LOG_SHARED = 'Shared'
