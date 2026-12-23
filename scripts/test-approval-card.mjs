// The explanation on an approval card, as Construct's dialog reads it: src/lib/approval.ts.
import assert from "node:assert/strict";
import { approvalExplanation, parseApprovalCard } from "../src/lib/approval.ts";

const code = "```cmd\ngit push\n```\n\n[[Deny]] [[Approve]]";

assert.equal(approvalExplanation(`🔐 Approve \`Bash\`?\n\n> Push the branch\n\n${code}`), "Push the branch");
assert.equal(
  approvalExplanation(`🔐 Approve \`Bash\` from the Explore subagent? _(auto mode won't answer this one — pushes)_\n\n> List \\*all\\* files\n\n${code}`),
  "List \\*all\\* files", "the bot's markdown escapes stay");
assert.equal(approvalExplanation(`🔐 Approve \`Bash\`?\n\n${code}`), undefined);
assert.equal(approvalExplanation("🔐 Approve `Bash`?\n\n```cmd\ncat <<X\n\n> not an explanation\n```"), undefined,
  "a quote inside the command is not one");
assert.equal(approvalExplanation("Hello\n\n> quoted"), undefined);

assert.equal(parseApprovalCard(`🔐 Approve \`Bash\`?\n\n> List \\*all\\* files\n\n${code}`).explanation, "List *all* files",
  "the bar shows plain text");

console.log("approval card: ok");
