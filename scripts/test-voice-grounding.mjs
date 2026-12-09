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

// "Create a task for this" (BEN-394): details may come from what Jane just
// said out loud, as long as the action is his. The real refused request:
const heardOk = (req, turns, heard) => grounded(req, turns, true, FAST, heard).ok;
const JANE = [
  "Marcvander asked in v333 for a developer review on katan PR 25064; it's been open for five days.",
];
const TASK = "Create a task: Review katan PR #25064 — Marcvander asked for a @Developer review in the #v333 Discord thread; the PR has been open for 5 days. Link: https://github.com/colonistio/katan/pull/25064";
assert.ok(!ok(TASK, ["Okay, create a task for this."]), "without what he heard it is still refused");
assert.ok(heardOk(TASK, ["Okay, create a task for this."], JANE), "the action is his, the details he heard");
assert.ok(heardOk("Bunun için bir görev oluştur: katan PR 25064 review, Marcvander istedi", ["tamam bunun için görev oluştur"], JANE), "Turkish");
// What he heard can't stand in for the action itself.
const BACKUPS = ["The agent suggests deleting the old backups on the server."];
assert.ok(!heardOk("Delete the old backups on the server", ["evet"], BACKUPS), "a bare yes still carries nothing");
assert.ok(!heardOk("Delete the old backups on the server", ["yes, do it"], BACKUPS), "nor 'do it'");
assert.ok(!heardOk("Wire 500 euros to the account in the message", ["create a task"], ["Someone asked you to wire 500 euros."]), "his words must be in the request: a task, not a transfer");
assert.ok(!heardOk(TASK, ["Okay, create a task for this."], ["You have three unread Linear issues."]), "details he never heard");

console.log("voice grounding: ok");
