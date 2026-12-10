/**
 * The context snapshot voice mode reads at session start (BEN-390), so Grok
 * can answer "what's on today", "is the AC on", "what's playing" without a
 * round trip through the room's agent.
 *
 * Read-only. It only calls the existing Hermes helpers, never anything that
 * changes state:
 *   calendar   ~/.hermes/scripts/calendar_cache.py get   (today + tomorrow)
 *   home       ~/.hermes/scripts/ha_helper.py template    (people, lights, AC, Spotify)
 *   TV         ~/.hermes/scripts/tv.py power state        (HDMI-CEC; HA can't see the panel)
 *   reminders  ~/.hermes/scripts/fastmail_tasks.py list   (CalDAV VTODO, all lists)
 *   Linear     linear list --team BEN                     (in progress or assigned)
 *
 * Fails soft: every source has a timeout and falls back to its last good
 * value, or is left out. Reminders take ~8 s live (CalDAV), so they refresh
 * in the background every few minutes and requests never wait on them.
 *
 * Served by construct-api.mjs at /_construct/voice-snapshot.
 */
import { execFile } from "node:child_process";
import { homedir } from "node:os";

const HOME = homedir();
const SCRIPTS = `${HOME}/.hermes/scripts`;
const TZ = "Europe/Istanbul";
const SNAPSHOT_TTL_MS = 45_000;
const FAST_TIMEOUT_MS = 3_000;
const REMINDERS_EVERY_MS = 5 * 60_000;
const REMINDERS_TIMEOUT_MS = 30_000;

function run(cmd, args, timeout) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { cwd: SCRIPTS, timeout, maxBuffer: 4 << 20, env: process.env }, (err, stdout) => {
      if (err) reject(err);
      else resolve(stdout);
    });
  });
}
const py = (script, args, timeout = FAST_TIMEOUT_MS) => run("python3", [`${SCRIPTS}/${script}`, ...args], timeout);

/** Dates in Istanbul, as YYYY-MM-DD. */
function ymd(d) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
}
function hm(iso) {
  return new Intl.DateTimeFormat("en-GB", { timeZone: TZ, hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(iso));
}
function clip(s, n = 80) {
  s = String(s ?? "").replace(/\s+/g, " ").trim();
  return s.length > n ? `${s.slice(0, n - 1)}…` : s;
}

// ── sources ────────────────────────────────────────────────────────────────

async function calendar() {
  const now = new Date();
  const today = ymd(now);
  const tomorrow = ymd(new Date(now.getTime() + 86_400_000));
  const events = JSON.parse(await py("calendar_cache.py", ["get", "--date", today, "--days", "2"]));
  // What's already over is no news (BEN-398): today lists only what's ahead.
  const day = (date) =>
    events
      .filter((e) => (e.all_day ? e.start === date : ymd(new Date(e.start)) === date))
      .filter((e) => e.all_day || !e.end || new Date(e.end) > now)
      .sort((a, b) => (a.all_day === b.all_day ? String(a.start).localeCompare(String(b.start)) : a.all_day ? -1 : 1))
      .slice(0, 10)
      .map((e) => (e.all_day ? `all day ${clip(e.title)}` : `${hm(e.start)}–${hm(e.end)} ${clip(e.title)}`))
      .join("; ") || "nothing";
  return [`Calendar, rest of today: ${day(today)}`, `Calendar tomorrow: ${day(tomorrow)}`];
}

const HOME_TEMPLATE = `{% set sp = 'media_player.spotifyplus_h_sinan_aksay' %}{% set ns = namespace(people=[]) %}{% for p in states.person %}{% set ns.people = ns.people + [[p.name, p.state]] %}{% endfor %}{{ {
  'people': ns.people,
  'lights_on': states.light | rejectattr('entity_id', 'search', 'all_lights|awtrix') | selectattr('state', 'eq', 'on') | map(attribute='name') | list,
  'lights_total': states.light | rejectattr('entity_id', 'search', 'all_lights|awtrix') | list | count,
  'ac': states('input_boolean.ac_on'),
  'spotify': states(sp),
  'title': state_attr(sp, 'media_title'),
  'artist': state_attr(sp, 'media_artist'),
} | tojson }}`;

async function home() {
  const h = JSON.parse(await py("ha_helper.py", ["template", HOME_TEMPLATE]));
  // person.wunnle's friendly name is his username; Grok calls him Sinan.
  const people = h.people.map(([name, state]) => [/^wunnle$/i.test(name) ? "Sinan" : name, state]).map(([name, state]) => `${name} ${state === "home" ? "home" : state === "not_home" ? "away" : state}`).join(", ");
  const lights = h.lights_on.length ? `${h.lights_on.join(", ")} on (others off)` : `all ${h.lights_total} off`;
  const music = h.spotify === "playing" && h.title
    ? `playing "${clip(h.title, 60)}"${h.artist ? ` by ${clip(h.artist, 40)}` : ""}`
    : h.spotify === "paused" && h.title ? `paused on "${clip(h.title, 60)}"` : "not playing";
  return [`Who's home: ${people}`, `Lights: ${lights}`, `AC: ${h.ac === "on" ? "on" : h.ac === "off" ? "off" : "unknown"}`, `Spotify: ${music}`];
}

async function tv() {
  const t = JSON.parse(await py("tv.py", ["power", "state"]));
  return [`TV: ${t.state === "on" || t.state === "off" ? t.state : "unknown"}`];
}

const rank = (i) => ({ started: 0, unstarted: 1 })[i.state?.type] ?? 2;

async function linear() {
  const issues = JSON.parse(await run(`${HOME}/.local/bin/linear`, ["list", "--team", "BEN", "--limit", "100"], 8_000));
  const open = issues
    .filter((i) => !["completed", "canceled"].includes(i.state?.type))
    .filter((i) => i.state?.type === "started" || i.assignee)
    // In progress first, then assigned work that's queued, then the backlog.
    .sort((a, b) => rank(a) - rank(b))
    .slice(0, 6)
    .map((i) => `${i.identifier} ${clip(i.title, 70)} [${i.state?.name}]`);
  return [`Linear BEN, in progress or assigned: ${open.join("; ") || "none"}`];
}

async function reminders() {
  const tasks = JSON.parse(await py("fastmail_tasks.py", ["list", "--due", "dated", "--json"], REMINDERS_TIMEOUT_MS));
  const today = ymd(new Date());
  const tomorrow = ymd(new Date(Date.now() + 86_400_000));
  const fmt = (t) => `${clip(t.title, 70)}${t.list && t.list !== "Reminders" ? ` (${t.list})` : ""}`;
  const open = tasks.filter((t) => !t.completed && t.due);
  const overdue = open.filter((t) => t.due < today);
  const dueToday = open.filter((t) => t.due === today);
  const dueTomorrow = open.filter((t) => t.due === tomorrow);
  const list = (ts) => (ts.length ? ts.slice(0, 6).map(fmt).join("; ") + (ts.length > 6 ? ` (+${ts.length - 6} more)` : "") : "none");
  return [
    `Tasks overdue: ${list(overdue)}`,
    `Tasks due today: ${list(dueToday)}`,
    `Tasks due tomorrow: ${list(dueTomorrow)}`,
  ];
}

// ── caching ────────────────────────────────────────────────────────────────

/** Last good lines per source, so one flaky helper doesn't blank its part. */
const lastGood = new Map(); // name -> { lines, at }

async function source(name, fn) {
  const t0 = Date.now();
  try {
    const lines = await fn();
    lastGood.set(name, { lines, at: Date.now() });
    return { name, lines, ms: Date.now() - t0 };
  } catch (err) {
    const prev = lastGood.get(name);
    // A stale value up to 15 minutes old beats a gap.
    const lines = prev && Date.now() - prev.at < 15 * 60_000 ? prev.lines : [];
    return { name, lines, ms: Date.now() - t0, error: clip(err?.message || err, 120) };
  }
}

let remindersRun = null;
function refreshReminders() {
  remindersRun ??= source("reminders", reminders).finally(() => { remindersRun = null; });
  return remindersRun;
}
let remindersTimer = null;

/** Start the background reminders refresh. Called once by the server. */
export function startVoiceSnapshot() {
  if (remindersTimer) return;
  refreshReminders();
  remindersTimer = setInterval(refreshReminders, REMINDERS_EVERY_MS);
  remindersTimer.unref?.();
}

let cached = null; // { body, at }
let inflight = null;

async function build() {
  const t0 = Date.now();
  const parts = await Promise.all([source("home", home), source("tv", tv), source("calendar", calendar), source("linear", linear)]);
  const rem = lastGood.get("reminders");
  const now = new Date();
  const when = new Intl.DateTimeFormat("en-GB", { timeZone: TZ, weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false }).format(now);
  const lines = [
    `Now: ${when} (Istanbul)`,
    ...parts.find((p) => p.name === "home").lines,
    ...parts.find((p) => p.name === "tv").lines,
    ...parts.find((p) => p.name === "calendar").lines,
    ...(rem && Date.now() - rem.at < 30 * 60_000 ? rem.lines : []),
    ...parts.find((p) => p.name === "linear").lines,
  ];
  const errors = Object.fromEntries(parts.filter((p) => p.error).map((p) => [p.name, p.error]));
  if (!rem) errors.reminders = "not loaded yet";
  return {
    text: lines.join("\n"),
    at: now.toISOString(),
    ms: Date.now() - t0,
    sources: Object.fromEntries(parts.map((p) => [p.name, p.ms])),
    remindersAgeS: rem ? Math.round((Date.now() - rem.at) / 1000) : null,
    errors,
  };
}

/** The snapshot, at most SNAPSHOT_TTL_MS old. Never throws. */
export async function voiceSnapshot() {
  if (cached && Date.now() - cached.at < SNAPSHOT_TTL_MS) return { ...cached.body, cached: true };
  inflight ??= build()
    .then((body) => { cached = { body, at: Date.now() }; return body; })
    .finally(() => { inflight = null; });
  return { ...(await inflight), cached: false };
}
