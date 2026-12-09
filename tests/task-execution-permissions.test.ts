import assert from "node:assert/strict";
import test from "node:test";
import { bindActionClient, LOCAL_PERSON_ACTOR_ID, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { scheduleActions, SCHEDULE_ACTION_PERMISSIONS } from "@molis-ai/molis-work-plugin-schedule";
import { workflowsActions, WORKFLOWS_ACTION_PERMISSIONS } from "@molis-ai/molis-work-plugin-workflows";
import { openTestHome } from "./fixtures/test-home.js";

test("SUBJ-04 PERM-T03 real task creations grant only their own execution and revocation survives another creation", async t => {
  const f = await openTestHome(t);
  const project = await f.createProject("Task owner", ["schedule", "workflows"]);
  const caller: ActionCallContext = { actor_id: LOCAL_PERSON_ACTOR_ID, audience: "user", principal: { kind: "human", entry: "workbench" },
    project_id: project.project_id, permissions: [...SCHEDULE_ACTION_PERMISSIONS, ...WORKFLOWS_ACTION_PERMISSIONS] };
  const actions = bindActionClient(f.host.actionClient(project.reference), () => caller);
  const service = f.host.permissions!.service;
  const create = async (title: string) => (await actions.invoke(scheduleActions.createTask, { title, instructions: "run", time: "08:00" })).task;
  const a = await create("A"), b = await create("B");
  const { workflow } = await actions.invoke(workflowsActions.create, { title: "C", chain: { stations: [], links: [] } });
  const grants = async () => (await service.listGrants({ capabilityPrefix: "task:run:" })).items;
  const rows = await grants();
  assert.deepEqual(rows.map(row => row.subjectKey).sort(), ["scheduled_task:" + a.task_id, "scheduled_task:" + b.task_id, "workflow:" + workflow.workflow_id].sort());
  for (const row of rows) {
    assert.equal(row.source, "task_created");
    assert.equal(row.origin, "action_as_grant");
    assert.equal(row.effect, "allow");
    assert.deepEqual(row.scope, { kind: "partition", partitionId: project.project_id });
  }
  const find = (id: string) => rows.find(row => row.subjectKey.endsWith(":" + id))!;
  const first = find(a.task_id), flow = find(workflow.workflow_id);
  const signal = service.revocationSignal({ grantId: first.grantId });
  await service.revoke(caller, first.grantId);
  assert.equal(signal.aborted, true);
  await service.revoke(caller, flow.grantId);
  await assert.rejects(actions.invoke(workflowsActions.start, { id: workflow.workflow_id }), { code: "actions.forbidden" });
  await create("D");
  const now = await grants();
  assert.equal(now.find(row => row.subjectKey === first.subjectKey)?.effect, "deny");
  assert.equal(now.find(row => row.subjectKey === find(b.task_id).subjectKey)?.effect, "allow");
  assert.equal(now.filter(row => row.effect === "allow").length, 2);
});
