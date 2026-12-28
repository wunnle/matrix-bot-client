import { useMemo, useState } from 'react'
import type * as sdk from 'matrix-js-sdk'
import JaneScreen from '../components/JaneScreen'
import { fakeCards } from './testJane'

// /?jane in dev: the Jane room's page (BEN-400) with fake cards and a fake
// room. Sending makes "Jane" answer after 2 s.

type Listener = () => void
interface FakeEvent { sender: string; body: string; ts: number }

function fakeClient(): sdk.MatrixClient {
  const events: FakeEvent[] = [
    { sender: '@jane:kafagoz.com', body: '🎙️ 09:02–09:08 · 5 min · from Jane', ts: Date.now() - 600_000 },
    { sender: '@me', body: 'Anything on Discord?', ts: Date.now() - 300_000 },
    { sender: '@jane:kafagoz.com', body: 'Two things need you:\n- **Dang** asks someone to take a PR review in [#v333](https://x).\n- Mo wants a call about the release.', ts: Date.now() - 290_000 },
  ]
  const listeners = new Set<Listener>()
  const fire = () => listeners.forEach((l) => l())
  const ev = (e: FakeEvent) => ({
    getType: () => 'm.room.message',
    isRedacted: () => false,
    getRelation: () => null,
    replacingEvent: () => null,
    getContent: () => (e.body.startsWith('🎙️') ? { body: e.body, 'com.construct.voice_log': true } : { body: e.body }),
    getSender: () => e.sender,
    getTs: () => e.ts,
  })
  const room = {
    getLiveTimeline: () => ({ getEvents: () => events.map(ev) }),
    on: (_: string, l: Listener) => listeners.add(l),
    off: (_: string, l: Listener) => listeners.delete(l),
  }
  return {
    getRoom: () => room,
    getUserId: () => '@me',
    sendMessage: async (_: string, c: { body: string }) => {
      events.push({ sender: '@me', body: c.body, ts: Date.now() })
      fire()
      setTimeout(() => { events.push({ sender: '@jane:kafagoz.com', body: `You said: ${c.body}`, ts: Date.now() }); fire() }, 2000)
      return { event_id: 'x' }
    },
  } as unknown as sdk.MatrixClient
}

export default function JaneHarness() {
  const client = useMemo(() => fakeClient(), [])
  const [talks, setTalks] = useState(0)
  const getCards = useMemo(() => async (section?: string) => fakeCards(Date.now()).filter((s) => !section || s.id === section), [])
  return (
    <div style={{ height: '100dvh', display: 'flex', flexDirection: 'column', background: '#222' }}>
      <div style={{ padding: 10, color: '#aaa', fontSize: 13 }}>Jane room header · mic taps: {talks}</div>
      <JaneScreen client={client} roomId="!jane" typing={false} onTalk={() => setTalks((n) => n + 1)} getCards={getCards} />
    </div>
  )
}
