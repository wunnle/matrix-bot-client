import type { ReactNode } from 'react'
import { formatModel } from '../lib/modelLabel'

/** The side panel's room facts, kept out of the chat header: the model, which
 *  is also its picker's button, and the room's topic. */
export default function RoomDetails({ model, topic, menu, onModel }: {
  model: string | null
  topic?: string | null
  /** The model picker, while it is open. */
  menu?: ReactNode
  onModel: () => void
}) {
  if (!model && !topic) return null
  return (
    <section className="room-sidebar-section room-details">
      {model && (
        <div className="room-details-row">
          <span className="room-details-label">Model</span>
          <div className="model-menu-anchor">
            <button
              type="button"
              className={`room-details-model${menu ? ' room-details-model--open' : ''}`}
              title={`Model: ${model} — tap to switch`}
              aria-haspopup="menu"
              aria-expanded={!!menu}
              onClick={onModel}
            >
              <span className="room-details-model-name">{formatModel(model)}</span>
              <span className="material-icons" aria-hidden>expand_more</span>
            </button>
            {menu}
          </div>
        </div>
      )}
      {topic && (
        <div className="room-details-row">
          <span className="room-details-label">About</span>
          <span className="room-details-value">{topic}</span>
        </div>
      )}
    </section>
  )
}
