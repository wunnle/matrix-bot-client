#!/usr/bin/env node
/**
 * Construct's /api on the Pi, for the self-hosted kafagoz.com account (BEN-379).
 *
 * Vercel's copy of these routes keeps its state in matrix.org account data and
 * can't reach the tailnet-only homeserver. This runs the same api/*.js handlers
 * against the local Tuwunel instead, so Live Activity cards, button taps,
 * shares and widgets work without matrix.org. State is stored as account data
 * on the account behind MATRIX_ACCESS_TOKEN (@wunnle:kafagoz.com).
 *
 * Reachable only on the tailnet, mounted beside the homeserver:
 *   tailscale serve --bg --https=6443 --set-path=/_construct http://127.0.0.1:8781
 * The client uses <homeserver>/_construct as its API base (src/lib/apiUrl.ts).
 * Bots on the Pi call http://127.0.0.1:8781/api/... directly.
 *
 *   /api/<route>     the Vercel handler of the same name (ROUTES below)
 *   /device-token    mints a device token (BEN-378, see api/_device-token.js)
 *   /voice-snapshot  voice mode's context snapshot (BEN-390, voice-snapshot.mjs)
 *   /catchup[/<id>]  the catch-up cache: headlines, or one section (BEN-392, catchup.mjs)
 *   /voice-log       POST a voice session's transcript; posted as @jane in the Jane room (BEN-396)
 *   /voice-action    POST one of Jane's confirmed writes: Discord done/pending, reminder, Linear task (BEN-395)
 *   /jane-memory     GET Jane's shared memory, POST one entry to it (BEN-397, jane_memory.py)
 *   /visits          POST the iPad's visits, for two weeks (visits-store.mjs); read with construct-visits
 *   /perf            POST the app's boot/tap timings; read with construct-perf
 *
 * Config, read before the handlers load (they read process.env at import):
 *   ~/.hermes/.env                   CONSTRUCT_INTENT_SECRET → INTENT_SECRET
 *   ~/projects/selfhost-matrix/accounts/wunnle.json   → MATRIX_ACCESS_TOKEN
 *   ~/.config/construct-api/env      APNS_KEY_ID, APNS_TEAM_ID,
 *                                    APNS_PRIVATE_KEY, APNS_TOPIC; any override
 *                                    (chmod 600, never in git)
 */
import http from "node:http";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const HOME = homedir();
const API_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "api");

function envFile(path) {
  const out = {};
  try {
    for (const line of readFileSync(path, "utf8").split("\n")) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
      if (m) out[m[1]] = m[2].replace(/^["']|["']$/g, "");
    }
  } catch { /* optional */ }
  return out;
}

function accountToken(path) {
  try { return JSON.parse(readFileSync(path, "utf8")).access_token; } catch { return undefined; }
}

const hermes = envFile(`${HOME}/.hermes/.env`);
const local = envFile(`${HOME}/.config/construct-api/env`);
const defaults = {
  MATRIX_HOMESERVER: "http://127.0.0.1:6167",
  MATRIX_ACCESS_TOKEN: accountToken(`${HOME}/projects/selfhost-matrix/accounts/wunnle.json`),
  INTENT_SECRET: hermes.CONSTRUCT_INTENT_SECRET,
  MEDIA_ALLOWED_SERVERS: "kafagoz.com",
  DEVICE_TOKEN_USERS: "@wunnle:kafagoz.com",
  // Notification avatars (api/_push.js) link here, so the phone fetches them
  // from the Pi over the tailnet rather than from Vercel.
  MEDIA_BASE_URL: "https://bender.tale-bellatrix.ts.net:6443/_construct/api/media",
  // The agent bot posts in every agent room; titles go by room for it.
  AGENT_BOT_IDS: "@bender:kafagoz.com",
  // Lobby experts' own rooms: their Lobby pushes show that room's picture
  // (Bender, Data, Kleiner, Scruffy) instead of the Lobby's.
  SENDER_AVATAR_ROOMS: [
    "@generalist:kafagoz.com=!AFWTH3D1MqgVoy95aH:kafagoz.com",
    "@data:kafagoz.com=!gAjbiJrgWD1u8mFrY7:kafagoz.com",
    "@professor:kafagoz.com=!EtVsRl0txiDXXzs3g2:kafagoz.com",
    "@scruffy:kafagoz.com=!UCFzcurdYH9qKGbzpg:kafagoz.com",
  ].join(","),
  PORT: "8781",
};
for (const [k, v] of Object.entries({ ...defaults, ...local })) {
  if (v !== undefined && process.env[k] === undefined) process.env[k] = v;
}
for (const k of ["MATRIX_ACCESS_TOKEN", "INTENT_SECRET"]) {
  if (!process.env[k]) { console.error(`${k} is not set`); process.exit(1); }
}
if (!process.env.APNS_PRIVATE_KEY) console.warn("APNS_* not set: cards can't be pushed until ~/.config/construct-api/env has them");

/** Routes served here. The rest (maps, Linear, Discord, frame checks) need
    keys that live only in Vercel and don't touch the homeserver. */
const ROUTES = new Set([
  "activity", "live-activity", "send-message", "send-file", "wait-reply", "widget", "media",
]);

/**
 * The push gateway for Tuwunel's pushers (BEN-384), the same matrix-push.js
 * Vercel runs, so presence muting, dedupe, clear-on-read and avatars read the
 * local account. Tuwunel reaches it over the tailnet:
 *   https://bender.tale-bellatrix.ts.net:6443/_construct/_matrix/push/v1/notify
 * which its ip_range_denylist allows for the Pi's own tailnet /32 only
 * (~/projects/selfhost-matrix/tuwunel.toml).
 *
 * The spec gives the gateway no authentication, so only devices that are
 * really @wunnle's pushers to this gateway are delivered to; anything else on
 * the tailnet can't push to an arbitrary token through it. Listed live from
 * Tuwunel, cached briefly.
 */
const NOTIFY_PATH = "/_matrix/push/v1/notify";
let pusherCache = { keys: null, at: 0 };
async function ownPushkeys() {
  if (pusherCache.keys && Date.now() - pusherCache.at < 60_000) return pusherCache.keys;
  const r = await fetch(`${process.env.MATRIX_HOMESERVER.replace(/\/$/, "")}/_matrix/client/v3/pushers`, {
    headers: { Authorization: `Bearer ${process.env.MATRIX_ACCESS_TOKEN}` },
    signal: AbortSignal.timeout(5000),
  });
  if (!r.ok) throw new Error(`pushers: HTTP ${r.status}`);
  const { pushers = [] } = await r.json();
  const keys = new Set(
    pushers.filter((p) => p.kind === "http" && p.data?.url?.endsWith(`/_construct${NOTIFY_PATH}`)).map((p) => p.pushkey)
  );
  pusherCache = { keys, at: Date.now() };
  return keys;
}

async function notify(req, res) {
  if (req.method !== "POST") return res.status(405).end();
  req.body = await parseBody(req);
  // The bot's encrypted-room path (?from=bot) authenticates itself.
  if (req.query?.from !== "bot") {
    const n = req.body?.notification;
    if (!n) return res.status(400).json({ rejected: [] });
    const devices = n.devices ?? [];
    let keys = await ownPushkeys();
    // A pusher registered seconds ago may not be in the cache yet.
    if (devices.some((d) => !keys.has(d.pushkey))) { pusherCache.at = 0; keys = await ownPushkeys(); }
    const dropped = devices.length - devices.filter((d) => keys.has(d.pushkey)).length;
    if (dropped) console.log(`notify: dropped ${dropped} unknown pushkey(s)`);
    n.devices = devices.filter((d) => keys.has(d.pushkey));
    // Never report an unknown key as rejected: it isn't ours to unregister.
    if (!n.devices.length) return res.status(200).json({ rejected: [] });
  }
  const { fn } = await handlerFor("matrix-push");
  await fn(req, res);
}

const { deviceTokenKey, signDeviceToken } = await import("../api/_device-token.js");
const KEY = deviceTokenKey(process.env);
const USERS = new Set(process.env.DEVICE_TOKEN_USERS.split(",").map((s) => s.trim()).filter(Boolean));
const HOMESERVER = process.env.MATRIX_HOMESERVER.replace(/\/$/, "");
const ORIGINS = new Set(["https://construct.kafagoz.com", "capacitor://localhost"]);

/** Vercel's Node helpers, the part of them these handlers use. */
function vercelize(req, res, url) {
  req.query = Object.fromEntries(url.searchParams);
  res.status = (code) => { res.statusCode = code; return res; };
  res.json = (obj) => {
    if (!res.getHeader("Content-Type")) res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.end(JSON.stringify(obj));
    return res;
  };
  res.send = (body) => {
    if (body === undefined || body === null) return res.end();
    if (Buffer.isBuffer(body) || typeof body === "string") return res.end(body);
    return res.json(body);
  };
}

async function readBody(req) {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  return Buffer.concat(chunks);
}

async function parseBody(req) {
  const type = (req.headers["content-type"] || "").split(";")[0].trim();
  const raw = await readBody(req);
  if (!raw.length) return undefined;
  if (type === "application/json") {
    try { return JSON.parse(raw.toString("utf8")); } catch { return undefined; }
  }
  if (type === "application/x-www-form-urlencoded") return Object.fromEntries(new URLSearchParams(raw.toString("utf8")));
  if (type.startsWith("text/")) return raw.toString("utf8");
  return raw;
}

/**
 * GET /voice-snapshot (BEN-390): a few hundred tokens of calendar, home,
 * reminders and Linear state that voice mode reads at session start. Pi-only
 * (it calls the Hermes helpers), read-only, cached ~45 s, and authed like
 * the intent endpoints. See voice-snapshot.mjs.
 */
const { cors } = await import("../api/_cors.js");
const { authorized } = await import("../api/_auth.js");
const { voiceSnapshot, startVoiceSnapshot } = await import("./voice-snapshot.mjs");
startVoiceSnapshot();

async function voiceSnapshotRoute(req, res) {
  if (cors(req, res)) return;
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "GET") return res.status(405).json({ error: "method not allowed" });
  if (!(await authorized(req))) return res.status(401).json({ error: "unauthorized" });
  return res.status(200).json(await voiceSnapshot());
}

/**
 * GET /catchup[?fresh=1] and /catchup/<section> (BEN-392): the catch-up
 * cache voice mode walks through (Linear inbox, Discord, triage,
 * observability, tasks), each with the agent that owns follow-ups. Same auth
 * as /voice-snapshot. See catchup.mjs.
 */
const { catchupOverview, catchupSection, startCatchup, refresh: refreshCatchup } = await import("./catchup.mjs");
startCatchup();

async function catchupRoute(req, res, url, section) {
  if (cors(req, res)) return;
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "GET") return res.status(405).json({ error: "method not allowed" });
  if (!(await authorized(req))) return res.status(401).json({ error: "unauthorized" });
  if (!section) return res.status(200).json(catchupOverview({ fresh: url.searchParams.has("fresh"), items: url.searchParams.has("items") }));
  const body = await catchupSection(section);
  return body ? res.status(200).json(body) : res.status(404).json({ error: "no such section" });
}

/**
 * POST /voice-log (BEN-396): a finished voice session's transcript, posted
 * into the Jane room as @jane, one message per session. The client sends
 * { roomId, roomName, startedAt, endedAt, lines: [{ who, text, state? }] }.
 */
const JANE = (() => { try { return JSON.parse(readFileSync(`${HOME}/projects/selfhost-matrix/accounts/jane.json`, "utf8")); } catch { return null; } })();
const JANE_ROOM = process.env.JANE_ROOM || "!214_E1KapF3pMiGR6OiNjsAyL0Cr_0nlwrC7xit-4rI";

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const hhmm = (ms) => new Date(ms).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "Europe/Istanbul" });

function formatVoiceLog({ roomName, startedAt, endedAt, lines, cut }) {
  const mins = Math.max(1, Math.round((endedAt - startedAt) / 60000));
  const head = `🎙️ ${hhmm(startedAt)}–${hhmm(endedAt)} · ${mins} min${roomName ? ` · from ${roomName}` : ""}`;
  const plain = [head, ...(cut ? [`(${cut} earlier lines not kept)`] : [])];
  const html = [`<p><strong>${esc(head)}</strong>${cut ? `<br><em>(${cut} earlier lines not kept)</em>` : ""}</p>`];
  for (const l of lines) {
    const text = String(l.text ?? "").trim();
    if (!text) continue;
    if (l.who === "screen") {
      // What her screen showed or he tapped (BEN-398), for reading a session back.
      plain.push(`🖥 ${text}`);
      html.push(`<p><small>🖥 ${esc(text)}</small></p>`);
    } else if (l.who === "tool") {
      const who = typeof l.agent === "string" && l.agent && l.agent !== "the room's agent" ? l.agent.slice(0, 40) : "the room";
      // Jane's own writes (BEN-395) are things she did, not asks.
      const s = who === "Jane" ? `↪ ${text} (${l.state === "answered" ? "done" : l.state || "sent"})` : `↪ asked ${who}: “${text}” (${l.state || "sent"})`;
      plain.push(s);
      html.push(`<p><em>${esc(s)}</em></p>`);
    } else {
      const who = l.who === "you" ? "Sinan" : "Jane";
      plain.push(`${who}: ${text}`);
      html.push(`<p><strong>${who}:</strong> ${esc(text)}</p>`);
    }
  }
  return { msgtype: "m.notice", body: plain.join("\n"), format: "org.matrix.custom.html", formatted_body: html.join(""), "com.construct.voice_log": true };
}

async function voiceLogRoute(req, res) {
  if (cors(req, res)) return;
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "POST") return res.status(405).json({ error: "method not allowed" });
  if (!(await authorized(req))) return res.status(401).json({ error: "unauthorized" });
  if (!JANE?.access_token) return res.status(503).json({ error: "no Jane account" });
  const b = await parseBody(req);
  const lines = Array.isArray(b?.lines) ? b.lines.slice(-200) : [];
  const startedAt = Number(b?.startedAt), endedAt = Number(b?.endedAt);
  if (!lines.length || !startedAt || !endedAt) return res.status(400).json({ error: "bad transcript" });
  const content = formatVoiceLog({ roomName: typeof b.roomName === "string" ? b.roomName.slice(0, 100) : "", startedAt, endedAt, lines, cut: Number(b.cut) || 0 });
  const txn = `voice-${startedAt}-${Date.now()}`;
  const r = await fetch(`${HOMESERVER}/_matrix/client/v3/rooms/${encodeURIComponent(JANE_ROOM)}/send/m.room.message/${txn}`, {
    method: "PUT",
    headers: { Authorization: `Bearer ${JANE.access_token}`, "Content-Type": "application/json" },
    body: JSON.stringify(content),
    signal: AbortSignal.timeout(8000),
  });
  if (!r.ok) {
    console.error(`voice-log: send ${r.status} ${(await r.text()).slice(0, 200)}`);
    return res.status(502).json({ error: "could not post" });
  }
  return res.status(200).json({ ok: true, eventId: (await r.json()).event_id });
}

/**
 * POST /voice-action (BEN-395): Jane's own small writes, which Sinan has
 * confirmed out loud: mark a Discord alert done or pending, add a Fastmail
 * reminder, file a BEN Linear issue. Also rows he ticks off in the "Needs you"
 * panel, and Apply on a triage card. See voice-actions.mjs.
 */
const { voiceAction } = await import("./voice-actions.mjs");
const REFRESHES = { discord: "discord", task: "tasks", complete_task: "tasks", triage: "triage" };
const refreshes = (b) => (b.kind === "needs" ? (b.act.kind === "linear" ? "linear_inbox" : "discord") : REFRESHES[b.kind]);

async function voiceActionRoute(req, res) {
  if (cors(req, res)) return;
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "POST") return res.status(405).json({ error: "method not allowed" });
  if (!(await authorized(req))) return res.status(401).json({ error: "unauthorized" });
  const b = (req.body = await parseBody(req));
  try {
    const out = await voiceAction(b);
    // So the next read_briefing already shows the change.
    try { refreshCatchup(refreshes(b)); } catch { /* the 5-min pass catches up */ }
    return res.status(200).json({ ok: true, ...out });
  } catch (err) {
    if (err.status) return res.status(err.status).json({ ok: false, error: err.message });
    console.error(`voice-action ${b?.kind}:`, err?.message || err);
    return res.status(502).json({ ok: false, error: String(err?.message || err).slice(0, 200) });
  }
}

/**
 * GET/POST /jane-memory (BEN-397): Jane's memory, shared by both sides of her.
 * It is the `jane` Hermes profile's built-in memory, which TextJane (the Jane
 * room) uses natively. VoiceJane reads it at session start and adds to it
 * with her remember tool. Both go through ~/.hermes/scripts/jane_memory.py,
 * which uses Hermes' own MemoryStore (lock, caps, § format).
 *   GET              → { memory: [..], user: [..], limits }
 *   POST {target: "user"|"memory", content} → Hermes' memory-tool result
 */
const { execFile } = await import("node:child_process");
const JANE_MEMORY = [`${HOME}/.hermes/hermes-agent/venv/bin/python`, `${HOME}/.hermes/scripts/jane_memory.py`];

function janeMemory(args) {
  return new Promise((resolve, reject) => {
    execFile(JANE_MEMORY[0], [JANE_MEMORY[1], ...args], { timeout: 20_000 }, (err, stdout, stderr) => {
      try { return resolve(JSON.parse(stdout)); } catch { /* no JSON: a crash */ }
      reject(new Error(String(stderr || err?.message || "no output").trim().split("\n").pop()));
    });
  });
}

async function janeMemoryRoute(req, res) {
  if (cors(req, res)) return;
  res.setHeader("Cache-Control", "no-store");
  if (!(await authorized(req))) return res.status(401).json({ error: "unauthorized" });
  try {
    if (req.method === "GET") return res.status(200).json(await janeMemory(["show"]));
    if (req.method !== "POST") return res.status(405).json({ error: "method not allowed" });
    const b = await parseBody(req);
    const content = typeof b?.content === "string" ? b.content.trim().slice(0, 500) : "";
    if (!content) return res.status(400).json({ success: false, error: "content is required" });
    const target = b.target === "user" ? "user" : "memory";
    const out = await janeMemory(["add", "--target", target, "--content", content]);
    console.log(`jane-memory: add ${target} ${out.success ? "ok" : `refused: ${out.error}`}`);
    return res.status(200).json(out);
  } catch (err) {
    console.error("jane-memory:", err?.message || err);
    return res.status(502).json({ success: false, error: String(err?.message || err).slice(0, 200) });
  }
}

/**
 * POST /perf: field timings from the app (src/lib/perf.ts), one JSON object
 * per launch ("boot") or per session end ("session"). Appended to a local
 * JSONL file, rotated at 5 MB; read with `construct-perf` (scripts/construct-perf.mjs).
 * No message content goes in: phases, tap latencies and element class names.
 */
const { appendFileSync, statSync, renameSync, mkdirSync } = await import("node:fs");
const PERF_DIR = `${HOME}/.local/state/construct`;
const PERF_LOG = `${PERF_DIR}/perf.jsonl`;

async function perfRoute(req, res) {
  if (cors(req, res)) return;
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "POST") return res.status(405).json({ error: "method not allowed" });
  if (!(await authorized(req))) return res.status(401).json({ error: "unauthorized" });
  const raw = await readBody(req);
  if (raw.length > 32_000) return res.status(413).json({ error: "too big" });
  let b;
  try { b = JSON.parse(raw.toString("utf8")); } catch { return res.status(400).json({ error: "bad json" }); }
  if (b?.kind !== "boot" && b?.kind !== "session") return res.status(400).json({ error: "bad kind" });
  try {
    mkdirSync(PERF_DIR, { recursive: true });
    try { if (statSync(PERF_LOG).size > 5_000_000) renameSync(PERF_LOG, `${PERF_LOG}.1`); } catch { /* first write */ }
    appendFileSync(PERF_LOG, JSON.stringify({ at: new Date().toISOString(), ua: String(req.headers["user-agent"] || "").slice(0, 160), ...b }) + "\n");
  } catch (err) {
    console.error("perf:", err?.message || err);
    return res.status(500).json({ error: "could not store" });
  }
  return res.status(204).end();
}

/**
 * POST /visits: { device, visits: [...] } from the native app, when the visit
 * log is switched on there. 410 once the two weeks are over, which switches it
 * off. Write-only on purpose: nothing can read positions back over HTTP.
 */
const { visitStore } = await import("./visits-store.mjs");
const visits = visitStore();
function expireVisits() {
  try { if (visits.expire()) console.log("visits: deleted, their time was up"); }
  catch (err) { console.error("visits: could not delete:", err?.message || err); }
}
expireVisits();
setInterval(expireVisits, 3_600_000).unref();

async function visitsRoute(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "POST") return res.status(405).json({ error: "method not allowed" });
  if (!(await authorized(req))) return res.status(401).json({ error: "unauthorized" });
  const b = await parseBody(req);
  if (!Array.isArray(b?.visits) || b.visits.length > 200) return res.status(400).json({ error: "bad visits" });
  const stored = visits.add(b.device === "ipad" ? "ipad" : "iphone", b.visits);
  if (stored === null) return res.status(410).json({ error: "collection is over" });
  return res.status(200).json({ ok: true, stored });
}

const handlers = new Map();
async function handlerFor(route) {
  if (!handlers.has(route)) {
    const mod = await import(join(API_DIR, `${route}.js`));
    handlers.set(route, { fn: mod.default, rawBody: mod.config?.api?.bodyParser === false });
  }
  return handlers.get(route);
}

async function deviceToken(req, res) {
  const origin = req.headers.origin;
  if (origin && ORIGINS.has(origin)) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Vary", "Origin");
  }
  res.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type");
  res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
  res.setHeader("Cache-Control", "no-store");
  if (req.method === "OPTIONS") return res.status(204).end();
  if (req.method !== "POST") return res.status(405).json({ error: "method not allowed" });
  const m = (req.headers.authorization || "").match(/^Bearer\s+(\S+)$/);
  if (!m) return res.status(401).json({ error: "missing token" });
  let userId = null;
  try {
    const r = await fetch(`${HOMESERVER}/_matrix/client/v3/account/whoami`, {
      headers: { Authorization: `Bearer ${m[1]}` },
      signal: AbortSignal.timeout(5000),
    });
    if (r.ok) userId = (await r.json())?.user_id ?? null;
    else if (r.status >= 500) return res.status(502).json({ error: "homeserver unavailable" });
  } catch {
    return res.status(502).json({ error: "homeserver unavailable" });
  }
  if (!userId) return res.status(401).json({ error: "unknown token" });
  if (!USERS.has(userId)) {
    console.log(`device-token: refused ${userId}`);
    return res.status(403).json({ error: "forbidden" });
  }
  const { token, expiresAt } = signDeviceToken(KEY, userId);
  console.log(`device-token: minted for ${userId}, expires ${new Date(expiresAt).toISOString()}`);
  return res.status(200).json({ token, expiresAt, userId });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || "/", "http://localhost");
  // tailscale serve may or may not strip the /_construct mount.
  const path = url.pathname.replace(/^\/_construct(?=\/)/, "");
  vercelize(req, res, url);
  // One line per request, no credentials: the method, path, status and, for
  // a JSON body, its action and activityId. Handlers often answer 200 with
  // {ok:false, error} (see live-activity.js), so log that error too.
  const t0 = Date.now();
  const json = res.json;
  let replyError = null;
  res.json = (obj) => {
    if (obj && obj.ok === false && obj.error) replyError = String(obj.error).slice(0, 200);
    return json(obj);
  };
  res.on("finish", () => {
    if (req.method === "OPTIONS") return;
    const b = req.body && typeof req.body === "object" && !Buffer.isBuffer(req.body) ? req.body : {};
    const tags = [b.action ?? b.op, b.activityId ?? b.id].filter((v) => typeof v === "string").join(" ");
    console.log(`${req.method} ${path} ${res.statusCode} ${Date.now() - t0}ms${tags ? ` [${tags}]` : ""}${replyError ? ` error: ${replyError}` : ""}`);
  });
  try {
    if (path === "/device-token") return await deviceToken(req, res);
    if (path === NOTIFY_PATH) return await notify(req, res);
    if (path === "/voice-snapshot") return await voiceSnapshotRoute(req, res);
    if (path === "/voice-log") return await voiceLogRoute(req, res);
    if (path === "/voice-action") return await voiceActionRoute(req, res);
    if (path === "/jane-memory") return await janeMemoryRoute(req, res);
    if (path === "/visits") return await visitsRoute(req, res);
    if (path === "/perf") return await perfRoute(req, res);
    const catchup = path.match(/^\/catchup(?:\/([a-z_]+))?$/);
    if (catchup) return await catchupRoute(req, res, url, catchup[1]);
    const route = path.match(/^\/api\/([a-z-]+)$/)?.[1];
    if (!route || !ROUTES.has(route)) return res.status(404).json({ error: "not found" });
    const { fn, rawBody } = await handlerFor(route);
    if (!rawBody) req.body = await parseBody(req);
    await fn(req, res);
    if (!res.writableEnded) res.end();
  } catch (err) {
    console.error(`${req.method} ${path}:`, err?.stack || err);
    if (!res.headersSent) res.status(500).json({ error: "internal error" });
    else res.end();
  }
});

server.listen(Number(process.env.PORT), "127.0.0.1", () => console.log(`construct-api on 127.0.0.1:${process.env.PORT}`));
