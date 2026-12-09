// Jane's own writes (BEN-395): src/lib/voice/actions.ts. Nothing runs until
// Sinan has heard it said back and answered yes.
import assert from "node:assert/strict";
import { gate, proposalFor } from "../src/lib/voice/actions.ts";

const p = proposalFor("create_reminder", { title: "Review katan PR 25064", work: true });
assert.ok(!("error" in p));
assert.match(p.say, /work reminder "Review katan PR 25064"/);

const you = (text) => ({ who: "you", text });
const jane = (text) => ({ who: "grok", text });
const asked = [you("create a task for this"), jane("Add a work reminder: review katan PR 25064?")];
const pending = { key: p.key, at: 1 }; // proposed after his request, before Jane spoke

assert.deepEqual(gate(p, false, pending, asked), { go: false, why: "propose" }, "unconfirmed is a proposal");
assert.deepEqual(gate(p, true, null, [...asked, you("yes")]), { go: false, why: "propose" }, "confirmed with nothing proposed");
assert.deepEqual(gate(p, true, pending, asked), { go: false, why: "no_answer" }, "he hasn't answered yet");
assert.deepEqual(gate(p, true, pending, [...asked, you("Yes please.")]), { go: true });
assert.deepEqual(gate(p, true, pending, [...asked, you("evet")]), { go: true }, "Turkish yes");
assert.deepEqual(gate(p, true, pending, [...asked, you("no, wait")]), { go: false, why: "declined" });
assert.deepEqual(gate(p, true, pending, [...asked, you("okay, actually don't")]), { go: false, why: "declined" }, "a no anywhere wins");
assert.deepEqual(gate(p, true, pending, [...asked, you("what was the PR again")]), { go: false, why: "unclear" });

// His request itself, transcribed late, isn't the yes: only what follows Jane's question counts.
const late = [jane("Marc asked for a review on katan PR 25064."), you("ok create a task for this")];
assert.deepEqual(gate(p, true, { key: p.key, at: 2 }, late), { go: false, why: "no_answer" });

// Changed arguments need their own confirmation.
const other = proposalFor("create_reminder", { title: "Review katan PR 25064", work: true, due: "2026-12-11" });
assert.deepEqual(gate(other, true, pending, [...asked, you("yes")]), { go: false, why: "propose" });

// Discord ids come from the briefing's "[id …]".
assert.ok("error" in proposalFor("discord_mark", { id: "the katan one", action: "done", about: "x" }));
const d = proposalFor("discord_mark", { id: "id 1315678901234567890", action: "done", about: "Marc's review request" });
assert.equal(d.payload.id, "1315678901234567890");
assert.match(d.say, /^mark as done: Marc's review request$/);
assert.ok("error" in proposalFor("create_task", { title: "  " }));

console.log("voice actions: ok");
