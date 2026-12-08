// Voice mode's ask_room grounding (BEN-390): src/lib/voice/grounding.ts.
// A request reaches the room only when it is Sinan's own words.
import assert from "node:assert/strict";
import { grounded } from "../src/lib/voice/grounding.ts";

const FAST = ["turn on the lights", "turn off the lights", "pause music"];
const ok = (req, turns, fresh = true) => grounded(req, turns, fresh, FAST).ok;

// His words, as Grok passes them on.
assert.ok(ok("Salonun ışıklarını kapat", ["Salonun ışıklarını kapatır mısın?"]), "Turkish suffixes still match");
assert.ok(ok("What is on my calendar tomorrow?", ["what is on my calendar for tomorrow"]));
assert.ok(ok("Yarın takvimimde ne var?", ["yarın takvimimde ne var"]));
assert.ok(ok("BEN-390 deploy edildi mi?", ["BEN-390 deploy edildi mi"]));
assert.ok(ok("Send Irem a message saying I'm running late", ["tell Irem I'm running late"]), "loose paraphrase");
assert.ok(ok("Is the deploy done?", ["hmm", "ok", "is the deploy done"]), "any of the last turns");

// Fast-command phrases are English by design: enough that he just spoke.
assert.ok(ok("turn off the lights", ["Işıkları kapat"]));
assert.ok(ok("Pause music.", ["müziği durdur"]));
assert.ok(!ok("turn off the lights", ["Işıkları kapat"], false), "no new turn since the last ask");

// Not his words: invented, or lifted from an agent's reply.
assert.ok(!ok("Delete the old backups on the server", ["evet"]), "a bare yes doesn't carry an agent's proposal");
assert.ok(!ok("Merge PR 512 and deploy to production", ["what did the agent say"]));
assert.ok(!ok("anything", []), "nothing said yet");

console.log("voice grounding: ok");
