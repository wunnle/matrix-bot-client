#!/usr/bin/env node
/**
 * construct-perf [days=7] [--version X] [--raw N]
 *
 * Summarises the field timings the app posts to the Pi's /perf route
 * (src/lib/perf.ts → scripts/construct-api.mjs), per platform and version:
 * launch phases (median / p90, ms since page start), tap-to-frame latency,
 * main-thread stalls, resume-to-synced, and the slowest tap targets.
 */
import { readFileSync, existsSync } from "node:fs";
import { homedir } from "node:os";

const args = process.argv.slice(2);
const days = Number(args.find((a) => /^\d+(\.\d+)?$/.test(a)) ?? 7);
const vIdx = args.indexOf("--version");
const onlyVersion = vIdx >= 0 ? args[vIdx + 1] : null;
const rIdx = args.indexOf("--raw");
const raw = rIdx >= 0 ? Number(args[rIdx + 1] ?? 5) : 0;

const file = `${homedir()}/.local/state/construct/perf.jsonl`;
const rows = [];
for (const f of [`${file}.1`, file]) {
  if (!existsSync(f)) continue;
  for (const line of readFileSync(f, "utf8").split("\n")) {
    if (!line) continue;
    try { rows.push(JSON.parse(line)); } catch { /* torn line */ }
  }
}
const since = Date.now() - days * 86_400_000;
const recent = rows.filter((r) => Date.parse(r.at) >= since && (!onlyVersion || r.version === onlyVersion));
if (!recent.length) { console.log(`no reports in the last ${days}d`); process.exit(0); }

if (raw) {
  for (const r of recent.slice(-raw)) console.log(JSON.stringify(r));
  process.exit(0);
}

const q = (xs, p) => {
  const s = xs.filter((x) => typeof x === "number").sort((a, b) => a - b);
  return s.length ? s[Math.min(s.length - 1, Math.floor(s.length * p))] : null;
};
const fmt = (xs) => { const m = q(xs, 0.5); return m === null ? "-" : `${m}/${q(xs, 0.9)}`; };
const PHASES = ["shellEnd", "js", "init", "store", "crypto", "versions", "prepared", "live"];

const groups = new Map();
for (const r of recent) {
  const key = `${r.platform} ${r.version}`;
  if (!groups.has(key)) groups.set(key, { boots: [], sessions: [] });
  groups.get(key)[r.kind === "boot" ? "boots" : "sessions"].push(r);
}

console.log(`last ${days}d · median/p90 ms · ${recent.length} reports`);
for (const [key, { boots, sessions }] of [...groups].sort()) {
  console.log(`\n${key}: ${boots.length} launches, ${sessions.length} sessions`);
  if (boots.length) {
    const cols = PHASES.map((p) => `${p} ${fmt(boots.map((b) => (p === "shellEnd" ? b.nav?.shellEnd : b.phases?.[p])))}`);
    console.log(`  boot  ${cols.join(" · ")}`);
    const rooms = q(boots.map((b) => b.extra?.rooms), 0.5);
    if (rooms !== null) console.log(`  rooms ${rooms}`);
  }
  if (sessions.length) {
    const n = sessions.reduce((a, s) => a + (s.taps?.n ?? 0), 0);
    console.log(`  taps  n ${n} · p50 ${fmt(sessions.map((s) => s.taps?.p50))} · p90 ${fmt(sessions.map((s) => s.taps?.p90))} · max ${Math.max(0, ...sessions.map((s) => s.taps?.max ?? 0))}`);
    const st = sessions.map((s) => s.stalls ?? {});
    console.log(`  stalls n ${st.reduce((a, s) => a + (s.n ?? 0), 0)} · total ${st.reduce((a, s) => a + (s.totalMs ?? 0), 0)}ms · worst ${Math.max(0, ...st.map((s) => s.worst ?? 0))}ms`);
    const res = sessions.flatMap((s) => s.resumes ?? []);
    if (res.length) console.log(`  resume→synced ${fmt(res)} (n ${res.length})`);
    const slow = new Map();
    for (const s of sessions) for (const t of s.slowTaps ?? []) {
      const [ms, ...rest] = t.split(" ");
      const target = rest.join(" ");
      const e = slow.get(target) ?? { n: 0, worst: 0 };
      e.n++; e.worst = Math.max(e.worst, parseInt(ms, 10));
      slow.set(target, e);
    }
    const top = [...slow].sort((a, b) => b[1].n - a[1].n).slice(0, 6);
    if (top.length) console.log(`  slow taps: ${top.map(([t, e]) => `${t} ×${e.n} (≤${e.worst}ms)`).join(" · ")}`);
  }
}
