import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { withMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { assistantRoundActions, molisWorkHostProjectReference } from "@molis-ai/molis-work-app-local-host/testing";
import { ActionError, LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { actionErrorResponse } from "@molis-ai/molis-work-plugin-sdk";
import { AssistantActionPolicies } from "../horizontal/assistant/dist/assistant-requests.js";

const knowledgeListKey = JSON.stringify(["knowledge.list", "system.knowledge"]);

async function isolatedKnowledgeHost(t: TestContext, displayName: string) {
  const home = await mkdtemp(join(tmpdir(), "assistant-knowledge-switch-"));
  const created = await withMolisWorkProjectCatalog({ homeDirectory: home }, catalog =>
    catalog.createProject({ display_name: displayName, actor_id: LOCAL_PERSON_ACTOR_ID }));
  const host = new MolisWorkLocalHost({ homeDirectory: home, completeText: null });
  t.after(async () => { await host.close(); await rm(home, { recursive: true, force: true }); });
  return { host, project: { ...created, reference: molisWorkHostProjectReference({ projectId: created.project_id, databasePath: created.database_path }) } };
}

// BL-396 / PMAT-23：个人助理在项目里经能力目录找到并调用 knowledge.*，不需要另外授权；用户在助理的能力开关里
// 关掉某一项后，助理拿不到它——目录里不再出现，调用在发出前被拒（不是「调用了才发现没权限」）。
test("BL-396 PMAT-23: project knowledge is in the Assistant's capability directory, and switching it off takes it away", { timeout: 60_000 }, async t => {
  const { host, project } = await isolatedKnowledgeHost(t, "PMAT-23 项目资料");
  const work = { work_id: "work-pmat-23", scope: { kind: "project", project_id: project.project_id }, project_ref: project.reference } as Parameters<typeof assistantRoundActions>[1];
  const policies = new AssistantActionPolicies(() => host.permissions!.service);
  t.after(() => policies.close());
  const authority = assistantRoundActions(host, work);
  const actions = (await authority.actions!("prologue"))!;
  const find = async () => (await actions.discover()).find(row => row.capability_id === "knowledge.list" && row.provider.provider_id === "system.knowledge");

  // 1. 项目里，助理能从目录里找到项目资料的能力；调用不需要另外授权（这一轮给出的权限就够）。
  const view = await find();
  assert.ok(view, "项目资料的能力在助理的目录里");
  const listed = (await actions.invoke({ capability_id: view.capability_id, provider_id: view.provider.provider_id }, {})) as { pieces: unknown[] };
  assert.deepEqual(listed.pieces, [], "这个项目还没有资料，读到的是空列表而不是被拒");

  // 2. 关掉这一项后，它从目录里消失；按旧引用调用在发出前被拒，不会跑到资料主人那里再报错。
  policies.setEnabled(knowledgeListKey, false);
  assert.equal(await find(), undefined, "关掉后它不再出现在助理的目录里");
  await assert.rejects(actions.check!({ capability_id: "knowledge.list", provider_id: "system.knowledge" }, {}), { code: "assistant.action_revoked" });
  await assert.rejects(actions.invoke({ capability_id: "knowledge.list", provider_id: "system.knowledge" }, {}), { code: "assistant.action_revoked" }, "关掉的旧引用调不动");
});

// RAC-2675 RAC-2676: an action the person switched off for the Assistant is refused as a refusal (kind `forbidden`), whether the dispatch-time
// re-check finds it off or the input check does; at the Host's HTTP exits that is 403, with the code and message it had (it was 400).
// The third way it is raised, the card rules' refusal (assistant-offers.ts), is asserted in tests/assistant-business-gateway.test.ts.
test("RAC-2675 RAC-2676 an action switched off for the Assistant is refused with assistant.action_revoked of kind forbidden, at dispatch and at the input check", { timeout: 60_000 }, async t => {
  const { host, project } = await isolatedKnowledgeHost(t, "RAC-2675 助理关掉的能力");
  const work = { work_id: "work-rac-2675", scope: { kind: "project", project_id: project.project_id }, project_ref: project.reference } as Parameters<typeof assistantRoundActions>[1];
  const policies = new AssistantActionPolicies(() => host.permissions!.service);
  t.after(() => policies.close());
  let offAtDispatch = false;
  const authority = assistantRoundActions(host, work);
  // `validate` is the first thing the dispatch-time re-check runs, after this round's grants were worked out: switching the action off
  // there is the person switching it off while the call was on its way.
  const actions = (await authority.actions!("prologue", { validate: () => { if (offAtDispatch) policies.setEnabled(knowledgeListKey, false); } }))!;
  const knowledgeList = { capability_id: "knowledge.list", provider_id: "system.knowledge" };
  offAtDispatch = true;
  let atDispatch: unknown;
  try { await actions.invoke(knowledgeList, {}); } catch (error) { atDispatch = error; }
  assert.ok(atDispatch instanceof ActionError, "switched off on its way, it does not run");
  assert.deepEqual([atDispatch.code, atDispatch.kind, atDispatch.text_key], ["assistant.action_revoked", "forbidden", "workbench.assistant.error.action-unavailable"]);
  await assert.rejects(actions.check!(knowledgeList, {}), { code: "assistant.action_revoked", kind: "forbidden", text_key: "workbench.assistant.error.action-unavailable" });
  const { status, body } = actionErrorResponse(atDispatch);
  assert.equal(status, 403, "the status comes from the kind, by the one table in the plugin SDK");
  assert.deepEqual(body, { error: atDispatch.message, code: "assistant.action_revoked", text_key: "workbench.assistant.error.action-unavailable" }, "the transport preserves the refusal");
});
