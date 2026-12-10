// Voice mode's on-screen catch-up cards (BEN-398): src/lib/voice/cards.ts and
// the item parsers in scripts/catchup.mjs.
import assert from "node:assert/strict";
import { matchItem, sectionFromText, focusFrom, cardTarget, itemTokens, nowIndex, untilText, nextEvent, shownItems, resolveItem } from "../src/lib/voice/cards.ts";
import { inboxItems, triageItems, calendarItems } from "./catchup.mjs";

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

// Calendar: words, the now line, "in 14 min", the event to highlight.
assert.equal(sectionFromText("Your calendar today is light"), "calendar");
assert.equal(sectionFromText("You have two meetings this afternoon"), "calendar");
const at = (hm) => `2026-12-10T${hm}:00+03:00`;
const day = [
  { id: "cal-0", title: "Holiday", group: "Today", allDay: true },
  { id: "cal-1", title: "Standup", group: "Today", start: at("10:00"), end: at("10:15") },
  { id: "cal-2", title: "Design review", group: "Today", start: at("11:00"), end: at("12:00") },
];
const t = Date.parse(at("10:46"));
assert.equal(nowIndex(day, t), 2, "now line before the next event");
assert.equal(nowIndex(day, Date.parse(at("13:00"))), 3, "after everything");
assert.equal(untilText(day[2], t), "in 14 min");
assert.equal(untilText(day[2], Date.parse(at("08:30"))), "in 2 h 30 min");
assert.equal(untilText(day[2], Date.parse(at("11:30"))), "now");
assert.equal(untilText(day[1], t), null, "over");
assert.equal(untilText(day[0], t), null, "all day");
assert.equal(nextEvent(day, t)?.id, "cal-2");
assert.equal(nextEvent(day, Date.parse(at("11:30")))?.id, "cal-2", "the one going on");
assert.equal(nextEvent(day, Date.parse(at("13:00"))), null);

// shownItems: hidden groups only when Jane is on one of their items.
assert.deepEqual(shownItems(tasks, null).map((i) => i.id), ["u1"]);
assert.deepEqual(shownItems(tasks, "u2").map((i) => i.id), ["u1", "u2"]);
// The Issues button asks for a group by name; an issue in focus lists the issues alone.
const withIssues = [...tasks, { id: "BEN-1", title: "Own issue", group: "Personal Linear issues" }, { id: "BEN-2", title: "Other", group: "Personal Linear issues" }];
assert.deepEqual(shownItems(withIssues, null, "Personal Linear issues").map((i) => i.id), ["BEN-1", "BEN-2"]);
assert.deepEqual(shownItems(withIssues, "BEN-2").map((i) => i.id), ["BEN-1", "BEN-2"]);
assert.deepEqual(shownItems(withIssues, null).map((i) => i.id), ["u1"]);

// calendarItems: today's only, all-day first, "10:00–10:15 · 15 min".
const cal = calendarItems([
  { title: "Lunch", start: at("13:00"), end: at("14:30"), all_day: false },
  { title: "Standup", start: at("10:00"), end: at("10:15"), all_day: false },
  { title: "Holiday", start: "2026-12-10", end: "2026-12-11", all_day: true },
  { title: "Tomorrow thing", start: "2026-12-11T09:00:00+03:00", end: "2026-12-11T10:00:00+03:00", all_day: false },
], "2026-12-10");
assert.deepEqual(cal.map((e) => e.title), ["Holiday", "Standup", "Lunch"]);
assert.equal(cal[0].allDay, true);
assert.equal(cal[1].sub, "10:00–10:15 · 15 min");
assert.equal(cal[2].sub, "13:00–14:30 · 1 h 30 min");

// resolveItem: what Jane's show tool names, by id, title, part of it, or words.
assert.equal(resolveItem(discord, "222")?.id, "222");
assert.equal(resolveItem(discord, "alice in #frontend")?.id, "111");
assert.equal(resolveItem(discord, "Bob")?.id, "222", "part of the title");
assert.equal(resolveItem(triage, "COL-12345")?.id, "COL-12345");
assert.equal(resolveItem(discord, "the matchmaking queue being stuck")?.id, "222", "by its words");
assert.equal(resolveItem(discord, "nobody"), null);
assert.equal(resolveItem(discord, "  "), null);

// Once she uses show, show picks the section; her words after it pick the item there.
const shown = { section: "discord", item: "111", at: 0 };
const talk = [{ who: "grok", text: "Bob says the matchmaking queue is stuck" }];
const secs = [{ id: "discord", label: "Discord", headline: null, items: discord }, { id: "tasks", label: "Tasks", headline: null, items: tasks }];
assert.equal(focusFrom(shown, talk, secs).item, "222", "words win while show is unused");
assert.deepEqual(focusFrom(shown, talk, secs, false), { section: "discord", item: "222" }, "her line after show moves the highlight");
assert.deepEqual(focusFrom({ ...shown, at: 1 }, talk, secs, false), { section: "discord", item: "111" }, "a line before the show doesn't");
assert.deepEqual(focusFrom({ section: "tasks", at: 0 }, talk, secs, false), { section: "tasks", item: null }, "words don't leave the shown section");
assert.deepEqual(focusFrom(null, talk, secs, false), { section: null, item: null });

console.log("voice cards: ok");
