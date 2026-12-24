import { useEffect, useState } from 'react'
import { shortAgo } from '../../lib/threads'

interface Props {
  count: number
  lastTs: number
  unread: boolean
  verdict?: string
  onOpen: () => void
}

/** Under a message with a thread: what came of it, and the way in. */
export function ThreadRow({ count, lastTs, unread, verdict, onOpen }: Props) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000)
    return () => clearInterval(timer)
  }, [])
  const replies = `${count} ${count === 1 ? 'reply' : 'replies'}`
  return (
    <button
      type="button"
      className={`thread-row${unread ? ' thread-row--unread' : ''}`}
      aria-label={`Open thread, ${replies}${unread ? ', unread' : ''}${verdict ? `: ${verdict}` : ''}`}
      onClick={onOpen}
    >
      <span className="material-symbols-outlined thread-row-icon" aria-hidden>forum</span>
      <span className="thread-row-text">
        {verdict && <span className="thread-row-verdict">{verdict}</span>}
        <span className="thread-row-meta">
          <span className="thread-row-count">{replies}</span> · {shortAgo(lastTs, Math.max(now, lastTs))}
        </span>
      </span>
      {unread && <span className="thread-row-dot" aria-hidden />}
      <span className="material-symbols-outlined thread-row-chevron" aria-hidden>chevron_right</span>
    </button>
  )
}
