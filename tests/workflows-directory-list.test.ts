import assert from "node:assert/strict";
import test from "node:test";
import { parseSteps, RUN_STATES, workflowsActions as w, workflowsManifest, type RunState } from "@molis-ai/molis-work-plugin-workflows";
import type { ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PresentationValues } from "@molis-ai/molis-work-contracts/platform/presentation";
import { memoryWorkflowsStore, workflowsTestService } from "./fixtures/workflows-actions.js";

const person: ActionCallContext = { actor_id: "person", principal: { kind: "human", entry: "workbench" }, audience: "user", project_id: "p", permissions: ["workflows:read"] };

test("the directory follows edits, and marks a workflow whose latest run waits on the person", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 8, 10) });
  const store = memoryWorkflowsStore(), { service } = workflowsTestService(store, "p", () => person);
  const make = (title: string, state?: RunState) => {
    t.mock.timers.tick(1);
    const flow = store.create({ title, steps: parseSteps([{ step_id: "step-look1", type: "review", uses: [] }]) });
    if (state) { const run = store.beginRun(flow); store.saveRun(run, { ...run, state, steps: run.steps.map(step => ({ ...step, state: state === "waiting" ? "waiting" : "done" })) }); }
    return flow.workflow_id;
  };
  const idle = make("Draft"), done = make("Sent", "done"), waiting = make("Check", "waiting");
  t.mock.timers.tick(1);
  store.update(idle, { title: "Write" });
  assert.deepEqual(await service.invoke(person, w.directoryList, { limit: 10 }), { tools: { page: "directory", search: { key: "common.directory-list.search" },
      filters: [{ id: "state", label: { key: "common.directory-list.state" }, choices: [
        { value: "all", label: { key: "common.directory-list.all" } },
        { value: "waiting", label: { key: "common.directory-list.waiting" } },
        { value: "running", label: { key: "common.directory-list.running" } },
      ] }] },
    sections: [{ rows: [
    { id: idle, title: "Write", kind: "workflow" }, { id: waiting, title: "Check", kind: "workflow", state: "waiting" }, { id: done, title: "Sent", kind: "workflow" }] }], more: 0 });
});

test("121-2 a run, and a workflow by its latest run, show how far they are and whether they wait; steps and results stay on the page", async () => {
  const store = memoryWorkflowsStore(), { service } = workflowsTestService(store, "p", () => person);
  const flow = store.create({ title: "Weekly", steps: parseSteps([{ step_id: "step-look1", type: "review", uses: [] }, { step_id: "step-look2", type: "review", uses: [] }]) }), idle = store.create({ title: "", steps: [] });
  const begun = store.beginRun(flow), run = store.saveRun(begun, { ...begun, state: "waiting", steps: begun.steps.map((step, at) => ({ ...step, state: at ? "waiting" as const : "done" as const, output: "SECRET" })) });
  const subjects = [{ kind: "workflow_run", id: run.run_id }, { kind: "workflow", id: flow.workflow_id }, { kind: "workflow", id: idle.workflow_id }, { kind: "workflow_run", id: "gone" }];
  const { items } = await service.invoke(person, w.presentation, { subjects, fields: ["title", "state", "through"] }) as PresentationValues;
  assert.deepEqual(items.map(one => [one.state, one.values?.title, one.values?.state, one.values?.through]), [["ok", "Weekly", "waiting", 50], ["ok", "Weekly", "waiting", 50], ["ok", items[2]!.values!.title, undefined, undefined], ["deleted", undefined, undefined, undefined]]);
  assert.ok(items[2]!.values!.title, "an unnamed workflow has the name the page gives it");
  assert.doesNotMatch(JSON.stringify(items), /SECRET/);
  for (const declared of workflowsManifest.presentation!.objects) assert.deepEqual(Object.keys(declared.status!.map).sort(), [...RUN_STATES].sort(), "every state a run can be in has its mark and word");
});
