import assert from "node:assert/strict";
import test from "node:test";
import { acceptedAnswers } from "../apps/workbench/src/browser/accepted-answers.ts";

// WLN-10, WLN-34 (105-2): a task's question or stop the owner accepted keeps its buttons until the page reads that owner again.
const A = { provider_id: "provider-a", capability_id: "a.tasks" }, B = { provider_id: "provider-b", capability_id: "b.tasks" };
const sequenceAt = (value: number) => { (globalThis as { molisWorkAttentionSequence?: () => number }).molisWorkAttentionSequence = () => value; };

test("an accepted answer holds its control until a read begun after it asks the same owner again", () => {
  const accepted = acceptedAnswers();
  sequenceAt(5);
  accepted.accept("task-a\nq1", A);
  assert.equal(accepted.observe([], 0, 5), false, "a read begun before the answer still shows the question");
  assert.equal(accepted.observe([], 0, 6, [B]), false, "a slice of another task source is not this task read again");
  assert.equal(accepted.observe([{ source: A, title: "A", code: "actions.execution_failed" }], 0, 6), false, "a read that could not reach the owner says nothing new");
  assert.equal(accepted.has("task-a\nq1"), true);
  assert.equal(accepted.observe([], 0, 6, [A]), true, "a slice of the owner itself, begun after, lets it go");
  assert.equal(accepted.has("task-a\nq1"), false);
});

test("without a read sequence the answer waits for a read started after it", () => {
  delete (globalThis as { molisWorkAttentionSequence?: unknown }).molisWorkAttentionSequence;
  const accepted = acceptedAnswers(), at = performance.now();
  accepted.accept("task-a\nstop", A);
  assert.equal(accepted.observe([], at - 1), false);
  assert.equal(accepted.has("task-a\nstop"), true);
  assert.equal(accepted.observe([], performance.now() + 1), true);
  assert.equal(accepted.has("task-a\nstop"), false);
});
