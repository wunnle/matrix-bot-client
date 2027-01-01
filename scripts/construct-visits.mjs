#!/usr/bin/env node
/**
 * construct-visits            how the visit log is doing: counts and dates, never a position
 * construct-visits wipe       delete it all now; the next visit starts a new two weeks
 */
import { visitStore, COLLECT_DAYS, KEEP_DAYS } from "./visits-store.mjs";

const store = visitStore();
const cmd = process.argv[2] ?? "status";
if (cmd === "wipe") {
  store.wipe();
  console.log("visits: deleted");
} else if (cmd === "status") {
  const t = store.startedAt();
  if (t === null) {
    console.log("visits: nothing received yet");
  } else {
    const rows = store.read();
    const day = (ms) => new Date(ms).toISOString().slice(0, 10);
    const per = (d) => rows.filter((r) => r.device === d).length;
    const last = rows.at(-1)?.receivedAt ?? "none kept";
    console.log(`visits: ${rows.length} reports (ipad ${per("ipad")}, iphone ${per("iphone")}), last ${last}`);
    console.log(`started ${day(t)}, collecting until ${day(t + COLLECT_DAYS * 864e5)}${store.ended() ? " (over)" : ""}, deleted ${day(t + KEEP_DAYS * 864e5)}`);
  }
} else {
  console.error("usage: construct-visits [status|wipe]");
  process.exit(2);
}
