import { useEffect, useState } from 'react'
import * as sdk from 'matrix-js-sdk'
import { BROWSER_HOME_EVENT, parseBrowserPage, type ConstructBrowserPage } from '../lib/browserPage'

/**
 * The room's home page (`com.construct.browser` room state), read while
 * rendering so it belongs to the room being rendered, never the one before.
 * Re-renders when that state changes or the room arrives.
 */
export function useRoomHomePage(client: sdk.MatrixClient, roomId: string): ConstructBrowserPage | undefined {
  const [, setVersion] = useState(0)
  useEffect(() => {
    const bump = () => setVersion((v) => v + 1)
    // On the next tick: RoomStateEvent.Events can fire before currentState
    // holds the new event.
    const onState = (ev: sdk.MatrixEvent) => {
      if (ev.getRoomId() === roomId && ev.getType() === BROWSER_HOME_EVENT) setTimeout(bump, 0)
    }
    const onRoom = (r: sdk.Room) => { if (r.roomId === roomId) bump() }
    client.on(sdk.RoomStateEvent.Events, onState)
    client.on(sdk.ClientEvent.Room, onRoom)
    return () => {
      client.off(sdk.RoomStateEvent.Events, onState)
      client.off(sdk.ClientEvent.Room, onRoom)
    }
  }, [client, roomId])
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const content = client.getRoom(roomId)?.currentState.getStateEvents(BROWSER_HOME_EVENT as any, '')?.getContent()
  return parseBrowserPage(content)
}
