// Voice mode's on-screen catch-up cards (BEN-398): src/lib/voice/cards.ts and
// the item parsers in scripts/catchup.mjs.
import assert from "node:assert/strict";
import { matchItem, sectionFromText, focusFrom, cardTarget, itemTokens } from "../src/lib/voice/cards.ts";
import { inboxItems, triageItems } from "./catchup.mjs";

const discord = [
  { id: "111", title: "Alice in #frontend", sub: "Can you review the lobby timer PR before release?", group: "Needs you" },
  { id: "222", title: "Bob in #backend", sub: "The matchmaking queue is stuck again on staging", group: "Needs you" },
];
const tasks = [
  { id: "u1", title: "Call Muhammad about the apartment", group: "Due", acts: ["complete"] },
  { id: "u2", title: "Renew passport", group: "Not due yet", acts: ["complete"] },
];
const triage = [{ id: "COL-12345", title: "COL-12345 Crash when trading resources", group: "Triage" }];

// matchItem: two words, or one long number; the item mentioned last wins.
assert.equal(matchItem("Alice wants a review of the lobby timer", discord)?.id, "111");
assert.equal(matchItem("then Bob says matchmaking is stuck", discord)?.id, "222");
assert.equal(matchItem("Alice asked about lobby stuff, and Bob says matchmaking is stuck", discord)?.id, "222", "last mentioned wins");
assert.equal(matchItem("there is something in frontend", discord), null, "one weak word isn't enough");
assert.equal(matchItem("issue 12345 is new in triage", triage)?.id, "COL-12345", "a long number alone is enough");
assert.equal(matchItem("", discord), null);
assert.ok(!itemTokens({ title: "Review the issue today" }).includes("review"), "stop words dropped");

// sectionFromText: the section named last.
assert.equal(sectionFromText("Next up, Discord."), "discord");
assert.equal(sectionFromText("Done with Discord. Now your tasks."), "tasks");
assert.equal(sectionFromText("Your Linear inbox has three notifications"), "linear_inbox");
assert.equal(sectionFromText("Nothing new in triage"), "triage");
assert.equal(sectionFromText("Hello there"), null);

// focusFrom: a newer cue wins; otherwise her latest line decides.
const sections = [
  { id: "discord", label: "Discord", headline: "2 need you", items: discord },
  { id: "tasks", label: "Tasks", headline: "1 due", items: tasks },
  { id: "triage", label: "Triage", headline: "1", items: triage },
];
const L = (...xs) => xs.map(([who, text]) => ({ who, text }));
assert.deepEqual(focusFrom(null, [], sections), { section: null, item: null });
assert.deepEqual(focusFrom({ section: "discord", at: 0 }, [], sections), { section: "discord", item: null });
assert.deepEqual(
  focusFrom({ section: "discord", at: 0 }, L(["grok", "Bob says the matchmaking queue is stuck"]), sections),
  { section: "discord", item: "222" },
  "her line picks the item within the cued section",
);
assert.deepEqual(
  focusFrom({ section: "discord", item: "111", at: 2 }, L(["grok", "Bob says the matchmaking queue is stuck"], ["you", "this one"]), sections),
  { section: "discord", item: "111" },
  "a tap after her line wins",
);
assert.deepEqual(
  focusFrom({ section: "discord", at: 0 }, L(["grok", "On to your tasks: call Muhammad about the apartment"]), sections),
  { section: "tasks", item: "u1" },
  "naming a section moves there",
);
assert.deepEqual(
  focusFrom({ section: "tasks", item: "u1", at: 0 }, L(["grok", "Okay."]), sections),
  { section: "tasks", item: "u1" },
  "a line about nothing keeps the cue",
);

// cardTarget: which card an action is about.
assert.deepEqual(cardTarget({ kind: "complete_task", uid: "u1" }), { section: "tasks", id: "u1", mark: "done" });
assert.deepEqual(cardTarget({ kind: "discord", id: "111", action: "done" }), { section: "discord", id: "111", mark: "done" });
assert.deepEqual(cardTarget({ kind: "discord", id: "111", action: "pend" }), { section: "discord", id: "111", mark: "pending" });
assert.deepEqual(cardTarget({ kind: "discord", id: "111", action: "undone" }), { section: "discord", id: "111", mark: "none" });
assert.equal(cardTarget({ kind: "task", title: "x" }), null);

// The catch-up parsers turn briefing text into items.
const tri = triageItems("Triage (2):\nCOL-101 [Urgent] Crash on trade · Bug · 2d\nCOL-102 Typo in lobby");
assert.equal(tri.length, 2, "triage items parsed");
assert.deepEqual([tri[0].id, tri[0].title, tri[0].sub], ["COL-101", "Crash on trade", "COL-101 · Bug · 2d"]);
assert.ok(tri.every((it) => it.url?.startsWith("https://linear.app/") && it.group === "Triage"));
assert.ok(Array.isArray(inboxItems("")), "empty inbox is an empty list");

console.log("voice cards: ok");
