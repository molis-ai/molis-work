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
import { ActionError, bindActionClient, isSubjectReader, WORKFLOW_CONTENT_SCHEMAS, WORKFLOW_CONTENT_VERSIONS, type ActionCallContext, type ActionDefinition, type BoundActionClient, type WorkflowContentActions, type WorkflowPayload } from "@molis-ai/molis-work-contracts/platform/actions";
import { createWorkflowsActionHandlers, workflowsActions as w, workflowsManifest } from "@molis-ai/molis-work-plugin-workflows";
import { openWorkflowsStore } from "./fixtures/plugin-home-stores.js";
import { PAGE_REGISTRATIONS } from "./fixtures/shipped-registrations.js";
import { workflowsTestPorts } from "./fixtures/workflows-actions.js";
import { WORKFLOWS_ACTION_PERMISSIONS } from "./fixtures/workflows-home.js";
import { chinesePagePacks } from "./fixtures/page-text-packs.js";
import { createActionMcpPorts, actionMcpToolName, handleMcpMessage } from "@molis-ai/molis-work-app-mcp";

const caller: ActionCallContext = { actor_id: "owner", project_id: "project-a", audience: "workflow", principal: { kind: "workflow", workflow_id: "owner" }, permissions: ["drafts:read", "drafts:write"] };
const declarations = defineWorkflowContentActions({ id: "unknown-drafts", title: "未知草稿", icon: "note", create: true, subject_kind: "unknown_draft",
  read_permissions: ["drafts:read"], write_permissions: ["drafts:write"] });
const packs = chinesePagePacks("workflows"), PLUGIN = "ea45cdae-7498-4460-a999-81e0c3d1b998";
/** The request each delivery came with. */
const requests: string[] = [];

async function fixture(run: (f: {
  home: string; db: DatabaseSync; service: ActionService; runtime: PluginRuntime; install: string;
  actions: BoundActionClient; store: ReturnType<typeof openWorkflowsStore>; settled(): Promise<void>;
  /** Every role at its default id; or, with a suffix, every role renamed (a replacement capability id). */
  register(suffix?: string): Promise<string>;
}) => Promise<void>) {
  requests.length = 0;
  const home = mkdtempSync(join(tmpdir(), "workflow-action-contract-"));
  const db = new DatabaseSync(join(home, "unknown-plugin.sqlite"));
  db.exec("CREATE TABLE drafts (id INTEGER PRIMARY KEY, project TEXT NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL)");
  const service = new ActionService(undefined, { pluginPermits: () => true });
  const runtime = new PluginRuntime(new MemoryPluginRuntimeRepository(), undefined, { owners: ISOLATED_OWNERS, actions: { registry: service, project_id: caller.project_id! } });
  const register = async (suffix?: string) => {
    const actions = Object.fromEntries(Object.entries(declarations).map(([role, definition]) => [role, suffix === undefined ? definition : { ...definition, capability_id: `${definition.capability_id}.${suffix}` }])) as unknown as WorkflowContentActions;
    const plugin = definePlugin({ manifest: {
      plugin_uuid: PLUGIN, name: "未知草稿",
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
        receive: ({ title, body, request_id }, context) => { requests.push(request_id); return create(title, body, context.project_id); },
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
    const person: ActionCallContext = { ...caller, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [...caller.permissions, ...WORKFLOWS_ACTION_PERMISSIONS] };
    const { ports, settled } = workflowsTestPorts(store, service, () => person);
    // The Workflows actions are registered over the same store and service, the way the Runtime plugin gives them their ports.
    service.registerProvider({ provider: { provider_id: workflowsManifest.plugin_uuid, title: workflowsManifest.name, kind: "plugin", project_id: caller.project_id! },
      definitions: workflowsManifest.actions!, handlers: createWorkflowsActionHandlers(caller.project_id!, ports) });
    const actions = bindActionClient(service, () => person);
    await run({ home, db, service, runtime, install, actions, store, settled, register });
  } finally {
    restore();
    for (const installed of runtime.list()) await runtime.stop(installed.install_id);
    store.close(); db.close(); rmSync(home, { recursive: true, force: true });
  }
}

/** A blank draft of the unknown plugin, then a delivery that takes it, then one more that takes what the delivery answered. */
const step = (role: "create" | "receive", step_id: string, input: Record<string, unknown>, action: { capability_id: string } = declarations[role]!) => ({ step_id, type: "ability", title: role, group: "未知草稿",
  action: { capability_id: action.capability_id, provider_id: PLUGIN }, input });
const steps = () => [step("create", "step-create", { title: { value: "原始草稿" } }), step("receive", "step-take1", { title: { text: ["交接：", { step: "step-create", path: "title" }] }, body: { value: "本地实际内容" } })];

test("a plugin Workflows has never heard of is offered, run with its real data, and read back through MCP; each delivery carries its own request", async () => {
  await fixture(async ({ actions, db, store, home, service, settled }) => {
    const { items } = await actions.invoke(w.abilities, {}), offered = items.filter(row => row.action.provider_id === PLUGIN);
    assert.deepEqual(offered.map(row => [row.action.capability_id, row.group]).sort(), [declarations.create!, declarations.read!, declarations.receive!].map(row => [row.capability_id, "未知草稿"]).sort(), "its list is where the person picks a thing by name, not a step");
    assert.equal(offered.find(row => row.action.capability_id === declarations.receive.capability_id)!.fields.some(field => field.name === "request_id"), false, "the run gives the delivery its identity");
    const { workflow } = await actions.invoke(w.create, { title: "未知能力", steps: steps() }), { run } = await actions.invoke(w.start, { id: workflow.workflow_id });
    await settled();
    const done = store.run(run.run_id), made = done.steps[1]!.subject!;
    assert.deepEqual([done.state, made.owner, made.kind], ["done", PLUGIN, "unknown_draft"]);
    assert.deepEqual({ ...db.prepare("SELECT title, body FROM drafts WHERE id = ?").get(made.id) }, { title: "交接：原始草稿", body: "本地实际内容" });
    assert.deepEqual(requests.map(request => String(request).startsWith(`workflow:${run.run_id}:`)), [true], "one delivery, named by this run");
    const reopened = openWorkflowsStore(home, caller.project_id!);
    try { assert.deepEqual(reopened.run(run.run_id), done); } finally { reopened.close(); }
    const mcp = createActionMcpPorts({ service, context: () => ({ ...caller, audience: "mcp" }), serverInfo: { name: "content-test", version: "1" } });
    const result = (await handleMcpMessage({ id: 1, method: "tools/call", params: { name: actionMcpToolName(declarations.read), arguments: { item_id: made.id } } }, mcp))!.result as { isError: boolean; structuredContent: { body: string } };
    assert.deepEqual([result.isError, result.structuredContent.body], [false, "本地实际内容"]);
  });
});

test("a step stays with the action it was saved with: a plugin that is off or dropped that action holds it, and nothing else takes its place", async () => {
  await fixture(async ({ actions, store, runtime, install, register, db }) => {
    const { workflow } = await actions.invoke(w.create, { title: "固定", steps: steps() }), drafts = () => db.prepare("SELECT COUNT(*) AS n FROM drafts").get()!.n;
    const gone = { code: "workflows.not_ready", text_key: "workflows.error.action-gone", text_args: { action: "create" } };
    await runtime.stop(install);
    assert.deepEqual(Object.keys((await actions.invoke(w.get, { id: workflow.workflow_id })).gaps), ["step-create", "step-take1"]);
    await assert.rejects(actions.invoke(w.start, { id: workflow.workflow_id }), gone);
    await register("next");
    await assert.rejects(actions.invoke(w.start, { id: workflow.workflow_id }), gone);
    assert.deepEqual([drafts(), store.get(workflow.workflow_id).steps], [0, workflow.steps]);
    const next = (role: "create" | "receive") => ({ capability_id: `${declarations[role]!.capability_id}.next` }), [first, second] = steps();
    await actions.invoke(w.update, { id: workflow.workflow_id, steps: [{ ...first, action: { ...first!.action, ...next("create") } }, { ...second, action: { ...second!.action, ...next("receive") } }] });
    assert.deepEqual((await actions.invoke(w.get, { id: workflow.workflow_id })).gaps, {}, "the person picks the current ones, and it is whole again");
  });
});

test("SLIM-20-L1g a station pages through every item and resumes after a removed cursor row", async () => {
  await fixture(async ({ db, service }) => {
    const write = db.prepare("INSERT INTO drafts (project, title, body) VALUES (?, ?, '')");
    const ids = ["A", "B", "C", "D", "E"].map(title => String(write.run(caller.project_id, title).lastInsertRowid));
    const station = bindActionClient(service, () => caller);
    const initial = await station.invoke(declarations.list, { page_size: 2 });
    assert.deepEqual(initial.items.map(item => item.item_id), ids.slice(0, 2));
    assert.ok(initial.next_cursor);
    db.prepare("DELETE FROM drafts WHERE id = ?").run(ids[1]!);
    const remaining = await station.invoke(declarations.list, { cursor: initial.next_cursor, page_size: 10 });
    assert.deepEqual(remaining.items.map(item => item.item_id), ids.slice(2));
    assert.equal(remaining.next_cursor, null);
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

// A workflow station's content is a kind of object, and that kind must be one a subject reader reads back: the Assistant
// links a station's result to its object, and actions offered on an object are found by its kind. A station id ("pages",
// "inbox") is not an object kind; before 2026-10-04 four stations declared theirs by default.
test("every bundled workflow station declares the kind of object its content is, and that kind can be read back", () => {
  const actions = PAGE_REGISTRATIONS.flatMap(entry => (entry.manifest.actions ?? []) as readonly ActionDefinition[]);
  const readable = new Set(actions.filter(definition => isSubjectReader(definition.action)).flatMap(definition => definition.action.subject_kinds));
  const stations = actions.filter(definition => (definition.action as { workflow_content?: unknown }).workflow_content);
  assert.ok(stations.length >= 9, "the bundled stations are found");
  const wrong = stations.filter(definition => definition.action.subject_kinds.length !== 1 || !readable.has(definition.action.subject_kinds[0]!))
    .map(definition => `${definition.capability_id}: ${JSON.stringify(definition.action.subject_kinds)}`);
  assert.deepEqual(wrong, []);
});

