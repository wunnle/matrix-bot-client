// The visit log's promises: private, deduped, stops after two weeks, deletes itself.
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { visitStore, COLLECT_DAYS, KEEP_DAYS } from "./visits-store.mjs";

const root = mkdtempSync(join(tmpdir(), "visits-"));
const dir = join(root, "log");
const store = visitStore(dir);
const DAY = 86_400_000;
const t0 = Date.parse("2027-01-02T10:00:00Z");
const visit = (id, extra = {}) => ({ id, lat: 10, lon: 20, accuracy: 30, arrivedAt: 1, seenAt: 2, ...extra });

try {
  assert.equal(store.add("ipad", [visit("bad", { lat: 100 }), { id: "x" }, null], t0), 0);
  assert.equal(store.startedAt(), null, "rubbish doesn't start the clock");
  assert.equal(store.add("ipad", [visit("a"), visit("a"), visit("b", { secret: "no" })], t0), 2);
  assert.equal(store.add("ipad", [visit("a")], t0 + 1), 0, "a retry is not stored twice");
  assert.equal(store.read()[1].secret, undefined, "only known fields are kept");
  assert.equal(statSync(dir).mode & 0o777, 0o700);
  assert.equal(statSync(join(dir, "visits.jsonl")).mode & 0o777, 0o600);

  assert.equal(store.add("ipad", [visit("c")], t0 + COLLECT_DAYS * DAY), null, "over after two weeks");
  assert.equal(store.expire(t0 + COLLECT_DAYS * DAY), false, "still there to look at");
  assert.equal(store.expire(t0 + KEEP_DAYS * DAY), true);
  assert.equal(existsSync(join(dir, "visits.jsonl")), false);
  assert.equal(store.add("ipad", [visit("d")], t0 + KEEP_DAYS * DAY + 1), null, "no second round by itself");
  store.wipe();
  assert.equal(store.add("ipad", [visit("e")], t0 + 30 * DAY), 1, "wiping allows a new one");
} finally {
  rmSync(root, { recursive: true, force: true });
}
console.log("visits-store: ok");
