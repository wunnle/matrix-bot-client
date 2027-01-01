import React from 'react'
import type { ConstructTriage, TriageApplyState, TriageCheckState } from '../../lib/triage'
import { applyTriage, setTriageFollow, useTriageApply, useTriageFollow } from '../../lib/triageAct'
import { copyTextToClipboard } from '../../lib/clipboard'

// Told apart by shape and lightness, never by colour: Sinan is colour blind.
const CHECKS: Record<TriageCheckState, { icon: string; label: string }> = {
  ok: { icon: 'check', label: 'OK' },
  warn: { icon: 'warning', label: 'Warning' },
  unknown: { icon: 'question_mark', label: 'Unknown' },
}

// How colonist-copilot's triage.mjs words the change that `adds` spells out.
const ADDS = 'add to description'

const Icon = ({ name }: { name: string }) => (
  <span className="material-symbols-outlined" aria-hidden="true">{name}</span>
)

function CopyDraft({ draft }: { draft: string }) {
  const [copied, setCopied] = React.useState(false)
  React.useEffect(() => {
    if (!copied) return
    const t = setTimeout(() => setCopied(false), 2000)
    return () => clearTimeout(t)
  }, [copied])
  return (
    <button type="button" className="triage-btn triage-btn--small" onClick={() => { void copyTextToClipboard(draft); setCopied(true) }}>
      <Icon name={copied ? 'check' : 'content_copy'} />
      {copied ? 'Copied' : 'Copy'}
    </button>
  )
}

// What was ticked, kept while rows leave and re-enter the screen.
const picks = new Map<string, { off: number[], shown: boolean }>()

// A change with no stored proposal: try out picking what to apply. Nothing is
// sent, and the card says so before and after the tap.
function TriagePicks({ triage, change }: { triage: ConstructTriage, change: string[] }) {
  const key = JSON.stringify([triage.issue, change, triage.adds])
  const [{ off, shown }, set] = React.useState(() => picks.get(key) ?? { off: [], shown: false })
  const update = (next: { off: number[], shown: boolean }) => { picks.set(key, next); set(next) }
  const toggle = (i: number) => update({ off: off.includes(i) ? off.filter((o) => o !== i) : [...off, i], shown: false })
  const chosen = change.filter((_, i) => !off.includes(i))
  const addsAt = change.indexOf(ADDS)
  return (
    <div className="triage-section">
      <div className="triage-label">Changes to apply</div>
      <ul className="triage-picks">
        {change.map((c, i) => (
          <li key={i}>
            <label className="triage-pick">
              <input type="checkbox" checked={!off.includes(i)} onChange={() => toggle(i)} />
              <span>{c}</span>
            </label>
          </li>
        ))}
      </ul>
      {triage.adds && (
        <div className={`triage-quote${off.includes(addsAt) ? ' triage-quote--off' : ''}`}>
          <div className="triage-sublabel">{off.includes(addsAt) ? 'Not added to the description' : 'Adds to the description'}</div>
          {triage.adds}
        </div>
      )}
      <div className="triage-next">Untick what you don't want, then apply. Preview: Apply isn't connected to Linear yet.</div>
      <button type="button" className="triage-btn triage-btn--apply" disabled={!chosen.length || shown} onClick={() => update({ off, shown: true })}>
        {chosen.length ? <><Icon name="check" />Apply {chosen.length} of {change.length}</> : 'Nothing ticked'}
      </button>
      {shown && (
        <div className="triage-result" role="status">
          <Icon name="info" /><span><b>Preview only, nothing changed in Linear.</b> You picked: {chosen.join(' · ')}</span>
        </div>
      )}
    </div>
  )
}

// One Linear issue to decide on (com.construct.triage). Every string is plain
// text from elsewhere. Nothing here posts a comment: the draft is only copied.
export function TriageBlock({ triage }: { triage: ConstructTriage }) {
  return <TriageCard triage={triage} state={useTriageApply(triage.proposal)} onApply={applyTriage} />
}

/** The card itself, so the design library can show every state. */
export function TriageCard({ triage, state, onApply }: { triage: ConstructTriage, state: TriageApplyState, onApply: (proposal: string) => void }) {
  const { proposal, change } = triage
  const follow = useTriageFollow()
  const applied = state.step === 'applied'
  const preview = !proposal && change
  const next = applied ? 'Type next for the following issue.'
    : proposal && change ? 'Apply makes all of these changes in Linear.'
      : preview ? undefined
        : triage.draft ? 'Nothing to apply. Post the comment in Linear if you agree, then type posted.'
          : 'Nothing to apply. Type next for the following issue.'
  // Clicks go on up: frameHandoff.ts has to see the link's on the Mac.
  return (
    <div className="triage-card">
      <div className="triage-header">
        <div className="triage-heading">
          <span className="triage-issue">{triage.issue}</span>
          <span className="triage-title">{triage.title}</span>
        </div>
        <a className="triage-btn triage-btn--small triage-btn--top" href={triage.url} target="_blank" rel="noopener noreferrer" aria-label={`Open ${triage.issue} in Linear`}><Icon name="open_in_new" />Linear</a>
      </div>
      {triage.facts && triage.facts.length > 0 && (
        <dl className="triage-facts">
          {triage.facts.map((f, i) => <div key={i}><dt>{f.label}</dt><dd>{f.text}</dd></div>)}
        </dl>
      )}
      <div className="triage-text">{triage.problem}</div>
      {triage.checks.length > 0 && (
        <ul className="triage-checks">
          {triage.checks.map((c, i) => (
            <li key={i} className={`triage-check triage-check--${c.state}`}>
              <span className="triage-check-icon" role="img" aria-label={CHECKS[c.state].label}><Icon name={CHECKS[c.state].icon} /></span>
              <span className="triage-check-text"><b>{c.label}</b> {c.text}</span>
            </li>
          ))}
        </ul>
      )}
      <div className="triage-section">
        <div className="triage-label">Recommendation</div>
        <div className="triage-text triage-recommendation">{triage.recommendation}</div>
      </div>
      {preview && <TriagePicks triage={triage} change={change} />}
      {!preview && (change || triage.adds) && (
        <div className="triage-section">
          <div className="triage-label">{applied ? 'Changed' : 'Change'}</div>
          {change && (
            <ul className="triage-change">{change.map((c, i) => <li key={i}>{c}</li>)}</ul>
          )}
          {triage.adds && (
            <>
              <div className="triage-sublabel">{applied ? 'Added to the description' : 'Adds to the description'}</div>
              <div className="triage-quote">{triage.adds}</div>
            </>
          )}
        </div>
      )}
      {triage.draft && (
        <div className="triage-section">
          <div className="triage-label triage-label--row">Comment draft, for you to post <CopyDraft draft={triage.draft} /></div>
          <div className="triage-quote">{triage.draft}</div>
        </div>
      )}
      {next && <div className="triage-next">{next}</div>}
      <div className="triage-actions">
        <a className="triage-btn" href={triage.url} target="_blank" rel="noopener noreferrer"><Icon name="open_in_new" />Open in Linear</a>
        {proposal && change && !applied && (
          <button type="button" className="triage-btn triage-btn--apply" disabled={state.step === 'working'} onClick={() => onApply(proposal)}>
            {state.step === 'working'
              ? <><span className="triage-spinner" aria-hidden="true" />Applying…</>
              : <><Icon name={state.step === 'failed' ? 'refresh' : 'check'} />{state.step === 'failed' ? 'Try again' : 'Apply change'}</>}
          </button>
        )}
      </div>
      {applied && (
        <div className="triage-result triage-result--applied" role="status">
          <Icon name="check_circle" /><span><b>Applied</b>{state.what && ` ${state.what}`}</span>
        </div>
      )}
      {state.step === 'failed' && (
        <div className="triage-result triage-result--failed" role="alert">
          <Icon name="error" /><span><b>Didn't go through.</b> {state.error}</span>
        </div>
      )}
      <label className="triage-follow">
        <span><b>Follow along</b> Open each new card in Linear, on this device</span>
        <input type="checkbox" role="switch" className="triage-switch" checked={follow} onChange={(e) => setTriageFollow(e.target.checked)} />
      </label>
    </div>
  )
}
