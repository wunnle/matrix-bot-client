// Dictation keeps what was said before a pause: src/lib/dictationText.ts.
import assert from "node:assert/strict";
import { DictationText } from "../src/lib/dictationText.ts";

const run = (draft, steps) => {
  const d = new DictationText(draft);
  let now = 10_000, out = draft;
  for (const [gap, t] of steps) {
    if (t === null) { d.commit(); continue; }
    now += gap;
    out = d.update(t, now);
  }
  return out;
};

// iOS starts over after a pause: the earlier words stay.
assert.equal(run("", [[0, "I want to change"], [200, "I want to change the header"], [2000, "And"], [200, "And the footer"]]),
  "I want to change the header And the footer");
// The same, twice, on top of a draft.
assert.equal(run("Hi. ", [[0, "one two three"], [1500, "four"], [200, "four five"], [1500, "six"]]), "Hi. one two three four five six");
// Starting over with the same first word.
assert.equal(run("", [[0, "I went home"], [1500, "I"], [200, "I slept"]]), "I went home I slept");
// A long sentence collapsing is a restart even without a measured pause.
assert.equal(run("", [[0, "this is a long sentence"], [300, "next"]]), "this is a long sentence next");
// Corrections and carrying on after a pause don't duplicate.
assert.equal(run("", [[0, "their is"], [200, "There is a"], [2000, "There is a bug."]]), "There is a bug.");
// Empty results erase nothing.
assert.equal(run("", [[0, "keep this"], [2000, ""]]), "keep this");
// The recogniser ended and was restarted, even within the pause limit.
assert.equal(run("", [[0, "first part"], [0, null], [300, "second part here"]]), "first part second part here");
// A transcript that turns out to cover everything isn't added twice.
assert.equal(run("Hi", [[0, "one two three four"], [1500, "five"], [200, "One two three four five."]]), "Hi One two three four five.");

console.log("dictation text: ok");
