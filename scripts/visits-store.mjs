/**
 * The two-week visit log (ios/App/App/VisitLog.swift), on the Pi.
 *
 * It holds exact coordinates, so: one private directory (0700/0600), nothing
 * else reads it, and it deletes itself. Collection ends COLLECT_DAYS after the
 * first visit; the file goes KEEP_DAYS after it, which leaves a week to look at
 * the result. A `started` file outlives the data, so a device left switched on
 * can't begin a second round by itself.
 */
import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export const COLLECT_DAYS = 14;
export const KEEP_DAYS = 21;
const DAY = 86_400_000;

export function visitStore(dir = join(homedir(), ".local/state/construct-visits")) {
  const file = join(dir, "visits.jsonl");
  const marker = join(dir, "started");

  const startedAt = () => {
    try { return Date.parse(readFileSync(marker, "utf8").trim()) || null; } catch { return null; }
  };
  const read = () => {
    if (!existsSync(file)) return [];
    return readFileSync(file, "utf8").split("\n").flatMap((l) => {
      try { return l ? [JSON.parse(l)] : []; } catch { return []; }
    });
  };
  const ended = (now = Date.now()) => {
    const t = startedAt();
    return t !== null && now >= t + COLLECT_DAYS * DAY;
  };

  return {
    startedAt, read, ended,
    /** Number stored, or null when collection is over. */
    add(device, visits, now = Date.now()) {
      if (ended(now)) return null;
      const known = new Set(read().map((v) => v.id));
      const rows = visits.map(clean).filter((v) => v && !known.has(v.id) && known.add(v.id));
      if (!rows.length) return 0;
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      chmodSync(dir, 0o700);
      if (startedAt() === null) writeFileSync(marker, `${new Date(now).toISOString()}\n`, { mode: 0o600 });
      const at = new Date(now).toISOString();
      appendFileSync(file, rows.map((v) => JSON.stringify({ ...v, device, receivedAt: at }) + "\n").join(""), { mode: 0o600 });
      return rows.length;
    },
    /** Delete the coordinates once their time is up. True if it did. */
    expire(now = Date.now()) {
      const t = startedAt();
      if (t === null || now < t + KEEP_DAYS * DAY || !existsSync(file)) return false;
      rmSync(file);
      return true;
    },
    wipe() { rmSync(dir, { recursive: true, force: true }); },
  };
}

const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);

function clean(v) {
  const lat = num(v?.lat), lon = num(v?.lon);
  if (typeof v?.id !== "string" || !v.id || v.id.length > 64) return null;
  if (lat === undefined || lon === undefined || Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
  return { id: v.id, lat, lon, accuracy: num(v.accuracy), arrivedAt: num(v.arrivedAt), leftAt: num(v.leftAt), seenAt: num(v.seenAt) };
}
