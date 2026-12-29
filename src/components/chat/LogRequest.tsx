import { useEffect, useState } from 'react'

// An agent's ```log-request: why it wants the log, and one button that sends
// this device's. Styled as a form with nothing to tick.
export function LogRequestCard({ reason, shared, onShare }: {
  reason: string
  shared: boolean
  onShare: () => void
}) {
  // As in FormCard: locked from the tap until the message comes back, and
  // open again if it never does.
  const [sentAt, setSentAt] = useState(0)
  useEffect(() => {
    if (!sentAt || shared) return
    const t = setTimeout(() => setSentAt(0), 15_000)
    return () => clearTimeout(t)
  }, [sentAt, shared])
  return (
    <div className="msg-form" onClick={(e) => e.stopPropagation()}>
      <div className="msg-form-question">{reason}</div>
      <div className="msg-form-description">Sends this device's connection log to this room: errors, app starts and screen activity. No messages or room names.</div>
      {shared || sentAt > 0
        ? <div className="msg-form-status">{shared ? 'Log shared' : 'Sending…'}</div>
        : (
          <button
            type="button"
            className="msg-form-submit"
            onClick={() => { setSentAt(Date.now()); onShare() }}
          >
            Share log
          </button>
        )}
    </div>
  )
}

/** Your message carrying the log: a line that opens to the text. */
export function SharedLog({ text }: { text: string }) {
  return (
    <details className="shared-log">
      <summary>Connection log, {Math.max(1, Math.round(text.length / 1024))} KB</summary>
      <pre>{text}</pre>
    </details>
  )
}
