import assert from "node:assert/strict";
import test from "node:test";
import { agentReviewDeckDecisions } from "../apps/workbench/src/browser/agent-review/decisions.js";

test("105-1b: one submission sends only the answered cards, a lasting allow alone with remember, the person's note whole", () => {
  const picks = [
    { review_id: "a", version: "1", choice: "approve" }, { review_id: "b", version: "2", choice: "always" },
    { review_id: "c", version: "1", choice: "skip" }, { review_id: "d", version: "1", choice: "note", note: "  先别装 zod，\n用项目里现成的校验  " },
    { review_id: "e", version: "1", choice: "fix", note: "写入前的检查发现 1 个新错误" }, { review_id: "f", version: "1", choice: "later" },
    { review_id: "g", version: "1", choice: null },
  ] as const;
  const together = agentReviewDeckDecisions(picks, true);
  assert.deepEqual(together.items, [
    { review_id: "a", version: "1", decision: "approve" },
    { review_id: "b", version: "2", decision: "approve", remember: "permanent" },
    { review_id: "c", version: "1", decision: "reject" },
    { review_id: "d", version: "1", decision: "reject", note: "先别装 zod，\n用项目里现成的校验" },
    { review_id: "e", version: "1", decision: "reject", note: "写入前的检查发现 1 个新错误" },
  ], "one submission, the lasting allow included, saved together");
  assert.deepEqual(together.singles, []);
  const sent = [...together.items, ...together.singles].map(item => item.review_id);
  assert.ok(!sent.includes("f") && !sent.includes("g"), "「稍后」 and an unanswered card stay pending");
  const apart = agentReviewDeckDecisions(picks, false);
  assert.deepEqual(apart.items, []);
  assert.deepEqual(apart.singles.map(item => [item.review_id, item.decision]), [["a", "approve"], ["b", "approve"], ["c", "reject"], ["d", "reject"], ["e", "reject"]]);
});

test("the folder picked on a card goes with a yes, and never with a no", () => {
  assert.deepEqual(agentReviewDeckDecisions([{ review_id: "a", version: "1", choice: "always", folder: "docs" }, { review_id: "b", version: "1", choice: "skip", folder: "docs" }], true).items,
    [{ review_id: "a", version: "1", decision: "approve", remember: "permanent", folder: "docs" }, { review_id: "b", version: "1", decision: "reject" }]);
});
