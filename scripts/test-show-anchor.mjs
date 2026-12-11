// When Jane's show call lights the screen: src/lib/voice/showAnchor.ts.
import assert from "node:assert/strict";
import { ShowAnchor } from "../src/lib/voice/showAnchor.ts";

// A trailing show (she said item N in audio "a1", then show(N+1)) waits for the next new audio item.
let a = new ShowAnchor(1500);
a.call("N+1", ["a1"], 0);
assert.equal(a.audio("a1"), null, "more of the audio already queued isn't the next item");
assert.equal(a.expire(1000, 8000), null, "grace counts from when her queued audio ends");
assert.equal(a.audio("a2"), "N+1", "lights at the start of her next audio item");
assert.equal(a.pending, false);
assert.equal(a.audio("a3"), null, "used once");

// Two shows back to back before any audio: the later one wins.
a = new ShowAnchor(1500);
a.call("N", ["a1"], 0);
a.call("N+1", ["a1"], 10);
assert.equal(a.audio("a2"), "N+1");

// Show while silent, no audio follows: it still applies after the grace.
a = new ShowAnchor(1500);
a.call("section", [], 100);
assert.equal(a.deadline(100), 1600);
assert.equal(a.expire(1500, 100), null);
assert.equal(a.expire(1600, 100), "section");
assert.equal(a.pending, false);

// With audio still playing, the grace starts where it ends.
a = new ShowAnchor(1500);
a.call("x", ["a1"], 0);
assert.equal(a.deadline(5000), 6500);
assert.equal(a.expire(6499, 5000), null);
assert.equal(a.expire(6500, 5000), "x");

// Barge-in or tap clears it.
a = new ShowAnchor(1500);
a.call("x", [], 0);
a.clear();
assert.equal(a.audio("a1"), null);
assert.equal(a.deadline(0), null);

console.log("show anchor ok");
