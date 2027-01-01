import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import AlertGlyph from '../AlertGlyph'
import { alertKind } from '../../lib/alerts'
import { copyTextToClipboard } from '../../lib/clipboard'
import { getClient } from '../../lib/matrix'
import { resolveMediaUrl } from '../../lib/mediaUrl'
import { askedAt, blankAt, hasBlank, markMe, opening, type ConstructQuestion, type QuestionPicture } from '../../lib/question'
import { questionActs, useQuestionTaps } from '../../lib/questionActs'
import { sanitizeHtml } from '../../lib/sanitizeHtml'
import { threadMd } from '../../lib/threadMarkdown'

const KIND = { replied: 'replied to you', mentioned: 'mentioned you', asked: 'asked you' }
const ALT = 'Picture in the comment'
const html = (markdown: string) => sanitizeHtml(threadMd.parse(markdown, { async: false, breaks: true }) as string)

/** Linear's own signs: told apart by shape, with the colour as an extra. */
function StateIcon({ q }: { q: ConstructQuestion }) {
  const type = q.source === 'Linear' ? q.state?.type : undefined
  const color = q.state?.color ?? 'currentColor'
  const ring = (dash?: string) => <circle cx="9" cy="9" r="7" fill="none" stroke={color} strokeWidth="2" strokeDasharray={dash} />
  const line = { fill: 'none', stroke: 'var(--bg-hover)', strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round' } as const
  return (
    <span className="question-state" aria-hidden="true">
      {!type
        ? q.source === 'Linear' ? <span className="material-symbols-outlined">description</span> : <AlertGlyph kind={alertKind(q)} size={15} />
        : (
          <svg viewBox="0 0 18 18">
            {type === 'triage' ? <><circle cx="9" cy="9" r="8" fill={color} /><path d="M5 9h8M7 6.8 4.8 9 7 11.2M11 6.8 13.2 9 11 11.2" {...line} /></>
              : type === 'completed' ? <><circle cx="9" cy="9" r="8" fill={color} /><path d="m5.6 9.2 2.4 2.4 4.5-5" {...line} /></>
              : type === 'canceled' || type === 'duplicate' ? <><circle cx="9" cy="9" r="8" fill={color} /><path d="m6.4 6.4 5.2 5.2M11.6 6.4l-5.2 5.2" {...line} /></>
              : type === 'started' ? <>{ring()}<path d="M9 5a4 4 0 0 1 0 8z" fill={color} /></>
              : type === 'backlog' ? ring('2.4 2')
              : ring()}
          </svg>
        )}
    </span>
  )
}

function useMedia(mxc?: string, size?: number) {
  const direct = mxc?.startsWith('data:') ? mxc : ''
  const [got, setGot] = useState<{ mxc: string; url: string | null }>()
  useEffect(() => {
    if (!mxc || direct) return
    let gone = false
    void resolveMediaUrl(getClient(), mxc, size, size, size ? 'crop' : undefined).then((url) => { if (!gone) setGot({ mxc, url: url || null }) })
    return () => { gone = true }
  }, [mxc, direct, size])
  const url = direct || (got && got.mxc === mxc ? got.url : undefined)
  return { url: url || '', failed: url === null }
}

function Who({ q }: { q: ConstructQuestion }) {
  const { url } = useMedia(q.avatar, 96)
  return (
    <span className="question-who">
      <span className="question-avatar" style={!url && q.avatarColor ? { background: q.avatarColor } : undefined} aria-hidden="true">
        {url ? <img src={url} alt="" /> : q.initials}
      </span>
      <span><b>{q.who}</b> {KIND[q.kind]}{q.at !== undefined && ` · ${askedAt(q.at)}`}</span>
    </span>
  )
}

function Thumb({ picture }: { picture: QuestionPicture }) {
  const { url } = useMedia(picture.mxc)
  return <span className="question-thumb">{url && <img src={url} alt={ALT} />}</span>
}

/** In the room: the question in a card, the answer hanging off it. A tap opens the thread. */
export function QuestionRow({ question: q, onOpen }: { question: ConstructQuestion, onOpen: () => void }) {
  const { reply } = useQuestionTaps(q.id)
  const step = q.sent ? 'sent' : reply?.step
  return (
    <button type="button" className="question question--row" onClick={(e) => { e.stopPropagation(); onOpen() }}>
      <span className="question-card">
        <span className="question-head"><StateIcon q={q} /><span>{q.title}</span></span>
        <span className="question-body">
          <Who q={q} />
          <span className="question-line"><span className="question-asked">{q.asked}</span>{q.pictures[0] && <Thumb picture={q.pictures[0]} />}</span>
        </span>
      </span>
      <span className="question-tail">
        <svg viewBox="0 0 22 30" aria-hidden="true"><path d="M2 0v12a8 8 0 0 0 8 8h10" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" /></svg>
        <span>{step === 'sent' ? `✓ Sent on ${q.source}` : step === 'waiting' || step === 'sending' ? `Sending to ${q.source}…` : step === 'failed' ? 'Your reply was not sent' : q.take}</span>
        <span className="material-icons" aria-hidden="true">chevron_right</span>
      </span>
    </button>
  )
}

function Picture({ picture, onOpen }: { picture: QuestionPicture, onOpen: (url: string, alt: string) => void }) {
  const { url, failed } = useMedia(picture.mxc)
  if (failed) return <p className="question-note">The picture didn’t load. Open the original to see it.</p>
  return (
    <button type="button" className="question-picture" aria-label="Enlarge the picture" disabled={!url} onClick={() => onOpen(url, ALT)}
      style={picture.w && picture.h ? { aspectRatio: `${picture.w} / ${picture.h}` } : undefined}>
      {url && <img src={url} alt={ALT} />}
    </button>
  )
}

/** The whole comment, as its writer wrote it. */
function Words({ q }: { q: ConstructQuestion }) {
  const [all, setAll] = useState(false)
  const head = useMemo(() => opening(q), [q])
  const shown = useMemo(() => markMe(html(all || !head ? q.full : head), q.me), [q, head, all])
  return (
    <>
      <div className="question-words bot-text bot-text-rich" dangerouslySetInnerHTML={{ __html: shown }} />
      {head && <button type="button" className="question-more" aria-expanded={all} onClick={() => setAll(!all)}>{all ? 'Show less' : 'Show all'}</button>}
    </>
  )
}

/** One reply to send with a tap, or to change first. */
function Reply({ q }: { q: ConstructQuestion }) {
  const { reply } = useQuestionTaps(q.id)
  const [draft, setDraft] = useState<string>()
  const [copied, setCopied] = useState(false)
  const box = useRef<HTMLTextAreaElement>(null)
  const editing = draft !== undefined

  useLayoutEffect(() => {
    const el = box.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${el.scrollHeight + 2}px`
  }, [draft])
  // Straight to what is missing: the blank, or else the end.
  useLayoutEffect(() => {
    const el = box.current
    if (!editing || !el) return
    el.focus()
    el.setSelectionRange(...(blankAt(el.value) ?? [el.value.length, el.value.length]))
  }, [editing])

  const sent = q.sent ?? (reply?.step === 'sent' ? reply.text : undefined)
  if (sent) return <div className="question-status" role="status"><div><b>✓ Sent on {q.source}</b><p>{sent}</p></div></div>
  if (reply && reply.step !== 'sent') {
    return (
      <div className="question-status" role={reply.step === 'failed' ? 'alert' : undefined}>
        <div>
          <b>{reply.step === 'waiting' ? `Sending to ${q.source} in ${reply.left}…` : reply.step === 'sending' ? `Sending to ${q.source}…` : 'Not sent'}</b>
          <p>{reply.text}</p>
          {reply.step === 'failed' && <p className="question-note">{reply.error}</p>}
        </div>
        {reply.step === 'waiting' && <button type="button" onClick={() => questionActs.undo(q.id)}>Undo</button>}
        {reply.step === 'failed' && (
          <span className="question-two">
            <button type="button" onClick={() => questionActs.reply(q.id, reply.text)}>Try again</button>
            <button type="button" onClick={() => { setDraft(reply.text); questionActs.undo(q.id) }}>Edit</button>
          </span>
        )}
      </div>
    )
  }
  if (!q.canSend && !q.url) return null

  const copy = (text: string) => { void copyTextToClipboard(text.trim()); setCopied(true); setDraft(undefined) }
  const label = <div className="question-label">{q.canSend ? `Reply to ${q.who} on ${q.source}` : copied ? `Copied. Paste it in ${q.source}.` : `Reply to ${q.who}: copies it and opens ${q.source}`}</div>
  if (editing) {
    const ready = !!draft.trim() && !hasBlank(draft)
    return (
      <div>
        {label}
        <textarea ref={box} rows={2} value={draft} aria-label={`Your reply to ${q.who}`} onChange={(e) => setDraft(e.target.value)} />
        <div className="question-two">
          {q.canSend || !ready
            ? <button type="button" className="question-main" disabled={!ready} onClick={() => { questionActs.reply(q.id, draft); setDraft(undefined) }}>{q.canSend ? 'Send' : `Copy and open ${q.source}`}</button>
            : <a className="question-main" href={q.url} target="_blank" rel="noopener noreferrer" onClick={() => copy(draft)}>Copy and open {q.source}</a>}
          <button type="button" onClick={() => setDraft(undefined)}>Cancel</button>
        </div>
        {!!draft.trim() && !ready && <p className="question-note">Fill in the [brackets] first.</p>}
      </div>
    )
  }
  const text = q.reply
  if (!text) return q.canSend ? <div className="question-chips"><button type="button" onClick={() => setDraft('')}>Write a reply</button></div> : null
  return (
    <div>
      {label}
      <div className="question-reply">
        {hasBlank(text)
          ? <button type="button" className="question-say" onClick={() => setDraft(text)}>{text}</button>
          : q.canSend
            ? <button type="button" className="question-say" onClick={() => questionActs.reply(q.id, text)}>{text}</button>
            : <a className="question-say" href={q.url} target="_blank" rel="noopener noreferrer" onClick={() => copy(text)}>{text}</a>}
        <button type="button" className="question-pen" aria-label="Edit before sending" onClick={() => setDraft(text)}><span className="material-symbols-outlined" aria-hidden="true">edit</span></button>
      </div>
    </div>
  )
}

function Actions({ q }: { q: ConstructQuestion }) {
  const taps = useQuestionTaps(q.id)
  const liked = taps.like?.on ?? q.liked, reminded = taps.remind?.on ?? q.reminded
  const error = taps.like?.error ?? taps.remind?.error
  return (
    <div className="question-acts">
      <Reply q={q} />
      {reminded && (
        <div className="question-status" role="status">
          <div><b>{taps.remind?.busy ? 'Setting a reminder…' : '✓ Reminder for the morning'}</b>{q.remind && <p>{q.remind}</p>}</div>
          {!taps.remind?.busy && <button type="button" onClick={() => void questionActs.remind(q.id, false)}>Undo</button>}
        </div>
      )}
      <div className="question-chips">
        {q.canReact && <button type="button" aria-pressed={liked} disabled={taps.like?.busy} onClick={() => void questionActs.like(q.id, !liked)}>{liked ? `✓ 👍 on ${q.who}’s comment` : '👍 React'}</button>}
        {!reminded && <button type="button" disabled={taps.remind?.busy} onClick={() => void questionActs.remind(q.id, true)}>Remind me</button>}
        {q.url && <a href={q.url} target="_blank" rel="noopener noreferrer">Open {q.source}</a>}
      </div>
      {error && <p className="question-note" role="alert">{error}</p>}
    </div>
  )
}

/** In the thread: the whole comment in the card; below it the answer, why, and what to do about it. */
export function QuestionCard({ question: q, onOpenPicture }: { question: ConstructQuestion, onOpenPicture: (url: string, alt: string) => void }) {
  const why = useMemo(() => (q.why ? html(q.why) : ''), [q.why])
  return (
    <div className="question" onClick={(e) => e.stopPropagation()}>
      <div className="question-card">
        <div className="question-top">
          <div className="question-meta"><StateIcon q={q} /><span>{[q.ref ?? q.source, q.state?.name, q.yours && 'yours', q.place].filter(Boolean).join(' · ')}</span></div>
          <div className="question-title">{q.title}</div>
        </div>
        <div className="question-body">
          <Who q={q} />
          {q.before && (
            <div className="question-before">
              {q.before.text ? <div className="question-clamp"><b>{q.before.who}:</b> {q.before.text}</div> : <b>{q.before.who}:</b>}
              {q.before.clip && <div>▶ {q.before.clip}</div>}
            </div>
          )}
          <Words q={q} />
          {q.pictures.map((p) => <Picture key={p.mxc} picture={p} onOpen={onOpenPicture} />)}
        </div>
      </div>
      <div className="question-answer">
        <p className="question-verdict">{q.take}</p>
        {why && <div className="question-why bot-text bot-text-rich" dangerouslySetInnerHTML={{ __html: why }} />}
      </div>
      <Actions q={q} />
    </div>
  )
}
