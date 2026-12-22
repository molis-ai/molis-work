import { ISOLATED_OWNERS } from "./fixtures/isolated-host.js";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { ActionService, assertActionInput } from "@molis-ai/molis-work-kernel";
import { PluginRuntime, MemoryPluginRuntimeRepository } from "@molis-ai/molis-work-plugin-runtime";
import { definePlugin, defineWorkflowContentActions, bindWorkflowContentHandlers, workflowStartPage, inspectActionDeclarations } from "@molis-ai/molis-work-plugin-sdk";
import { installTextForTest } from "@molis-ai/molis-work-plugin-sdk/ui";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { buildSync } from "esbuild";
import { ActionError, bindActionClient, WORKFLOW_CONTENT_SCHEMAS, WORKFLOW_CONTENT_VERSIONS, type ActionCallContext, type ActionDefinition, type BoundActionClient, type WorkflowContentActions, type WorkflowPayload } from "@molis-ai/molis-work-contracts/platform/actions";
import { createWorkflowContentPorts, createWorkflowsActionHandlers, manualLink, workflowsActions as w, workflowsManifest, WORKFLOWS_ACTION_PERMISSIONS, type Workflow, type WorkflowInstance } from "@molis-ai/molis-work-plugin-workflows";
import { openWorkflowsStore } from "./fixtures/plugin-home-stores.js";
import { workflowsTestPorts, type WorkflowsPortOptions } from "./fixtures/workflows-actions.js";
import { chinesePagePacks, pageTextForPacks } from "./fixtures/page-text-packs.js";
import { createActionMcpPorts, actionMcpToolName, handleMcpMessage } from "@molis-ai/molis-work-app-mcp";

const caller: ActionCallContext = { actor_id: "owner", project_id: "project-a", audience: "workflow", principal: { kind: "workflow", workflow_id: "owner" }, permissions: ["drafts:read", "drafts:write"] };
const declarations = defineWorkflowContentActions({ id: "unknown-drafts", title: "未知草稿", icon: "note", create: true, subject_kind: "unknown_draft",
  read_permissions: ["drafts:read"], write_permissions: ["drafts:write"] });
const packs = chinesePagePacks("workflows");
const words = pageTextForPacks("zh", packs);

async function fixture(run: (f: {
  home: string; db: DatabaseSync; service: ActionService; runtime: PluginRuntime; install: string;
  ports: ReturnType<typeof createWorkflowContentPorts>; actions: BoundActionClient; store: ReturnType<typeof openWorkflowsStore>;
  /** Every role at its default id; or, with a suffix, every role renamed (a replacement capability id). */
  register(suffix?: string): Promise<string>;
}) => Promise<void>, portOptions: WorkflowsPortOptions = {}) {
  const home = mkdtempSync(join(tmpdir(), "workflow-action-contract-"));
  const db = new DatabaseSync(join(home, "unknown-plugin.sqlite"));
  db.exec("CREATE TABLE drafts (id INTEGER PRIMARY KEY, project TEXT NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL)");
  const service = new ActionService();
  const runtime = new PluginRuntime(new MemoryPluginRuntimeRepository(), undefined, { owners: ISOLATED_OWNERS, actions: { registry: service, project_id: caller.project_id! } });
  const register = async (suffix?: string) => {
    const actions = Object.fromEntries(Object.entries(declarations).map(([role, definition]) => [role, suffix === undefined ? definition : { ...definition, capability_id: `${definition.capability_id}.${suffix}` }])) as unknown as WorkflowContentActions;
    const plugin = definePlugin({ manifest: {
      plugin_uuid: "ea45cdae-7498-4460-a999-81e0c3d1b998", name: "未知草稿",
      publisher: { publisher_id: "example" }, entrypoints: [{ deployment: "local", entrypoint: "./index.js" }],
      permissions: caller.permissions.map(permission => ({ permission, reason: "读取和保存草稿" })),
      capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] }, actions: Object.values(actions),
    }, async start() {
      const create = (title: string, body: string, project: string | null) => {
        const id = db.prepare("INSERT INTO drafts (project, title, body) VALUES (?, ?, ?)").run(project, title, body).lastInsertRowid;
        return { subject: { kind: "unknown_draft", id: String(id) }, title };
      };
      return { actions: bindWorkflowContentHandlers(actions, {
        list: (request, context) => workflowStartPage(db.prepare("SELECT id, title FROM drafts WHERE project = ? ORDER BY id").all(context.project_id).map(row => ({ item_id: String(row.id), title: String(row.title), caption: "草稿", at: null })), request, 2, context),
        read: ({ item_id }, context) => {
          const item = db.prepare("SELECT title, body FROM drafts WHERE id = ? AND project = ?").get(item_id, context.project_id);
          if (!item) throw new ActionError("actions.missing", "草稿不存在", { text_key: "" });
          return { ...item } as unknown as WorkflowPayload;
        },
        create: ({ title }, context) => create(title, "", context.project_id),
        receive: ({ title, body }, context) => create(title, body, context.project_id),
      }) };
    } });
    const existing = runtime.list().find(item => item.plugin_id === plugin.manifest.plugin_uuid);
    const installed = existing ? (await runtime.upgrade({ install_id: existing.install_id, definition: plugin })).install
      : runtime.install({ definition: plugin, deployment: "local", grants: [...caller.permissions] }).install;
    await runtime.start(installed.install_id);
    return installed.install_id;
  };
  const store = openWorkflowsStore(home, caller.project_id!);
  const restore = installTextForTest({ locale: "zh", packs });
  try {
    const install = await register();
    const ports = createWorkflowContentPorts(bindActionClient(service, () => caller));
    // The Workflows actions are registered over the same store and service, the way the Runtime plugin gives them their ports.
    service.registerProvider({ provider: { provider_id: workflowsManifest.plugin_uuid, title: workflowsManifest.name, kind: "plugin", project_id: caller.project_id! },
      definitions: workflowsManifest.actions!, handlers: createWorkflowsActionHandlers(caller.project_id!, workflowsTestPorts(store, service, portOptions)) });
    const actions = bindActionClient(service, () => ({ ...caller, audience: "user", permissions: [...caller.permissions, ...WORKFLOWS_ACTION_PERMISSIONS] }));
    await run({ home, db, service, runtime, install, ports, actions, store, register });
  } finally {
    restore();
    for (const installed of runtime.list()) await runtime.stop(installed.install_id);
    store.close(); db.close(); rmSync(home, { recursive: true, force: true });
  }
}

const chain = () => ({ stations: [{ plugin: "unknown-drafts" }, { plugin: "unknown-drafts" }],
  links: [{ ...manualLink(), kind: "function", body_template: "材料：{body}", title_template: "交接：{title}" }] });

test("unknown Runtime plugin is discovered, saved, run and read through workflow and MCP with real plugin data", async () => {
  await fixture(async ({ ports, actions, db, store, home, service }) => {
    assert.deepEqual((await ports.stations()).map(s => [s.plugin, s.supported, s.can_start_blank]), [["unknown-drafts", true, true]]);
    const flow = (await actions.invoke(w.create, { title: "未知能力链", chain: chain() })).workflow as Workflow;
    assert.equal(flow.stations[0]!.content!.actions.receive!.capability_id, declarations.receive.capability_id);
    const instance = (await actions.invoke(w.start, { id: flow.workflow_id, title: "原始草稿" })).instance as WorkflowInstance;
    db.prepare("UPDATE drafts SET body = ? WHERE id = ?").run("本地实际内容", instance.steps[0]!.item!.item_id);
    const done = (await actions.invoke(w.continue, { id: instance.instance_id, updated_at: instance.updated_at })).instance as WorkflowInstance;
    assert.equal(done.status, "done");
    assert.deepEqual(await ports.read(done.steps[1]!.item!, done.chain.stations[1]!.content), { title: "交接：原始草稿", body: "材料：本地实际内容" });
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM drafts").get()!.n, 2);
    assert.equal(store.instance(done.instance_id).steps[0]!.handoff!.input.body, "本地实际内容");
    const reopened = openWorkflowsStore(home, caller.project_id!);
    try { assert.deepEqual(reopened.instance(done.instance_id).chain.stations, done.chain.stations); }
    finally { reopened.close(); }
    const mcp = createActionMcpPorts({ service, context: () => ({ ...caller, audience: "mcp" }), serverInfo: { name: "content-test", version: "1" } });
    const result = (await handleMcpMessage({ id: 1, method: "tools/call", params: { name: actionMcpToolName(declarations.read), arguments: { item_id: done.steps[1]!.item!.item_id } } }, mcp))!.result as any;
    assert.equal(result.isError, false);
    assert.equal(result.structuredContent.body, "材料：本地实际内容");
    assert.deepEqual(await createWorkflowContentPorts(bindActionClient(service, () => ({ ...caller, project_id: "project-b" }))).stations(), []);
    const denied = createWorkflowContentPorts(bindActionClient(service, () => ({ ...caller, permissions: ["drafts:read"] })));
    assert.equal((await denied.stations())[0]!.supported, false);
    await assert.rejects(denied.receive("unknown-drafts", { title: "bad", body: "bad" }, "workflow:denied:1"),
      { code: "workflows.unavailable", text_key: "workflows.content-client.missing-role", text_args: { role: words("workflows.content-client.role-receive") } });
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM drafts").get()!.n, 2);
  });
});

test("SLIM-20-L1g a workflow reads every start item and resumes after a removed cursor row", async t => {
  await fixture(async ({ db, service, ports }) => {
    const write = db.prepare("INSERT INTO drafts (project, title, body) VALUES (?, ?, '')");
    const ids = ["A", "B", "C", "D", "E"].map(title => String(write.run(caller.project_id, title).lastInsertRowid));
    const station = bindActionClient(service, () => caller);
    const initial = await station.invoke(declarations.list, { page_size: 2 });
    assert.deepEqual(initial.items.map(item => item.item_id), ids.slice(0, 2));
    assert.ok(initial.next_cursor);
    assert.deepEqual((await ports.listStartItems("unknown-drafts", t.signal)).map(item => item.item_id), ids);
    db.prepare("DELETE FROM drafts WHERE id = ?").run(ids[1]!);
    const remaining = await station.invoke(declarations.list, { cursor: initial.next_cursor, page_size: 10 });
    assert.deepEqual(remaining.items.map(item => item.item_id), ids.slice(2));
    assert.equal(remaining.next_cursor, null);
  });
});

test("saved versions survive withdrawal and upgrades; old unbound workflows pin refs when a run starts", async () => {
  await fixture(async ({ actions, store, runtime, install, register, ports, db }) => {
    const flow = (await actions.invoke(w.create, { title: "固定版本", chain: chain() })).workflow as Workflow;
    // Existing data has only plugin ids, and is left intact while starting snapshots resolved capabilities.
    const old = store.create({ title: "旧流程", chain: { stations: flow.stations.map(({ content, ...station }) => station), links: flow.links } });
    const run = (await actions.invoke(w.start, { id: old.workflow_id, title: "旧记录" })).instance as WorkflowInstance;
    assert.equal(store.get(old.workflow_id).stations[0]!.content, undefined);
    assert.equal(run.chain.stations[0]!.content!.actions.read!.capability_id, declarations.read.capability_id);
    const oldRunning = store.startInstance(old, run.steps[0]!.item!);
    db.prepare("UPDATE drafts SET body = ? WHERE id = ?").run("旧实例已编辑的内容", oldRunning.steps[0]!.item!.item_id);
    const advanced = (await actions.invoke(w.continue, { id: oldRunning.instance_id })).instance as WorkflowInstance;
    assert.equal(advanced.status, "done");
    assert.ok(store.instance(oldRunning.instance_id).chain.stations.every(station => station.content?.actions.read?.capability_id === declarations.read.capability_id));
    await runtime.stop(install);
    const unavailable = (await actions.invoke(w.get, { id: flow.workflow_id })).workflow;
    assert.equal((unavailable.stations[0] as unknown as { availability: { available: boolean } }).availability.available, false);
    assert.deepEqual(unavailable.stations[0].content, flow.stations[0]!.content);
    const missing = { code: "workflows.unavailable", text_key: "workflows.content-client.saved-role-unavailable" };
    await assert.rejects(actions.invoke(w.start, { id: flow.workflow_id }), missing);
    await register("next");
    assert.equal((await ports.stations())[0]!.supported, true);
    await assert.rejects(actions.invoke(w.continue, { id: run.instance_id }), missing);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM drafts").get()!.n, 2);
    assert.equal(store.instance(run.instance_id).status, "active");
    assert.deepEqual(store.get(flow.workflow_id).stations, flow.stations);
  });
});

test("W4-6-04 a receive pinned at a missing capability stays pinned and reports itself unavailable; removing and re-adding the station pins the current receive", async () => {
  await fixture(async ({ actions, store, ports, db }) => {
    const flow = (await actions.invoke(w.create, { title: "现行接收", chain: chain() })).workflow as Workflow;
    assert.equal(flow.stations[1]!.content!.actions.receive!.capability_id, declarations.receive.capability_id, "a new station pins the current receive");
    const run = (await actions.invoke(w.start, { id: flow.workflow_id, title: "原始草稿" })).instance as WorkflowInstance;
    db.prepare("UPDATE drafts SET body = ? WHERE id = ?").run("本地实际内容", run.steps[0]!.item!.item_id);
    // A flow saved against a receive capability that is no longer offered: the rest are what they were.
    const content = flow.stations[1]!.content!;
    const pinned = { ...content, actions: { ...content.actions, receive: { ...content.actions.receive!, capability_id: `${declarations.receive.capability_id}.retired` } } };
    const saved = store.create({ title: "旧接收引用", chain: { stations: [flow.stations[0]!, { ...flow.stations[1]!, content: pinned }], links: flow.links } });
    const drafts = db.prepare("SELECT COUNT(*) AS n FROM drafts").get()!.n;

    const missingReceive = { code: "workflows.unavailable", text_key: "workflows.content-client.saved-role-unavailable",
      text_args: { role: words("workflows.content-client.role-receive") } };
    await assert.rejects(actions.invoke(w.start, { id: saved.workflow_id }), missingReceive);
    // An instance already running against it reports the same, and nothing is written or swapped.
    const running = store.startInstance(saved, run.steps[0]!.item!);
    await assert.rejects(actions.invoke(w.continue, { id: running.instance_id }), missingReceive);
    await assert.rejects(ports.receive("unknown-drafts", { title: "x", body: "y" }, "workflow:pinned:1", pinned), missingReceive);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM drafts").get()!.n, drafts);
    assert.equal(store.instance(running.instance_id).status, "active");
    assert.equal(store.get(saved.workflow_id).stations[1]!.content!.actions.receive!.capability_id, `${declarations.receive.capability_id}.retired`);
    assert.equal(store.instance(running.instance_id).chain.stations[1]!.content!.actions.receive!.capability_id, `${declarations.receive.capability_id}.retired`);

    // Removing the station and adding it back is how it is repaired: the new reference is the current receive.
    const repaired = store.create({ title: "接收已修好", chain: { stations: saved.stations.map(({ content, ...station }) => station), links: saved.links } });
    const again = (await actions.invoke(w.start, { id: repaired.workflow_id, title: "重新开始" })).instance as WorkflowInstance;
    db.prepare("UPDATE drafts SET body = ? WHERE id = ?").run("修好之后的内容", again.steps[0]!.item!.item_id);
    assert.equal(again.chain.stations[1]!.content!.actions.receive!.capability_id, declarations.receive.capability_id);
    const done = (await actions.invoke(w.continue, { id: again.instance_id, updated_at: again.updated_at })).instance as WorkflowInstance;
    assert.equal(done.status, "done");
  });
});

function refusedDeclaration(issue: RegExp) {
  return (error: unknown) => {
    assert.ok(error instanceof ActionError);
    assert.equal(error.code, "actions.definition_invalid");
    assert.equal(error.text_key, "common.error.invalid");
    assert.ok(Array.isArray(error.cause) && error.cause.some(problem => issue.test(problem)));
    return true;
  };
}

test("W4-6-01 receive has a flat input and a required request id; an old-shape receive is refused", () => {
  assert.deepEqual(WORKFLOW_CONTENT_VERSIONS, { list: 1, read: 1, receive: 1, create: 1, append: 1, summary: 1, pictures: 1 });
  const stations = defineWorkflowContentActions({ id: "unknown-drafts", title: "未知草稿", icon: "note", create: true, subject_kind: "unknown_draft",
    read_permissions: ["drafts:read"], write_permissions: ["drafts:write"] });
  assert.equal(stations.receive.action.input_type, "molis.workflow.content.receive.input.v1");
  assert.equal(stations.receive.action.output_type, "molis.workflow.content.receive.output.v1");
  assert.deepEqual(stations.list.action.input_type, "molis.workflow.content.list.input.v1");
  const schema = stations.receive.action.input_schema as { properties: Record<string, { minLength?: number; maxLength?: number } | undefined>; required: string[] };
  assert.deepEqual(Object.keys(schema.properties).sort(), ["body", "request_id", "source", "source_ref", "title", "url"]);
  assert.deepEqual([...schema.required].sort(), ["body", "request_id", "title"]);
  assert.deepEqual([schema.properties.request_id?.minLength, schema.properties.request_id?.maxLength], [1, 160]);
  // W1-b: a field the protocol does not declare is dropped before the handler instead of refusing the delivery.
  const delivery = { title: "x", body: "y", request_id: "r-1" };
  assert.deepEqual(assertActionInput(stations.receive.action.input_schema, { ...delivery, payload: {} }), delivery);

  const service = new ActionService();
  const register = (definition: ActionDefinition) => () => service.registerProvider({ provider: { provider_id: "old-shape", title: "old", kind: "plugin" },
    definitions: [definition], handlers: [{ ...definition, handle: () => ({ subject: { kind: "unknown_draft", id: "1" }, title: "x" }) }] });
  const oldShape: ActionDefinition = { ...stations.receive, action: { ...stations.receive.action, input_type: "molis.workflow.content.receive.input.v1",
    input_schema: { type: "object", properties: { payload: WORKFLOW_CONTENT_SCHEMAS.read.output, context: { type: "object" } }, required: ["payload", "context"] } } };
  assert.throws(register(oldShape), refusedDeclaration(/does not satisfy workflow content protocol receive v1 input contract/));
  // A flat input without the request id is the old shape too: the schema must be the protocol's own.
  const withoutRequestId: ActionDefinition = { ...stations.receive, action: { ...stations.receive.action,
    input_schema: { ...schema, properties: { ...schema.properties, request_id: undefined }, required: ["title", "body"] } as never } };
  assert.throws(register(withoutRequestId), refusedDeclaration(/does not satisfy workflow content protocol receive v1 input contract/));
  assert.doesNotThrow(register(stations.receive as ActionDefinition));
});

test("content protocol rejects lying schemas and preserves provider identity at invocation", async () => {
  const service = new ActionService();
  const definition: ActionDefinition = { ...declarations.read, action: { ...declarations.read.action, output_schema: { type: "string" } } };
  assert.throws(() => service.registerProvider({ provider: { provider_id: "wrong", title: "wrong", kind: "plugin" },
    definitions: [definition], handlers: [{ ...definition, handle: () => "not content" }] }), refusedDeclaration(/does not satisfy workflow content protocol/));
  let writes = 0;
  const dispose = service.registerProvider({ provider: { provider_id: "original", title: "original", kind: "plugin" },
    definitions: [declarations.receive], handlers: [{ ...declarations.receive, handle: () => { writes++; return { subject: { kind: "unknown_draft", id: "1" }, title: "x" }; } }] });
  dispose();
  service.registerProvider({ provider: { provider_id: "replacement", title: "replacement", kind: "plugin" },
    definitions: [declarations.receive], handlers: [{ ...declarations.receive, handle: () => { writes++; return { subject: { kind: "unknown_draft", id: "2" }, title: "x" }; } }] });
  await assert.rejects(service.invoke(caller, { ...declarations.receive, provider_id: "original" }, { title: "x", body: "x", request_id: "workflow:one:1" }), { code: "actions.provider_changed" });
  assert.equal(writes, 0);
});

test("an AI handoff carries the model service's refusal and settings link without preparing a delivery", async () => {
  const blocked = { available: false, code: "actions.model_required", reason: "No usable text model",
    text_key: "workbench.host-complete-text.connect-text-model-settings-models-first-then-purpose", text_args: { page: "模型设置", purpose: "继续交接" } } as const;
  await fixture(async ({ actions, store }) => {
    const { workflow } = await actions.invoke(w.create, { title: "模型交接", chain: { ...chain(), links: [{ ...manualLink(), kind: "ai", instructions: "整理成一页" }] } });
    const { instance } = await actions.invoke(w.start, { id: workflow.workflow_id, title: "原始草稿" });
    await assert.rejects(actions.invoke(w.continue, { id: instance.instance_id }), {
      code: blocked.code, text_key: blocked.text_key, text_args: blocked.text_args, recovery: "open_model_settings",
    });
    assert.equal(store.instance(instance.instance_id).steps[0]!.pending, undefined);
  }, { textModel: blocked });
});

test("W5-01-WORKFLOWS-08 a model answer is recorded only while its original call is current: the check runs inside the commit, and a refused answer leaves no handoff", async () => {
  let answers = 0;
  const current = { value: false };
  const value = { title: "# 标题：" + "😀".repeat(20_000), body: "模型整理的正文" };
  const options: WorkflowsPortOptions = { textModel: { available: true }, complete: async () => {
    answers++;
    return { text: "原始响应", value, validateResult() { if (!current.value) throw new ActionError("actions.cancelled", "原调用已经结束", { text_key: "" }); } };
  } };
  await fixture(async ({ actions, store, db }) => {
    const flow = (await actions.invoke(w.create, { title: "模型交接", chain: { stations: [{ plugin: "unknown-drafts" }, { plugin: "unknown-drafts" }],
      links: [{ kind: "ai", title_template: "", body_template: "", instructions: "整理成一页" }] } })).workflow as Workflow;
    const run = (await actions.invoke(w.start, { id: flow.workflow_id, title: "原始草稿" })).instance as WorkflowInstance;
    db.prepare("UPDATE drafts SET body = ? WHERE id = ?").run("本地实际内容", run.steps[0]!.item!.item_id);
    const drafts = db.prepare("SELECT COUNT(*) AS n FROM drafts").get()!.n;
    await assert.rejects(actions.invoke(w.continue, { id: run.instance_id }), { code: "actions.cancelled" });
    assert.equal(answers, 1);
    assert.equal(store.instance(run.instance_id).steps[0]!.pending, undefined, "the refused answer was not kept");
    assert.equal(store.instance(run.instance_id).steps[0]!.handoff ?? null, null);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM drafts").get()!.n, drafts, "and nothing was delivered");
    current.value = true;
    const done = (await actions.invoke(w.continue, { id: run.instance_id })).instance as WorkflowInstance;
    assert.equal(done.status, "done");
    assert.equal(done.steps[0]!.handoff?.actor, "ai");
    assert.equal(done.steps[0]!.handoff?.output.title, value.title);
    assert.equal(done.steps[0]!.handoff?.output.body, value.body);
  }, options);
});

// A role's current input format version is enforced on declaration.
test("a workflow action below its role's current input contract is refused when it is declared", () => {
  const previous = WORKFLOW_CONTENT_VERSIONS.read;
  Object.assign(WORKFLOW_CONTENT_VERSIONS, { read: previous + 1 });
  try {
    const read = defineWorkflowContentActions({ id: "versioned-source", title: "资料", icon: "note", subject_kind: "document",
      read_permissions: ["documents:read"], write_permissions: [] }).read;
    assert.equal(read.action.input_type, `molis.workflow.content.read.input.v${previous + 1}`);
    assert.deepEqual(inspectActionDeclarations([read], undefined), [], "at the role's current input contract it is the protocol's");
    const lower = inspectActionDeclarations([{ ...read, action: { ...read.action, input_type: `molis.workflow.content.read.input.v${previous}` } }], undefined);
    assert.ok(lower.some(problem => problem.includes(`does not satisfy workflow content protocol read v${previous + 1} input contract`)), JSON.stringify(lower));
  } finally { Object.assign(WORKFLOW_CONTENT_VERSIONS, { read: previous }); }
});

// N34-VS-02: output formats are independent of the role's input version; both declaration and validator agree.
test("N34-VS-02 a newer workflow role retains the independently declared output format", () => {
  const previous = WORKFLOW_CONTENT_VERSIONS.read;
  Object.assign(WORKFLOW_CONTENT_VERSIONS, { read: 2 });
  try {
    const read = defineWorkflowContentActions({ id: "versioned-source", title: "资料", icon: "note", subject_kind: "document",
      read_permissions: ["documents:read"], write_permissions: [] }).read;
    assert.equal(read.action.input_type, "molis.workflow.content.read.input.v2");
    assert.equal(read.action.output_type, "molis.workflow.content.read.output.v1");
    assert.deepEqual(inspectActionDeclarations([read], undefined), []);
    assert.ok(inspectActionDeclarations([{ ...read, action: { ...read.action, output_type: "molis.workflow.content.read.output.v2" } }], undefined)
      .some(problem => problem.includes("does not satisfy workflow content protocol")));
  } finally { Object.assign(WORKFLOW_CONTENT_VERSIONS, { read: previous }); }
});

test("P1-01 129-5 workflows accept UUID stations, propagate plugin_uuid on step items, and embed views by plugin_uuid", async () => {
  const PLUGIN_UUID = "ea45cdae-7498-4460-a999-81e0c3d1b998";
  await fixture(async ({ ports, actions, db }) => {
    const stations = await ports.stations();
    assert.equal(stations.length, 1);
    assert.equal(stations[0]!.plugin, "unknown-drafts");
    assert.equal(stations[0]!.plugin_uuid, PLUGIN_UUID);

    // 1. Short content-station id still resolves and stamps plugin_uuid onto created/received step items.
    const shortFlow = (await actions.invoke(w.create, { title: "短名站", chain: chain() })).workflow as Workflow;
    const shortRun = (await actions.invoke(w.start, { id: shortFlow.workflow_id, title: "首稿" })).instance as WorkflowInstance;
    assert.equal(shortRun.steps[0]!.item?.plugin_uuid, PLUGIN_UUID);
    db.prepare("UPDATE drafts SET body = ? WHERE id = ?").run("内容", shortRun.steps[0]!.item!.item_id);
    const shortDone = (await actions.invoke(w.continue, { id: shortRun.instance_id, updated_at: shortRun.updated_at })).instance as WorkflowInstance;
    assert.equal(shortDone.steps[1]!.item?.plugin_uuid, PLUGIN_UUID);

    // 2. UUID station identifier is accepted in create, stationItems, start, and continue (no short-name-only regex rejection).
    const uuidFlow = (await actions.invoke(w.create, {
      title: "UUID 站",
      chain: { stations: [{ plugin: PLUGIN_UUID }, { plugin: PLUGIN_UUID }], links: [{ ...manualLink(), kind: "function", body_template: "接力：{body}", title_template: "二稿：{title}" }] },
    })).workflow as Workflow;
    assert.equal(uuidFlow.stations[0]!.plugin, PLUGIN_UUID);
    const listedByUuid = await actions.invoke(w.stationItems, { plugin: PLUGIN_UUID });
    assert.ok(listedByUuid.items.length >= 2);
    const uuidRun = (await actions.invoke(w.start, { id: uuidFlow.workflow_id, item_id: listedByUuid.items[0]!.item_id })).instance as WorkflowInstance;
    assert.equal(uuidRun.steps[0]!.item?.plugin_uuid, PLUGIN_UUID);
    const uuidDone = (await actions.invoke(w.continue, { id: uuidRun.instance_id, updated_at: uuidRun.updated_at })).instance as WorkflowInstance;
    assert.equal(uuidDone.status, "done");
    assert.equal(uuidDone.steps[1]!.item?.plugin_uuid, PLUGIN_UUID);
  });

  // 3. Browser drawRun/syncFrame embeds content stations using plugin_uuid instead of the short station name.
  const bundled = buildSync({
    entryPoints: [fileURLToPath(new URL("../plugins/native/workflows/src/browser/run.ts", import.meta.url))],
    bundle: true, write: false, platform: "browser", format: "iife", globalName: "WorkflowRun",
  }).outputFiles[0]!.text;
  const ctx: Record<string, unknown> = {
    t: { text: (k: string) => k },
    navigator: { platform: "MacIntel", userAgent: "" },
    window: { matchMedia: () => ({ matches: true }) },
    HTMLElement: class {},
    document: {
      activeElement: null,
      createElement: () => ({ className: "", style: { cssText: "" }, isConnected: true, textContent: "", setAttribute() {}, append() {} }),
    },
    URLSearchParams,
  };
  ctx.globalThis = ctx;
  runInNewContext(bundled, ctx);
  const { drawRun } = ctx.WorkflowRun as { drawRun(page: unknown): void };

  const embeds: Array<{ surface: string; itemId: string }> = [];
  const makeNode = () => ({
    innerHTML: "",
    textContent: "",
    className: "",
    dataset: {} as Record<string, string>,
    firstElementChild: null,
    classList: { add() {}, remove() {} },
    contains: () => false,
    querySelector: () => null,
    replaceChildren() {},
  });
  const makePage = (step: Record<string, unknown>, stations: Array<Record<string, unknown>>, boundProvider?: string) => {
    const slots: Record<string, ReturnType<typeof makeNode>> = {
      "[data-wf-run-bar]": makeNode(),
      "[data-wf-vchain]": makeNode(),
      "[data-wf-stage-head]": makeNode(),
      "[data-wf-handoff]": makeNode(),
      "[data-wf-frame-slot]": makeNode(),
    };
    const article = {
      dataset: { id: "ins-1" },
      querySelector: (sel: string) => slots[sel] ?? null,
    };
    return {
      ui: {
        instance: {
          instance_id: "ins-1",
          status: "active",
          current: 0,
          title: "Run",
          chain: { stations: [{ plugin: String(step.plugin), ...(boundProvider ? { content: { provider_id: boundProvider } } : {}) }], links: [] },
          steps: [step],
        },
        step: 0,
        stations,
        instanceWorkflowTitle: "WF",
        busy: null,
      },
      lastRun: { id: "ins-1", steps: null, links: null },
      view: {
        querySelector: (sel: string) => (sel === ".wf-run" ? article : null),
      },
      host: {
        view: {
          embed(_slot: unknown, opts: { surface: string; itemId: string }) {
            embeds.push({ surface: opts.surface, itemId: opts.itemId });
            return { ready: Promise.resolve() };
          },
        },
      },
    };
  };

  drawRun(makePage(
    { plugin: "unknown-drafts", status: "current", item: { plugin: "unknown-drafts", plugin_uuid: PLUGIN_UUID, item_id: "d-1", title: "Draft" } },
    [{ plugin: "unknown-drafts", plugin_uuid: PLUGIN_UUID, supported: true, provider: { kind: "plugin", provider_id: PLUGIN_UUID, plugin_id: PLUGIN_UUID }, label: "Drafts", icon: "file-text" }],
    PLUGIN_UUID,
  ));
  drawRun(makePage(
    { plugin: "unknown-drafts", status: "current", item: { plugin: "unknown-drafts", item_id: "d-2", title: "Draft without item uuid" } },
    [{ plugin: "unknown-drafts", plugin_uuid: PLUGIN_UUID, supported: true, provider: { kind: "plugin", provider_id: PLUGIN_UUID, plugin_id: PLUGIN_UUID }, label: "Drafts", icon: "file-text" }],
    PLUGIN_UUID,
  ));
  drawRun(makePage(
    { plugin: "unknown-drafts", status: "current", item: { plugin: "unknown-drafts", item_id: "d-3", title: "Draft with bound provider uuid" } },
    [{ plugin: "unknown-drafts", supported: true, provider: { kind: "plugin", provider_id: PLUGIN_UUID, plugin_id: PLUGIN_UUID }, label: "Drafts", icon: "file-text" }],
    PLUGIN_UUID,
  ));
  drawRun(makePage(
    { plugin: "artifacts", status: "current", item: { plugin: "artifacts", item_id: "a-1", title: "Artifact" } },
    [{ plugin: "artifacts", supported: true, provider: { kind: "system", provider_id: "system.artifacts" }, label: "Artifacts", icon: "file-text" }],
    "system.artifacts",
  ));
  assert.deepEqual(embeds, [
    { surface: PLUGIN_UUID, itemId: "d-1" },
    { surface: PLUGIN_UUID, itemId: "d-2" },
    { surface: PLUGIN_UUID, itemId: "d-3" },
    { surface: "artifacts", itemId: "a-1" },
  ]);
});
