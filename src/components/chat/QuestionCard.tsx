import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import AlertGlyph from '../AlertGlyph'
import { alertKind } from '../../lib/alerts'
import { copyTextToClipboard } from '../../lib/clipboard'
import { getClient } from '../../lib/matrix'
import { resolveMediaUrl } from '../../lib/mediaUrl'
import { hasBlank, type ConstructQuestion, type QuestionPicture } from '../../lib/question'
import { questionApi } from '../../lib/questionApi'
import { sanitizeHtml } from '../../lib/sanitizeHtml'
import { threadMd } from '../../lib/threadMarkdown'

const verb = (q: ConstructQuestion) => (q.asked.includes('?') ? 'asks' : 'wrote')

function From({ q, icon }: { q: ConstructQuestion, icon: string }) {
  return (
    <>
      <span className={`alert-row-icon alert-row-icon--${alertKind(q)}`} aria-hidden="true"><AlertGlyph kind={alertKind(q)} /></span>
      <span className="question-card-from">
        <span className="question-card-who">{q.who} {verb(q)}</span>
        <span className="question-card-where">{q.source}{q.where && ` · ${q.where}`}</span>
      </span>
      <span className="material-icons question-card-open" aria-hidden="true">{icon}</span>
    </>
  )
}

/** In the room: who asks what, and Copilot's take. A tap opens the thread, which has the rest. */
export function QuestionRow({ question: q, onOpen }: { question: ConstructQuestion, onOpen: () => void }) {
  return (
    <button type="button" className="question-card question-card--row" onClick={(e) => { e.stopPropagation(); onOpen() }}>
      <span className="question-card-head"><From q={q} icon="chevron_right" /></span>
      <span className="question-card-asked">{q.asked}</span>
      <span className="question-card-take">
        <span className="question-card-label">My take</span>
        <span className="question-card-verdict">{q.take}</span>
      </span>
      {q.sent && <span className="question-card-sent"><span className="material-icons" aria-hidden="true">check</span>Sent on {q.source}</span>}
    </button>
  )
}

function Picture({ picture, onOpen }: { picture: QuestionPicture, onOpen: (url: string, alt: string) => void }) {
  const [url, setUrl] = useState(picture.mxc.startsWith('data:') ? picture.mxc : '')
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    if (picture.mxc.startsWith('data:')) return
    let gone = false
    void resolveMediaUrl(getClient(), picture.mxc).then((u) => { if (!gone) { if (u) setUrl(u); else setFailed(true) } })
    return () => { gone = true }
  }, [picture.mxc])
  const alt = 'Picture in the question'
  if (failed) return <p className="question-card-note">The picture didn’t load. Open the original to see it.</p>
  return (
    <button type="button" className="question-card-picture" aria-label="Enlarge the picture" disabled={!url} onClick={() => onOpen(url, alt)}
      style={picture.w && picture.h ? { aspectRatio: `${picture.w} / ${picture.h}` } : undefined}>
      {url && <img src={url} alt={alt} />}
    </button>
  )
}

/** In the thread: what it is about, the question, what Copilot thinks, and the reply ready to edit and send. */
export function QuestionCard({ question: q, onOpenPicture }: { question: ConstructQuestion, onOpenPicture: (url: string, alt: string) => void }) {
  const [picked, setPicked] = useState(0)
  // Edits are kept per reply, so looking at another one loses nothing.
  const [edits, setEdits] = useState<Record<number, string>>({})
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
  return (
    <div className="question-card" onClick={(e) => e.stopPropagation()}>
      {q.url
        ? <a className="question-card-head" href={q.url} target="_blank" rel="noopener noreferrer"><From q={q} icon="open_in_new" /></a>
        : <div className="question-card-head"><From q={q} icon="" /></div>}

      {q.about && (
        <div className="question-card-about">
          <span className="question-card-label">What this is about</span>
          <p>{q.about}</p>
        </div>
      )}
      <div className="question-card-talk">
        {q.before && (
          <div className="question-card-before">
            <span className="question-card-label">{q.before.who === 'You' ? 'You wrote' : q.before.who}</span>
            <p>{q.before.text}</p>
          </div>
        )}
        <div>
          <span className="question-card-label">{q.who} {verb(q)}</span>
          <p className="question-card-asked">{q.asked}</p>
        </div>
        {q.pictures.map((p) => <Picture key={p.mxc} picture={p} onOpen={onOpenPicture} />)}
      </div>

      <div className="question-card-take">
        <span className="question-card-label">My take</span>
        <p className="question-card-verdict">{q.take}</p>
        {why && <div className="question-card-reasons bot-text bot-text-rich" dangerouslySetInnerHTML={{ __html: why }} />}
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
            <span className="question-card-label">Your reply to {q.who}</span>
            {q.replies.length > 1 && (
              <div className="question-card-options" role="group" aria-label="Replies">
                {q.replies.map((r, i) => (
                  <button key={i} type="button" aria-pressed={i === picked} disabled={state === 'sending'} onClick={() => { setPicked(i); setError('') }}>{r.label}</button>
                ))}
              </div>
            )}
            <textarea ref={box} rows={1} value={text} aria-label={`Your reply to ${q.who}`} disabled={state === 'sending'}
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
