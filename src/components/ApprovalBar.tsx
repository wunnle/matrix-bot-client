import { useEffect, useState } from 'react'
import type { ApprovalCard } from '../lib/approval'

/** How long a sent answer may go without the bar leaving before it can be given again. */
const UNLOCK_MS = 15_000

interface Props {
  card: ApprovalCard
  /** The exact labels the card offered — sent back verbatim, which is how the bot reads the answer. */
  approve: string
  deny?: string
  always?: string
  /** Hermes: approves this kind of command for the rest of the session. */
  session?: string
  /** Approves and turns on the room's auto mode, in one answer. */
  auto?: string
  /** Sends the answer; false when it could not be sent. */
  onAnswer: (label: string) => Promise<boolean>
  onView: () => void
}

/**
 * Stands in for the pill row while an approval card is the latest thing the
 * agent said: the decision you're being asked for, as buttons big enough to
 * hit without looking, instead of three pills among the room's own.
 *
 * Keyed by the card's event id by its parent, so a new card starts un-answered.
 */
export default function ApprovalBar({ card, approve, deny, always, session, auto, onAnswer, onView }: Props) {
  // Locked while an answer is on its way: the bar goes away when it lands. It
  // unlocks if the send fails, or if it went out and nothing came of it, so a
  // lost answer never leaves a spinner with no way to answer again.
  const [answered, setAnswered] = useState<string | null>(null)
  const [sent, setSent] = useState(false)
  const answer = async (label: string) => {
    if (answered) return
    setAnswered(label)
    if (await onAnswer(label)) setSent(true)
    else setAnswered(null)
  }
  useEffect(() => {
    if (!sent) return
    const timer = setTimeout(() => { setSent(false); setAnswered(null) }, UNLOCK_MS)
    return () => clearTimeout(timer)
  }, [sent])
  const detail = [card.agent && `${card.agent} subagent`, card.target, card.reason].filter(Boolean).join(' · ')

  return (
    <div className="approval-bar" role="group" aria-label={`Approve ${card.tool}?`}>
      <div className="approval-bar-head">
        <span className="approval-bar-icon" aria-hidden>
          <span className="material-symbols-outlined">lock</span>
        </span>
        <span className="approval-bar-title">
          <span className="approval-bar-tool">{card.tool}</span>
          {detail && <span className="approval-bar-target">{detail}</span>}
        </span>
        <button type="button" className="approval-bar-view" onMouseDown={(e) => e.preventDefault()} onClick={onView}>
          View
        </button>
      </div>
      {card.explanation && <p className="approval-bar-explanation">{card.explanation}</p>}
      <div className={`approval-bar-actions${deny ? '' : ' approval-bar-actions--single'}`}>
        {deny && (
          <button
            type="button"
            className="approval-bar-btn approval-bar-btn--deny"
            disabled={answered !== null}
            // Same as the pills: a tap must not move focus to or from the composer.
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => answer(deny)}
          >
            {answered === deny ? <span className="approval-bar-spinner" /> : deny}
          </button>
        )}
        <button
          type="button"
          className="approval-bar-btn approval-bar-btn--approve"
          disabled={answered !== null}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => answer(approve)}
        >
          {answered === approve
            ? <span className="approval-bar-spinner" />
            : <><span className="material-symbols-outlined" aria-hidden>check</span>{approve}</>}
        </button>
      </div>
      {always && (
        <button
          type="button"
          className="approval-bar-always"
          disabled={answered !== null}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => answer(always)}
        >
          {answered === always ? 'Allowing…' : `${always} ${card.tool} in this room`}
        </button>
      )}
      {session && (
        <button
          type="button"
          className="approval-bar-always"
          disabled={answered !== null}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => answer(session)}
        >
          {answered === session ? 'Allowing…' : 'Approve, and allow commands like this for the session'}
        </button>
      )}
      {auto && (
        <button
          type="button"
          className="approval-bar-always"
          disabled={answered !== null}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => answer(auto)}
        >
          {answered === auto ? 'Turning on auto mode…' : 'Approve and turn on auto mode'}
        </button>
      )}
    </div>
  )
}
