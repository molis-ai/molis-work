import assert from "node:assert/strict";
import test from "node:test";
import { WORKFLOWS_PLUGIN_ID, workflowsActions as w } from "@molis-ai/molis-work-plugin-workflows";
import { readRecords } from "@molis-ai/molis-work-service-observation";
import { observed } from "./fixtures/observation-block.js";
import { DESK_PROVIDER, deskAction, deskStep, openWorkflowsHome } from "./fixtures/workflows-home.js";

// OCL-01, OCL-03, OCL-08 (specs/observation-collection/spec.md; design §4「工作流」; eval-cases EC-06): each step of a run is a work record
// Workflows reports as itself, named by the run; a failed attempt and the retry that went through are two records of the same run, told apart,
// each in the call that carried it, and the action the step did is the exit's record under that call. What a step hands on is not copied.

/** A3 / Q3: a Host-owned step uses a Host permission the caller of a run holds. */
const TICKET = deskAction("ticket", ["model:invoke"]);
const FACT = `${WORKFLOWS_PLUGIN_ID}.step`;

test("OCL-03 OCL-08 EC-06: a failed step and its retry are two records of one run, each in the call that carried it and joined to the action it did", { timeout: 120_000 }, async t => {
  let failNext = true;
  const s = await openWorkflowsHome(t, { targets: [TICKET], handle: () => { if (failNext) { failNext = false; throw new Error("工单系统超时"); } return undefined; } });
  const step = deskStep(TICKET, "客户的周报导出一直失败"), run = await s.start((await s.save("反馈建单", [step])).workflow_id);
  assert.equal((await s.settled(run)).run.state, "held");
  await s.ok("POST", `/workflows/runs/${run}/answer`, { step: step.step_id, answer: "again" });
  assert.equal((await s.settled(run)).run.state, "done");

  const layer = s.host.observation!.layer; layer.flush();
  const all = observed(layer, db => readRecords(db, { limit: 5000 }))!.value, calls = (action: string) => all.filter(record => record.fact === "action.call" && record.detail.action === action);
  const steps = all.filter(record => record.fact === FACT), carriers = [...calls(w.start.capability_id), ...calls(w.answer.capability_id)];
  assert.deepEqual(steps.map(record => [record.outcome, record.stage]), [["failed", "ability"], ["succeeded", "ability"]]);
  for (const [index, record] of steps.entries()) {
    assert.deepEqual([record.owner, record.project_id, record.work.work_ref, record.subjects[0]], [{ kind: "plugin", id: WORKFLOWS_PLUGIN_ID }, s.projectId, run, { kind: "workflow_run", id: run }]);
    assert.ok(record.install_id, "reported as the installation");
    assert.deepEqual([record.detail.action, record.detail.action_provider, record.detail.step], [TICKET.capability_id, DESK_PROVIDER, 1]);
    assert.equal(record.work.call_id, carriers[index]!.work.call_id, "in the call of the person's press that carried it");
    // The press has answered by the time the step runs, so the two are joined by the operation they belong to, not as a call inside a call.
    assert.equal(calls(TICKET.capability_id).find(one => one.work.call_id === record.work.call_id)?.outcome, record.outcome);
  }
  assert.notEqual(steps[0]!.work.call_id, steps[1]!.work.call_id);
  assert.ok(!JSON.stringify(steps).includes("客户的周报导出一直失败"), "what the step was given is the run's, not copied");
});

test("OCL-11 S-35: a run the person stops while a step is under way records no failed workflow step", { timeout: 120_000 }, async t => {
  const entered = Promise.withResolvers<void>(), leave = Promise.withResolvers<void>();
  const s = await openWorkflowsHome(t, { targets: [TICKET], handle: async () => { entered.resolve(); await leave.promise; throw new Error("交接进行中调用已失效"); } });
  const run = await s.start((await s.save("取消核验", [deskStep(TICKET)])).workflow_id);
  await entered.promise;
  await s.ok("POST", `/workflows/runs/${run}/stop`);
  leave.resolve();
  const now = await s.view(run);
  assert.deepEqual([now.run.state, now.steps[0]!.state], ["stopped", "checking"], "nobody knows what came of it, and the run says so");
  const layer = s.host.observation!.layer; layer.flush();
  assert.deepEqual(observed(layer, db => readRecords(db, { limit: 5000 }))!.value.filter(record => record.fact === FACT), []);
});
