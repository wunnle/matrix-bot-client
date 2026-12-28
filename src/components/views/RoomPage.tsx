import type { MatrixClient } from 'matrix-js-sdk'
import type { RoomViewKind } from '../../lib/roomView'
import { useWatchlist } from '../../hooks/useWatchlist'
import WatchlistView from './WatchlistView'
import JaneScreen from '../JaneScreen'

function WatchlistPage({ client, roomId }: { client: MatrixClient, roomId: string }) {
  const { items, status, act } = useWatchlist(client, roomId)
  return <WatchlistView items={items} status={status} onAction={act} />
}

interface Props {
  kind: RoomViewKind
  client: MatrixClient
  roomId: string
  /** The room's bot is typing. */
  typing: boolean
  /** Open voice mode in this room (made inside the tap). */
  onTalk: () => void
}

/** The page for a room's view kind. One entry per kind in ROOM_VIEW_KINDS. */
export default function RoomPage({ kind, client, roomId, typing, onTalk }: Props) {
  switch (kind) {
    case 'watchlist': return <WatchlistPage client={client} roomId={roomId} />
    case 'jane': return <JaneScreen client={client} roomId={roomId} typing={typing} onTalk={onTalk} />
  }
}
