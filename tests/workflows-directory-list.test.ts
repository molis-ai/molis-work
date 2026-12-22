import assert from "node:assert/strict";
import test from "node:test";
import { parseSteps, workflowsActions as w, type RunState } from "@molis-ai/molis-work-plugin-workflows";
import type { ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { memoryWorkflowsStore, workflowsTestService } from "./fixtures/workflows-actions.js";

const person: ActionCallContext = { actor_id: "person", principal: { kind: "human", entry: "workbench" }, audience: "user", project_id: "p", permissions: ["workflows:read"] };

test("the directory follows edits, and marks a workflow whose latest run waits on the person", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 8, 10) });
  const store = memoryWorkflowsStore(), { service } = workflowsTestService(store, "p", () => person);
  const make = (title: string, state?: RunState) => {
    t.mock.timers.tick(1);
    const flow = store.create({ title, steps: parseSteps([{ step_id: "step-look1", type: "review", uses: [] }]) });
    if (state) { const run = store.startRun(flow); store.saveRun(run, { ...run, state, steps: run.steps.map(step => ({ ...step, state: state === "waiting" ? "waiting" : "done" })) }); }
    return flow.workflow_id;
  };
  const idle = make("Draft"), done = make("Sent", "done"), waiting = make("Check", "waiting");
  t.mock.timers.tick(1);
  store.update(idle, { title: "Write" });
  assert.deepEqual(await service.invoke(person, w.directoryList, { limit: 10 }), { sections: [{ rows: [
    { id: idle, title: "Write", kind: "workflow" }, { id: waiting, title: "Check", kind: "workflow", state: "waiting" }, { id: done, title: "Sent", kind: "workflow" }] }], more: 0 });
});
