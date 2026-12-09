import type * as sdk from 'matrix-js-sdk'

// Who Jane can ask besides the room's own agent (BEN-394). Each is a Hermes
// expert with its own room on kafagoz.com; asking one posts Sinan's request
// there, exactly as ask_room does in the current room.

/** Jane's own room (BEN-396): every session's transcript lands here, and the
    Action Button's voice deep link opens voice mode here, whatever room the
    native side names. No agent of its own, so Jane asks the experts below. */
export const JANE_ROOM_ID = '!214_E1KapF3pMiGR6OiNjsAyL0Cr_0nlwrC7xit-4rI'

export interface VoiceAgent {
  id: 'colonist' | 'data' | 'scruffy'
  name: string
  roomId: string
  userId: string
  /** For Jane's instructions: what to send this agent. */
  owns: string
}

export const AGENTS: VoiceAgent[] = [
  {
    id: 'colonist', name: 'Colonist', roomId: '!OO5s9M-ABKpoVxJpQkGjjSOiL0XuH0tWgAGqpB0zR6c', userId: '@colonist:kafagoz.com',
    owns: "Sinan's job at Colonist: work Linear (inbox, triage, issues, changing an issue's status), GitHub PRs, work Discord, alerts, Sentry, New Relic, Metabase, meeting notes",
  },
  {
    id: 'data', name: 'Data', roomId: '!gAjbiJrgWD1u8mFrY7:kafagoz.com', userId: '@data:kafagoz.com',
    owns: 'his personal life: reminders and tasks (creating them too), calendar events (creating them too), notes, his mailbox, WhatsApp',
  },
  {
    id: 'scruffy', name: 'Scruffy', roomId: '!UCFzcurdYH9qKGbzpg:kafagoz.com', userId: '@scruffy:kafagoz.com',
    owns: 'the home: lights, AC, TV, music, sensors, who is home',
  },
]

/** Agents Sinan can reach from here: their room is joined, and it isn't this room. */
export function reachableAgents(client: sdk.MatrixClient, roomId: string): VoiceAgent[] {
  return AGENTS.filter((a) => a.roomId !== roomId && client.getRoom(a.roomId)?.getMyMembership() === 'join')
}

/** False for a room with nobody to answer: only Sinan and Jane (the Jane room). */
export function roomHasAgent(client: sdk.MatrixClient, roomId: string): boolean {
  const room = client.getRoom(roomId)
  if (!room) return true
  const me = client.getUserId()
  const others = room.getJoinedMembers().map((m) => m.userId).filter((u) => u !== me && u !== '@jane:kafagoz.com' && !u.startsWith('@sinan:'))
  return others.length > 0
}
