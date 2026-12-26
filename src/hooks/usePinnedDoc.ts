import { useCallback, useMemo, useSyncExternalStore } from 'react'
import * as sdk from 'matrix-js-sdk'
import { parseNeedsYou, type NeedsYou } from '../lib/needsYou'

/**
 * A Markdown document pinned to a room's side panel (Room tab), read-only.
 * Published as room state by scripts/construct-pin.mjs, which a file watcher
 * re-runs whenever the source file changes, so the panel always shows the
 * file as it is now. State, not a message: it never scrolls away.
 */
export const PINNED_DOC_EVENT = 'com.construct.pinned_doc'

export interface PinnedDoc {
  title: string
  markdown: string
  /** Epoch ms the file was last published. */
  updated: number
  /** The same content as a list to draw, when the publisher sent one. */
  needs?: NeedsYou
}

export function parsePinnedDoc(content: unknown, ts: number): PinnedDoc | null {
  const c = (content ?? {}) as Record<string, unknown>
  if (typeof c.markdown !== 'string' || !c.markdown.trim()) return null
  return {
    title: typeof c.title === 'string' && c.title.trim() ? c.title.trim() : 'Pinned',
    markdown: c.markdown,
    updated: typeof c.updated === 'number' ? c.updated : ts,
    needs: parseNeedsYou(c.needs),
  }
}

export function usePinnedDoc(client: sdk.MatrixClient, roomId: string): PinnedDoc | null {
  const subscribe = useCallback((onChange: () => void) => {
    const onState = (event: sdk.MatrixEvent) => {
      if (event.getRoomId() === roomId && event.getType() === PINNED_DOC_EVENT) onChange()
    }
    // On the client, not room.currentState (see useRoomStatus).
    client.on(sdk.RoomStateEvent.Events, onState)
    return () => { client.off(sdk.RoomStateEvent.Events, onState) }
  }, [client, roomId])
  const event = useSyncExternalStore(
    subscribe,
    () => client.getRoom(roomId)?.currentState.getStateEvents(PINNED_DOC_EVENT, '') ?? null,
  )
  return useMemo(() => (event ? parsePinnedDoc(event.getContent(), event.getTs()) : null), [event])
}
