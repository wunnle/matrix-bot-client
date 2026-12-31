// Question cards (src/lib/question.ts): what is drawn, and when Send is off.
import assert from "node:assert/strict";
import { hasBlank, parseQuestion } from "../src/lib/question.ts";

const q = { id: "1", source: "Linear", who: "Efe", asked: "Now?", take: "Yes", url: "https://linear.app/x", can_send: true, replies: [{ label: "Yes", text: "Yep" }, { text: "Hm" }, { label: "x" }] };
assert.deepEqual(parseQuestion(q).replies, [{ label: "Yes", text: "Yep" }, { label: "Reply", text: "Hm" }]);
assert.equal(parseQuestion(q).canSend, true);
assert.equal(parseQuestion({ ...q, url: "javascript:alert(1)" }).url, undefined);
assert.equal(parseQuestion({ ...q, take: "" }), undefined, "an incomplete card falls back to the text");
assert.deepEqual(parseQuestion({ ...q, pictures: [{ mxc: "mxc://a/b", w: 10, h: 5 }, { mxc: "https://evil.test/x" }, null] }).pictures, [{ mxc: "mxc://a/b", w: 10, h: 5 }]);
assert.equal(parseQuestion({ ...q, before: { who: "You" } }).before, undefined);
assert.equal(parseQuestion("x"), undefined);
assert.ok(hasBlank("by [date]"));
assert.ok(!hasBlank("see [the doc](https://linear.app/x)"));
console.log("question: ok");
