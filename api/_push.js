/**
 * Notification delivery shared by the two ways a message reaches the phone:
 *
 *   • matrix-push.js — the homeserver's push (Matrix push gateway API). Works
 *     for unencrypted rooms only: for a megolm event matrix.org has no
 *     plaintext, so its push carries no content.body.
 *   • _bot-push.js — the agent bot announcing its own message in an encrypted
 *     room, with the plaintext it just encrypted.
 *
 * Both hand `deliver` the same notification shape (the push gateway API's), so
 * formatting, presence muting, dedupe and the APNs/Web Push fan-out are one
 * code path. Underscore prefix keeps Vercel from routing this as an endpoint.
 */
import webpush from "web-push";
import { apnsSendWithFallback, apnsConfigured } from "./_apns.js";
import { isRetryable, retryLater } from "./_push-retry.js";
import { recordNotify, recordAlerted, activeClients, seenEventBefore } from "./live-activity.js";
import { signedMediaUrl } from "./_media-sig.js";

const HOMESERVER = process.env.MATRIX_HOMESERVER || "https://matrix-client.matrix.org";
const ACCESS_TOKEN = process.env.MATRIX_ACCESS_TOKEN;
// The claudebot/codexbot account (scripts/claude-code-bot.mjs). It speaks in
// every agent room under one display name, so its pushes are titled by room.
// AGENT_BOT_IDS (comma-separated) overrides it per deployment.
export const AGENT_BOT_IDS = new Set(
  (process.env.AGENT_BOT_IDS || "@bender-2:matrix.org").split(",").map((s) => s.trim()).filter(Boolean)
);

// Room avatars are resolved live from the homeserver — the account's own token
// is a member of every room it receives pushes for. Cached in-memory so warm
// invocations don't re-query matrix.org for every message; avatars change rarely.
const avatarCache = new Map(); // roomId -> { mxc, ts }
const AVATAR_TTL_MS = 10 * 60 * 1000;

/** First 8 characters of a pushkey: enough to tell devices apart in a log. */
function shortKey(pushkey) {
  return String(pushkey).slice(0, 8);
}

/** One line per push, saying what happened to it on each device, so a missed
    notification can be explained afterwards (journalctl -u construct-api on
    the Pi, Vercel's function logs otherwise). Grep for "push ". */
function logPush(source, roomId, eventId, outcome) {
  console.log(`push ${source} ${roomId ?? "-"} ${eventId ?? "-"}: ${outcome}`);
}

/** What Apple said, for the log line. */
function apnsOutcome(r) {
  return r.status === 200 ? "sent" : `apns:${r.status} ${String(r.body ?? "").slice(0, 80)}`.trim();
}

// The newest unread count sent to each device, so an alert retried minutes
// later doesn't put an old number back on the icon.
const lastBadge = new Map(); // pushkey -> unread

export async function roomStateEvent(roomId, type, stateKey = "") {
  if (!ACCESS_TOKEN) return null;
  const url = `${HOMESERVER}/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/state/${type}/${encodeURIComponent(stateKey)}`;
  try {
    const r = await fetch(url, { headers: { Authorization: `Bearer ${ACCESS_TOKEN}` } });
    if (!r.ok) return null;
    return await r.json();
  } catch {
    return null;
  }
}

// SENDER_AVATAR_ROOMS ("@user:hs=!room:hs,…"): bots that also have a room of
// their own. Their pushes show that room's picture, so in a shared room like
// the Lobby the banner shows who is talking rather than the shared room.
export function senderAvatarRooms(raw = process.env.SENDER_AVATAR_ROOMS || "") {
  const map = new Map();
  for (const pair of raw.split(",")) {
    const i = pair.indexOf("=");
    if (i > 0) map.set(pair.slice(0, i).trim(), pair.slice(i + 1).trim());
  }
  return map;
}

// The sender's own room avatar when configured, else the room's own avatar,
// falling back to the sender's (covers DM-style rooms with no explicit
// m.room.avatar). null → the notification stays a plain banner.
export async function resolveRoomAvatarMxc(roomId, sender) {
  const ownRoom = sender ? senderAvatarRooms().get(sender) : undefined;
  const key = ownRoom ? `${roomId}|${sender}` : roomId;
  const hit = avatarCache.get(key);
  if (hit && Date.now() - hit.ts < AVATAR_TTL_MS) return hit.mxc;
  let mxc = null;
  if (ownRoom) mxc = (await roomStateEvent(ownRoom, "m.room.avatar"))?.url ?? null;
  if (!mxc) {
    const roomAvatar = await roomStateEvent(roomId, "m.room.avatar");
    if (roomAvatar?.url) mxc = roomAvatar.url;
    else if (sender) {
      const member = await roomStateEvent(roomId, "m.room.member", sender);
      if (member?.avatar_url) mxc = member.avatar_url;
    }
  }
  avatarCache.set(key, { mxc, ts: Date.now() });
  return mxc;
}

let vapidReady = false;
function ensureVapid() {
  if (vapidReady) return;
  webpush.setVapidDetails(
    "mailto:sinanaksay@gmail.com",
    process.env.VAPID_PUBLIC_KEY,
    process.env.VAPID_PRIVATE_KEY
  );
  vapidReady = true;
}

/* Bender writes markdown into `body`; notifications are plain text everywhere
   (APNs and Web Push both), so "**9-4**" would render literally. Strip the
   common markers rather than ship the syntax to the lock screen.

   Deliberately does NOT touch `_underscores_`: bender talks about code, and
   stripping those would mangle snake_case identifiers. Asterisk italics are
   only stripped when they aren't adjacent to word characters, for the same
   reason. */
export function stripMarkdown(text) {
  return text
    .replace(/```[\s\S]*?```/g, "[code]")            // fenced blocks
    .replace(/`([^`\n]+)`/g, "$1")                   // inline code
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")        // images
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")         // links → link text
    // Bold, `**` only — `__bold__` is excluded so Python dunders survive.
    .replace(/(?<![\w*])\*\*(?!\s)(.+?)(?<!\s)\*\*(?![\w*])/g, "$1")
    // Italic. The (?!\s) / (?<!\s) guards match real markdown rules and keep
    // "5 * 3 = 15 and 2 * 4" from being read as an emphasis span.
    .replace(/(?<![\w*])\*(?!\s)([^*\n]+?)(?<!\s)\*(?![\w*])/g, "$1")
    .replace(/~~(.+?)~~/g, "$1")                     // strikethrough
    .replace(/^#{1,6}\s+/gm, "")                     // headings
    .replace(/^>\s?/gm, "")                          // blockquotes
    .replace(/^\s*[-*+]\s+/gm, "• ")                 // bullets
    .trim();
}

/* Bender marks quick-reply CTAs in the body as [[label]]. Mirror the web app's
   parseActions (src/components/ChatView.tsx) so the notification can render the
   same one-tap buttons: pull the labels out and strip the markers from the text.
   [[label]] / [[button]] are the doc-example placeholders and aren't real CTAs. */
export function parseActions(text) {
  const actions = [];
  const stripped = text
    .replace(/\[\[([^\]]{1,40})\]\]/g, (match, label) => {
      const t = label.trim().toLowerCase();
      if (t === "label" || t === "button") return match;
      actions.push(label.trim());
      return "";
    })
    .replace(/[ \t]+\n/g, "\n")
    .trim();
  return { text: stripped, actions };
}

export function parseWebPushKey(pushkey) {
  try {
    const sub = JSON.parse(pushkey);
    return sub?.endpoint ? sub : null;
  } catch {
    return null;
  }
}

// Tool progress / thinking message — never notifies.
const TOOL_PROGRESS_LINE = /^(?:\*\s*)?\S\S?\s+\w[\w./-]*(?::\s+".{0,80}"(?:\s+\(×\d+\))?|\.\.\.)\s*$/u;
// "💻 terminal" with nothing after it. Emoji-led only, so prose like "OK done"
// above a code block still notifies.
const TOOL_HEAD_LINE = /^[^\x00-\x7F]\S?\s+\w[\w./-]*$/u;

/** Why this content must not notify, or null when it should. */
export function suppressReason(content) {
  if (!content?.body) return "no body";
  // Machine message — a component announcing something, not a person talking.
  // A file watcher reporting that a note changed must not light up the lock
  // screen. It is still in the room, styled quietly, for whenever the app is
  // opened.
  if (content["com.construct.machine"]) return "machine";
  if (content.body.split("\n").filter((l) => l.trim()).every((l) => TOOL_PROGRESS_LINE.test(l.trim()))) {
    return "thinking";
  }
  // Nothing but fenced code: the lock screen could only say "[code]". The
  // in-app toast still shows it, with a snippet of the code.
  if (/```/.test(content.body)) {
    const prose = content.body.replace(/```[\s\S]*?(?:```|$)/g, "").split("\n").map((l) => l.trim()).filter(Boolean);
    if (!prose.length) return "code only";
    // Hermes's terminal progress on markdown platforms: a bare "💻 terminal"
    // header over the fenced command (gateway/run_turn_runner.py).
    if (prose.every((l) => TOOL_HEAD_LINE.test(l) || TOOL_PROGRESS_LINE.test(l))) return "thinking";
  }
  return null;
}

// The run of [[quick answers]] a message ends with, and one of them.
const TRAILING_ACTIONS = /(?:\s*\[\[[^\]\n]{1,80}\]\])+\s*$/;
const ACTION = /\[\[([^\]\n]{1,80})\]\]/g;
const FORM_BLOCK = /```form[ \t]*\r?\n([\s\S]*?)```/;
const LOG_REQUEST_BLOCK = /```log-request[ \t]*\r?\n([\s\S]*?)```/;

/**
 * What the phone's "What's new" widget badges this message as, by the same
 * rules as the room tiles (src/lib/roomNotice.ts). `noticeOpen` marks a
 * question asked outright, which outlives being read. A message nothing marks
 * is a plain "unread": only the app can tell an update from a reply.
 */
export function noticeFor(content) {
  const tag = content["com.construct.notice"];
  let form = null;
  const block = FORM_BLOCK.exec(content.body);
  if (block) try { form = JSON.parse(block[1]); } catch { /* not a form */ }
  // Asking for the app's log (src/lib/logRequest.ts) is a question like a form.
  const ask = LOG_REQUEST_BLOCK.exec(content.body);
  let reason = null;
  if (ask) try { reason = JSON.parse(ask[1])?.reason; } catch { /* not a request */ }
  const isLogRequest = typeof reason === "string" && !!reason.trim();
  const isForm = Array.isArray(form?.options) || isLogRequest;
  const text = isLogRequest ? reason : form?.question;
  const question = isForm && typeof text === "string" ? { noticeText: text.trim().slice(0, 200) } : {};
  if (["important", "question", "update"].includes(tag)) {
    return { notice: tag, ...(tag === "question" ? { noticeOpen: true } : {}), ...question };
  }
  if (isForm) return { notice: "question", noticeOpen: true, ...question };
  const run = TRAILING_ACTIONS.exec(content.body)?.[0] ?? "";
  const answers = [...run.matchAll(ACTION)].map((m) => m[1].trim());
  // Bot commands (!model, /luna) are pills, not answers.
  const choices = answers.length > 0 && !answers.some((a) => /^[!/]/.test(a));
  return { notice: choices ? "question" : "unread" };
}

/** The thread a message is in (its root's id), so a tap can open it there. */
function threadIdOf(content) {
  const rel = content["m.relates_to"];
  return rel?.rel_type === "m.thread" && typeof rel.event_id === "string" ? { threadId: rel.event_id } : {};
}

/** The APNs alert payload for a message. Pure, so it can be tested. */
export function apnsPayloadFor({ room_id, room_name, content, sender, sender_display_name, counts }, avatarUrl) {
  const title = room_name || "Hermes";
  // Strip before truncating, so the cut can't land mid-marker and leave a
  // dangling "**".
  //
  // iOS collapses this to a few lines and reveals the rest on long-press, so
  // the limit only needs to respect the APNs 4KB payload ceiling — cutting at
  // 100 meant expanding a notification showed nothing extra.
  const { text: body, actions } = parseActions(stripMarkdown(content.body).slice(0, 1200));
  // Sender as the title reads better than the room on iOS; the room becomes
  // the subtitle. Falls back to the web-push title when the notification
  // carries no sender. Agent rooms are the exception: every one of them posts
  // as the same bot account, so the room name is what tells them apart.
  const senderTitle = AGENT_BOT_IDS.has(sender) ? null : sender_display_name;
  return {
    aps: {
      alert: {
        title: senderTitle || title,
        // Only when it adds something: in a one-bot room the sender and the
        // room are both "Bender", which rendered the name twice.
        ...(senderTitle && room_name && room_name !== senderTitle ? { subtitle: room_name } : {}),
        body,
      },
      sound: "default",
      "thread-id": room_id,
      // Respects Focus. Breaking through it is for the Live Activity channel,
      // where a bot asks for it explicitly.
      "interruption-level": "active",
      // Enables the inline Reply action registered in AppDelegate.swift.
      category: "MESSAGE",
      // Lets the notification service extension rewrite this into a
      // communication notification (round room avatar, à la Messages).
      // Harmless if no service extension is installed — iOS just delivers the
      // alert as-is.
      "mutable-content": 1,
      ...(counts?.unread != null ? { badge: counts.unread } : {}),
    },
    roomId: room_id,
    ...threadIdOf(content),
    // Proxy (https) URL of the room avatar for the service extension to
    // download and hang on the communication-notification intent. null when
    // the room has no resolvable avatar — the extension falls back to the
    // plain alert.
    avatarUrl,
    // Original markdown for the notification content extension to render on
    // long-press, with the [[CTA]] markers stripped (the extension draws those
    // as buttons instead). aps.alert.body stays stripped for the collapsed
    // view, which is plain text only. Both capped well inside the 4KB APNs
    // payload ceiling.
    md: parseActions(content.body.slice(0, 1200)).text,
    // Quick-reply chips for the content extension to render as one-tap
    // buttons (long-press the notification). Same labels as the Live
    // Activity's; only present when bender suggested any.
    ...(actions.length ? { actions: actions.slice(0, 3) } : {}),
    sender: sender_display_name || null,
    // Agent rooms have their own states, which a widget can't keep up with.
    ...(AGENT_BOT_IDS.has(sender) ? {} : noticeFor(content)),
  };
}

/** Web Push payload: the service worker draws title/body itself. */
export function webPushPayloadFor({ room_id, room_name, content, counts }, avatarUrl) {
  const { text: body } = parseActions(stripMarkdown(content.body).slice(0, 1200));
  return {
    title: room_name || "Hermes",
    body,
    roomId: room_id || null,
    ...threadIdOf(content),
    icon: avatarUrl,
    unread: counts?.unread ?? null,
  };
}

/**
 * Fans one message out to `devices` (`[{ pushkey }]`): APNs for device tokens,
 * Web Push for subscription JSON. Returns `{ rejected, duplicate?, suppressed? }`
 * — `rejected` are pushkeys the push services said are dead.
 *
 * `dedupeKey` names this delivery for the re-delivery check; it defaults to
 * the event id. The bot path prefixes it, so its record and the homeserver's
 * can never be mistaken for each other.
 */
export async function deliver(notification, { dedupeKey = notification.event_id, source = "homeserver" } = {}) {
  const { room_id, content, event_id, sender, devices = [] } = notification;
  const reason = suppressReason(content);
  if (!room_id || reason) {
    logPush(source, room_id, event_id, `suppressed:${reason ?? "no room"}`);
    return { rejected: [], suppressed: reason ?? "no room" };
  }

  const rejected = [];
  // APNs devices that now show an alert for this room.
  const alerted = [];
  // Counted so the trace can say a notification was skipped because the device
  // was already showing the room.
  let presenceSkipped = 0;
  const startedAt = Date.now();

  // Two independent reads from the homeserver: who is in the foreground, and
  // the room avatar. Started together and awaited at their use sites.
  //
  // Safe to start before the duplicate check below: both are pure reads, and
  // each swallows its own errors, so an early return leaves nothing rejecting
  // unhandled.
  const activePromise = activeClients(75_000);
  const avatarPromise = resolveRoomAvatarMxc(room_id, sender);

  // The homeserver re-delivers an event it didn't get a timely 200 for, and
  // this handler makes several sequential round-trips before answering — so a
  // slow run comes back as the same event twice and notifies twice. Recognise
  // the repeat and acknowledge it without acting again.
  if (await seenEventBefore(dedupeKey, 5 * 60 * 1000)) {
    logPush(source, room_id, event_id, "duplicate");
    return { rejected: [], duplicate: true };
  }

  // Which clients are in the foreground, and which room each is showing.
  // Native: quiet for the room on its screen. Web: quiet for every room while
  // visible, since the app toasts other rooms itself. Across devices, only the
  // room you're actively chatting in elsewhere is quiet (see
  // chattingElsewhere) — an open PWA on the laptop used to silence the phone
  // completely.
  //
  // Except for a native app's own room, only clients with keyboard/pointer/
  // touch input in the last 90s count. "Visible" alone isn't presence on a
  // desktop: a browser tab behind other windows stays visible for hours, and
  // that used to mute every web push to that machine — and, via the rules
  // below, the phone too. A phone is different: it reports hidden the moment
  // it locks or leaves the app, so visible there means you're looking at it,
  // touching it or not — and notifying it then left alerts for the room on
  // screen that nothing cleared. (The Mac app reports hidden after 2 minutes
  // idle, see presence.ts.)
  //
  // Empty on any error, so an unreadable heartbeat notifies rather than mutes.
  //
  // Native clients beat every 15s (presence.ts) and count only while their
  // last beat is under 25s old. With the 75s window, backgrounding the app
  // muted its room for up to 75s whenever the "going hidden" beat didn't land,
  // which iOS often doesn't let it: the WebView freezes first, or another
  // device's beat, read before it, writes the old visible entry back. That
  // resurrected entry keeps its old ts, so the short window also expires it.
  // Erring towards a notification you didn't need beats missing one.
  const ENGAGED_MS = 90 * 1000;
  const NATIVE_FRESH_MS = 25 * 1000;
  const visible = (await activePromise).filter(
    (c) => c.visible && (!c.native || startedAt - c.ts < NATIVE_FRESH_MS)
  );
  const active = visible.filter(
    (c) => c.lastInputAt != null && startedAt - c.lastInputAt < ENGAGED_MS
  );
  const nativePushkeys = new Set(
    devices.map((d) => d.pushkey).filter((k) => k && !parseWebPushKey(k))
  );
  const isNativeClient = (c) => c.native || nativePushkeys.has(c.pushkey);
  // On screen in that client: its room, or either pane of a split view.
  const shows = (c) => c.roomId === room_id || (Array.isArray(c.roomIds) && c.roomIds.includes(room_id));
  const showingRoom = (pushkey) =>
    visible.some((c) => c.pushkey === pushkey && shows(c));
  const inForeground = (pushkey) => active.some((c) => c.pushkey === pushkey);
  // This room is open, and in use, on another device: you're chatting there,
  // so don't buzz this one.
  const chattingElsewhere = (pushkey) =>
    active.some((c) => c.pushkey !== pushkey && shows(c));
  // You're working on another device: its window is focused and had input in
  // the last few minutes. Quiet for every room, not just the open one: that
  // device shows (or toasts) them itself. The 90s rule alone buzzed the phone
  // for the reply to whatever you just asked, because waiting for an agent
  // means minutes without touching anything. Needs a pushkey, so a native
  // client mid-launch (possibly the phone itself) never counts.
  const WORKING_MS = 5 * 60 * 1000;
  const working = visible.filter(
    (c) =>
      c.focused === true &&
      c.pushkey &&
      c.lastInputAt != null &&
      startedAt - c.lastInputAt < WORKING_MS
  );
  const workingElsewhere = (pushkey) => working.some((c) => c.pushkey !== pushkey);
  // A native client that hasn't registered its APNs token yet can't be matched
  // to its pushkey. It is assumed to be the phone, so the room on its screen
  // stays quiet during the seconds between app launch and registration.
  const unregisteredNativeHere = active.some(
    (c) => !c.pushkey && isNativeClient(c) && shows(c)
  );

  // Why a device is kept quiet, naming the client responsible, or null to
  // notify it. Same rules as the checks above; the reason goes into the
  // per-push log line so a missed notification can be explained afterwards.
  const who = (c) => (c?.pushkey ? shortKey(c.pushkey) : c?.clientId ?? "?");
  const quietReason = (pushkey, native) => {
    if (native && showingRoom(pushkey)) return "showing-room";
    if (native && unregisteredNativeHere) {
      return `unregistered-native(${who(active.find((c) => !c.pushkey && isNativeClient(c) && shows(c)))})`;
    }
    if (!native && inForeground(pushkey)) return "foreground";
    if (chattingElsewhere(pushkey)) {
      return `chatting-on(${who(active.find((c) => c.pushkey !== pushkey && shows(c)))})`;
    }
    if (workingElsewhere(pushkey)) {
      return `working-on(${who(working.find((c) => c.pushkey !== pushkey))})`;
    }
    return null;
  };
  // One entry per device: "<key> sent", "<key> skip:<reason>", "<key> apns:<status> <body>".
  const decisions = [];

  // Shared by the APNs payload (service extension) and the Web Push icon.
  const avatarUrl = signedMediaUrl(await avatarPromise);

  await Promise.all(
    devices.map(async (device) => {
      const pushkey = device.pushkey;
      if (!pushkey) return;

      const subscription = parseWebPushKey(pushkey);

      if (!subscription) {
        // APNs device token (native iOS app)
        if (!apnsConfigured()) {
          return; // APNs not configured — don't reject, token may be valid later
        }
        const quiet = quietReason(pushkey, true);
        if (quiet) {
          presenceSkipped += 1;
          decisions.push(`${shortKey(pushkey)} skip:${quiet}`);
          return;
        }
        const apnsPayload = apnsPayloadFor(notification, avatarUrl);
        if (apnsPayload.aps.badge != null) lastBadge.set(pushkey, apnsPayload.aps.badge);
        // A timeout doesn't say whether Apple got it, so every attempt carries
        // the event id: a retry replaces the first alert, never doubles it.
        const send = () => {
          if (apnsPayload.aps.badge != null) apnsPayload.aps.badge = lastBadge.get(pushkey);
          return apnsSendWithFallback(pushkey, apnsPayload, { collapseId: event_id });
        };
        const r = await send();
        if (r.status === 410 || (r.status === 400 && r.body.includes("BadDeviceToken"))) {
          rejected.push(pushkey);
        }
        if (r.status === 200) alerted.push(pushkey);
        const willRetry = isRetryable(r) && retryLater({
          roomId: room_id,
          pushkey,
          at: startedAt,
          send,
          onDone: async (last, attempts) => {
            logPush(`${source}-retry`, room_id, event_id, `${shortKey(pushkey)} ${apnsOutcome(last)} (retry ${attempts})`);
            if (last.status === 200) await recordAlerted(room_id, [pushkey]);
          },
        });
        decisions.push(`${shortKey(pushkey)} ${apnsOutcome(r)}${willRetry ? " (will retry)" : ""}`);
        return;
      }

      // Skipped here rather than in the service worker: on iOS a push that
      // shows nothing counts as silent, and Safari revokes the subscription
      // for those. Not sending it at all is safe.
      const quiet = quietReason(pushkey, false);
      if (quiet) {
        presenceSkipped += 1;
        decisions.push(`${shortKey(pushkey)} skip:${quiet}`);
        return;
      }

      try {
        ensureVapid();
        await webpush.sendNotification(subscription, JSON.stringify(webPushPayloadFor(notification, avatarUrl)));
        decisions.push(`${shortKey(pushkey)} sent`);
      } catch (err) {
        decisions.push(`${shortKey(pushkey)} webpush:${err.statusCode ?? "error"}`);
        if (err.statusCode === 410 || err.statusCode === 404) {
          rejected.push(pushkey);
        }
      }
    })
  );

  // So reading the room on another device can clear these (live-activity.js).
  await recordAlerted(room_id, alerted);

  // Leaves a trace of which branch ran for this message — see recordNotify.
  await recordNotify({
    roomId: room_id,
    eventId: event_id ?? null,
    source,
    // How long the handler took: the homeserver retries when this runs long,
    // which is what duplicate deliveries look like from the device.
    ms: Date.now() - startedAt,
    devices: devices.length,
    activeClients: active.length,
    presenceSkipped,
    decisions,
  });
  logPush(source, room_id, event_id, decisions.join(", ") || "no devices");

  return { rejected };
}

/**
 * Badge-only update for the native app, from a homeserver push that has
 * counts but no readable content — an encrypted event. The alert itself comes
 * from the bot (_bot-push.js), which can't know the unread count, so the two
 * halves arrive separately: an alert without `badge` leaves the badge alone,
 * and this sets it. Web Push gets nothing: a push that shows nothing counts as
 * silent there, and Safari revokes subscriptions for those.
 */
export async function deliverBadge({ counts, devices = [] }) {
  if (counts?.unread == null || !apnsConfigured()) return { rejected: [] };
  const rejected = [];
  await Promise.all(
    devices.map(async ({ pushkey }) => {
      if (!pushkey || parseWebPushKey(pushkey)) return;
      lastBadge.set(pushkey, counts.unread);
      const r = await apnsSendWithFallback(pushkey, { aps: { badge: counts.unread } }, { priority: 5 });
      if (r.status === 410 || (r.status === 400 && r.body.includes("BadDeviceToken"))) rejected.push(pushkey);
    })
  );
  return { rejected };
}
