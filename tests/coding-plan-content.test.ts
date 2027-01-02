import assert from "node:assert/strict";
import test from "node:test";
import { changePlan, executionSteps, openQuestions, parseCodingPlan, planToRevise, planToRun, proposedPlan, type CodingPlanContent } from "@molis-ai/molis-work-plugin-coding";

const handed = (submitted_result: Record<string, unknown>, current?: CodingPlanContent) => proposedPlan({ phase: "completed", frozen: { role_id: "planner" }, submitted_result }, current)!;
const draft = () => handed({ title: "Pick a session", summary: "All three can be picked.", steps: [
  { title: "Keep the sessions in one place", acceptance: "Written in one file", code: [{ path: "src/screenings.ts", from: 8, to: 10, instead: "  sessions: []," }] },
  { title: "Add the picker" },
  { title: "Handle a full session", after: [1], questions: [{ prompt: "What happens when it is full?", options: [{ label: "Take a waiting list", description: "People move up", recommended: true }, { label: "Close signup" }] }] },
  { title: "Keep old addresses", questions: [{ prompt: "Should old addresses still open?", options: [{ label: "Yes" }, { label: "No" }] }] },
  { title: "Add tests" },
] });
const waits = (content: CodingPlanContent) => executionSteps(content).map(step => [step.id, step.depends_on]);

test("a step keeps its name however the plan is changed, and the steps that run wait for the right ones", () => {
  const plan = draft();
  assert.deepEqual(plan.steps.map(step => step.id), ["step-1", "step-2", "step-3", "step-4", "step-5"]);
  assert.deepEqual(parseCodingPlan(JSON.parse(JSON.stringify(plan))), plan, "it reads back as it was kept");
  // Nobody has said what only the person can: that question stands as a step of theirs, open from the start, before the step it decides.
  assert.deepEqual(openQuestions(plan).map(question => question.id), ["ask-2"]);
  assert.deepEqual(waits(plan), [["step-1", []], ["step-2", ["step-1"]], ["step-3", ["step-1"]], ["ask-2", []], ["step-4", ["step-3", "ask-2"]], ["step-5", ["step-4"]]]);
  assert.deepEqual(executionSteps(plan).filter(step => step.held_by), [{ id: "ask-2", title: "Should old addresses still open?", depends_on: [], held_by: "person" }]);

  // Left out, what waited for it waits for what it waited for; its question is not asked either.
  const less = changePlan(changePlan(plan, { kind: "skip", step: "step-4", skipped: true }), { kind: "skip", step: "step-2", skipped: true });
  assert.deepEqual(waits(less), [["step-1", []], ["step-3", ["step-1"]], ["step-5", ["step-3"]]]);
  assert.deepEqual(planToRun(less).left_out_by_person, ["Add the picker", "Keep old addresses"]);

  // A moved step follows the one it now stands behind, and one that named a step now behind it does too.
  const moved = changePlan(changePlan(plan, { kind: "move", step: "step-3", by: -1 }), { kind: "move", step: "step-3", by: -1 });
  assert.deepEqual(moved.steps.map(step => step.id), ["step-3", "step-1", "step-2", "step-4", "step-5"]);
  assert.deepEqual(waits(moved).slice(0, 3), [["step-3", []], ["step-1", ["step-3"]], ["step-2", ["step-1"]]]);
  assert.deepEqual(changePlan(plan, { kind: "move", step: "step-1", by: -1 }), plan, "the first step has nowhere further up");

  const answered = changePlan(plan, { kind: "answer", question: "ask-2", answer: { words: "  Yes, for a year " } });
  assert.deepEqual(openQuestions(answered), []);
  assert.equal(executionSteps(answered).some(step => step.held_by), false);
  const told = planToRun(answered).steps;
  assert.deepEqual(told[3]!.decided, [{ question: "Should old addresses still open?", answer: { text: "Yes, for a year", by: "person" } }]);
  assert.deepEqual(told[2]!.decided, [{ question: "What happens when it is full?", answer: { text: "Take a waiting list", detail: "People move up", by: "recommendation" } }]);
  assert.deepEqual(changePlan(answered, { kind: "answer", question: "ask-2", answer: null }), plan, "taken back, it is open again");

  const added = changePlan(changePlan(plan, { kind: "add", title: "Try it on a phone" }), { kind: "skip", step: "step-6", skipped: true });
  assert.deepEqual(added.steps.at(-1), { id: "step-6", title: "Try it on a phone", by: "person", skipped: true });
  assert.equal(changePlan(added, { kind: "add", title: "And once more" }).steps.at(-1)!.id, "step-7");
  for (const change of [{ kind: "skip", step: "step-9", skipped: true }, { kind: "answer", question: "ask-9", answer: null }] as const) assert.throws(() => changePlan(plan, change), { code: "coding.invalid", text_key: "coding.plan.step-gone" });
  assert.throws(() => changePlan(plan, { kind: "title", step: "step-1", text: "  " }), { code: "coding.invalid" });
});

test("revising keeps the names, what the person settled and what it said before, and says what went", () => {
  let plan = draft();
  plan = changePlan(plan, { kind: "title", step: "step-2", text: "Add the session picker" });
  plan = changePlan(plan, { kind: "note", step: "step-3", text: "Don't text anyone yet." });
  plan = changePlan(plan, { kind: "answer", question: "ask-1", answer: { option: 1 } });
  plan = changePlan(plan, { kind: "skip", step: "step-5", skipped: true });
  const given = planToRevise(plan).steps;
  assert.deepEqual([given[1]!.changed_by_person, given[2]!.person_note, given[4]!.left_out_by_person], [true, "Don't text anyone yet.", true]);
  assert.equal(given[2]!.questions?.[0]!.person_answer, "Close signup");

  const next = handed({ title: "Pick a session", summary: "As before.", steps: [
    { id: "step-1", title: "Keep the sessions in one place", acceptance: "Written in one file" }, { id: "step-2", title: "Add the session picker" },
    { id: "step-3", title: "Handle a full session", acceptance: "No text is sent", reply: "No texts are sent now.", questions: [{ id: "ask-1", prompt: "What happens when it is full?", options: [{ label: "Close signup" }, { label: "Take a waiting list", recommended: true }] }] },
    { title: "Count the seats" }, { id: "step-5", title: "Add tests" }, { id: "step-5", title: "Another that claims the same name" },
  ] }, plan);
  assert.deepEqual(next.steps.map(step => step.id), ["step-1", "step-2", "step-3", "step-6", "step-5", "step-7"]);
  assert.deepEqual(next.steps[2]!.revised, { was: {}, note: "Don't text anyone yet.", reply: "No texts are sent now." });
  assert.equal(next.steps[2]!.note, undefined, "answered, the note is not waiting any more");
  assert.deepEqual(next.steps[2]!.questions![0]!.answer, { option: 0 }, "the option they chose, wherever it stands now");
  assert.deepEqual([next.steps[1]!.edited, next.steps[3]!.revised, next.steps[4]!.skipped], [true, { added: true }, true]);
  assert.deepEqual(next.removed, ["Keep old addresses"]);
  assert.deepEqual(parseCodingPlan(JSON.parse(JSON.stringify(next))), next);
});

test("what cannot hold in a submission falls back to the careful reading; what is not a plan is refused", () => {
  const plan = handed({ title: "t", summary: "s", steps: [
    { title: "one", after: [1] }, { title: "two", after: [3], code: [{ path: "a.ts", from: 9, to: 2 }, { path: "b.ts", from: 4 }] },
    { title: "three", questions: [{ prompt: "Which?", options: [{ label: "A", recommended: true }, { label: "B", recommended: true }] }] },
  ] });
  assert.deepEqual(waits(plan), [["step-1", []], ["step-2", ["step-1"]], ["ask-1", []], ["step-3", ["step-2", "ask-1"]]]);
  assert.deepEqual(plan.steps[1]!.code, [{ path: "a.ts" }, { path: "b.ts", from: 4, to: 4 }]);
  assert.equal(proposedPlan({ phase: "completed", frozen: { role_id: "builder" }, submitted_result: { steps: [] } }), undefined);
  assert.throws(() => handed({ title: "t", steps: [{ title: " " }] }), { code: "coding.invalid" });

  const kept = JSON.parse(JSON.stringify(draft()));
  for (const spoil of [(one: any) => { one.steps[1].id = "step-1"; }, (one: any) => { one.steps[0].after = ["step-2"]; }, (one: any) => { one.given.step = 2; }, (one: any) => { one.steps[3].questions[0].id = "ask-1"; }, (one: any) => { one.steps = []; }, (one: any) => { delete one.given; }]) {
    const broken = structuredClone(kept);
    spoil(broken);
    assert.throws(() => parseCodingPlan(broken), { code: "coding.invalid" }, JSON.stringify(broken).slice(0, 80));
  }
  // Nothing but the plan's own fields comes along from another device.
  assert.deepEqual(parseCodingPlan({ ...kept, secret: 1, steps: kept.steps.map((step: object) => ({ ...step, workspace: "/home" })) }), draft());
});
