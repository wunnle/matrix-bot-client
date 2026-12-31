import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import AlertGlyph from '../AlertGlyph'
import { alertKind } from '../../lib/alerts'
import { copyTextToClipboard } from '../../lib/clipboard'
import { hasBlank, type ConstructQuestion } from '../../lib/question'
import { questionApi } from '../../lib/questionApi'
import { sanitizeHtml } from '../../lib/sanitizeHtml'
import { threadMd } from '../../lib/threadMarkdown'

/** A question to Sinan, what Copilot thinks, and the reply ready to edit and send. */
export function QuestionCard({ question: q }: { question: ConstructQuestion }) {
  const [picked, setPicked] = useState(0)
  // Edits are kept per reply, so looking at another one loses nothing.
  const [edits, setEdits] = useState<Record<number, string>>({})
  const [open, setOpen] = useState(false)
  const [state, setState] = useState<'idle' | 'sending' | 'copied'>('idle')
  const [error, setError] = useState('')
  const [sentHere, setSentHere] = useState('')
  const box = useRef<HTMLTextAreaElement>(null)

  const sent = q.sent ?? sentHere
  const text = edits[picked] ?? q.replies[picked]?.text ?? ''
  const why = useMemo(() => (q.why ? sanitizeHtml(threadMd.parse(q.why, { async: false }) as string) : ''), [q.why])

  useLayoutEffect(() => {
    const el = box.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${el.scrollHeight + 2}px`
  }, [text, sent])

  const send = async () => {
    setState('sending')
    setError('')
    const r = await questionApi.send(q.id, text.trim())
    setState('idle')
    if (r.ok) setSentHere(text.trim())
    else setError(r.error ?? 'It was not sent.')
  }
  const copy = () => {
    void copyTextToClipboard(text.trim())
    setState('copied')
    window.setTimeout(() => setState((s) => (s === 'copied' ? 'idle' : s)), 2000)
  }

  const blank = hasBlank(text)
  const head = (
    <>
      <span className={`alert-row-icon alert-row-icon--${alertKind(q)}`} aria-hidden="true"><AlertGlyph kind={alertKind(q)} /></span>
      <span className="question-card-from">
        <span className="question-card-who">{q.who} {q.asked.includes('?') ? 'asks' : 'wrote'}</span>
        <span className="question-card-where">{q.source}{q.where && ` · ${q.where}`}</span>
      </span>
      {q.url && <span className="material-icons question-card-open" aria-hidden="true">open_in_new</span>}
    </>
  )
  return (
    <div className="question-card" onClick={(e) => e.stopPropagation()}>
      {q.url
        ? <a className="question-card-head" href={q.url} target="_blank" rel="noopener noreferrer">{head}</a>
        : <div className="question-card-head">{head}</div>}
      <p className="question-card-asked">{q.asked}</p>

      <div className="question-card-take">
        <span className="question-card-label">My take</span>
        <p className="question-card-verdict">{q.take}</p>
        {why && (
          <button type="button" className="question-card-why" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
            <span className="material-icons" aria-hidden="true">{open ? 'expand_less' : 'expand_more'}</span>
            {open ? 'Hide why' : 'Why'}
          </button>
        )}
        {open && <div className="question-card-reasons bot-text bot-text-rich" dangerouslySetInnerHTML={{ __html: why }} />}
      </div>

      {sent
        ? (
          <div className="question-card-reply">
            <span className="question-card-sent"><span className="material-icons" aria-hidden="true">check</span>Sent on {q.source}</span>
            <p className="question-card-sent-text">{sent}</p>
          </div>
        )
        : q.replies.length > 0 && (
          <div className="question-card-reply">
            {q.replies.length > 1 && (
              <div className="question-card-options" role="group" aria-label="Replies">
                {q.replies.map((r, i) => (
                  <button key={i} type="button" aria-pressed={i === picked} disabled={state === 'sending'} onClick={() => { setPicked(i); setError('') }}>{r.label}</button>
                ))}
              </div>
            )}
            <textarea ref={box} rows={1} value={text} aria-label="Your reply" disabled={state === 'sending'}
              onChange={(e) => { setEdits((all) => ({ ...all, [picked]: e.target.value })); setError('') }} />
            <div className="question-card-actions">
              {q.canSend
                ? <button type="button" className="question-card-main" disabled={!text.trim() || blank || state === 'sending'} onClick={() => void send()}>
                    {state === 'sending' ? 'Sending…' : `Send on ${q.source}`}
                  </button>
                : q.url && <a className="question-card-main" href={q.url} target="_blank" rel="noopener noreferrer" onClick={copy}>Copy and open {q.source}</a>}
              {(q.canSend || !q.url) && <button type="button" className="question-card-copy" onClick={copy}>{state === 'copied' ? 'Copied' : 'Copy'}</button>}
            </div>
            <p className="question-card-note" role="status">{error || (blank ? 'Fill in the [brackets] first.' : '')}</p>
          </div>
        )}
    </div>
  )
}
