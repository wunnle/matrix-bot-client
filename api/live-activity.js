/**
 * Live Activity push-token registry.
 *
 * ActivityKit mints a push token per Activity (not per device, and it rotates),
 * so the app registers one when it starts an activity and clears it when the
 * activity ends. matrix-push.js reads these to push updates into a running
 * Live Activity — which is the only way to update one while the app is
 * suspended.
 *
 * The token has to outlive the request that created it: the ask and the push
 * are separate stateless invocations, minutes apart. Storage is Matrix account
 * data rather than a blob/KV store — the homeserver is already this app's
 * source of truth and needs no separate vendor, quota, or billing. Both the
 * read and the write use MATRIX_ACCESS_TOKEN, so there is no cross-account
 * visibility question.
 *
 * Shape, under account data type `com.construct.live_activity`:
 *   { rooms: { "<roomId>": { token, ts } } }
 *
 * Auth: x-intent-secret header — never the URL or body. See _auth.js.
 */
import { apnsSendWithFallback, apnsConfigured, LIVE_ACTIVITY_TOPIC } from "./_apns.js";
import { authorized } from "./_auth.js";
import { cors } from "./_cors.js";
import { cancelRetries } from "./_push-retry.js";
import { ID_PATTERN, registerToken, forgetActivity, reconcile, listActivities } from "./_activities.js";

const HOMESERVER = process.env.MATRIX_HOMESERVER || "https://matrix-client.matrix.org";
const ACCESS_TOKEN = process.env.MATRIX_ACCESS_TOKEN;
const ACCOUNT_DATA_TYPE = "com.construct.live_activity";
/** Foreground heartbeats live in their own document, deliberately. Sharing the
    one above would mean a read-modify-write every 45s racing the token
    registry — last write wins, so a beat could silently drop a Live Activity
    token. Alone, it needs no merge: one small PUT, nothing else to lose. */
const PRESENCE_TYPE = "com.construct.presence";
/** Duplicate detection gets its own document too. The shared blob above is
    read-modify-written by several code paths, so a slow writer can put back a
    document it read earlier and resurrect old fields — which is exactly how the
    value this check depends on would go stale. One writer, one field, no merge. */
const LAST_EVENT_TYPE = "com.construct.last_event";
/** How many recent event ids the duplicate check keeps. A retry only has to be
    recognised for as long as its window lasts, and traffic in that window is a
    handful of messages, so this is sized for a busy burst rather than tuned. */
const SEEN_EVENT_LIMIT = 64;
/** Which APNs devices were alerted for which room, and when, so reading the
    room on another device can clear them (clearSeenElsewhere). Its own
    document for the same reason as the two above. Shape:
      { rooms: { "<roomId>": { "<apns token>": ts } } } */
const ALERTED_TYPE = "com.construct.alerted";
/** Older alerts aren't worth a silent push: iOS has usually grouped them away
    or you've cleared them by hand. */
const ALERTED_TTL_MS = 2 * 24 * 60 * 60 * 1000;

// Activities are short-lived; a token outliving this is stale and its pushes
// would be rejected by APNs anyway.
const TTL_MS = 60 * 60 * 1000;

/** The in-flight promise, not the resolved id: several readers now start at
    once, and caching only the answer meant each of them made its own whoami
    call on a cold invocation. Cleared on failure so an error isn't cached. */
let cachedUserId = null;
function userId() {
  if (cachedUserId) return cachedUserId;
  cachedUserId = (async () => {
    const r = await fetch(`${HOMESERVER}/_matrix/client/v3/account/whoami`, {
      headers: { Authorization: `Bearer ${ACCESS_TOKEN}` },
    });
    if (!r.ok) throw new Error(`whoami failed: ${r.status}`);
    return (await r.json()).user_id;
  })().catch((err) => {
    cachedUserId = null;
    throw err;
  });
  return cachedUserId;
}

async function accountDataUrl(type = ACCOUNT_DATA_TYPE) {
  return `${HOMESERVER}/_matrix/client/v3/user/${encodeURIComponent(await userId())}/account_data/${type}`;
}

/** The whole account-data blob. `{}` when unset — a 404 here just means nothing
    has ever registered. Besides `rooms` it carries `pushToStart` (device tokens
    that let the gateway *create* an activity, see startLiveActivityIfNeeded)
    and `started` (when we last did so per room). */
async function readBlob() {
  const r = await fetch(await accountDataUrl(), {
    headers: { Authorization: `Bearer ${ACCESS_TOKEN}` },
  });
  if (r.status === 404) return {};
  if (!r.ok) throw new Error(`read account data failed: ${r.status}`);
  const data = (await r.json()) ?? {};
  if (data.lastPush !== undefined) lastPushCache = data.lastPush;
  return data;
}

async function writeBlob(next) {
  const r = await fetch(await accountDataUrl(), {
    method: "PUT",
    headers: {
      Authorization: `Bearer ${ACCESS_TOKEN}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(next),
  });
  if (!r.ok) throw new Error(`write account data failed: ${r.status}`);
}

/** Live per-room update tokens, with expired entries dropped. */
async function readRooms() {
  const data = await readBlob();
  const rooms = data.rooms ?? {};
  const now = Date.now();
  return Object.fromEntries(
    Object.entries(rooms).filter(([, v]) => v?.token && now - (v.ts ?? 0) <= TTL_MS)
  );
}

let lastPushCache = null;
/** Read-modify-write: `rooms` is only one field of the blob, and blindly
    replacing the document would drop the push-to-start registrations. */
async function writeRooms(rooms, lastPush) {
  if (lastPush !== undefined) lastPushCache = lastPush;
  const blob = await readBlob();
  await writeBlob({ ...blob, rooms, lastPush: lastPushCache });
}

export default async function handler(req, res) {
  // The native app's presence heartbeat and Settings check call this
  // cross-origin; see _cors.js.
  if (cors(req, res)) return;
  if (!ACCESS_TOKEN) return res.status(500).json({ error: "server not configured" });
  if (!(await authorized(req))) return res.status(403).json({ error: "forbidden" });

  // Diagnostic: how many tokens are registered for a room. Counts only — token
  // values are credentials. Without this there is no way to tell a token that
  // never registered from a push that failed to deliver.
  if (req.method === "GET") {
    try {
      const rooms = await readRooms();
      const roomId = req.query?.roomId;
      // Without a roomId, list which rooms actually hold a token. A token
      // registered under a different room id than the one being queried looks
      // identical to no registration at all.
      if (!roomId) {
        // Counts only — token values are credentials. pushToStart tells a
        // device that never registered apart from one whose start push failed.
        const blob = await readBlob();
        return res.status(200).json({
          rooms: Object.entries(rooms).map(([id, v]) => ({ roomId: id, ageMs: Date.now() - (v.ts ?? 0) })),
          pushToStartTokens: Object.keys(blob.pushToStart ?? {}).length,
          // Age matters as much as the count: a token re-registered seconds ago
          // means the app is observing, while a stale one means we're pushing
          // at a registration the current install has replaced.
          pushToStartAgeMs: Object.values(blob.pushToStart ?? {}).map((ts) => Date.now() - ts),
          started: Object.entries(blob.started ?? {}).map(([id, ts]) => ({ roomId: id, ageMs: Date.now() - ts })),
          lastStart: blob.lastStart ?? null,
          lastNotify: blob.lastNotify ?? null,
          lastPush: lastPushCache,
          // The Live Activity channel's registry (_activities.js). No tokens.
          channel: await listActivities().catch((err) => ({ error: String(err?.message || err) })),
          // Pushkeys are credentials — only their tail is shown, which is
          // enough to tell two clients apart.
          activeClients: (await activeClients(75_000)).map((c) => ({
            client: c.pushkey
              ? `…${c.pushkey.slice(-8)}`
              : c.native ? "native (no push yet)" : "web (no push)",
            viewingRoom: c.roomId,
            ageMs: Date.now() - c.ts,
          })),
        });
      }
      return res.status(200).json({ roomId, count: rooms[roomId] ? 1 : 0 });
    } catch (err) {
      return res.status(200).json({ error: String(err?.message || err) });
    }
  }

  if (req.method !== "POST") return res.status(405).end();

  const { roomId, token, action } = req.body || {};

  // Push-to-start token (iOS 17.2+). Unlike the others this is per *device*,
  // not per room — it's what lets the gateway create an activity for a room the
  // app has never opened. Registered before any room exists, so it must be
  // handled ahead of the roomId check.
  if (action === "push-to-start") {
    if (!token) return res.status(400).json({ error: "missing token" });
    try {
      const blob = await readBlob();
      const pushToStart = { ...(blob.pushToStart ?? {}), [token]: Date.now() };
      // These rotate; drop ones that haven't been re-registered in a month so
      // the list can't grow without bound across reinstalls.
      const cutoff = Date.now() - 30 * 24 * 60 * 60 * 1000;
      for (const [t, ts] of Object.entries(pushToStart)) {
        if (ts < cutoff) delete pushToStart[t];
      }
      await writeBlob({ ...blob, pushToStart });
    } catch (err) {
      return res.status(200).json({ ok: false, error: String(err?.message || err) });
    }
    return res.status(200).json({ ok: true });
  }

  // A client in the foreground says so periodically, so the gateway can skip
  // buzzing a phone for something you're already looking at somewhere else.
  // Room-less, like push-to-start, so it must precede the roomId check.
  if (action === "heartbeat") {
    try {
      // Keyed per client, not a single slot: with a phone and a desktop both
      // open they would otherwise overwrite each other every beat, and the
      // gateway would flip between "the phone is active" and "the desktop is"
      // depending on who wrote last.
      //
      // The key is the client's own stable id, NOT its pushkey. Keying by
      // pushkey meant a device that beat before its APNs token arrived wrote a
      // second, pushkey-less entry that outlived the window, and that ghost
      // read as "another device you're reading on" — muting the phone's own
      // notifications and its Live Activity. Identity has to be stable across
      // the moment the pushkey becomes known.
      const key = req.body?.clientId || req.body?.pushkey;
      if (!key) return res.status(400).json({ error: "missing clientId" });
      const current = await readPresence();
      const entry = {
        ts: Date.now(),
        roomId: roomId ?? null,
        // Every room on screen: a split view shows two. Absent from older builds.
        roomIds: Array.isArray(req.body?.roomIds)
          ? req.body.roomIds.filter((id) => typeof id === "string").slice(0, 4)
          : null,
        pushkey: req.body?.pushkey ?? null,
        native: req.body?.native === true,
        // false when the client reports going to the background.
        visible: req.body?.visible !== false,
        // The window has keyboard focus: a desktop tab you're working in, not
        // one left open behind other windows. Absent from older builds.
        focused: typeof req.body?.focused === "boolean" ? req.body.focused : null,
        // Server clock, from the client's relative idle time.
        lastInputAt:
          typeof req.body?.idleMs === "number" && req.body.idleMs >= 0
            ? Date.now() - req.body.idleMs
            : null,
      };
      // An alert still waiting to be retried is old news once its room is read.
      // A visible phone is being looked at; a desktop window only counts from
      // its last input (see deliver in _push.js).
      if (entry.visible) {
        cancelRetries(
          [entry.roomId, ...(entry.roomIds ?? [])].filter(Boolean),
          entry.native ? Date.now() : entry.lastInputAt ?? 0
        );
      }
      const clients = { ...(current.clients ?? {}), [key]: entry };
      // Drop the pre-fix entries this client wrote under its pushkey, so one
      // device stops being counted twice while old builds are still installed.
      if (entry.pushkey && clients[entry.pushkey] && entry.pushkey !== key) delete clients[entry.pushkey];
      // Forget clients that stopped beating long ago, so the document can't
      // accumulate every browser that ever opened the app.
      const cutoff = Date.now() - 10 * 60 * 1000;
      for (const [k, v] of Object.entries(clients)) {
        if ((v?.ts ?? 0) < cutoff) delete clients[k];
      }
      const r = await fetch(await accountDataUrl(PRESENCE_TYPE), {
        method: "PUT",
        headers: { Authorization: `Bearer ${ACCESS_TOKEN}`, "Content-Type": "application/json" },
        body: JSON.stringify({ clients }),
      });
      if (!r.ok) throw new Error(`heartbeat write failed: ${r.status}`);
      await clearSeenElsewhere(entry);
    } catch (err) {
      return res.status(200).json({ ok: false, error: String(err?.message || err) });
    }
    return res.status(200).json({ ok: true });
  }

  // Per-activity registry (the Live Activity channel, see _activities.js):
  //   { activityId, token }                   — an activity's update token
  //   { action: "end", activityId }           — it ended on the device
  //   { action: "reconcile", activityIds }    — these are alive, drop the rest
  // Checked before the room-keyed paths below, which only builds from before
  // the channel still use.
  const { activityId } = req.body || {};
  try {
    if (action === "reconcile") {
      const ids = req.body?.activityIds;
      if (!Array.isArray(ids) || !ids.every((i) => typeof i === "string" && ID_PATTERN.test(i))) {
        return res.status(400).json({ error: "activityIds must be an array of activity ids" });
      }
      return res.status(200).json(await reconcile(ids));
    }
    if (activityId !== undefined) {
      if (typeof activityId !== "string" || !ID_PATTERN.test(activityId)) {
        return res.status(400).json({ error: "bad activityId" });
      }
      if (action === "end") return res.status(200).json(await forgetActivity(activityId));
      if (!token) return res.status(400).json({ error: "missing token" });
      return res.status(200).json(await registerToken(activityId, token));
    }
  } catch (err) {
    return res.status(200).json({ ok: false, error: String(err?.message || err) });
  }

  if (!roomId) return res.status(400).json({ error: "missing roomId" });

  // Fire a Live Activity push at the registered token, without consuming it, so
  // payload variants can be tried against a live activity in seconds instead of
  // one round trip per hypothesis. APNs returns 200 for a push that never
  // reaches the activity, so the apns-unique-id is returned too — it's the only
  // handle Apple gives for tracing a delivery.
  if (action === "test-push") {
    const { event = "update", detail = "test push", withDismissal = false,
            priority = 10, status: stateStatus = "Reply", alert = false,
            question, actions = [], roomId: stateRoomId } = req.body;
    const rooms = await readRooms();
    const entry = rooms[roomId];
    if (!entry?.token) return res.status(200).json({ error: "no token registered for room" });

    const nowSec = Math.floor(Date.now() / 1000);
    const aps = {
      timestamp: nowSec,
      event,
      "content-state": {
        status: stateStatus,
        question: question ?? entry.question ?? "",
        detail,
        roomId: stateRoomId ?? roomId,
        actions: Array.isArray(actions) ? actions.slice(0, 3) : [],
      },
    };
    if (alert) aps.alert = { title: "Bender", body: detail.slice(0, 150), sound: "default" };
    if (event === "end" && withDismissal) aps["dismissal-date"] = nowSec + 600;

    const r = await apnsSendWithFallback(entry.token, { aps }, {
      topic: LIVE_ACTIVITY_TOPIC,
      pushType: "liveactivity",
      priority,
    });
    return res.status(200).json({ sent: { event, priority, withDismissal }, result: r });
  }

  // Fire a push-to-start immediately, ignoring the per-room cooldown, and
  // report what APNs said. Waiting on a real message to retry a start payload
  // means one attempt every cooldown; this makes it one attempt per second.
  if (action === "test-start") {
    const out = await startLiveActivityIfNeeded(roomId, {
      roomName: req.body.roomName || "Construct",
      detail: req.body.detail || "test start",
      question: req.body.question || "",
      actions: Array.isArray(req.body.actions) ? req.body.actions : [],
      force: true,
    });
    return res.status(200).json(out);
  }

  if (action !== "end" && !token) return res.status(400).json({ error: "missing token" });

  // Errors are reported, not swallowed: a silent storage failure here is
  // indistinguishable from a client that never registered, which is exactly
  // what made this hard to diagnose the first time round.
  try {
    const rooms = await readRooms();
    if (action === "end") {
      delete rooms[roomId];
    } else {
      // One activity per room: a restarted activity replaces the previous
      // token so the gateway can't push into a dead one. The question is kept
      // so the gateway can echo it (faded) alongside the reply.
      rooms[roomId] = { token, ts: Date.now(), question: req.body.question || "" };
    }
    await writeRooms(rooms);
  } catch (err) {
    return res.status(200).json({ ok: false, error: String(err?.message || err) });
  }

  res.status(200).json({ ok: true });
}

/** Don't re-create an activity for the same room on every message: a push-start
    is fire-and-forget (APNs 200 says nothing about whether ActivityKit started
    one), so without a cooldown a chatty room would stack duplicates. */
const START_COOLDOWN_MS = 5 * 60 * 1000;

/** The app keeps a single Live Activity for all rooms, so its update token is
    stored under one key rather than per room; the room a message came from
    travels in the content-state instead. */
export const GLOBAL_KEY = "*";

/** Create a Live Activity for a room that doesn't have one, using the device's
    push-to-start token (iOS 17.2+). This is what extends Live Activities to
    every room rather than only the ones started from inside the app.

    Deliberately silent — no `alert` block — and the caller still sends its
    normal notification. We cannot tell from here whether the activity actually
    started (old iOS, Live Activities disabled, token stale), and suppressing
    the banner on an unconfirmed start is exactly how messages go missing. */
export async function startLiveActivityIfNeeded(roomId, { roomName, detail, question = "", actions = [], alertTitle, force = false }) {
  if (!apnsConfigured()) return { skipped: "apns-not-configured" };
  let blob;
  try {
    blob = await readBlob();
  } catch (err) {
    return { skipped: "read-failed", error: String(err?.message || err) };
  }

  // Any live token means an activity already exists — update it instead of
  // starting a second one, whichever room it was created for.
  const runningActivity = Object.values(blob.rooms ?? {}).find(
    (e) => e?.token && Date.now() - (e.ts ?? 0) <= TTL_MS
  );
  if (runningActivity) return { skipped: "already-running" };
  // Cooldown is global for the same reason: there is only ever one activity.
  const started = { ...(blob.started ?? {}) };
  if (!force && Date.now() - (started[GLOBAL_KEY] ?? 0) < START_COOLDOWN_MS) return { skipped: "cooldown" };

  // Newest registration first. These are per *device* and they rotate, so one
  // phone that reinstalled or rotated accumulates several entries that are all
  // still within the 30-day retention above — and each accepted start push
  // creates its own Activity. The most recently registered token is the one the
  // current install is listening on; the older ones are the same device's
  // ghosts.
  const tokens = Object.entries(blob.pushToStart ?? {})
    .sort(([, a], [, b]) => (b ?? 0) - (a ?? 0))
    .map(([t]) => t);
  if (!tokens.length) return { skipped: "no-push-to-start-token" };

  const nowSec = Math.floor(Date.now() / 1000);
  const payload = {
    aps: {
      timestamp: nowSec,
      event: "start",
      "stale-date": nowSec + 900,
      // Must match the Swift type name and its stored properties exactly, or
      // ActivityKit drops the push without a word.
      "attributes-type": "ConstructActivityAttributes",
      attributes: { roomName: roomName || "Construct" },
      "content-state": {
        status: "Reply",
        question: question.slice(0, 120),
        detail: (detail || "").slice(0, 300),
        roomId,
        roomName: roomName || "",
        actions: actions.slice(0, 3),
      },
      // Not optional: a start push creates visible UI, and iOS drops one that
      // carries no alert — APNs still answers 200, so the only symptom is an
      // activity that never appears. Since this alerts, it *is* the message's
      // notification; the caller suppresses its own banner rather than buzzing
      // twice (see matrix-push.js).
      alert: {
        title: alertTitle || roomName || "Construct",
        body: (detail || "").slice(0, 150),
        sound: "default",
      },
    },
  };

  const results = [];
  const live = { ...(blob.pushToStart ?? {}) };
  for (const t of tokens) {
    const r = await apnsSendWithFallback(t, payload, {
      topic: LIVE_ACTIVITY_TOPIC,
      pushType: "liveactivity",
      priority: 10,
    });
    // Keep the body: APNs reports *why* it refused (BadDeviceToken,
    // TopicDisallowed, a malformed content-state), and without it a start that
    // never appears is indistinguishable from one that was never sent.
    results.push({ status: r.status, env: r.env, apnsId: r.apnsId, body: (r.body || "").slice(0, 200) });
    // A device that reinstalled or disabled activities reports the token dead.
    if (r.status === 410 || (r.status === 400 && (r.body || "").includes("BadDeviceToken"))) {
      delete live[t];
    }
    // One accepted start is the whole job: there is only ever one Activity, and
    // every further accepted push here would create a duplicate of it rather
    // than reach a second device. Stop rather than fan out — this loop sending
    // to all tokens is what put five identical Live Activities on one phone.
    // The untried tokens stay registered; if this one is stale-but-accepted the
    // next message tries it again, and a genuinely dead one is pruned above.
    if (r.status === 200) break;
  }

  // Only rate-limit a start APNs actually accepted — otherwise one rejected
  // push would block this room for the whole cooldown.
  const accepted = results.some((r) => r.status === 200);
  if (accepted) started[GLOBAL_KEY] = Date.now();
  try {
    await writeBlob({ ...blob, pushToStart: live, started, lastStart: { roomId, at: Date.now(), accepted, results } });
  } catch {}
  return { sent: results.length, accepted, results };
}

/** Raw presence document. */
async function readPresence() {
  try {
    const r = await fetch(await accountDataUrl(PRESENCE_TYPE), {
      headers: { Authorization: `Bearer ${ACCESS_TOKEN}` },
    });
    return r.ok ? ((await r.json()) ?? {}) : {};
  } catch {
    return {};
  }
}

/** Clients that reported themselves in the foreground within `ms`, as
    `[{ clientId, pushkey, native, roomId, ts }]`. `pushkey` is null until that
    client has registered one, so callers must decide by identity and not assume
    it is present. Empty on any error, so a storage hiccup can never mute a
    notification — the failure mode has to be notifying anyway. */
export async function activeClients(ms) {
  const now = Date.now();
  const clients = (await readPresence()).clients ?? {};
  return Object.entries(clients)
    .filter(([, v]) => typeof v?.ts === "number" && now - v.ts < ms)
    .map(([clientId, v]) => ({
      clientId,
      // Entries written by pre-fix builds are keyed by pushkey and carry no
      // pushkey field; `client:`-prefixed keys were their no-pushkey fallback.
      pushkey: v.pushkey ?? (clientId.startsWith("client:") ? null : clientId),
      native: v.native === true,
      roomId: v.roomId ?? null,
      visible: v.visible !== false,
      focused: typeof v.focused === "boolean" ? v.focused : null,
      lastInputAt: typeof v.lastInputAt === "number" ? v.lastInputAt : null,
      ts: v.ts,
    }));
}

/** Record that the gateway ran for a room, and which branch it took. Without
    this there's no way to tell "the homeserver never pushed" from "it pushed
    and we chose not to update the activity" — they look identical from the
    device, and both end with a Live Activity stuck on its last state. */
/** True when this exact event was already handled recently — the homeserver
    re-delivering something it didn't get a timely 200 for. Records the event as
    seen on the way through, so the second delivery finds it.

    Fails open on any error: a missed dedupe is a duplicate notification, while a
    false positive would drop a real message. */
export async function seenEventBefore(eventId, withinMs) {
  if (!eventId) return false;
  try {
    const r = await fetch(await accountDataUrl(LAST_EVENT_TYPE), {
      headers: { Authorization: `Bearer ${ACCESS_TOKEN}` },
    });
    const prev = r.ok ? await r.json() : null;
    const now = Date.now();
    // A list, not a single slot: this used to remember only the most recent
    // event, so any message arriving between an event and its re-delivery
    // evicted the record and the retry read as new — a second notification for
    // a message already delivered. Two messages inside the window is the normal
    // case, not an edge one, so one slot deduped almost nothing.
    const seen = (Array.isArray(prev?.seen) ? prev.seen : [])
      // Tolerate the old single-slot document so the first run after deploy
      // doesn't start from an empty history.
      .concat(prev?.eventId ? [{ eventId: prev.eventId, at: prev.at ?? 0 }] : [])
      .filter((e) => e?.eventId && now - (e.at ?? 0) < withinMs);

    if (seen.some((e) => e.eventId === eventId)) return true;

    await fetch(await accountDataUrl(LAST_EVENT_TYPE), {
      method: "PUT",
      headers: { Authorization: `Bearer ${ACCESS_TOKEN}`, "Content-Type": "application/json" },
      body: JSON.stringify({ seen: [...seen, { eventId, at: now }].slice(-SEEN_EVENT_LIMIT) }),
    });
    return false;
  } catch {
    return false;
  }
}

async function readAlerted() {
  const r = await fetch(await accountDataUrl(ALERTED_TYPE), {
    headers: { Authorization: `Bearer ${ACCESS_TOKEN}` },
  });
  if (r.status === 404) return {};
  if (!r.ok) throw new Error(`read alerted failed: ${r.status}`);
  return ((await r.json()) ?? {}).rooms ?? {};
}

async function writeAlerted(rooms) {
  const cutoff = Date.now() - ALERTED_TTL_MS;
  for (const [roomId, devices] of Object.entries(rooms)) {
    for (const [token, ts] of Object.entries(devices)) if (ts < cutoff) delete devices[token];
    if (!Object.keys(devices).length) delete rooms[roomId];
  }
  await fetch(await accountDataUrl(ALERTED_TYPE), {
    method: "PUT",
    headers: { Authorization: `Bearer ${ACCESS_TOKEN}`, "Content-Type": "application/json" },
    body: JSON.stringify({ rooms }),
  });
}

/** Note that these APNs devices now show an alert for the room. Called by the
    gateway after delivering (api/_push.js). Never throws: a lost record only
    means that alert isn't cleared remotely. */
export async function recordAlerted(roomId, tokens) {
  if (!roomId || !tokens.length) return;
  try {
    const rooms = await readAlerted();
    const now = Date.now();
    rooms[roomId] = { ...(rooms[roomId] ?? {}) };
    for (const t of tokens) rooms[roomId][t] = now;
    await writeAlerted(rooms);
  } catch {}
}

/** A client reports being in a room with recent input: alerts for that room
    on your *other* APNs devices, delivered before that input, are now seen.
    Send each a silent push that removes them (AppDelegate.swift, "clear").
    Input after the alert is the test, not just a beat: a tab left open on a
    room keeps beating, and would otherwise clear every new alert as it lands.

    iOS rations silent pushes and skips apps you've swiped away, so this is
    best effort. Never throws. */
async function clearSeenElsewhere(entry) {
  if (!entry.visible || !entry.roomId || entry.lastInputAt == null || !apnsConfigured()) return;
  try {
    const rooms = await readAlerted();
    const devices = rooms[entry.roomId];
    if (!devices) return;
    const seen = Object.keys(devices).filter((t) => devices[t] < entry.lastInputAt);
    // This device's own alerts are removed locally (clearRoomNotifications).
    const targets = seen.filter((t) => t !== entry.pushkey);
    if (!seen.length) return;
    for (const t of seen) delete devices[t];
    await writeAlerted(rooms);
    await Promise.all(
      targets.map((t) =>
        apnsSendWithFallback(
          t,
          { aps: { "content-available": 1 }, construct: "clear", roomId: entry.roomId },
          { pushType: "background", priority: 5 }
        ).catch(() => {})
      )
    );
  } catch {}
}

export async function recordNotify(info) {
  try {
    const blob = await readBlob();
    await writeBlob({ ...blob, lastNotify: { at: Date.now(), ...info } });
  } catch {}
}

/** Record what APNs said about the last Live Activity push, so a push that is
    sent but never lands can be told apart from one that was never sent. Read
    back via GET /api/live-activity. */
export async function recordPushResult(roomId, result) {
  try {
    const rooms = await readRooms();
    await writeRooms(rooms, { roomId, at: Date.now(), ...result });
  } catch {}
}

/** Live token + stored question for a room. Used by matrix-push.js. */
export async function liveActivityEntry(roomId) {
  try {
    const rooms = await readRooms();
    // One activity now serves every room, registered under GLOBAL_KEY. A
    // room-keyed entry is only a leftover from the per-room model (or an
    // activity an older build started), so it is still honoured as a fallback.
    const entry = rooms[GLOBAL_KEY] ?? rooms[roomId] ?? Object.values(rooms)[0];
    return entry?.token ? { token: entry.token, question: entry.question || "" } : null;
  } catch {
    return null;
  }
}

/** Drop a room's token. Called after an "end" push is delivered. */
export async function clearTokens(roomId) {
  try {
    const rooms = await readRooms();
    if (!rooms[roomId]) return;
    delete rooms[roomId];
    await writeRooms(rooms);
  } catch {}
}
