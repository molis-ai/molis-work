import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { ActionError, LOCAL_PERSON_ACTOR_ID, type ActionDefinition, type ActionExecutionContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { LocalProjectDatabase } from "@molis-ai/molis-work-app-local-host";
import { feedManifest } from "@molis-ai/molis-work-plugin-feed";
import { WORKFLOWS_ACTION_PERMISSIONS, WORKFLOWS_PLUGIN_ID, workflowsActions, type WorkflowInstance } from "@molis-ai/molis-work-plugin-workflows";
import { readRecords } from "@molis-ai/molis-work-service-observation";
import { openTestHome } from "./fixtures/test-home.js";
import { createLocalFeedApplication, createLocalFeedSourceService } from "./fixtures/feed-library.js";
import { observed } from "./fixtures/observation-block.js";

// OCL-01, OCL-03, OCL-08 (specs/observation-collection/spec.md; design §4「工作流」; eval-cases EC-06): each handoff of a run is a work record
// Workflows reports as itself, in the call that made it, named by the run; a failed attempt and the retry that went through are two records
// of the same run, told apart, and the action the station ran is the exit's record under the same call. The handoff's text is named, not copied.

// A3 / Q3: a Host-owned step uses a Host permission held by the caller of Workflows continue.
const STEP: ActionDefinition = { capability_id: "fixture.desk.ticket", operation: "command", action: { title: "建工单", description: "A workflow step target",
  kind: "operation", effect: "local_write", scope: "project", audiences: ["user", "workflow"], permissions: ["model:invoke"], subject_kinds: [],
  input_schema: { type: "object", properties: { title: { type: "string", minLength: 1 } }, required: ["title"] },
  output_schema: { type: "object", properties: { ok: { type: "boolean" } }, required: ["ok"] } } };

test("OCL-03 OCL-08 EC-06: a failed step and its retry are two records of one run, each in the call that made it and joined to the action it ran", { timeout: 120_000 }, async t => {
  const served = await openTestHome(t, { catalogPolicy: false });
  const project = await served.createProject("Workflow records", ["feed", "workflows"].map(builtinPluginUuid));
  const seed = new LocalProjectDatabase(project.database_path);
  try {
    const source = (await createLocalFeedSourceService(seed.db, project.project_id).register({ kind: "configured", integration_id: "research-library", values: { repository: "molis-ai/research-library", research_source: "twitter-ai-observation" } })).source;
    createLocalFeedApplication(seed.db).ingestItem({ source, externalId: "note", title: "导出失败", summary: "客户反馈", body: "客户的周报导出一直失败。", occurredAt: new Date().toISOString(), attention: false });
  } finally { seed.close(); }
  let failNext = true;
  t.after(served.host.actionRegistry(project.reference).registerProvider({ provider: { provider_id: "platform", title: "台面", kind: "system" }, definitions: [STEP],
    handlers: [{ ...STEP, handle: async (_caller: ActionExecutionContext, _input: unknown) => {
      if (failNext) { failNext = false; throw new Error("工单系统超时"); }
      return { ok: true };
    } }] }));
  const root = `${served.origin}/projects/${project.project_id}/api/plugins/${WORKFLOWS_PLUGIN_ID}`;
  const call = async (method: "GET" | "POST", pathname: string, body: Record<string, unknown> = {}) => {
    const response = await fetch(root + pathname, { method, headers: { origin: served.origin, "content-type": "application/json",
      "x-molis-work-control-token": served.controlToken, "x-molis-work-idempotency-key": randomUUID() }, ...(method === "POST" ? { body: JSON.stringify(body) } : {}) });
    return { status: response.status, body: await response.json() as Record<string, unknown> };
  };
  const created = await call("POST", "/workflows", { title: "反馈建单", chain: { stations: [{ plugin: "feed" },
    { plugin: "action", action: { ref: { capability_id: STEP.capability_id, provider_id: "platform" }, title: "建工单", group: "台面", mapping: { title: { from: "title" } } } }],
  links: [{ kind: "function", title_template: "工单：{title}", body_template: "{body}", instructions: "" }] } });
  assert.equal(created.status, 200, JSON.stringify(created.body));
  const items = (await call("GET", "/workflows/stations/feed/items")).body.items as Array<{ item_id: string }>;
  const started = await call("POST", `/workflows/${(created.body.workflow as { workflow_id: string }).workflow_id}/instances`, { item_id: items[0]!.item_id });
  const run = (started.body.instance as WorkflowInstance).instance_id;

  const failed = await call("POST", `/workflows/instances/${run}/continue`, {});
  assert.notEqual(failed.status, 200);
  const unconfirmed = await call("POST", `/workflows/instances/${run}/continue`, {});
  assert.match(JSON.stringify(unconfirmed.body), /workflows\.uncertain/u, "an unconfirmed attempt is not resent without the person's say");
  const retried = await call("POST", `/workflows/instances/${run}/continue`, { retry_action: true });
  assert.equal(retried.status, 200, JSON.stringify(retried.body));

  const layer = served.host.observation!.layer; layer.flush();
  const all = observed(layer, db => readRecords(db, { limit: 5000 }))!.value;
  const steps = all.filter(record => record.fact === "738c293f-f4f6-4752-9526-2580d65c2ae4.step");
  assert.deepEqual(steps.map(record => [record.outcome, record.stage, record.detail.retry ?? false]), [["failed", "function", false], ["succeeded", "function", true]],
    "the attempt that failed and the retry that went through, told apart; the refusal to resend changed nothing and is not a step");
  const continues = all.filter(record => record.fact === "action.call" && record.detail.action === "workflows.instances.continue");
  for (const step of steps) {
    assert.deepEqual([step.owner, step.entry, step.project_id, step.work.work_ref, step.subjects[0]], [{ kind: "plugin", id: WORKFLOWS_PLUGIN_ID }, "plugin", project.project_id, run,
      { kind: "workflow_run", id: run }], step.outcome);
    assert.ok(step.install_id, "reported as the installation");
    assert.deepEqual(step.conditions.plugin, { id: WORKFLOWS_PLUGIN_ID });
    assert.deepEqual([step.detail.action, step.detail.action_provider, step.detail.actor], [`${STEP.capability_id}`, "platform", "function"]);
    const continueCall = continues.find(record => record.work.call_id === step.work.call_id);
    assert.ok(continueCall?.work.invocation_id, "in the call of the person's continue");
    const stationCall = all.find(record => record.fact === "action.call" && record.detail.action === `${STEP.capability_id}` && record.work.call_id === step.work.call_id);
    assert.ok(stationCall, "the action the station ran is the exit's record in the same call");
    // OCL-03: a nested call names the call that made it, so the station's call is a child of the continue that dispatched it.
    assert.equal(stationCall.work.parent_invocation_id, continueCall.work.invocation_id, "the station call names the continue call that made it");
  }
  assert.notEqual(steps[0]!.work.call_id, steps[1]!.work.call_id);
  assert.equal(steps[0]!.detail.error, "工单系统超时");
  assert.deepEqual(steps[0]!.evidence, [], "a failed attempt delivered nothing to name");
  assert.deepEqual(steps[1]!.evidence.map(item => item.ref), [{ kind: "owner", owner: WORKFLOWS_PLUGIN_ID, id: `${run}:0`, version: (retried.body.instance as WorkflowInstance).updated_at }],
    "the handoff text is the run's, named and not copied");
  assert.ok(!JSON.stringify(steps).includes("客户的周报导出一直失败"));
});

test("OCL-11 S-35: a continuation cancelled or losing authority mid-handoff records no failed workflow step", { timeout: 120_000 }, async t => {
  const served = await openTestHome(t, { catalogPolicy: false });
  const project = await served.createProject("Workflow cancel records", ["feed", "workflows"].map(builtinPluginUuid));
  const seed = new LocalProjectDatabase(project.database_path);
  try {
    const source = (await createLocalFeedSourceService(seed.db, project.project_id).register({ kind: "configured", integration_id: "research-library", values: { repository: "molis-ai/research-library", research_source: "twitter-ai-observation" } })).source;
    const feed = createLocalFeedApplication(seed.db);
    feed.ingestItem({ source, externalId: "note-cancel", title: "中途取消", summary: "s1", body: "b1", occurredAt: new Date().toISOString(), attention: false });
    feed.ingestItem({ source, externalId: "note-revoke", title: "中途撤权", summary: "s2", body: "b2", occurredAt: new Date().toISOString(), attention: false });
  } finally { seed.close(); }

  let mode: "abort" | "revoke" = "abort";
  let stepEntered = 0;
  const controller = new AbortController();
  let revoked = false;
  t.after(served.host.actionRegistry(project.reference).registerProvider({
    provider: { provider_id: "platform", title: "台面", kind: "system" },
    definitions: [STEP],
    handlers: [{
      ...STEP,
      handle: async () => {
        stepEntered += 1;
        if (mode === "abort") controller.abort();
        else revoked = true;
        throw new Error("交接进行中调用已失效");
      },
    }],
  }));

  const root = `${served.origin}/projects/${project.project_id}/api/plugins/${WORKFLOWS_PLUGIN_ID}`;
  const call = async (method: "GET" | "POST", pathname: string, body: Record<string, unknown> = {}) => {
    const response = await fetch(root + pathname, {
      method,
      headers: {
        origin: served.origin, "content-type": "application/json",
        "x-molis-work-control-token": served.controlToken, "x-molis-work-idempotency-key": randomUUID(),
      },
      ...(method === "POST" ? { body: JSON.stringify(body) } : {}),
    });
    return { status: response.status, body: await response.json() as Record<string, unknown> };
  };
  const created = await call("POST", "/workflows", {
    title: "取消核验",
    chain: {
      stations: [
        { plugin: "feed" },
        { plugin: "action", action: { ref: { capability_id: STEP.capability_id, provider_id: "platform" }, title: "建工单", group: "台面", mapping: { title: { from: "title" } } } },
      ],
      links: [{ kind: "function", title_template: "工单：{title}", body_template: "{body}", instructions: "" }],
    },
  });
  assert.equal(created.status, 200);
  const workflowId = (created.body.workflow as { workflow_id: string }).workflow_id;
  const items = (await call("GET", "/workflows/stations/feed/items")).body.items as Array<{ item_id: string }>;
  const runCancel = ((await call("POST", `/workflows/${workflowId}/instances`, { item_id: items[0]!.item_id })).body.instance as WorkflowInstance).instance_id;
  const runRevoke = ((await call("POST", `/workflows/${workflowId}/instances`, { item_id: items[1]!.item_id })).body.instance as WorkflowInstance).instance_id;

  const client = served.host.actionClient(project.reference);
  const feedPermissions = feedManifest.actions!.filter(definition => definition.action.workflow_content?.id === "feed").flatMap(definition => definition.action.permissions);
  const baseCaller = {
    actor_id: LOCAL_PERSON_ACTOR_ID, audience: "user" as const, principal: { kind: "human" as const, entry: "workbench" as const },
    project_id: project.project_id, permissions: [...new Set([...WORKFLOWS_ACTION_PERMISSIONS, "model:invoke", ...feedPermissions])],
    user_action: { source: "web" as const, conversation_ref: "test-wf", message_ref: "msg-1" },
  };
  mode = "abort";
  await assert.rejects(client.invoke({ ...baseCaller, idempotency_key: randomUUID(), signal: controller.signal } as Parameters<typeof client.invoke>[0], workflowsActions.continue, { id: runCancel }), { name: "AbortError" });
  assert.equal(stepEntered, 1, "STEP handler was entered after attempted_at was committed");
  // `attempted_at` had already been committed before `STEP.handle` threw, so `stillCurrent(original)` is what held back the step report.
  const unconfirmedCancel = await call("POST", `/workflows/instances/${runCancel}/continue`, {});
  assert.match(JSON.stringify(unconfirmedCancel.body), /workflows\.uncertain/u);

  mode = "revoke";
  await assert.rejects(client.invoke({
    ...baseCaller,
    idempotency_key: randomUUID(),
    assert_authority_current: () => { if (revoked) throw new ActionError("actions.forbidden", "权限已收回", { text_key: "" }); },
  } as Parameters<typeof client.invoke>[0], workflowsActions.continue, { id: runRevoke }), { code: "actions.forbidden" });
  assert.equal(stepEntered, 2, "STEP handler was entered on the revoked continuation too");
  const unconfirmedRevoke = await call("POST", `/workflows/instances/${runRevoke}/continue`, {});
  assert.match(JSON.stringify(unconfirmedRevoke.body), /workflows\.uncertain/u);

  const layer = served.host.observation!.layer;
  layer.flush();
  const steps = observed(layer, db => readRecords(db, { limit: 5000 }))!.value.filter(record => record.fact === "738c293f-f4f6-4752-9526-2580d65c2ae4.step");
  assert.deepEqual(steps, [], "neither an aborted continuation nor one that lost authority mid-flight reports a failed workflow step");
});
