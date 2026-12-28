// Jane's own writes (BEN-395): src/lib/voice/actions.ts. Discord marks run at
// once; tasks and issues wait until Sinan has heard them said back and said yes.
import assert from "node:assert/strict";
import { gate, proposalFor } from "../src/lib/voice/actions.ts";

const p = proposalFor("create_task", { title: "Review katan PR 25064", work: true });
assert.ok(!("error" in p));
assert.equal(p.payload.kind, "task");
assert.match(p.say, /work task "Review katan PR 25064"/);

const you = (text) => ({ who: "you", text });
const jane = (text) => ({ who: "grok", text });
const asked = [you("create a task for this"), jane("Add a work task: review katan PR 25064?")];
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
const other = proposalFor("create_task", { title: "Review katan PR 25064", work: true, due: "2026-12-11" });
assert.deepEqual(gate(other, true, pending, [...asked, you("yes")]), { go: false, why: "propose" });

// Discord ids come from the briefing's "[id …]".
assert.ok("error" in proposalFor("discord_mark", { id: "the katan one", action: "done", about: "x" }));
const d = proposalFor("discord_mark", { id: "id 1315678901234567890", action: "done", about: "Marc's review request" });
assert.equal(d.payload.id, "1315678901234567890");
assert.match(d.say, /^mark as done: Marc's review request$/);
// Discord marks need no confirmation; tasks and issues do.
assert.deepEqual(gate(d, false, null, []), { go: true }, "discord runs at once");
assert.equal(p.confirm, true);

// Completing a task takes the uid from the tasks briefing's "[uid …]".
assert.ok("error" in proposalFor("complete_task", { uid: "the codeowner one", about: "x" }));
const c = proposalFor("complete_task", { uid: "uid 6F2A9C1E-0B7D-4E2A-9F3C-1A2B3C4D5E6F", about: "Remove Muhammad as codeowner" });
assert.deepEqual(c.payload, { kind: "complete_task", uid: "6F2A9C1E-0B7D-4E2A-9F3C-1A2B3C4D5E6F" });
assert.match(c.say, /^mark the task done: Remove Muhammad as codeowner$/);

const i = proposalFor("create_issue", { title: "Jane: read due tasks only" });
assert.equal(i.payload.kind, "issue");
assert.match(i.say, /Linear issue/);
assert.ok("error" in proposalFor("create_issue", { title: "  " }));
assert.ok("error" in proposalFor("create_reminder", { title: "old name" }));

console.log("voice actions: ok");
