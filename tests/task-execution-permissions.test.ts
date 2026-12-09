import assert from "node:assert/strict";
import test from "node:test";
import { bindActionClient, LOCAL_PERSON_ACTOR_ID, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { scheduleActions, SCHEDULE_ACTION_PERMISSIONS } from "@molis-ai/molis-work-plugin-schedule";
import { workflowsActions, WORKFLOWS_ACTION_PERMISSIONS } from "@molis-ai/molis-work-plugin-workflows";
import { signedPackage, PACKAGE_PLUGIN_ID } from "./fixtures/code-package.js";
import { openTestHome, createPackageProject } from "./fixtures/test-home.js";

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

test("PERM-T03 SUBJ-02 X-05 install consent persists across uninstall and reinstall never lifts an explicit deny", async t => {
  const f = await openTestHome(t), project = await createPackageProject(f, "Consent");
  const bundle = signedPackage(undefined, (_files, manifest) => ({ ...manifest,
    local_access: { files: true, network: true, reason_text: { literal: "Import local documents and check links" } } }));
  const service = f.host.permissions!.service;
  const rows = async () => (await service.listGrants({ scopeKey: "home", subjectKey: "plugin:" + PACKAGE_PLUGIN_ID,
    capabilityPrefix: "local:" })).items;
  await project.install(bundle);
  const initial = await rows();
  assert.deepEqual(initial.map(row => row.capability).sort(), ["local:files", "local:network"]);
  assert.ok(initial.every(row => row.origin === "action_as_grant" && row.source === "install_consent" && row.effect === "allow"));
  await project.uninstall(PACKAGE_PLUGIN_ID);
  assert.deepEqual(await rows(), initial);
  await service.revoke({ principal: { kind: "human", entry: "workbench" }, project_id: null },
    initial.find(row => row.capability === "local:files")!.grantId);
  const revoked = await rows();
  await project.install(bundle);
  const after = await rows();
  assert.deepEqual(after, revoked, "reinstall must not add a competing allow beside an explicit deny");
  assert.equal(service.homeGrant("plugin:" + PACKAGE_PLUGIN_ID, "local:files")?.effect, "deny");
  assert.equal(after.find(row => row.capability === "local:network")?.grantId, initial.find(row => row.capability === "local:network")!.grantId);
  assert.ok(after.some(row => row.capability === "local:files" && row.effect === "deny"));
});
