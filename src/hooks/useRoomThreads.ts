import { useEffect, useMemo, useSyncExternalStore } from 'react'
import * as sdk from 'matrix-js-sdk'
import { RoomThreads } from '../lib/roomThreads'

/** The room's threads, kept current. Call it before anything that reads the
 *  timeline: `version` says when what they hold has changed. */
export function useRoomThreads(client: sdk.MatrixClient, roomId: string, userId: string, isActive: boolean): { threads: RoomThreads, version: number } {
  const threads = useMemo(() => new RoomThreads(client, roomId, userId), [client, roomId, userId])
  useEffect(() => threads.start(), [threads])
  // Only for a room you look at: the others stay as quiet as they were.
  useEffect(() => { if (isActive) threads.list() }, [threads, isActive])
  const version = useSyncExternalStore(threads.subscribe, threads.getVersion)
  return { threads, version }
}
