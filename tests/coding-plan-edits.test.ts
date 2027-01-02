import assert from "node:assert/strict";
import test from "node:test";
import { planEdits } from "../plugins/native/coding/src/browser/plan-edits.js";
import { changePlan, type CodingPlanChange, type CodingPlanContent } from "../plugins/native/coding/src/plan-content.js";

const plan: CodingPlanContent = { title: "Plan", summary: "It is done.", given: { step: 3, ask: 0 }, steps: [1, 2, 3].map(n => ({ id: `step-${n}`, title: `Step ${n}` })) };
const skip = (step: string): CodingPlanChange => ({ kind: "skip", step, skipped: true }), name = (step: string, text: string): CodingPlanChange => ({ kind: "title", step, text });
const shown = (edits: ReturnType<typeof planEdits>) => edits.now().content.steps.map(step => step.title + (step.skipped ? "-" : "")).join();

test("what another window changed meanwhile comes along with the answer to a change, so the revision never runs ahead of what is shown", () => {
  const edits = planEdits({ revision: 1, content: plan }), mine = name("step-1", "First");
  edits.add(mine);
  assert.equal(shown(edits), "First,Step 2,Step 3");
  edits.settled(mine, { revision: 3, content: changePlan(changePlan(plan, skip("step-2")), mine) });
  assert.deepEqual([edits.now().revision, shown(edits)], [3, "First,Step 2-,Step 3"]);
});

test("a reading that comes while changes are on their way takes none of them off the page, and is not lost", () => {
  const edits = planEdits({ revision: 1, content: plan }), one = skip("step-2"), two = name("step-3", "Last");
  edits.add(one); edits.add(two);
  const first = { revision: 2, content: changePlan(plan, one) };
  edits.told(first);
  assert.deepEqual([edits.now().revision, shown(edits)], [1, "Step 1,Step 2-,Last"]);
  edits.settled(one, first);
  assert.equal(shown(edits), "Step 1,Step 2-,Last");
  const later = { revision: 4, content: changePlan(changePlan(first.content, two), name("step-1", "Theirs")) };
  edits.told(later);
  edits.settled(two, { revision: 3, content: changePlan(first.content, two) });
  assert.deepEqual([edits.now().revision, shown(edits)], [4, "Theirs,Step 2-,Last"]);
  edits.told(first);
  assert.equal(edits.now().revision, 4, "a reading from before is older than what is there");
});

test("a change that was not kept comes off alone", () => {
  const edits = planEdits({ revision: 1, content: plan }), lost = skip("step-1"), kept = name("step-2", "Second");
  edits.add(lost); edits.add(kept);
  edits.settled(lost);
  assert.equal(shown(edits), "Step 1,Second,Step 3");
  edits.settled(kept, { revision: 2, content: changePlan(plan, kept) });
  assert.deepEqual([edits.now().revision, shown(edits)], [2, "Step 1,Second,Step 3"]);
  assert.throws(() => edits.add(skip("step-9")), { code: "coding.invalid" });
});
