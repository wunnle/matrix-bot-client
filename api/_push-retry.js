/**
 * Second chances for an alert that never reached Apple (the Pi's internet drops
 * for a minute now and then). The homeserver has already had its 200 by then,
 * so nobody else would send it again.
 *
 * Held in memory: construct-api is one long-lived process, and a restart
 * inside the ten-minute window loses what was waiting. On Vercel a function is
 * frozen once it has answered, so nothing is queued there.
 */

/** Wait before each attempt, about ten minutes in all. */
export const RETRY_DELAYS_MS = [5_000, 20_000, 60_000, 3 * 60_000, 5 * 60_000];

/** Nothing came back, or Apple asked for later. Any other answer is final. */
export function isRetryable(r) {
  return !r.status || r.status === 429 || r.status >= 500;
}

const waiting = new Set(); // { roomId, pushkey, at, timer }

/**
 * Try `send` again until it gets a final answer or the delays run out.
 * `send()` resolves to an apnsSend result; `onDone(result, attempts)` runs once,
 * unless the room is read first (cancelRetries). `at` is when the message
 * arrived, which is what a later read of the room is compared with.
 */
export function retryLater({ roomId, pushkey, at = Date.now(), send, onDone }, delays = RETRY_DELAYS_MS) {
  if (process.env.VERCEL) return false;
  const job = { roomId, pushkey, at, timer: null };
  waiting.add(job);
  let attempt = 0;
  const next = () => {
    job.timer = setTimeout(async () => {
      attempt += 1;
      let r;
      try {
        r = await send();
      } catch (err) {
        r = { status: 0, body: String(err?.message ?? err) };
      }
      if (isRetryable(r) && attempt < delays.length) {
        // Read while this attempt was out: leave it.
        if (waiting.has(job)) next();
        return;
      }
      waiting.delete(job);
      try {
        await onDone(r, attempt);
      } catch (err) {
        console.error("push retry:", err?.message ?? err);
      }
    }, delays[attempt]);
    job.timer.unref?.();
  };
  next();
  return true;
}

/** A client is looking at these rooms: alerts still waiting for them, from
    before `seenAt`, are no longer news. Returns how many were dropped. */
export function cancelRetries(roomIds, seenAt = Date.now()) {
  let dropped = 0;
  for (const job of waiting) {
    if (job.at >= seenAt || !roomIds.includes(job.roomId)) continue;
    clearTimeout(job.timer);
    waiting.delete(job);
    dropped += 1;
    console.log(`push retry ${job.roomId}: ${String(job.pushkey).slice(0, 8)} dropped, room read`);
  }
  return dropped;
}
