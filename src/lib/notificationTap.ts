/** Where a tapped notification leads: its room, or the thread its message is in. */
export function notificationUrl(roomId: string, threadId?: unknown): string {
  const thread = threadRoot(threadId)
  return `/rooms/${encodeURIComponent(roomId)}${thread ? `?thread=${encodeURIComponent(thread)}` : ''}`
}

/** A thread's root id as a push carries it, or nothing if it isn't one. */
export function threadRoot(value: unknown): string | undefined {
  return typeof value === 'string' && value.startsWith('$') && value.length <= 255 ? value : undefined
}

// On iOS one tap arrives twice: from the push plugin, with the whole payload,
// and as construct://room?room=…, which names only the room and may come
// second (after a cold start, much later). The first leaves the thread here for
// the link to pick up, or the link would take you back out to the room.
const TAP_TTL_MS = 60_000
let lastTap: { roomId: string; threadId: string; at: number } | null = null

export function noteTap(roomId: string, threadId?: unknown, now = Date.now()): void {
  const thread = threadRoot(threadId)
  lastTap = thread ? { roomId, threadId: thread, at: now } : null
}

/** The thread of the tap this room link belongs to. Good for one use. */
export function takeTapThread(roomId: string, now = Date.now()): string | undefined {
  const tap = lastTap
  lastTap = null
  return tap && tap.roomId === roomId && now - tap.at < TAP_TTL_MS ? tap.threadId : undefined
}
