// Alerts that never reached Apple are sent again (api/_push-retry.js), and
// deliver() queues them with an id that stops a retry showing twice.
// No network: http2.connect and fetch are replaced.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import http2 from "node:http2";
import { EventEmitter } from "node:events";
import { syncBuiltinESMExports } from "node:module";

delete process.env.VERCEL;
const { privateKey } = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
process.env.APNS_KEY_ID = "KEY";
process.env.APNS_TEAM_ID = "TEAM";
process.env.APNS_PRIVATE_KEY = privateKey.export({ type: "pkcs8", format: "pem" });
globalThis.fetch = async () => new Response("{}", { status: 404 });

const sent = []; // { headers, payload }
let answers = []; // status per request; 0 = connection error
http2.connect = () => {
  const client = new EventEmitter();
  client.close = () => {};
  client.request = (headers) => {
    const req = new EventEmitter();
    req.setTimeout = () => {};
    req.close = () => {};
    req.end = (body) => {
      sent.push({ headers, payload: JSON.parse(body) });
      const status = answers.shift() ?? 200;
      setImmediate(() => {
        if (!status) return req.emit("error", new Error("down"));
        req.emit("response", { ":status": status });
        req.emit("end");
      });
    };
    return req;
  };
  return client;
};
syncBuiltinESMExports();

const { isRetryable, retryLater, cancelRetries } = await import("../api/_push-retry.js");
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const run = (results, delays = [5, 5, 5]) => {
  const out = { sends: 0, done: [] };
  out.queued = retryLater({
    roomId: "!r:hs",
    pushkey: "aabbccddeeff",
    send: async () => { out.sends += 1; const s = results.shift(); if (s === "throw") throw new Error("x"); return { status: s, body: "" }; },
    onDone: (r, n) => { out.done.push([r.status, n]); },
  }, delays);
  return out;
};

assert.deepEqual([0, 429, 500, 503, 200, 400, 403, 410].map((status) => isRetryable({ status })),
  [true, true, true, true, false, false, false, false]);

const landed = run([0, "throw", 200]);
const refused = run([410]);
const gaveUp = run([0, 0, 0, 0]);
await wait(100);
assert.deepEqual([landed.sends, landed.done], [3, [[200, 3]]]);
assert.deepEqual([refused.sends, refused.done], [1, [[410, 1]]]);
assert.deepEqual([gaveUp.sends, gaveUp.done], [3, [[0, 3]]]);

// Reading the room drops it; another room, or a look from before it came, doesn't.
const read = run([200], [40]);
assert.equal(cancelRetries(["!other:hs"], Date.now() + 1000), 0);
assert.equal(cancelRetries(["!r:hs"], Date.now() - 1000), 0);
assert.equal(cancelRetries(["!r:hs"], Date.now() + 1000), 1);
await wait(80);
assert.deepEqual([read.sends, read.done], [0, []]);

process.env.VERCEL = "1";
assert.equal(run([200]).queued, false);
delete process.env.VERCEL;

// ---- deliver
const { deliver } = await import("../api/_push.js");
const lines = [];
const { log } = console;
console.log = (l) => lines.push(l);
const push = (event_id) => deliver({
  room_id: "!r:hs", room_name: "Room", event_id, sender: "@x:hs", content: { body: "hi" },
  counts: { unread: 2 }, devices: [{ pushkey: "aabbccddeeff" }],
});

answers = [0];
await push("$timed-out");
assert.equal(sent.at(-1).headers["apns-collapse-id"], "$timed-out");
assert.match(lines.at(-1), /apns:0 stream error \(will retry\)/);
assert.equal(cancelRetries(["!r:hs"], Date.now() + 1000), 1, "it was queued");

await push("$fine");
assert.match(lines.at(-1), /aabbccdd sent$/);
assert.equal(cancelRetries(["!r:hs"], Date.now() + 1000), 0);

await push(`$${"x".repeat(80)}`);
assert.equal("apns-collapse-id" in sent.at(-1).headers, false, "Apple refuses ids over 64 bytes");

console.log = log;
console.log("push retry: ok");
