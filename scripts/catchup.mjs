/**
 * The catch-up cache (BEN-392, Voice catch-up project): what's waiting on
 * Sinan, refreshed in the background so voice mode can walk through it with
 * no delay. Each section has an owner, the agent that handles follow-ups:
 *
 *   linear_inbox   colonist  his unread work Linear notifications      5 min
 *   discord        colonist  Discord pings needing him + kept pending  5 min
 *   triage         colonist  work Linear issues waiting in triage     15 min
 *   observability  colonist  alert pipeline, new Sentry, open NR      15 min
 *   tasks          data      Fastmail reminders + personal Linear      5 min
 *   calendar       data      today's events (and tomorrow's in detail) 5 min
 *
 * No LLM anywhere: the same calls Colonist's tools and the Hermes helpers
 * make, kept as text. Each section is { owner, headline, detail, at, error },
 * plus items/count for the cards voice mode shows on screen (BEN-398):
 * { id, title, sub?, url?, group, acts? }, acts being what a tap may do.
 * Overnight (00–08 Istanbul) everything slows to hourly. A request that finds
 * a section older than STALE_ON_READ_MS kicks a refresh (refresh-on-open).
 *
 * Read-only. Fails soft: a failed refresh keeps the last good value and
 * records the error. Persisted to ~/.local/state/construct/catchup.json so a
 * restart starts warm.
 *
 * Served by construct-api.mjs at /_construct/catchup and /_construct/catchup/<id>.
 */
import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { homedir } from "node:os";

const HOME = homedir();
const SCRIPTS = `${HOME}/.hermes/scripts`;
const COPILOT = `${HOME}/projects/colonist-copilot/src`;
const STATE_FILE = process.env.CATCHUP_STATE || `${HOME}/.local/state/construct/catchup.json`;
const TZ = "Europe/Istanbul";
const MIN = 60_000;
const NIGHT_EVERY_MS = 60 * MIN;
/** A read that finds a section older than this refreshes it (voice just opened). */
export const STALE_ON_READ_MS = 2 * MIN;
const DETAIL_MAX = 8000;
/** Items per section for the voice-mode cards (BEN-398). */
const ITEMS_MAX = 60;

function run(cmd, args, timeout = 30_000) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { cwd: SCRIPTS, timeout, maxBuffer: 8 << 20, env: process.env }, (err, stdout) => {
      if (err) reject(err);
      else resolve(stdout);
    });
  });
}
const py = (script, args, timeout) => run("python3", [`${SCRIPTS}/${script}`, ...args], timeout);
const copilot = (mod) => import(`${COPILOT}/${mod}.mjs`);

function clip(s, n = 160) {
  s = String(s ?? "").replace(/\s+/g, " ").trim();
  return s.length > n ? `${s.slice(0, n - 1)}…` : s;
}
function ymd(d) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
}
function istanbulHour(d = new Date()) {
  return Number(new Intl.DateTimeFormat("en-GB", { timeZone: TZ, hour: "2-digit", hour12: false }).format(d)) % 24;
}
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

// ── sources ────────────────────────────────────────────────────────────────

async function linearInbox() {
  const text = await (await copilot("linear")).inbox({});
  // First line: "N unread notification(s); M item(s) below, …"
  const m = text.match(/^(\d+) unread notification\(s\); (\d+) item/);
  const headline = m ? `${plural(+m[1], "unread notification")} across ${plural(+m[2], "item")}` : clip(text.split("\n")[0], 100);
  const items = inboxItems(text);
  return { headline, detail: text, items, count: items.length };
}

/** linear.inbox()'s text as items: "- TITLE · reasons · by X · age", then an
    optional quoted line and URL line, each indented. */
export function inboxItems(text) {
  const items = [];
  for (const line of String(text).split("\n")) {
    if (line.startsWith("- ")) {
      const parts = line.slice(2).split(" · ");
      const title = parts[0];
      const by = parts.find((p) => p.startsWith("by ")) || "";
      const ago = parts[parts.length - 1] || "";
      items.push({ id: `inbox-${items.length}`, title: clip(title, 140), sub: [by, ago].filter(Boolean).join(" · "), group: "Inbox" });
    } else if (items.length && /^\s+"/.test(line)) {
      const it = items[items.length - 1];
      it.sub = [clip(line.trim().replace(/^"|"$/g, ""), 120), it.sub].filter(Boolean).join(" · ");
    } else if (items.length && /^\s+https?:\/\//.test(line)) {
      const it = items[items.length - 1];
      it.url = line.trim();
      it.id = it.url;
    }
  }
  return items;
}

/** linear.triage()'s lines: "ENG-2158 [Triage] Title · assignee · … · upd 13h ago". */
export function triageItems(text) {
  return String(text).split("\n").filter((l) => /^[A-Z]+-\d+ /.test(l)).map((l) => {
    const key = l.split(" ")[0];
    const [head, ...rest] = l.slice(key.length + 1).replace(/^\[[^\]]*\]\s*/, "").split(" · ");
    return { id: key, title: clip(head, 140), sub: [key, ...rest].join(" · "), url: `https://linear.app/colonist/issue/${key}`, group: "Triage" };
  });
}

async function discord() {
  const digest = async (...args) => JSON.parse(await py("discord_digest.py", args, 30_000));
  const read = (f) => { try { return JSON.parse(fs.readFileSync(`${HOME}/.hermes/state/discord/${f}`, "utf8")); } catch { return {}; } };
  const open = await digest("alerts", "--open", "--since", "7d", "--json");
  const room = read("room.json");
  const pendingMap = room.pending || {};
  const done = room.done || {};
  const needs = open.filter((a) => !pendingMap[a.id] && !done[a.id]);
  const pending = Object.entries(pendingMap).filter(([id]) => !done[id]).sort(([, a], [, b]) => (b.at || 0) - (a.at || 0));
  const waiting = Object.values(read("summaries.json")).filter((s) => s?.status === "waiting_on_you");
  const where = (a) => a.thread_name || a.channel_name || "?";
  const lines = [];
  lines.push(`Needs you (${needs.length}):`);
  // [id …] is what Jane's discord_mark takes (BEN-395).
  for (const a of needs.slice(0, 15)) lines.push(`- [id ${a.id}] ${a.author} in #${where(a)}: "${clip(a.content)}" (${a.ts}) ${a.url || ""}`.trim());
  lines.push(`Kept pending (${pending.length}):`);
  for (const [id, p] of pending.slice(0, 15)) {
    const r = p.record || {};
    lines.push(`- [id ${id}] ${r.author} in #${where(r)}: "${clip(r.content)}"${p.note ? ` — note: ${clip(p.note, 80)}` : ""} ${r.url || ""}`.trim());
  }
  lines.push(`Threads waiting on you (${waiting.length}):`);
  for (const s of waiting.slice(0, 8)) lines.push(`- ${clip(s.topic, 80)}: ${clip(s.summary, 200)}`);
  const headline = [`${needs.length} need you`, `${pending.length} kept pending`, waiting.length ? plural(waiting.length, "thread") + " waiting on you" : null].filter(Boolean).join(", ");
  // For the voice-mode cards (BEN-398); `acts` are what a tap can do.
  const item = (id, r, group, acts) => ({ id, title: `${r.author || "?"} in #${where(r)}`, sub: clip(r.content, 140), url: r.url || undefined, at: r.ts, group, acts });
  const items = [
    ...needs.slice(0, 15).map((a) => item(a.id, a, "Needs you", ["done", "pend"])),
    ...pending.slice(0, 15).map(([id, p]) => item(id, p.record || {}, "Kept pending", ["done", "unpend"])),
  ];
  return { headline, detail: lines.join("\n"), items, count: needs.length };
}

async function triage() {
  const text = await (await copilot("linear")).triage();
  const issues = text.split("\n").filter((l) => /^[A-Z]+-\d+ /.test(l));
  const teams = {};
  for (const l of issues) { const t = l.split("-")[0]; teams[t] = (teams[t] || 0) + 1; }
  const byTeam = Object.entries(teams).sort((a, b) => b[1] - a[1]).map(([t, n]) => `${t} ${n}`).join(", ");
  const unassigned = issues.filter((l) => l.includes("· unassigned")).length;
  return {
    // linear.triage() stops at 60, so a full page means "at least".
    headline: issues.length ? `${issues.length >= 60 ? "60+ issues" : plural(issues.length, "issue")} in triage (${byTeam}), ${unassigned} unassigned` : "triage is empty",
    detail: text,
    items: triageItems(text),
    count: issues.length,
  };
}

async function observability() {
  const [alerts, sentry, newrelic] = await Promise.allSettled([
    copilot("alerts").then((m) => m.status()),
    copilot("sentry").then((m) => m.issues({ query: "is:unresolved firstSeen:-24h", since: "24h", limit: 10 })),
    copilot("newrelic").then((m) => m.issues({ since: "24h", openOnly: true })),
  ]);
  const text = (r) => (r.status === "fulfilled" ? String(r.value).trim() : `(failed: ${clip(r.reason?.message, 100)})`);
  // One line per issue: New Relic's start "[PRIORITY]", Sentry's "SHORT-ID [level]".
  const count = (r, re) => (r.status === "fulfilled" ? String(r.value).split("\n").filter((l) => re.test(l)).length : null);
  const nrOpen = count(newrelic, /^\[[A-Z]+\] /);
  const sentryNew = count(sentry, /^[A-Z0-9-]+-[A-Z0-9]+ \[/);
  const episodes = alerts.status === "fulfilled" ? (String(alerts.value).match(/^Open episodes: (.*)$/m)?.[1] ?? "?") : "?";
  const headline = [
    `alert episodes open: ${episodes}`,
    nrOpen === null ? "New Relic failed" : `${plural(nrOpen, "open New Relic issue")}`,
    sentryNew === null ? "Sentry failed" : `${plural(sentryNew, "new Sentry issue")} in 24h`,
  ].join("; ");
  if ([alerts, sentry, newrelic].every((r) => r.status === "rejected")) throw new Error("all observability sources failed");
  return {
    headline,
    detail: [`Alert pipeline:\n${text(alerts)}`, `New Relic, open in the last 24h:\n${text(newrelic)}`, `Sentry, new unresolved in the last 24h (by events):\n${text(sentry)}`].join("\n\n"),
  };
}

const NOT_TASKS = new Set(["Deutsch"]);

async function tasks() {
  const [rem, lin] = await Promise.allSettled([
    py("fastmail_tasks.py", ["list", "--json"], 45_000).then((s) => JSON.parse(s)),
    run(`${HOME}/.local/bin/linear`, ["list", "--team", "BEN", "--limit", "100"], 15_000).then((s) => JSON.parse(s)),
  ]);
  if (rem.status === "rejected" && lin.status === "rejected") throw new Error(`reminders and Linear both failed: ${clip(rem.reason?.message, 80)}`);
  const today = ymd(new Date());
  const lines = [];
  const head = [];
  const items = [];
  let count = 0;
  const taskItem = (group) => (t) => ({ id: t.uid, title: clip(t.title, 140), sub: [t.due ? (t.due < today ? `overdue · ${t.due}` : t.due === today ? "today" : t.due) : null, t.list && t.list !== "Reminders" ? t.list : null].filter(Boolean).join(" · "), due: t.due || undefined, group, acts: ["complete"] });
  if (rem.status === "fulfilled") {
    // Deutsch is a vocabulary list, not things to do.
    const open = rem.value.filter((t) => !t.completed && !NOT_TASKS.has(t.list));
    const overdue = open.filter((t) => t.due && t.due < today);
    const dueToday = open.filter((t) => t.due === today);
    // Sinan calls these "tasks" (Linear ones are "issues"); [uid …] is what
    // Jane's complete_task takes (BEN-395).
    // Its notes too: that's the detail he asks for ("what's this one about?").
    const fmt = (t) => `- [uid ${t.uid}] ${clip(t.title, 100)}${t.due ? ` (due ${t.due})` : ""}${t.list && t.list !== "Reminders" ? ` [${t.list}]` : ""}${t.description?.trim() ? `\n  notes: ${clip(t.description.trim().replace(/\s+/g, " "), 300)}` : ""}`;
    // Only due tasks are news; the rest stay listed (for their uids) but are
    // mentioned only when he asks for them.
    const due = [...overdue, ...dueToday];
    const later = [...open.filter((t) => t.due && t.due > today).sort((a, b) => a.due.localeCompare(b.due)), ...open.filter((t) => !t.due)];
    head.push(`tasks: ${overdue.length} overdue, ${dueToday.length} due today`);
    lines.push(`Tasks (Fastmail) due: overdue or due today (${due.length}):`, ...(due.length ? due.map(fmt) : ["- none"]));
    lines.push("", `Tasks not due yet, upcoming then undated (${later.length}); don't bring these up unless he asks for them:`, ...later.slice(0, 30).map(fmt));
    items.push(...due.map(taskItem("Due")), ...later.slice(0, 30).map(taskItem("Not due yet")));
    count = due.length;
  } else {
    lines.push(`Tasks (Fastmail): failed (${clip(rem.reason?.message, 100)})`);
  }
  if (lin.status === "fulfilled") {
    const rank = (i) => ({ started: 0, unstarted: 1 })[i.state?.type] ?? 2;
    const open = lin.value
      .filter((i) => !["completed", "canceled"].includes(i.state?.type))
      .filter((i) => i.state?.type === "started" || i.assignee)
      .sort((a, b) => rank(a) - rank(b));
    const started = open.filter((i) => i.state?.type === "started").length;
    head.push(`personal Linear issues: ${started} in progress, ${open.length - started} queued`);
    lines.push("", `Personal Linear issues (BEN), in progress or assigned (${open.length}):`, ...open.slice(0, 20).map((i) => `- ${i.identifier} ${clip(i.title, 100)} [${i.state?.name}]`));
    items.push(...open.slice(0, 20).map((i) => ({ id: i.identifier, title: clip(i.title, 140), sub: `${i.identifier} · ${i.state?.name ?? ""}`, url: i.url, group: "Personal Linear issues" })));
  } else {
    lines.push("", `Personal Linear: failed (${clip(lin.reason?.message, 100)})`);
  }
  return { headline: head.join("; "), detail: lines.join("\n"), items, count };
}

function hm(iso) {
  return new Intl.DateTimeFormat("en-GB", { timeZone: TZ, hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(iso));
}
function minutes(ms) {
  const m = Math.round(ms / MIN);
  return m < 60 ? `${m} min` : m % 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m / 60} h`;
}

/** Today's events as card items (BEN-398): all-day first, then by start. */
export function calendarItems(events, today, group = "Today", prefix = "cal") {
  return events
    .filter((e) => (e.all_day ? e.start === today : ymd(new Date(e.start)) === today))
    .sort((a, b) => (a.all_day === b.all_day ? String(a.start).localeCompare(String(b.start)) : a.all_day ? -1 : 1))
    .map((e, i) => e.all_day
      ? { id: `${prefix}-${i}`, title: clip(e.title, 140), sub: "All day", group, allDay: true }
      : { id: `${prefix}-${i}`, title: clip(e.title, 140), sub: `${hm(e.start)}–${hm(e.end)} · ${minutes(new Date(e.end) - new Date(e.start))}`, start: e.start, end: e.end, group });
}

async function calendar() {
  const now = new Date();
  const today = ymd(now);
  const tomorrow = ymd(new Date(now.getTime() + 86_400_000));
  const events = JSON.parse(await py("calendar_cache.py", ["get", "--date", today, "--days", "2"], 20_000));
  const items = calendarItems(events, today);
  // Tomorrow's go on the card too: once today's are over, the screen shows them (BEN-399).
  const later = calendarItems(events, tomorrow, "Tomorrow", "cal-t");
  const left = items.filter((e) => e.allDay || new Date(e.end) > now);
  const next = left.find((e) => !e.allDay);
  const line = (e) => `- ${e.allDay ? "all day" : e.sub.split(" · ")[0]} ${e.title}`;
  const over = items.filter((e) => !left.includes(e));
  // Only what's ahead is news; what's over is listed apart so Jane can skip it.
  const headline = !items.length
    ? "nothing on the calendar today"
    : left.length
      ? `${plural(left.length, "event")} still ahead today${next ? `; next ${hm(next.start)} ${next.title}` : ""}`
      : "nothing more on the calendar today";
  const firstTomorrow = later.find((e) => !e.allDay);
  const tail = left.some((e) => !e.allDay) ? "" : `; tomorrow ${later.length ? `${plural(later.length, "event")}${firstTomorrow ? `, first ${hm(firstTomorrow.start)} ${firstTomorrow.title}` : ""}` : "is free"}`;
  const detail = [
    `Today (${today}), as of ${hm(now.toISOString())}; events that ended since then are over too:`,
    "Still ahead:", ...(left.length ? left.map(line) : ["- nothing"]),
    ...(over.length ? ["", `Already over (don't bring these up unless he asks): ${over.map((e) => e.title).join("; ")}`] : []),
    "", `Tomorrow (${tomorrow}):`, ...(later.length ? later.map(line) : ["- nothing"]),
  ].join("\n");
  return { headline: headline + tail, detail, items: [...items, ...later], count: left.length };
}

// ── sections ───────────────────────────────────────────────────────────────

export const SECTIONS = {
  calendar: { owner: "data", label: "Calendar (today)", every: 5 * MIN, fetch: calendar },
  linear_inbox: { owner: "colonist", label: "Linear inbox (work)", every: 5 * MIN, fetch: linearInbox },
  discord: { owner: "colonist", label: "Discord (work)", every: 5 * MIN, fetch: discord },
  triage: { owner: "colonist", label: "Triage (work Linear)", every: 15 * MIN, fetch: triage },
  observability: { owner: "colonist", label: "Observability (work)", every: 15 * MIN, fetch: observability },
  tasks: { owner: "data", label: "My tasks", every: 5 * MIN, fetch: tasks },
};

/** id → { headline, detail, at, ms, error?, errorAt? } */
let state = {};
try { state = JSON.parse(fs.readFileSync(STATE_FILE, "utf8")) || {}; } catch { /* first run */ }

function save() {
  try {
    fs.mkdirSync(path.dirname(STATE_FILE), { recursive: true });
    const tmp = `${STATE_FILE}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(state));
    fs.renameSync(tmp, STATE_FILE);
  } catch (err) {
    console.error("catchup: save failed:", err?.message || err);
  }
}

const inflight = new Map();

/** Refresh one section; concurrent calls share the run. Never rejects. */
export function refresh(id) {
  const s = SECTIONS[id];
  if (!s) return Promise.resolve();
  if (inflight.has(id)) return inflight.get(id);
  const t0 = Date.now();
  const p = (async () => {
    try {
      const { headline, detail, items, count } = await s.fetch();
      const d = String(detail ?? "");
      state[id] = {
        headline: clip(headline, 200), detail: d.length > DETAIL_MAX ? `${d.slice(0, DETAIL_MAX)}\n…(cut)` : d,
        ...(Array.isArray(items) ? { items: items.slice(0, ITEMS_MAX), count: count ?? items.length } : {}),
        at: Date.now(), ms: Date.now() - t0,
      };
    } catch (err) {
      state[id] = { ...state[id], error: clip(err?.message || err, 200), errorAt: Date.now() };
      console.error(`catchup: ${id} failed:`, err?.message || err);
    }
    save();
  })().finally(() => inflight.delete(id));
  inflight.set(id, p);
  return p;
}

function due(id, now = Date.now()) {
  const at = state[id]?.at ?? 0;
  const every = istanbulHour(new Date(now)) < 8 ? Math.max(NIGHT_EVERY_MS, SECTIONS[id].every) : SECTIONS[id].every;
  // A failure retries on the normal cadence, not every tick.
  const lastTry = Math.max(at, state[id]?.errorAt ?? 0);
  return now - lastTry >= every;
}

let timer = null;
/** Start the background refreshes. Called once by the server. */
export function startCatchup() {
  if (timer) return;
  const tick = () => { for (const id of Object.keys(SECTIONS)) if (due(id)) void refresh(id); };
  tick();
  timer = setInterval(tick, MIN);
  timer.unref?.();
}

function view(id, withDetail, withItems = withDetail) {
  const s = state[id] ?? {};
  const age = s.at ? Math.round((Date.now() - s.at) / 1000) : null;
  return {
    id,
    owner: SECTIONS[id].owner,
    label: SECTIONS[id].label,
    headline: s.headline ?? null,
    ...(s.count != null ? { count: s.count } : {}),
    ...(withDetail ? { detail: s.detail ?? null } : {}),
    ...(withItems && s.items ? { items: s.items } : {}),
    at: s.at ? new Date(s.at).toISOString() : null,
    ageS: age,
    ...(s.error && (s.errorAt ?? 0) > (s.at ?? 0) ? { error: s.error } : {}),
  };
}

/** Kick a refresh for anything older than STALE_ON_READ_MS (not awaited). */
function refreshStale() {
  for (const id of Object.keys(SECTIONS)) {
    const at = state[id]?.at ?? 0;
    if (Date.now() - at > STALE_ON_READ_MS) void refresh(id);
  }
}

/** Every section's headline. `fresh`: voice just opened, so refresh stale ones in the background. */
export function catchupOverview({ fresh = false, items = false } = {}) {
  if (fresh) refreshStale();
  return { sections: Object.keys(SECTIONS).map((id) => view(id, false, items)) };
}

/** One section in full. A stale one gets up to `waitMs` to refresh first. */
// Kept short: the tasks fetch takes several seconds, and Jane is waiting on the
// read mid-sentence; a few minutes old is fine.
export async function catchupSection(id, { waitMs = 1200 } = {}) {
  if (!SECTIONS[id]) return null;
  const at = state[id]?.at ?? 0;
  if (Date.now() - at > STALE_ON_READ_MS) {
    await Promise.race([refresh(id), new Promise((r) => setTimeout(r, at ? waitMs : 30_000))]);
  }
  return view(id, true);
}
