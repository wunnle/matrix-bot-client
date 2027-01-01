// Question cards (src/lib/question.ts): what is drawn, and what the taps do.
import assert from "node:assert/strict";
import { askedAt, blankAt, hasBlank, markMe, openAsks, opening, parseQuestion, QuestionActs } from "../src/lib/question.ts";

const q = { id: "1", source: "Linear", who: "Efe", asked: "Now?", take: "Yes", url: "https://linear.app/x", can_send: true, reply: "Yep" };
assert.equal(parseQuestion(q).reply, "Yep");
assert.equal(parseQuestion(q).canSend, true);
assert.equal(parseQuestion(q).canReact, false);
assert.equal(parseQuestion(q).full, "Now?", "without the whole comment the question stands in for it");
assert.equal(parseQuestion(q).kind, "asked");
assert.equal(parseQuestion(q).initials, "E");
assert.equal(parseQuestion({ ...q, url: "javascript:alert(1)" }).url, undefined);
assert.equal(parseQuestion({ ...q, take: "" }), undefined, "an incomplete card falls back to the text");
assert.deepEqual(parseQuestion({ ...q, pictures: [{ mxc: "mxc://a/b", w: 10, h: 5 }, { mxc: "https://evil.test/x" }, null] }).pictures, [{ mxc: "mxc://a/b", w: 10, h: 5 }]);
assert.equal(parseQuestion({ ...q, avatar: "https://evil.test/x" }).avatar, undefined);
assert.deepEqual(parseQuestion({ ...q, state: { name: "Triage", type: "triage", color: "red;x" } }).state, { name: "Triage", type: "triage", color: undefined });
assert.equal(parseQuestion({ ...q, before: { who: "You" } }).before, undefined);
assert.equal(parseQuestion({ ...q, before: { who: "You", clip: "Video" } }).before.clip, "Video");
assert.deepEqual(parseQuestion(q).ask, []);
assert.deepEqual(parseQuestion({ ...q, ask: ["What's OOM?", "", 3, "Why?", "Who?"] }).ask, ["What's OOM?", "Why?"], "four at most, text only");
assert.deepEqual(openAsks(["What's OOM?", "Why?"], ["What's OOM? "]), ["Why?"]);
assert.equal(parseQuestion("x"), undefined);
assert.ok(hasBlank("by [date]"));
assert.deepEqual(blankAt("by [date]."), [3, 9]);
assert.ok(!hasBlank("see [the doc](https://linear.app/x)"));

// A long comment is cut between paragraphs, never before the part for Sinan.
const para = "word ".repeat(50).trim();
assert.equal(opening({ full: "short", me: "@sinan" }), undefined);
assert.equal(opening({ full: [para, para, para, para].join("\n\n"), me: "@sinan" }), [para, para].join("\n\n"));
assert.ok(opening({ full: [para, para, para, "@Sinan ok?", para, para].join("\n\n"), me: "@sinan" }).endsWith("@Sinan ok?"));
assert.equal(opening({ full: [para, para, para, "@sinan ok?"].join("\n\n"), me: "@sinan" }), undefined);

assert.equal(markMe('<a href="x@sinan">@sinan</a> @sinans a@sinan', "@sinan"), '<a href="x@sinan"><mark>@sinan</mark></a> @sinans a@sinan');
assert.equal(markMe("hi", undefined), "hi");
const noon = new Date(2027, 0, 1, 12, 5).getTime();
assert.equal(askedAt(noon, noon + 1000), "12:05");
assert.equal(askedAt(noon - 864e5, noon), "yesterday 12:05");
assert.equal(askedAt(noon - 4 * 864e5, noon), "28 Dec 12:05");

// Undo within the countdown sends nothing; otherwise once; leaving the app sends at once.
const { mock } = await import("node:test");
mock.timers.enable({ apis: ["setTimeout"] });
const settle = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); };
const calls = [];
let answer = { ok: true };
const acts = new QuestionActs({ send: async (...a) => { calls.push(a); return answer; }, react: async () => answer, remind: async () => answer });
acts.reply("a", " Yep ");
assert.deepEqual(acts.get("a").reply, { step: "waiting", text: "Yep", left: 5 });
mock.timers.tick(1000);
assert.equal(acts.get("a").reply.left, 4);
acts.undo("a");
mock.timers.tick(10_000);
assert.equal(acts.get("a").reply, undefined);
assert.equal(calls.length, 0);
acts.reply("a", "Yep");
acts.reply("a", "Twice");
for (let i = 0; i < 5; i++) mock.timers.tick(1000);
assert.equal(acts.get("a").reply.step, "sending");
acts.undo("a");
await settle();
assert.deepEqual(calls, [["a", "Yep"]]);
assert.equal(acts.get("a").reply.step, "sent");
acts.reply("a", "Again");
assert.equal(acts.get("a").reply.step, "sent", "one reply for each question");
answer = { ok: false, error: "no" };
acts.reply("b", "Yo");
acts.flush();
await settle();
mock.timers.tick(10_000);
assert.equal(calls.length, 2);
assert.deepEqual(acts.get("b").reply, { step: "failed", text: "Yo", error: "no" });
await acts.like("b", true);
assert.deepEqual(acts.get("b").like, { on: false, busy: false, error: "no" });
answer = { ok: true };
await acts.remind("b", true);
assert.deepEqual(acts.get("b").remind, { on: true, busy: false });
console.log("question: ok");
