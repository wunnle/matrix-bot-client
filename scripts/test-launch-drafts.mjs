// Saved /versions at launch (src/lib/serverVersions.ts) and saved drafts
// (src/lib/drafts.ts), against a stand-in localStorage.
import assert from "node:assert/strict";

const data = new Map();
// Keys as own properties, like the real one, so Object.keys lists them.
globalThis.localStorage = new Proxy({
  getItem: (k) => data.get(k) ?? null,
  setItem: (k, v) => { data.set(k, String(v)); },
  removeItem: (k) => { data.delete(k); },
}, {
  ownKeys: () => [...data.keys()],
  getOwnPropertyDescriptor: (_, k) =>
    data.has(k) ? { enumerable: true, configurable: true, value: data.get(k) } : undefined,
});

const { withSavedVersions } = await import("../src/lib/serverVersions.ts");
const { createDraftStore, clearDrafts } = await import("../src/lib/drafts.ts");
const settled = () => new Promise((r) => setTimeout(r, 10));

// ---- /versions
const auth = { homeserver: "https://hs.example", userId: "@a:hs" };
const VERSIONS = "https://hs.example/_matrix/client/versions";
const answer = (body, status = 200) => async () => new Response(JSON.stringify(body), { status });

let f = withSavedVersions(answer({ versions: ["v1.1"] }), auth);
assert.deepEqual(await (await f(VERSIONS)).json(), { versions: ["v1.1"] });
await settled();

// Next launch: answered while the network hangs, and refreshed behind it.
let release;
let calls = 0;
let used = 0;
f = withSavedVersions(() => { calls += 1; return new Promise((r) => { release = r; }); }, auth, () => { used += 1; });
assert.deepEqual(await (await f(new URL(VERSIONS))).json(), { versions: ["v1.1"] });
assert.equal(calls, 1);
assert.equal(used, 1);
release(new Response(JSON.stringify({ versions: ["v1.2"] })));
await settled();

// The second call is the SDK's reachability check: a dead network must show.
f = withSavedVersions(async () => { throw new Error("offline"); }, auth);
assert.deepEqual(await (await f(VERSIONS)).json(), { versions: ["v1.2"] });
await assert.rejects(f(VERSIONS), /offline/);

// An error page or a refusal never replaces the saved copy.
for (const bad of [answer({ errcode: "M_UNKNOWN" }, 502), answer({ nope: 1 })]) {
  f = withSavedVersions(bad, auth);
  await f(VERSIONS);
  await settled();
}
f = withSavedVersions(answer({ versions: ["x"] }), auth);
assert.deepEqual(await (await f(VERSIONS)).json(), { versions: ["v1.2"] });

// Another account asks for itself, and other requests pass straight through.
f = withSavedVersions(answer({ versions: ["other"] }), { ...auth, userId: "@b:hs" });
assert.deepEqual(await (await f("https://hs.example/_matrix/client/v3/sync")).json(), { versions: ["other"] });
assert.deepEqual(await (await f(VERSIONS)).json(), { versions: ["other"] });
await settled();

// ---- drafts
const open = (room = "!r:hs", user = "@a:hs") => createDraftStore(user, room);
let d = open();
assert.equal(d.get(), "");
let changes = 0;
const off = d.subscribe(() => { changes += 1; });
d.set("half a tho");
d.set("half a tho");
assert.equal(changes, 1);
off();
assert.equal(open().get(), "half a tho", "survives a reload");
assert.equal(open("!other:hs").get(), "", "per room");
assert.equal(open("!r:hs", "@b:hs").get(), "", "per account");

// Killed mid-send keeps the text; a send that lands forgets it.
d.clearForSend();
assert.equal(d.get(), "");
assert.equal(open().get(), "half a tho");
d.settle();
assert.equal(open().get(), "");

// Typed while the send was out: that is the draft now.
d.set("one");
d.clearForSend();
d.set("two");
d.settle();
assert.equal(open().get(), "two");

open("!r:hs", "@b:hs").set("theirs");
clearDrafts("@a:hs");
assert.equal(open().get(), "");
assert.equal(open("!r:hs", "@b:hs").get(), "theirs");

// Storage that refuses writes: still works in memory.
const { setItem } = localStorage;
localStorage.setItem = () => { throw new Error("quota"); };
d = open("!full:hs");
d.set("still here");
assert.equal(d.get(), "still here");
localStorage.setItem = setItem;

console.log("launch versions and drafts: ok");
