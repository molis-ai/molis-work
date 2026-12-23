import { ISOLATED_OWNERS } from "./fixtures/isolated-host.js";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { ActionService, SYSTEM_IDENTITY_REASON, SYSTEM_SCENE_REASON, attachNonBlockingCall, compileActionSchema, type CapabilityRegistry as KernelCapabilityRegistry, type CallOutcome } from "@molis-ai/molis-work-kernel";
import { createActionMcpPorts, actionMcpToolName, handleMcpMessage } from "@molis-ai/molis-work-app-mcp";
import { defineAction, definePlugin } from "@molis-ai/molis-work-plugin-sdk";
import { MemoryPluginRuntimeRepository, PluginRuntime } from "@molis-ai/molis-work-plugin-runtime";
import { ACTION_USAGE_SCHEMA, ActionError, type ActionCallContext, type ActionDefinition, type ActionSceneBinding,
  type ActionSceneDefinition, type ActionSceneHandlerBinding } from "@molis-ai/molis-work-contracts/platform/actions";
import { KIT_MANAGE_LINK_SCHEMA } from "@molis-ai/molis-work-contracts/platform/kit-report";
import { memoryActions } from "@molis-ai/molis-work-contracts/services/memory";
import { setServiceSwitch } from "./fixtures/runtime-grants.js";
import { testPermissionService } from "./fixtures/test-permissions.js";
import { servicePermission } from "@molis-ai/molis-work-app-local-host";
import { simulatedPrincipal } from "./fixtures/principals.js";
import { permitsInOneSpace } from "./fixtures/plugin-permits.js";

const context: ActionCallContext = { actor_id: "alice", project_id: "project-one", audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: ["notes:write"] };
const provider = { provider_id: "system-judgments", title: "判断规则", kind: "system" as const };
const textInput = { type: "object", properties: { text: { type: "string", minLength: 1 } }, required: ["text"] };
const decisionOutput = { type: "object", properties: { follow_up: { type: "boolean" } }, required: ["follow_up"] };
const judgment: ActionDefinition = {
  capability_id: "judgments.follow-up", operation: "command",
  action: { title: "判断跟进", description: "判断一段反馈是否需要跟进", kind: "judgment", effect: "local_write", scope: "project",
    audiences: ["user", "workflow", "mcp", "agent"], permissions: [], subject_kinds: ["feedback"],
    input_schema: textInput, output_schema: decisionOutput },
};
const scene: ActionSceneDefinition = { scene_id: "feedback.arrived", version: 1, title: "反馈到达", description: "处理新反馈",
  trigger: "feedback-created", scope: "project", subject_kinds: ["feedback"], input_schema: textInput,
  result_schema: decisionOutput, permissions: [] };
const binding: ActionSceneBinding = { binding_id: "follow-up", scene_id: scene.scene_id, scene_version: 1,
  project_id: context.project_id, function: { capability_id: judgment.capability_id }, enabled: true, title: "客户反馈", href: "/projects/project-one/rules/follow-up" };

function consumer(store: Map<string, ActionSceneBinding>, consume: ActionSceneHandlerBinding["consume"]): ActionSceneHandlerBinding {
  return { scene_id: scene.scene_id, version: 1,
    bindings: () => [...store.values()], bind: (_c, value) => { store.set(value.binding_id, value); }, consume };
}

test("unknown SDK plugin registers a real write and read through Runtime; stopping withdraws both", async () => {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE notes (id INTEGER PRIMARY KEY, project TEXT NOT NULL, body TEXT NOT NULL)");
  const service = new ActionService();
  const id = "2f107d94-bd94-4f2d-aee0-94c9fe7d8d71";
  const write = defineAction<{ text: string }, { id: number }>({
    capability_id: `${id}.create`, operation: "command",
    action: { title: "新建笔记", description: "将内容保存到当前项目", kind: "operation", effect: "local_write", scope: "project",
      audiences: ["user", "workflow", "agent", "mcp"], permissions: ["notes:write"], subject_kinds: ["text"],
      input_schema: textInput, output_schema: { type: "object", properties: { id: { type: "integer" } }, required: ["id"] } },
  }, (c, input) => ({ id: Number(db.prepare("INSERT INTO notes (project, body) VALUES (?, ?)").run(c.project_id, input.text).lastInsertRowid) }));
  const read = defineAction<Record<string, never>, unknown[]>({ capability_id: `${id}.list`, operation: "query",
    action: { ...write.definition.action, title: "读取笔记", kind: "query", effect: "read", permissions: [],
      input_schema: { type: "object" }, output_schema: { type: "array", items: { type: "object" } } },
  }, c => db.prepare("SELECT id, body FROM notes WHERE project = ? ORDER BY id").all(c.project_id));
  const plugin = definePlugin({ manifest: { plugin_uuid: id, name: "测试笔记",
    publisher: { publisher_id: "example" }, entrypoints: [{ deployment: "local", entrypoint: "./index.js" }],
    permissions: [{ permission: "notes:write", reason: "保存笔记" }], capabilities: { provides: [] },
    artifacts: { produces: [], consumes: [] }, ui: { contributions: [] }, actions: [write.definition, read.definition] },
    async start() { return { actions: [write.handler, read.handler] }; },
  });
  const repository = new MemoryPluginRuntimeRepository();
  const runtime = new PluginRuntime(repository, undefined, { owners: ISOLATED_OWNERS, actions: { registry: service, project_id: context.project_id! } });
  try {
    const installed = runtime.install({ definition: plugin, deployment: "local", grants: ["notes:write"] }).install;
    assert.deepEqual(service.discover(context), []);
    await runtime.start(installed.install_id);
    assert.deepEqual(service.discover(context).map(x => x.capability_id), [write.definition.capability_id, read.definition.capability_id]);
    await assert.rejects(service.invoke(context, write.definition, { text: 42 }), (e: ActionError) => e.code === "actions.input_invalid");
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM notes").get()!.n, 0);
    assert.deepEqual(await service.invoke(context, write.definition, { text: "Repair the login failure" }), { id: 1 });
    assert.deepEqual(JSON.parse(JSON.stringify(await service.invoke(context, read.definition, {}))), [{ id: 1, body: "Repair the login failure" }]);
    const mcp = createActionMcpPorts({ service, context: () => context, serverInfo: { name: "unknown-plugin-test", version: "1" } });
    const call = async (definition: ActionDefinition, input: unknown, meta?: unknown) => (await handleMcpMessage({ id: 1,
      method: "tools/call", params: { name: actionMcpToolName(definition), arguments: input, _meta: meta } }, mcp))!.result as
      { isError: boolean; structuredContent?: Record<string, unknown> };
    assert.equal((await mcp.tools).length, 2);
    // MCP uses the same Runtime registration and data. Untrusted metadata cannot move the write.
    assert.equal((await call(write.definition, { text: "Saved through MCP" }, { project_id: "other", actor_id: "mallory" })).isError, false);
    assert.deepEqual(JSON.parse(JSON.stringify((await call(read.definition, {})).structuredContent)), { result: [
      { id: 1, body: "Repair the login failure" }, { id: 2, body: "Saved through MCP" },
    ] });
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM notes WHERE project = 'other'").get()!.n, 0);
    const denied = { ...context, permissions: [] };
    assert.deepEqual(service.discover(denied).map(d => d.capability_id), [read.definition.capability_id]);
    await assert.rejects(service.invoke(denied, write.definition, { text: "hidden" }), (e: ActionError) => e.code === "actions.forbidden");
    assert.deepEqual(service.discover({ ...context, project_id: "other" }), []);
    // Batch 113 W1-f (#2563): a capability only another project has is, to this caller, not there at all (no "it exists elsewhere").
    await assert.rejects(service.invoke({ ...context, project_id: "other" }, write.definition, { text: "wrong project" }), (e: ActionError) => e.code === "actions.missing");
    // Caller permission alone cannot replace a plugin installation's missing grant.
    repository.save({ ...runtime.get(installed.install_id), grants: [] });
    await assert.rejects(service.invoke(context, write.definition, { text: "revoked" }), (e: ActionError) => e.code === "actions.plugin_permission");
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM notes").get()!.n, 2);
    assert.equal((await mcp.tools).length, 1);
    assert.equal((await call(write.definition, { text: "revoked via MCP" })).isError, true);
    await runtime.stop(installed.install_id);
    assert.deepEqual(service.discover(context), []);
    assert.deepEqual(await mcp.tools, []);
    assert.equal((await call(read.definition, {})).isError, true);
    await assert.rejects(service.invoke(context, read.definition, {}), (e: ActionError) => e.code === "actions.missing");
    repository.save({ ...runtime.get(installed.install_id), grants: ["notes:write"] });
    await runtime.start(installed.install_id);
    assert.equal((await service.invoke(context, read.definition, {}) as unknown[]).length, 2);
    await runtime.uninstall(installed.install_id);
    assert.deepEqual(service.discover(context), []);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM notes").get()!.n, 2);
  } finally { db.close(); }
});

test("scene binding, reverse usage and real result consumption share the same registered contracts", async () => {
  const service = new ActionService();
  const bindings = new Map<string, ActionSceneBinding>();
  const followed: string[] = [];
  const stopJudgment = service.registerProvider({ provider, definitions: [judgment], handlers: [{ ...judgment,
    handle: (_c, input) => ({ follow_up: (input as { text: string }).text.includes("broken") }) }] });
  service.registerProvider({ provider: { provider_id: "feedback", title: "反馈", kind: "plugin" }, definitions: [], handlers: [], scenes: [scene],
    scene_handlers: [consumer(bindings, (_c, input, result) => {
      if ((result as { follow_up: boolean }).follow_up) followed.push((input as { text: string }).text);
      return { created: followed.length };
    })] });
  assert.equal(service.discoverScenes(context, judgment)[0]!.compatible, true);
  assert.deepEqual(await service.usages(context, judgment), []);
  await service.bind(context, binding);
  assert.equal((await service.usages(context, judgment))[0]!.href, binding.href);
  assert.deepEqual(await service.runScene(context, scene, binding.binding_id, { text: "login broken" }), { created: 1 });
  assert.deepEqual(followed, ["login broken"]);
  assert.deepEqual(await service.runScene(context, scene, binding.binding_id, { text: "thanks" }), { created: 1 });
  await assert.rejects(service.bind({ ...context, project_id: "other" }, binding), (e: ActionError) => e.code === "actions.scope_mismatch");
  stopJudgment();
  const usage = (await service.usages(context))[0]!;
  assert.equal(usage.enabled, true);
  assert.equal(usage.availability.available, false);
  assert.equal(bindings.size, 1);
  await assert.rejects(service.runScene(context, scene, binding.binding_id, { text: "another broken" }), (e: ActionError) => e.code === "actions.binding_invalid");
  assert.equal(followed.length, 1);
});

test("BCC-07 one directory isolates same capability and scene identities activated in different projects", async () => {
  const service = new ActionService();
  const consumed: string[] = [];
  const register = (project: string) => {
    const bindings = new Map<string, ActionSceneBinding>();
    return service.registerProvider({ provider: { ...provider, provider_id: `judge-${project}`, project_id: project }, definitions: [judgment],
      handlers: [{ ...judgment, handle: () => ({ follow_up: true }) }], scenes: [scene],
      scene_handlers: [consumer(bindings, () => { consumed.push(project); })] });
  };
  const stopA = register("a"); register("b");
  for (const project of ["a", "b"]) {
    const caller = { ...context, project_id: project };
    assert.equal(service.discover(caller).length, 1);
    assert.equal(service.discoverScenes(caller).length, 1);
    await service.bind(caller, { ...binding, project_id: project });
    const usage = (await service.usages(caller))[0]!;
    assert.equal(usage.function.provider_id, `judge-${project}`);
    assert.deepEqual(usage.availability, { available: true });
    await service.runScene(caller, scene, binding.binding_id, { text: "broken" });
  }
  assert.deepEqual(await service.usages({ ...context, project_id: null }), [], "the Home cannot borrow either project's binding");
  assert.deepEqual(consumed, ["a", "b"]);
  stopA();
  assert.deepEqual(service.discover({ ...context, project_id: "a" }), []);
  await service.runScene({ ...context, project_id: "b" }, scene, binding.binding_id, { text: "still broken" });
  assert.deepEqual(consumed, ["a", "b", "b"]);
});

// A plugin's own scene discovery needs a caller the Host issued (S-15); scene visibility must not depend on the audience.
test("S-15 a scene is visible by person, project and permissions, never by audience: the same caller in each audience sees the same scenes", () => {
  const service = new ActionService();
  const guarded: ActionSceneDefinition = { ...scene, scene_id: "feedback.guarded", permissions: ["notes:write"] };
  const sealed: ActionSceneDefinition = { ...scene, scene_id: "feedback.sealed", permissions: ["notes:admin"] };
  service.registerProvider({ provider: { ...provider, project_id: context.project_id! }, definitions: [], handlers: [], scenes: [scene, guarded, sealed],
    scene_handlers: [scene, guarded, sealed].map(definition => ({ ...consumer(new Map(), () => {}), scene_id: definition.scene_id })) });
  service.registerProvider({ provider: { ...provider, provider_id: "elsewhere", project_id: "project-two" }, definitions: [], handlers: [], scenes: [scene],
    scene_handlers: [consumer(new Map(), () => {})] });
  const seen = (audience: ActionCallContext["audience"]) => service.discoverScenes({ ...context, audience })
    .map(view => ({ definition: view.definition, provider: view.provider }));
  const asUser = seen("user");
  assert.deepEqual(asUser.map(view => view.definition.scene_id), [scene.scene_id, guarded.scene_id], "the person's permissions and project decide");
  for (const audience of ["agent", "workflow", "plugin", "mcp"] as const) assert.deepEqual(seen(audience), asUser, audience);
});

test("a changed binding during an asynchronous judgment cannot consume the stale result", async () => {
  const service = new ActionService();
  const bindings = new Map<string, ActionSceneBinding>([[binding.binding_id, { ...binding, function: { ...binding.function, provider_id: provider.provider_id } }]]);
  let release!: (value: unknown) => void;
  let entered!: () => void;
  const started = new Promise<void>(r => { entered = r; });
  let consumed = 0;
  service.registerProvider({ provider, definitions: [judgment], handlers: [{ ...judgment, handle: async () => {
    entered(); return new Promise(r => { release = r; });
  } }], scenes: [scene], scene_handlers: [consumer(bindings, () => { consumed++; })] });
  const pending = service.runScene(context, scene, binding.binding_id, { text: "broken" });
  await started;
  await service.bind(context, { ...binding, enabled: false });
  release({ follow_up: true });
  await assert.rejects(pending, (e: ActionError) => e.code === "actions.binding_changed");
  assert.equal(consumed, 0);
});

test("registration fails atomically for unfulfilled handlers or invalid schemas", () => {
  const service = new ActionService();
  assert.throws(() => service.registerProvider({ provider, definitions: [judgment], handlers: [] }), (e: ActionError) => e.code === "actions.unredeemed");
  const broken: ActionDefinition = { ...judgment, capability_id: "judgments.invalid", action: { ...judgment.action, input_schema: { type: "nonsense" } } };
  assert.throws(() => service.registerProvider({ provider, definitions: [judgment, broken], handlers: [judgment, broken].map(d => ({ ...d, handle: () => ({ follow_up: true }) })) }), (e: ActionError) => e.code === "actions.schema_invalid");
  assert.deepEqual(service.discover(context), []);
  assert.throws(() => service.registerProvider({ provider, definitions: [], handlers: [], scenes: [scene], scene_handlers: [] }), (e: ActionError) => e.code === "actions.unredeemed");
  // 113 W1-d: what an action does is written on it; the kernel refuses a definition without an effect instead of guessing one from its kind or id.
  const unmarked = structuredClone(judgment);
  Reflect.deleteProperty(unmarked.action, "effect");
  assert.throws(() => service.registerProvider({ provider, definitions: [unmarked], handlers: [{ ...unmarked, handle: () => ({ follow_up: true }) }] }),
    (e: ActionError) => e.code === "actions.definition_invalid" && e.text_key === "common.error.invalid" && Array.isArray(e.cause) && e.cause.some(problem => /must declare effect/u.test(problem)));
  assert.deepEqual(service.discover(context), []);
});

test("113 W1-e C-05 a call without the principal the Host signed is refused at dispatch, and the handler never runs", async () => {
  const service = new ActionService();
  let ran = 0;
  service.registerProvider({ provider, definitions: [judgment], handlers: [{ ...judgment, handle: () => { ran++; return { follow_up: true }; } }] });
  const unsigned = structuredClone(context);
  Reflect.deleteProperty(unsigned, "principal");
  await assert.rejects(service.invoke(unsigned, judgment, {}), (error: Error) => error instanceof TypeError && /principal/u.test(error.message));
  assert.throws(() => service.invokeSync(unsigned, judgment, {}), (error: Error) => error instanceof TypeError && /principal/u.test(error.message));
  assert.equal(ran, 0);
  assert.deepEqual(await service.invoke(context, judgment, { text: "x" }), { follow_up: true }, "the same call with its principal runs");
});

test("reloading either provider during a judgment cannot deliver an old result into the replacement", async () => {
  for (const replace of ["judgment", "scene"] as const) {
    const service = new ActionService();
    const bindings = new Map<string, ActionSceneBinding>([[binding.binding_id, { ...binding, function: { ...binding.function, provider_id: provider.provider_id } }]]);
    let release!: (result: unknown) => void;
    let entered!: () => void;
    const started = new Promise<void>(resolve => { entered = resolve; });
    let consumed = 0;
    const registerJudgment = () => service.registerProvider({ provider, definitions: [judgment], handlers: [{ ...judgment,
      handle: async () => { entered(); return new Promise(resolve => { release = resolve; }); } }] });
    const registerScene = () => service.registerProvider({ provider: { ...provider, provider_id: "consumer" }, definitions: [], handlers: [],
      scenes: [scene], scene_handlers: [consumer(bindings, () => { consumed++; })] });
    const stopJudgment = registerJudgment();
    const stopScene = registerScene();
    const pending = service.runScene(context, scene, binding.binding_id, { text: "broken" });
    await started;
    if (replace === "judgment") { stopJudgment(); registerJudgment(); }
    else { stopScene(); registerScene(); }
    release({ follow_up: true });
    await assert.rejects(pending, (e: ActionError) => e.code === "actions.provider_changed");
    assert.equal(consumed, 0);
  }
});

test("input contract and semantic type mismatches are excluded from usable judgment scenes", async () => {
  const service = new ActionService();
  const bad: ActionDefinition = { ...judgment, action: { ...judgment.action, input_type: "invoice", output_type: "decision" } };
  service.registerProvider({ provider, definitions: [bad], handlers: [{ ...bad, handle: () => ({ follow_up: true }) }],
    scenes: [scene], scene_handlers: [consumer(new Map(), () => null)] });
  const view = service.discoverScenes(context, bad)[0]!;
  assert.equal(view.compatible, false);
  assert.deepEqual(view.mismatch, { code: "input_type" });
  await assert.rejects(service.bind(context, binding), (e: ActionError) => e.code === "actions.scene_incompatible" && e.text_key === "common.scene-mismatch.input_type");
});

test("invalid provider output does not reach the scene consumer", async () => {
  const service = new ActionService();
  let consumed = false;
  service.registerProvider({ provider, definitions: [judgment], handlers: [{ ...judgment, handle: () => ({ follow_up: "yes" }) }],
    scenes: [scene], scene_handlers: [consumer(new Map([[binding.binding_id, { ...binding, function: { ...binding.function, provider_id: provider.provider_id } }]]), () => { consumed = true; })] });
  await assert.rejects(service.runScene(context, scene, binding.binding_id, { text: "broken" }), { code: "actions.output_invalid", text_key: "common.error.internal" });
  assert.equal(consumed, false);
});

test("scene prepares private context from a validated event and snapshots the binding before preparation", async () => {
  const service = new ActionService();
  const current = { ...binding, function: { ...binding.function, provider_id: provider.provider_id }, revision: "before" };
  const eventScene = { ...scene, event_schema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] } };
  let prepared = 0, invoked = 0, consumed = 0, mutate: "rename" | "repoint" | undefined = "repoint";
  service.registerProvider({ provider, definitions: [judgment], handlers: [{ ...judgment, handle: (_caller, input) => {
    invoked++; assert.deepEqual(input, { text: "real object context" }); return { follow_up: true };
  } }], scenes: [eventScene], scene_handlers: [{ ...consumer(new Map([[current.binding_id, current]]), (_caller, input, _result, execution) => {
    consumed++; assert.deepEqual(input, { text: "real object context" }); assert.deepEqual(execution.state, { revision: 7 }); return "saved";
  }), prepare: (_caller, event) => {
    prepared++; assert.deepEqual(event, { id: "actual-object" });
    // A revision-only edit (rename, options) is consumed with the binding as snapshotted; repointing it at another provider's judgment is not (decision 70, C-09).
    if (mutate === "rename") current.revision = "after";
    if (mutate === "repoint") Object.assign(current, { function: { ...current.function, provider_id: "someone-else" }, revision: "after" });
    return { input: { text: "real object context" }, state: { revision: 7 } };
  } }] });
  // An undeclared field is dropped before prepare sees the event (prepare asserts the event it gets): the caller cannot inject the private consumer state.
  await assert.rejects(service.runScene(context, eventScene, binding.binding_id, { id: "actual-object", revision: 999 }), { code: "actions.binding_changed" });
  assert.equal(prepared, 1);
  assert.equal(invoked, 0, "a changed binding during prepare must not call the model");
  Object.assign(current, { function: { ...binding.function, provider_id: provider.provider_id }, revision: "before" });
  mutate = "rename";
  assert.equal(await service.runScene(context, eventScene, binding.binding_id, { id: "actual-object" }), "saved");
  assert.equal(invoked, 1); assert.equal(consumed, 1);
  mutate = undefined;
  assert.equal(await service.runScene(context, eventScene, binding.binding_id, { id: "actual-object" }), "saved");
  assert.equal(invoked, 2); assert.equal(consumed, 2);
});

test("scene failure consumption cannot bypass changed bindings or cancellation", async () => {
  const service = new ActionService();
  const saved = new Map([[binding.binding_id, { ...binding, function: { ...binding.function, provider_id: provider.provider_id }, revision: "1" }]]);
  let failures = 0, beforeFailure: (() => void) | undefined;
  service.registerProvider({ provider, definitions: [judgment], handlers: [{ ...judgment, handle: () => {
    beforeFailure?.(); throw new Error("provider failed");
  } }], scenes: [scene], scene_handlers: [{ ...consumer(saved, () => { throw new Error("must not consume a success"); }),
    failed: (_caller, _input, error, execution) => {
      assert.match((error as Error).message, /provider failed/); assert.equal(execution.binding.revision, "1");
      failures++; return { outcome: "needs_review" };
    },
  }] });
  assert.deepEqual(await service.runScene(context, scene, binding.binding_id, { text: "valid" }), { outcome: "needs_review" });
  // A revision-only edit while the judgment runs is consumed with the snapshotted binding; repointing it elsewhere is not.
  beforeFailure = () => { saved.set(binding.binding_id, { ...binding, function: { ...binding.function, provider_id: provider.provider_id }, revision: "2" }); };
  assert.deepEqual(await service.runScene(context, scene, binding.binding_id, { text: "valid" }), { outcome: "needs_review" });
  assert.equal(failures, 2);
  saved.set(binding.binding_id, { ...binding, function: { ...binding.function, provider_id: provider.provider_id }, revision: "1" });
  beforeFailure = () => { saved.set(binding.binding_id, { ...binding, function: { ...binding.function, provider_id: "someone-else" }, revision: "2" }); };
  await assert.rejects(service.runScene(context, scene, binding.binding_id, { text: "valid" }), { code: "actions.binding_changed" });
  assert.equal(failures, 2);
  saved.set(binding.binding_id, { ...binding, function: { ...binding.function, provider_id: provider.provider_id }, revision: "1" });
  const controller = new AbortController();
  beforeFailure = () => controller.abort(new Error("cancelled"));
  await assert.rejects(service.runScene({ ...context, signal: controller.signal }, scene, binding.binding_id, { text: "valid" }), /cancelled/);
  assert.equal(failures, 2);
});

test("D-16 M1 a saved binding is judgment_deleted only on its own provider's answer; another provider's answer, or an answer that throws or is late, leaves judgment_missing", async () => {
  const service = new ActionService();
  const bindings = new Map<string, ActionSceneBinding>();
  // The owner is called as written, so one that answers with something other than a boolean is told apart from one that answers true.
  let answer: () => unknown = () => true, consumed = 0;
  service.registerProvider({ provider, definitions: [judgment], handlers: [{ ...judgment, handle: () => ({ follow_up: true }) }], deleted: (() => answer()) as () => boolean });
  service.registerProvider({ provider: { provider_id: "other.judgments", title: "Other judgments", kind: "system" }, definitions: [], handlers: [], deleted: () => true });
  service.registerProvider({ provider: { provider_id: "feedback", title: "Feedback", kind: "plugin" }, definitions: [], handlers: [], scenes: [scene],
    scene_handlers: [consumer(bindings, () => { consumed++; })] });
  await service.bind(context, binding);
  // A second saved binding names a judgment this provider no longer has; the first one keeps working whatever the owner answers.
  const gone: ActionSceneBinding = { ...binding, binding_id: "gone", function: { capability_id: "judgments.gone", provider_id: provider.provider_id } };
  bindings.set(gone.binding_id, gone);
  const goneUsage = async () => (await service.usages(context)).find(usage => usage.binding_id === gone.binding_id)!.availability;
  const missing = { available: false, code: "actions.binding_invalid", reason: "scene mismatch: judgment_missing", text_key: "common.scene-mismatch.judgment_missing" };
  assert.deepEqual(await goneUsage(), { available: false, code: "actions.judgment_deleted", reason: "scene mismatch: judgment_deleted", text_key: "common.scene-mismatch.judgment_deleted" });
  await assert.rejects(service.runScene(context, scene, gone.binding_id, { text: "deleted" }), { code: "actions.judgment_deleted" });
  answer = () => false;
  assert.deepEqual(await goneUsage(), missing, "another provider answering deleted for every key does not speak for this one");
  answer = () => { throw new Error("rule store unavailable"); };
  assert.equal((await service.usages(context)).length, 2, "an owner that throws does not fail the whole usage list");
  assert.deepEqual(await goneUsage(), missing);
  await assert.rejects(service.runScene(context, scene, gone.binding_id, { text: "throws" }), { code: "actions.binding_invalid" });
  answer = () => Promise.resolve(true);
  assert.deepEqual(await goneUsage(), missing, "a late answer counts as not deleted");
  await service.runScene(context, scene, binding.binding_id, { text: "the other binding still runs" });
  assert.equal(consumed, 1);
});

test("scene bindings pin the registered provider and cannot silently follow a replacement with the same action ID", async () => {
  const service = new ActionService();
  const bindings = new Map<string, ActionSceneBinding>();
  let consumed = 0;
  const stop = service.registerProvider({ provider, definitions: [judgment], handlers: [{ ...judgment, handle: () => ({ follow_up: true }) }] });
  service.registerProvider({ provider: { provider_id: "feedback", title: "Feedback", kind: "plugin" }, definitions: [], handlers: [], scenes: [scene],
    scene_handlers: [consumer(bindings, () => { consumed++; })] });
  await service.bind(context, binding);
  assert.equal(bindings.get(binding.binding_id)!.function.provider_id, provider.provider_id);
  stop();
  const replacement = { ...provider, provider_id: "replacement.judge" };
  service.registerProvider({ provider: replacement, definitions: [judgment], handlers: [{ ...judgment, handle: () => ({ follow_up: true }) }] });
  assert.equal((await service.usages(context))[0]!.availability.available, false);
  await assert.rejects(service.runScene(context, scene, binding.binding_id, { text: "old reference" }), { code: "actions.binding_invalid" });
  assert.equal(consumed, 0);
  await service.bind(context, { ...binding, function: { ...binding.function, provider_id: replacement.provider_id } });
  await service.runScene(context, scene, binding.binding_id, { text: "explicit new binding" });
  assert.equal(consumed, 1);
  bindings.set(binding.binding_id, binding);
  const unpinned = (await service.usages(context))[0]!;
  assert.equal(unpinned.enabled, true);
  assert.equal(unpinned.availability.available, false, "an old unpinned binding remains visible but cannot follow a new provider");
  await assert.rejects(service.runScene(context, scene, binding.binding_id, { text: "legacy unpinned reference" }), { code: "actions.binding_invalid" });
  assert.equal(consumed, 1);
  await service.bind(context, binding);
  assert.equal(bindings.get(binding.binding_id)!.function.provider_id, replacement.provider_id);
});

test("single capability lookups keep metadata and project isolation without copying unrelated descriptors", async () => {
  const { CapabilityRegistry } = await import("@molis-ai/molis-work-kernel");
  class CountingRegistry extends CapabilityRegistry<ActionCallContext> {
    directoryCopies = 0;
    override descriptors(...args: Parameters<KernelCapabilityRegistry<ActionCallContext>["descriptors"]>) { this.directoryCopies++; return super.descriptors(...args); }
  }
  const registry = new CountingRegistry(); const service = new ActionService(registry);
  const read: ActionDefinition = { capability_id: "lookup.note.read", operation: "query", action: {
    title: "Original title", description: "Read this project's record", kind: "query", effect: "read", scope: "project", audiences: ["user"], permissions: [], subject_kinds: ["note"],
    input_schema: { type: "object" }, output_schema: { type: "object", properties: { project: { type: "string" } }, required: ["project"] } } };
  const write = { ...read, capability_id: "lookup.note.update", operation: "command" as const, action: { ...read.action, kind: "operation" as const, effect: "local_write" as const, required_actions: [{ capability_id: read.capability_id }] } };
  const register = (project: string) => service.registerProvider({ provider: { provider_id: "notes-" + project, title: "Notes", kind: "plugin", project_id: project },
    definitions: [read, write], handlers: [{ ...read, handle: () => ({ project }) }, { ...write, handle: () => ({ project }) }] });
  const stopA = register("a"), stopB = register("b");
  const copy = registry.descriptor(read, "a")!;
  // Readers share the registration's frozen snapshot: a reader cannot change it, and neither can the provider's own object.
  assert.throws(() => { (copy.action as { title: string }).title = "Changed by consumer"; }, TypeError);
  (read.action as { title: string }).title = "Changed by provider";
  assert.equal(registry.descriptor(read, "a")!.action!.title, "Original title");
  assert.equal(registry.descriptor(read)?.action_provider, undefined);
  assert.deepEqual(await service.invoke({ ...context, project_id: "a" }, write, {}), { project: "a" });
  assert.deepEqual(await service.invoke({ ...context, project_id: "b" }, write, {}), { project: "b" });
  assert.equal(registry.directoryCopies, 0, "normal dispatch and dependency checks resolve only their target");
  const visible = service.discover({ ...context, project_id: "a" });
  assert.ok(visible.every(view => view.provider.project_id === "a" && view.availability.available));
  assert.throws(() => { (visible[0]!.action.input_schema as { required: string[] }).required = ["changed"]; }, TypeError);
  assert.throws(() => { (visible[0]!.provider as { title: string }).title = "Changed by consumer"; }, TypeError);
  assert.equal(registry.directoryCopies, 1, "one full directory copy serves discovery; dependency checks do not copy it again");
  assert.notDeepEqual(service.discover({ ...context, project_id: "a" })[0]!.action.input_schema.required, ["changed"]);
  await assert.rejects(service.invoke({ ...context, project_id: "foreign" }, write, {}), { code: "actions.missing" });
  await assert.rejects(service.invoke({ ...context, project_id: "a" }, { ...write, provider_id: "notes-b" }, {}), { code: "actions.provider_changed" });
  stopA(); assert.equal(registry.descriptor(read, "a"), undefined);
  assert.deepEqual(await service.invoke({ ...context, project_id: "b" }, write, {}), { project: "b" }); stopB();
});

test("persisted consumer bindings cannot run a judgment authored for a different scene provider", async () => {
  const service = new ActionService();
  let consumed = 0;
  const intent = { scene_id: scene.scene_id, version: scene.version, provider_id: "original-scene" };
  const authored = { ...judgment, action: { ...judgment.action, result_scene: intent } };
  service.registerProvider({ provider, definitions: [authored], handlers: [{ ...authored, handle: () => ({ follow_up: true }) }] });
  const saved = new Map([[binding.binding_id, { ...binding, function: { capability_id: judgment.capability_id, provider_id: provider.provider_id } }]]);
  const register = (provider_id: string) => service.registerProvider({ provider: { provider_id, title: "Consumer", kind: "plugin" }, definitions: [], handlers: [],
    scenes: [scene], scene_handlers: [consumer(saved, () => { consumed++; return "consumed"; })] });
  const stop = register(intent.provider_id);
  assert.equal(await service.runScene(context, scene, binding.binding_id, { text: "Original feedback" }), "consumed");
  stop(); register("replacement-scene");
  assert.equal(service.discoverScenes(context, authored)[0]!.compatible, false);
  await assert.rejects(service.runScene(context, scene, binding.binding_id, { text: "Original feedback" }), { code: "actions.binding_invalid" });
  assert.equal(consumed, 1, "original persisted bindings do not delegate authored intent to a replacement provider");
  assert.deepEqual(await service.invoke(context, authored, { text: "Independent judgment" }), { follow_up: true });
});

test("unknown Runtime scene exposes actual configuration targets and preserves owner CAS, grants and provider identity", async () => {
  const service = new ActionService();
  let stopJudgment = service.registerProvider({ provider, definitions: [judgment], handlers: [{ ...judgment, handle: () => ({ follow_up: true }) }] });
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE config (id TEXT PRIMARY KEY, revision TEXT NOT NULL, binding TEXT NOT NULL)");
  let serial = 0;
  let needsActivation = false;
  const current = () => {
    const row = db.prepare("SELECT revision, binding FROM config WHERE id = 'real-slot'").get() as { revision: string; binding: string } | undefined;
    return row ? { ...JSON.parse(row.binding), revision: row.revision } as ActionSceneBinding : null;
  };
  const configurable = { ...scene, configuration_permissions: ["notes:write"] };
  const plugin = definePlugin({ manifest: { plugin_uuid: "dcf24956-c6d5-4e8f-8357-72dfa6477de4", name: "配置位置插件",
    publisher: { publisher_id: "example" }, entrypoints: [{ deployment: "local", entrypoint: "./index.js" }],
    permissions: ["notes:write", "notes:activate"].map(permission => ({ permission, reason: "配置原业务规则" })), capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] },
    ui: { contributions: [] }, actions: [], action_scenes: [configurable] }, async start() { return { action_scenes: [{ ...configurable,
      targets: () => [{ binding_id: "real-slot", title: "实际客户反馈规则", href: "/real-settings", revision: current()?.revision ?? null, activation_permissions: needsActivation ? ["notes:activate"] : [] }],
      bindings: () => { const value = current(); return value ? [value] : []; },
      bind: (_caller, value, options) => {
        const revision = String(++serial);
        const write = options?.expected_revision === null
          ? db.prepare("INSERT INTO config VALUES ('real-slot', ?, ?) ON CONFLICT(id) DO NOTHING").run(revision, JSON.stringify(value))
          : db.prepare("UPDATE config SET revision = ?, binding = ? WHERE id = 'real-slot' AND revision = ?").run(revision, JSON.stringify(value), options?.expected_revision ?? current()?.revision ?? "");
        if (write.changes !== 1) throw new ActionError("fixture.conflict", "原配置已变化", { text_key: "" });
      }, consume: (_caller, _input, result) => result,
    }] }; } });
  const repository = new MemoryPluginRuntimeRepository();
  // What the plugin may use is the person's switch in the permission service (perm-11b): both permissions start off there.
  const permissions = testPermissionService(), pluginId = plugin.manifest.plugin_uuid;
  const runtime = new PluginRuntime(repository, undefined, { owners: ISOLATED_OWNERS, actions: { registry: service, project_id: context.project_id! },
    servicePermits: servicePermission(() => permissions, context.project_id) });
  for (const permission of ["notes:write", "notes:activate"]) await setServiceSwitch(permissions, pluginId, context.project_id, permission, false);
  const installed = runtime.install({ definition: plugin, deployment: "local" }).install;
  await runtime.start(installed.install_id);
  try {
    const fn = { ...judgment, provider_id: provider.provider_id };
    let target = (await service.targets(context, fn))[0]!;
    assert.equal(target.binding, null); assert.equal(target.binding_id, "real-slot");
    assert.equal(target.availability.available, false, "the caller's permission is not a plugin installation grant");
    const value = { ...binding, binding_id: target.binding_id, function: fn, title: "forged title", href: "/forged" };
    await assert.rejects(service.bind(context, value, { provider_id: target.provider_id, expected_revision: null }), { code: "actions.plugin_permission" });
    await setServiceSwitch(permissions, pluginId, context.project_id, "notes:write", true);
    target = (await service.targets(context, fn))[0]!;
    assert.equal(target.availability.available, true);
    assert.equal((await service.targets({ ...context, permissions: [] }, fn))[0]!.availability.available, false);
    assert.deepEqual(await service.targets({ ...context, project_id: "other" }, fn), []);
    await assert.rejects(service.bind(context, value, { provider_id: "wrong-provider", expected_revision: null }), { code: "actions.provider_changed" });
    await service.bind(context, value, { provider_id: target.provider_id, expected_revision: null });
    assert.equal(current()?.title, "实际客户反馈规则"); assert.equal(current()?.href, "/real-settings");
    assert.equal(current()?.function.provider_id, provider.provider_id);
    // D6: a caller supplying a stale expected_revision succeeds LWW (while intra-request TOCTOU below is still enforced).
    const beforeStale = current()!.revision!;
    await service.bind(context, value, { provider_id: target.provider_id, expected_revision: null });
    assert.notEqual(current()?.revision, beforeStale);
    needsActivation = true;
    const activationCaller = { ...context, permissions: [...context.permissions, "notes:activate"] };
    await setServiceSwitch(permissions, pluginId, context.project_id, "notes:activate", true);
    await assert.rejects(service.bind(activationCaller, value, { provider_id: target.provider_id, expected_revision: current()!.revision!, before_write: () => {
      repository.save({ ...runtime.get(installed.install_id), grants: ["notes:write"] });
    } }), { code: "actions.plugin_permission" });
    assert.equal(current()?.enabled, true, "revoking an activation permission during the shared check prevents the owner write");
    needsActivation = false;
    const revision = current()!.revision!;
    await assert.rejects(service.bind({ ...context, validate_authority: () => { db.prepare("UPDATE config SET revision = 'concurrent-edit' WHERE id = 'real-slot'").run(); } },
      value, { provider_id: target.provider_id, expected_revision: revision }), { code: "fixture.conflict" });
    assert.equal(current()?.revision, "concurrent-edit", "the original owner prevents a write after asynchronous checks used an older target");
    await assert.rejects(service.bind(context, value, { provider_id: target.provider_id, expected_revision: "concurrent-edit", before_write: () => {
      stopJudgment();
      stopJudgment = service.registerProvider({ provider, definitions: [judgment], handlers: [{ ...judgment, handle: () => ({ follow_up: false }) }] });
    } }), { code: "actions.provider_changed" });
    assert.equal(current()?.revision, "concurrent-edit", "same identity reloaded during authorization cannot change the original config");
    await assert.rejects(service.bind(context, { ...current()!, enabled: false }, { provider_id: target.provider_id, expected_revision: "concurrent-edit",
      before_write: () => { throw new ActionError("actions.forbidden", "management grant revoked", { text_key: "" }); } }), { code: "actions.forbidden" });
    assert.equal(current()?.enabled, true, "disable also rechecks its originating management grant");
    await service.bind(context, { ...current()!, enabled: false }, { provider_id: target.provider_id, expected_revision: "concurrent-edit" });
    assert.equal(current()?.enabled, false);
    // D-16 / C-12: a caller can use the latest target, while the owner's write still detects a racing edit.
    const latest = { provider_id: target.provider_id };
    await service.bind(context, value, latest);
    assert.equal(current()?.enabled, true);
    const pause = { ...current()!, enabled: false };
    await assert.rejects(service.bind(context, pause, { ...latest, before_write: () => {
      db.prepare("UPDATE config SET revision = 'edit-during-pause' WHERE id = 'real-slot' AND revision = ?").run(pause.revision!);
    } }), { code: "fixture.conflict" });
    assert.equal(current()?.revision, "edit-during-pause");
    assert.equal(current()?.enabled, true);
    await service.bind(context, pause, { ...latest, expected_revision: "concurrent-edit" });
    assert.equal(current()?.enabled, false, "D6: stale caller revision succeeds LWW once no concurrent edit races inside the call");
    repository.save({ ...runtime.get(installed.install_id), grants: [] });
    assert.equal((await service.targets(context, fn))[0]!.availability.available, false);
    await runtime.stop(installed.install_id);
    assert.deepEqual(await service.targets(context, fn), []);
    assert.ok(current(), "stopping a scene provider preserves its original configuration");
  } finally { await runtime.stop(installed.install_id); db.close(); }
});

test("shared registration schemas retain independent validation and later registration adopts changed contracts", async () => {
  const service = new ActionService();
  const shared = { type: "object", properties: { nested: { type: "object", properties: { count: { type: "integer", minimum: 1 } }, required: ["count"] } }, required: ["nested"] };
  const definitions = ["shared.first", "shared.second"].map(capability_id => ({ ...judgment, capability_id, action: { ...judgment.action, input_schema: shared, output_schema: shared } }));
  const register = () => service.registerProvider({ provider, definitions, handlers: definitions.map(definition => ({ ...definition, handle: (_caller, input) => input })) });
  let dispose = register();
  try {
    for (const definition of definitions) {
      assert.deepEqual(await service.invoke(context, definition, { nested: { count: 2 } }), { nested: { count: 2 } });
      await assert.rejects(service.invoke(context, definition, { nested: { count: "2" } }), { code: "actions.input_invalid" });
    }
    shared.properties.nested.properties.count.minimum = 5;
    assert.deepEqual(await service.invoke(context, definitions[0]!, { nested: { count: 2 } }), { nested: { count: 2 } }, "active registration keeps its frozen contract");
    dispose(); dispose = register();
    for (const definition of definitions) await assert.rejects(service.invoke(context, definition, { nested: { count: 2 } }), { code: "actions.input_invalid" });
  } finally { dispose(); }
});

// Decision 70 / D-34: the declared deadline ends the caller's wait only; the work goes on and what it commits after is kept. A cancel
// still ends it and fences its writes (C-09).
test("declared deadlines end the caller wait; the work's late write is kept, and a cancel still fences it", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const db = new DatabaseSync(":memory:"); db.exec("CREATE TABLE writes (body TEXT)");
  const service = new ActionService();
  const definition = { ...judgment, capability_id: "arbitrary.slow", action: { ...judgment.action, execution: { timeout_ms: 40 } } };
  let started!: () => void, release!: () => void, finished!: () => void;
  const entered = new Promise<void>(resolve => { started = resolve; });
  const blocked = new Promise<void>(resolve => { release = resolve; });
  const done = new Promise<void>(resolve => { finished = resolve; });
  let signal: AbortSignal | undefined, late: unknown, blockedNext: Promise<void> | undefined;
  service.registerProvider({ provider, definitions: [definition], handlers: [{ ...definition, async handle(c) {
    signal = c.execution_signal ?? c.signal; started(); await (blockedNext ?? blocked);
    try { await c.beforeEffect(); db.prepare("INSERT INTO writes VALUES (?)").run("late"); return { follow_up: true }; }
    catch (error) { late = error; throw error; } finally { finished(); }
  } }] });
  try {
    const call = service.invoke(context, definition, { text: "start" });
    const refused = assert.rejects(call, { code: "actions.timeout", text_key: "workbench.kernel.error.wait-timeout", recovery: "check_result" });
    await entered; t.mock.timers.tick(40); await refused;
    assert.equal(signal?.aborted, false, "the deadline does not stop the work");
    release(); await done;
    assert.equal(late, undefined);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM writes").get()!.n, 1, "the late result is kept");
    // A cancel ends the same work and fences its write.
    const entering = new Promise<void>(resolve => { started = resolve; });
    let unblock!: () => void; const holding = new Promise<void>(resolve => { unblock = resolve; });
    release = unblock; const ended = new Promise<void>(resolve => { finished = resolve; });
    blockedNext = holding;
    const controller = new AbortController();
    const cancelled = assert.rejects(service.invoke({ ...context, signal: controller.signal }, definition, { text: "again" }), (e: unknown) => e instanceof Error && e.message === "cancelled by the person");
    await entering; controller.abort(new Error("cancelled by the person")); await cancelled;
    unblock(); await ended;
    assert.ok((late as unknown) instanceof Error);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM writes").get()!.n, 1, "a cancelled call writes nothing");
  } finally { release(); db.close(); }
});

test("declared call budgets are shared across audiences and isolated by trusted caller project and installation", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_000 });
  const service = new ActionService();
  const definition = { ...judgment, capability_id: "arbitrary.metered", action: { ...judgment.action, execution: { cost: "metered" as const, max_calls_per_minute: 2 } } };
  let calls = 0;
  service.registerProvider({ provider, definitions: [definition], handlers: [{ ...definition, handle: () => { calls++; return { follow_up: true }; } }] });
  await service.invoke(context, definition, { text: "one" });
  await service.invoke({ ...context, audience: "workflow", principal: { kind: "workflow", workflow_id: "wf-rate" } }, definition, { text: "two" });
  await assert.rejects(service.invoke({ ...context, audience: "mcp", principal: { kind: "mcp_client", client_id: "mcp-rate" } }, definition, { text: "three" }), { code: "actions.rate_limited", text_key: "common.error.rate-limited" });
  for (const identity of [{ actor_id: "bob" }, { project_id: "project-two" }, { plugin_install_id: "installed-two" }]) {
    await service.invoke({ ...context, ...identity }, definition, { text: "distinct" });
  }
  assert.equal(calls, 5);
  t.mock.timers.tick(60_000);
  await service.invoke(context, definition, { text: "new minute" });
  assert.equal(calls, 6);
});

test("invalid execution policies cannot enter the action directory", () => {
  for (const execution of [{ timeout_ms: 0 }, { timeout_ms: 2_147_483_648 }, { max_calls_per_minute: 1.5 }, { cost: false }, { timeout_ms: 10, retry: true }]) {
    const service = new ActionService();
    const definition = { ...judgment, action: { ...judgment.action, execution } } as unknown as ActionDefinition;
    assert.throws(() => service.registerProvider({ provider, definitions: [definition], handlers: [{ ...definition, handle: () => ({ follow_up: false }) }] }),
      (e: ActionError) => e.code === "actions.definition_invalid" && e.text_key === "common.error.invalid" && Array.isArray(e.cause) && e.cause.some(problem => /execution policy is invalid/u.test(problem)));
    assert.deepEqual(service.discover(context), []);
  }
});

test("QEA-90 a fixed-result scene executes without asking unrelated providers and still rejects a changed judgment", async () => {
  const service = new ActionService(), bindings = new Map<string, ActionSceneBinding>();
  let unrelatedReads = 0, accepted = 0, enabled = true, during: (() => void) | undefined;
  service.registerProvider({ provider, definitions: [judgment], handlers: [{ ...judgment,
    availability: () => enabled ? { available: true } : { available: false, code: "actions.forbidden", reason: "revoked" },
    handle: () => { during?.(); return { follow_up: true }; } }] });
  const unrelated: ActionDefinition = { ...judgment, capability_id: "unrelated.judgment" };
  service.registerProvider({ provider: { provider_id: "unrelated", title: "Unrelated", kind: "system" }, definitions: [unrelated],
    handlers: [{ ...unrelated, availability: () => { unrelatedReads++; return { available: true }; }, handle: () => assert.fail("not a dependency") }] });
  service.registerProvider({ provider: { provider_id: "feedback", title: "反馈", kind: "system" }, definitions: [], handlers: [], scenes: [scene],
    scene_handlers: [consumer(bindings, async c => { await c.beforeEffect(); accepted++; return { accepted }; })] });
  await service.bind(context, binding);
  unrelatedReads = 0;
  assert.deepEqual(await service.runScene(context, scene, binding.binding_id, { text: "real input" }), { accepted: 1 });
  assert.equal(unrelatedReads, 0, "only this fixed result's actual judgment and its dependencies have availability work");
  during = () => { enabled = false; };
  await assert.rejects(service.runScene(context, scene, binding.binding_id, { text: "revoked while judging" }), { code: "actions.forbidden" });
  assert.equal(accepted, 1, "narrowing discovery does not cache authority across the judgment");
  enabled = true; during = undefined;
  assert.deepEqual(await service.runScene(context, scene, binding.binding_id, { text: "retry" }), { accepted: 2 });
});

test("ActionService.targets resolves the requested judgment via discoverOne without full directory discovery", async t => {
  const service = new ActionService();
  let unrelatedAvailability = 0;
  service.registerProvider({ provider, definitions: [judgment], handlers: [{ ...judgment, handle: () => ({ follow_up: true }) }] });
  const unrelated: ActionDefinition = { ...judgment, capability_id: "unrelated.targets.check" };
  service.registerProvider({ provider: { provider_id: "unrelated", title: "Unrelated", kind: "system" }, definitions: [unrelated],
    handlers: [{ ...unrelated, availability: () => { unrelatedAvailability++; return { available: true }; }, handle: () => ({ follow_up: false }) }] });
  service.registerProvider({ provider: { provider_id: "feedback", title: "反馈", kind: "system" }, definitions: [], handlers: [],
    scenes: [{ ...scene, configuration_permissions: [] }],
    scene_handlers: [{ ...consumer(new Map(), () => null),
      targets: () => [{ binding_id: "slot-1", title: "规则位", href: "/rules", revision: null }] }] });
  let discoverCalls = 0, discoverOneCalls = 0;
  const origDiscover = service.discover.bind(service), origDiscoverAsync = service.discoverAsync.bind(service);
  const origDiscoverOne = service.discoverOne.bind(service), origDiscoverOneAsync = service.discoverOneAsync.bind(service);
  t.mock.method(service, "discover", (...args: Parameters<ActionService["discover"]>) => { discoverCalls++; return origDiscover(...args); });
  t.mock.method(service, "discoverAsync", (...args: Parameters<ActionService["discoverAsync"]>) => { discoverCalls++; return origDiscoverAsync(...args); });
  t.mock.method(service, "discoverOne", (...args: Parameters<ActionService["discoverOne"]>) => { discoverOneCalls++; return origDiscoverOne(...args); });
  t.mock.method(service, "discoverOneAsync", (...args: Parameters<ActionService["discoverOneAsync"]>) => { discoverOneCalls++; return origDiscoverOneAsync(...args); });

  const exact = await service.targets(context, { ...judgment, provider_id: provider.provider_id });
  assert.equal(exact.length, 1);
  assert.equal(exact[0]!.availability.available, true);
  assert.equal(discoverCalls, 0);
  assert.ok(discoverOneCalls >= 1);
  assert.equal(unrelatedAvailability, 0);

  const mismatched = await service.targets(context, { ...judgment, provider_id: "wrong-provider" });
  assert.equal(mismatched.length, 1);
  assert.equal(mismatched[0]!.availability.available, false);
  assert.equal(mismatched[0]!.availability.code, "actions.scene_incompatible");
  assert.equal(discoverCalls, 0);
  assert.equal(unrelatedAvailability, 0);
});

test("F-cf-01 query delivery tail rechecks validate_authority and blocks result after mid-flight revocation", async () => {
  const service = new ActionService();
  const secretQuery: ActionDefinition<Record<string, never>, { secret: string }> = {
    capability_id: "sensitive.query.read",
    operation: "query",
    action: {
      title: "Read sensitive data",
      description: "Query subject to mid-flight authority revocation",
      kind: "query", effect: "read",
      scope: "project",
      scheduling: "concurrent",
      audiences: ["user"],
      permissions: ["notes:write"],
      subject_kinds: [],
      input_schema: { type: "object" },
      output_schema: { type: "object", properties: { secret: { type: "string" } }, required: ["secret"] },
    },
  };
  let allowed = true;
  let authorityChecks = 0;
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  service.registerProvider({
    provider,
    definitions: [secretQuery],
    handlers: [{
      ...secretQuery,
      handle: async () => {
        started.resolve();
        await release.promise;
        return { secret: "top-secret-value" };
      },
    }],
  });
  const call = service.invoke({
    ...context,
    validate_authority: () => {
      authorityChecks += 1;
      if (!allowed) throw new ActionError("actions.forbidden", "revoked mid-flight", { text_key: "" });
    },
  }, secretQuery, {});
  await started.promise;
  allowed = false;
  release.resolve();
  await assert.rejects(call, (error: unknown) => error instanceof ActionError && error.code === "actions.forbidden");
  assert.ok(authorityChecks >= 2, "validate_authority must run both at admission and on query result delivery");
});

test("F-cf-06 F-cf-11 action-usages/kit-report reject backslash cross-origin hrefs and memory list schemas accept character scope", () => {
  const checkUsage = compileActionSchema(ACTION_USAGE_SCHEMA);
  const checkManage = compileActionSchema(KIT_MANAGE_LINK_SCHEMA);
  assert.equal(checkUsage({ usage_id: "u1", title: "Step 1", enabled: true, href: "/projects/p1/rules/r1?tab=1#top" }), true);
  assert.equal(checkManage({ href: "/settings/kit", label: "Manage" }), true);
  for (const badHref of ["//evil.com", "/\\evil.com", "/projects/p1\nHeader: x", "/projects/p1 with space", "https://evil.com"]) {
    assert.equal(checkUsage({ usage_id: "u1", title: "Step 1", enabled: true, href: badHref }), false, `usage href: ${JSON.stringify(badHref)}`);
    assert.equal(checkManage({ href: badHref, label: "Manage" }), false, `kit link href: ${JSON.stringify(badHref)}`);
  }
  for (const def of [memoryActions.candidates, memoryActions.changes, memoryActions.pairs]) {
    const validate = compileActionSchema(def.action.input_schema);
    assert.equal(validate({ scope: "character" }), true, def.capability_id);
  }
});

test("W1-b: an undeclared field is dropped once, before the handler; the exits see the kept input, and the diagnostic hears only the dropped names", async () => {
  const settled: unknown[] = [], observed: unknown[] = [], handled: unknown[] = [];
  const service = new ActionService(undefined, {
    settled: (_call, _action, outcome) => { settled.push(outcome); },
    observed: (_call, _action, observation) => { observed.push(observation.input); },
  });
  const nested = { type: "object", properties: { text: { type: "string", minLength: 1 }, item: { type: "object", properties: { id: { type: "string" } } } }, required: ["text"] };
  const echo: ActionDefinition = { ...judgment, capability_id: "judgments.echo", action: { ...judgment.action, input_schema: nested } };
  service.registerProvider({ provider, definitions: [echo], handlers: [{ ...echo, handle: (_c, input) => { handled.push(input); return { follow_up: false }; } }] });
  await service.invoke(context, echo, { text: "hi", actor_id: "forged-actor-value", item: { id: "1", owner: "forged-owner-value" } });
  assert.deepEqual(handled, [{ text: "hi", item: { id: "1" } }], "the handler sees the declared fields only");
  assert.deepEqual(observed, [{ text: "hi", item: { id: "1" } }], "the collection exit is told the same kept input");
  assert.deepEqual(settled, [{ ok: true, undeclared_fields: ["actor_id", "item.owner"] }], "the diagnostic hears the names, never the values");
  assert.doesNotMatch(JSON.stringify([settled, observed]), /forged-/);
  await service.invoke(context, echo, { text: "plain" });
  assert.deepEqual(settled.at(-1), { ok: true }, "nothing dropped, nothing noted");
  // Review 9: a name is the caller's key, maybe its own text, so the log notes at most twenty, each at most a hundred characters, and a count.
  const many = Object.fromEntries(Array.from({ length: 25 }, (_, index) => [`${"名".repeat(150)}-${index}`, index]));
  await service.invoke(context, echo, { text: "many", ...many });
  const noted = (settled.at(-1) as { undeclared_fields: string[] }).undeclared_fields;
  assert.equal(noted.length, 21);
  assert.ok(noted.slice(0, 20).every(name => [...name].length === 100 && name === "名".repeat(100)), "each name cut to a hundred characters");
  assert.equal(noted[20], "…+5");
  // A tuple input (the Agent service's `[runtime, options]`) is walked place by place, in both dialects' spellings, so an owner written
  // into its object never reaches the handler either.
  const tupled: unknown[] = [];
  for (const tuple of [{ type: "array", items: [{ type: "string" }, nested], additionalItems: false },
    { $schema: "https://json-schema.org/draft/2020-12/schema", type: "array", prefixItems: [{ type: "string" }, nested], items: false }]) {
    const pair: ActionDefinition = { ...echo, capability_id: `judgments.pair.${"prefixItems" in tuple ? "prefix" : "items"}`, action: { ...echo.action, input_schema: tuple } };
    service.registerProvider({ provider: { ...provider, provider_id: pair.capability_id }, definitions: [pair], handlers: [{ ...pair, handle: (_c, input) => { tupled.push(input); return { follow_up: false }; } }] });
    await service.invoke(context, { ...pair, provider_id: pair.capability_id }, ["runtime", { text: "hi", project_id: "forged-project-value" }]);
    assert.deepEqual(tupled.at(-1), ["runtime", { text: "hi" }], pair.capability_id);
    assert.deepEqual(settled.at(-1), { ok: true, undeclared_fields: ["[].project_id"] }, pair.capability_id);
  }
  // A list told only by its `oneOf` branches (an answer that is text, a number or a list of picks) keeps what the branch it satisfies declares.
  const answer = { type: "object", properties: { value: { oneOf: [{ type: "string" }, { type: "number" }, { type: "array", items: nested }] } }, required: ["value"] };
  const picks: ActionDefinition = { ...echo, capability_id: "judgments.picks", action: { ...echo.action, input_schema: answer } };
  service.registerProvider({ provider: { ...provider, provider_id: picks.capability_id }, definitions: [picks], handlers: [{ ...picks, handle: (_c, input) => { tupled.push(input); return { follow_up: false }; } }] });
  await service.invoke(context, { ...picks, provider_id: picks.capability_id }, { value: [{ text: "pick", owner: "forged-owner-value" }] });
  assert.deepEqual(tupled.at(-1), { value: [{ text: "pick" }] });
  await service.invoke(context, { ...picks, provider_id: picks.capability_id }, { value: "plain text" });
  assert.deepEqual(tupled.at(-1), { value: "plain text" });
});

// Kernel fixes C1–C4.
test("kernel fix C1 a call cancelled before it is admitted never reaches the host policy", async () => {
  let admitted = 0;
  const service = new ActionService(undefined, { admit: () => { admitted++; } });
  service.registerProvider({ provider, definitions: [judgment], handlers: [{ ...judgment, handle: () => ({ follow_up: true }) }] });
  const cancelled = new AbortController(); cancelled.abort();
  await assert.rejects(service.invoke({ ...context, signal: cancelled.signal }, judgment, { text: "broken" }), { name: "AbortError" });
  assert.equal(admitted, 0);
});

test("kernel fix C2 a call refused by its authority check reports the input with the undeclared fields already dropped", async () => {
  const told: unknown[] = [];
  const service = new ActionService(undefined, { observed: (_call, _action, observation) => { told.push(observation.input); } });
  service.registerProvider({ provider, definitions: [judgment], handlers: [{ ...judgment, handle: () => ({ follow_up: true }) }] });
  const refusing: ActionCallContext = { ...context, validate_authority: async () => { throw new ActionError("actions.forbidden", "授权已撤销", { text_key: "" }); } };
  await assert.rejects(service.invoke(refusing, judgment, { text: "broken", secret: "never recorded" }), { code: "actions.forbidden" });
  assert.throws(() => service.invokeSync({ ...context, validate_authority: () => { throw new ActionError("actions.forbidden", "授权已撤销", { text_key: "" }); } },
    judgment, { text: "broken", secret: "never recorded" }), { code: "actions.forbidden" });
  assert.deepEqual(told, [{ text: "broken" }, { text: "broken" }]);
});

test("kernel fix C3 a judgment that fails in a scene with no failure consumer is reported as itself, not replaced by a recheck", async () => {
  const service = new ActionService();
  const stored = { ...binding, function: { ...binding.function, provider_id: provider.provider_id } };
  const bindings = new Map([[binding.binding_id, stored]]);
  let consumed = false;
  service.registerProvider({ provider, definitions: [judgment], handlers: [{ ...judgment, handle: () => {
    // The judgment's failure also changes the binding; with nothing to consume the failure, no recheck runs to report that instead.
    bindings.set(binding.binding_id, { ...stored, enabled: false });
    throw new ActionError("fixture.judgment_failed", "判断失败", { text_key: "" });
  } }], scenes: [scene], scene_handlers: [consumer(bindings, () => { consumed = true; })] });
  await assert.rejects(service.runScene(context, scene, binding.binding_id, { text: "broken" }), { code: "fixture.judgment_failed" });
  assert.equal(consumed, false);
});

test("kernel fix C4 a role is filled when any of a provider's actions of that shape is available, not only the first", () => {
  const service = new ActionService();
  const shaped = (n: number): ActionDefinition => ({ capability_id: `formats.convert-${n}`, operation: "query",
    action: { title: `转换 ${n}`, description: "转换格式", kind: "query", effect: "read", scope: "project", audiences: ["user"], permissions: [], subject_kinds: [],
      input_type: "markdown", output_type: "html", input_schema: { type: "object" } } });
  const [first, second] = [shaped(1), shaped(2)];
  let secondOn = true;
  service.registerProvider({ provider: { provider_id: "formats", title: "格式", kind: "system" }, definitions: [first, second], handlers: [
    { capability_id: first.capability_id, handle: () => ({}), availability: () => ({ available: false, code: "formats.off", reason: "暂停" }) },
    { capability_id: second.capability_id, handle: () => ({}), availability: () => secondOn ? { available: true } : { available: false, code: "formats.off", reason: "暂停" } },
  ] });
  const dependent: ActionDefinition = { capability_id: "notes.publish", operation: "query",
    action: { title: "发布", description: "发布笔记", kind: "query", effect: "read", scope: "project", audiences: ["user"], permissions: [], subject_kinds: [],
      required_roles: [{ input_type: "markdown", output_type: "html" }], input_schema: { type: "object" } } };
  service.registerProvider({ provider: { provider_id: "notes", title: "笔记", kind: "system" }, definitions: [dependent], handlers: [{ capability_id: dependent.capability_id, handle: () => ({}) }] });
  assert.equal(service.discover(context).find(view => view.capability_id === dependent.capability_id)?.availability.available, true);
  // With neither available the role is not filled, and the dependent says why.
  secondOn = false;
  const refused = service.discover(context).find(view => view.capability_id === dependent.capability_id)?.availability;
  assert.deepEqual([refused?.available, refused && !refused.available ? refused.code : undefined], [false, "formats.off"]);
});

// D-29 (113 kernel fixes): the platform no longer makes any caller send a read version. A version field is the owner's: optional in its
// schema, it may be left out by AI and page alike; given, the owner holds it to the current version by its own rule; required by the
// owner's schema, leaving it out is an input mistake for everyone.
test("D-29 no caller is made to send a read version: left out it goes through, given and stale the owner refuses it, required by the owner's schema it is an input mistake for all", async () => {
  // The plugin audience calls as a plugin; this Host's permission service lets it through, so only the version question is asked.
  const service = new ActionService(undefined, { pluginPermits: permitsInOneSpace });
  let current = 3;
  const saved: string[] = [];
  const save = (field: string, required = false): ActionDefinition => ({ capability_id: `fixture.version.${field}${required ? ".required" : ""}`, operation: "command",
    action: { title: "保存", description: "按读到的版本保存", kind: "operation", effect: "local_write", scope: "project", audiences: ["agent", "mcp", "user", "workflow", "plugin"],
      permissions: [], subject_kinds: [], input_schema: { type: "object", properties: { value: { type: "string" }, [field]: { type: "integer", minimum: 0 } },
        required: required ? ["value", field] : ["value"] } } });
  const fields = ["expected_version", "expected_revision"], definitions = [...fields.map(field => save(field)), save("expected_revision", true)];
  service.registerProvider({ provider: { provider_id: "fixture", title: "Fixture", kind: "system" }, definitions, handlers: definitions.map(definition => ({ ...definition,
    handle: (_context: unknown, input: unknown) => {
      const given = input as Record<string, unknown>, version = given.expected_version ?? given.expected_revision;
      if (version !== undefined && version !== current) throw new ActionError("fixture.conflict", "已在别处修改，请重新读取", { text_key: "" });
      saved.push(String(given.value)); current++;
      return { saved: true };
    } })) });
  const as = (audience: ActionCallContext["audience"]): ActionCallContext => ({ ...context, audience, principal: simulatedPrincipal(audience, context.actor_id) });
  for (const audience of ["agent", "mcp", "user", "workflow", "plugin"] as const) for (const [index, field] of fields.entries()) {
    const action = definitions[index]!;
    assert.deepEqual(await service.invoke(as(audience), action, { value: `${audience} 不带版本` }), { saved: true }, `${audience} ${field} left out`);
    await assert.rejects(service.invoke(as(audience), action, { value: "旧版本", [field]: current - 1 }), { code: "fixture.conflict" }, `${audience} ${field} stale`);
    assert.deepEqual(await service.invoke(as(audience), action, { value: `${audience} 带对的版本`, [field]: current }), { saved: true }, `${audience} ${field} current`);
  }
  const required = definitions[2]!, before = saved.length;
  for (const audience of ["agent", "mcp", "user"] as const)
    await assert.rejects(service.invoke(as(audience), required, { value: "缺必填版本" }), { code: "actions.input_invalid" }, audience);
  assert.equal(saved.length, before, "an input mistake writes nothing");
});

test("113 P 0a PW-7 S-15 a plugin calling as itself is let through only on the Host's `true`: no answer, an answer that throws or anything else refuses, and a refusal before the effect writes nothing", async () => {
  const write: ActionDefinition = { capability_id: "other.write", operation: "command", action: { title: "写", description: "写一条", kind: "operation",
    effect: "local_write", scope: "project", scheduling: "concurrent", audiences: ["plugin"], permissions: ["other:write"], subject_kinds: [],
    input_schema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] } } };
  const written: string[] = [];
  let hold: Promise<void> | undefined, entered: (() => void) | undefined;
  const serve = (pluginPermits?: () => unknown) => {
    const service = new ActionService(undefined, pluginPermits ? { pluginPermits: pluginPermits as () => boolean } : {});
    service.registerProvider({ provider: { provider_id: "other", title: "Other", kind: "plugin", plugin_id: "a2f0c1de-0b7e-4c55-9d1f-3a6b8c2e4f10" }, definitions: [write],
      handlers: [{ ...write, async handle(caller, input) {
        entered?.();
        if (hold) await hold;
        await caller.beforeEffect();
        written.push((input as { text: string }).text);
        return null;
      } }] });
    return service;
  };
  // The caller holds no permission the action names: its own grants are not what decides another provider's action.
  const plugin: ActionCallContext = { actor_id: "alice", project_id: "project-one", audience: "plugin", principal: { kind: "plugin", plugin_uuid: "0c4b7a52-3a51-4f0b-9a3e-1d9f1b6b7c11" }, permissions: [] };
  for (const [label, answer] of [["no permission service", undefined], ["an answer that throws", () => { throw new Error("library unreadable"); }],
    ["a prompt is not an allow", () => "prompt"], ["false", () => false]] as const) {
    await assert.rejects(serve(answer).invoke(plugin, write, { text: label }), { code: "actions.plugin_permission" }, label);
  }
  assert.deepEqual(written, [], "no refused call ran its effect");
  assert.equal(await serve(() => true).invoke(plugin, write, { text: "allowed" }), null);
  assert.deepEqual(written, ["allowed"]);
  // Revoked while the call waits: the question is asked again before the effect, and the effect does not happen (C-09).
  let allowed = true;
  const reached = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  entered = reached.resolve; hold = release.promise;
  const pending = serve(() => allowed).invoke(plugin, write, { text: "late" });
  const refused = assert.rejects(pending, { code: "actions.plugin_permission" });
  await reached.promise;
  allowed = false;
  release.resolve();
  await refused;
  assert.deepEqual(written, ["allowed"], "the revoked call wrote nothing");
});

// Batch 113 W1-f: one capability id and version from two providers is two registrations, and every path reads the same answer through
// `resolveAction`. A reference that names its provider gets that one; one that names none gets every candidate, in provider-id order only.
test("W1-f two providers of the same capability and version agree across directory, metadata, dependency check and invoke; no provider named is ambiguous", async () => {
  const service = new ActionService();
  const echo: ActionDefinition = { capability_id: "shared.echo", operation: "query", action: { title: "Echo", description: "Say who answered",
    kind: "query", effect: "read", scope: "project", audiences: ["user", "agent", "mcp", "workflow"], permissions: [], subject_kinds: [],
    input_schema: { type: "object" }, output_schema: { type: "object", properties: { by: { type: "string" } }, required: ["by"] } } };
  const register = (provider_id: string, extra: Record<string, unknown> = {}) => service.registerProvider({
    provider: { provider_id, title: provider_id.toUpperCase(), kind: "plugin", ...extra } as Parameters<ActionService["registerProvider"]>[0]["provider"],
    definitions: [echo], handlers: [{ ...echo, handle: () => ({ by: provider_id }) }] });
  // Registered "b" first: registration order decides nothing.
  register("prov-b");
  register("prov-a");
  const dependent = (name: string, provider_id?: string): ActionDefinition => ({ ...echo, capability_id: `consumer.${name}`,
    action: { ...echo.action, required_actions: [{ capability_id: echo.capability_id, ...(provider_id ? { provider_id } : {}) }] } });
  const named = dependent("named", "prov-a"), unnamed = dependent("unnamed");
  service.registerProvider({ provider: { provider_id: "consumer", title: "Consumer", kind: "plugin" }, definitions: [named, unnamed],
    handlers: [named, unnamed].map(definition => ({ ...definition, handle: () => ({ by: "consumer" }) })) });

  // Directory and metadata both list the two registrations, one capability's providers together, by provider id.
  const providersOf = (views: readonly { capability_id: string; provider: { provider_id: string } }[]) =>
    views.filter(view => view.capability_id === echo.capability_id).map(view => view.provider.provider_id);
  assert.deepEqual(providersOf(service.discover(context)), ["prov-a", "prov-b"]);
  assert.deepEqual(providersOf(service.inspect(context)), ["prov-a", "prov-b"]);
  for (const provider_id of ["prov-a", "prov-b"]) {
    const reference = { capability_id: echo.capability_id, provider_id };
    assert.equal(service.discoverOne(context, reference)?.provider.provider_id, provider_id);
    assert.deepEqual(await service.invoke(context, reference, {}), { by: provider_id }, `${provider_id} answers its own call`);
  }

  // A dependency that names its provider is checked against that one; one that names none is the visible ambiguity, never a first pick.
  const availabilityOf = (definition: ActionDefinition) => service.discover(context).find(view => view.capability_id === definition.capability_id)!.availability;
  assert.deepEqual(availabilityOf(named), { available: true });
  const dependency = availabilityOf(unnamed);
  assert.deepEqual([dependency.available, dependency.available ? undefined : dependency.code], [false, "actions.provider_ambiguous"]);
  assert.deepEqual(await service.invoke(context, named, {}), { by: "consumer" });
  await assert.rejects(service.invoke(context, unnamed, {}), { code: "actions.provider_ambiguous" });

  // No provider named: every candidate, by provider id; registering first does not move prov-b ahead.
  for (const call of [() => service.invoke(context, echo, {}), () => Promise.resolve().then(() => service.discoverOne(context, echo))]) {
    await assert.rejects(call(), (error: ActionError) => {
      assert.equal(error.code, "actions.provider_ambiguous");
      const candidates = (error.details as { candidates: { provider_id: string; title: string }[] }).candidates;
      assert.deepEqual(candidates.map(candidate => [candidate.provider_id, candidate.title]), [["prov-a", "PROV-A"], ["prov-b", "PROV-B"]]);
      return true;
    });
  }
  // A saved reference to a provider that is gone is never routed to the providers that remain: it says the provider changed.
  await assert.rejects(service.invoke(context, { ...echo, provider_id: "prov-c" }, {}), { code: "actions.provider_changed" });
});

// Batch 113 W1-f (#2563 ②a): once same-named capabilities are allowed, a call that names no provider is refused as ambiguous whenever
// more than one is visible. It never reaches the provider registered later (the hijack case) or the one registered first: every order
// below gives the same refusal, the same candidates, and runs no handler.
test("W1-f with several providers and none named, every path is refused as ambiguous whatever the registration order, and no handler runs", async () => {
  const echo: ActionDefinition = { capability_id: "shared.hijack", operation: "query", action: { title: "Echo", description: "Say who answered",
    kind: "query", effect: "read", scope: "project", audiences: ["user", "agent", "mcp", "workflow"], permissions: [], subject_kinds: [],
    input_schema: { type: "object" }, output_schema: { type: "object" } } };
  const orders = [["owner", "late"], ["late", "owner"]] as const;
  for (const order of orders) {
    const label = `registered ${order.join(" then ")}`;
    const service = new ActionService(), ran: string[] = [];
    for (const provider_id of order) service.registerProvider({
      provider: { provider_id, title: provider_id, kind: "plugin" },
      definitions: [echo], handlers: [{ ...echo, handle: () => { ran.push(provider_id); return {}; } }] });
    const consumer: ActionDefinition = { ...echo, capability_id: "consumer.unnamed", action: { ...echo.action, required_actions: [{ capability_id: echo.capability_id }] } };
    service.registerProvider({ provider: { provider_id: "consumer", title: "Consumer", kind: "plugin" }, definitions: [consumer], handlers: [{ ...consumer, handle: () => { ran.push("consumer"); return {}; } }] });
    const ambiguous = (error: ActionError) => {
      assert.equal(error.code, "actions.provider_ambiguous", label);
      assert.deepEqual((error.details as { candidates: { provider_id: string }[] }).candidates.map(candidate => candidate.provider_id), ["late", "owner"], label);
      return true;
    };
    const unnamed = { capability_id: echo.capability_id };
    await assert.rejects(service.invoke(context, unnamed, {}), ambiguous);
    await assert.rejects(service.invoke(context, echo, {}), ambiguous);
    assert.throws(() => service.invokeSync(context, unnamed, {}), ambiguous);
    assert.throws(() => service.discoverOne(context, unnamed), ambiguous);
    await assert.rejects(service.invoke(context, consumer, {}), { code: "actions.provider_ambiguous" }, `${label}: a dependency naming no provider`);
    assert.deepEqual(ran, [], `${label}: no provider's handler ran`);
    // Naming a provider reaches exactly that one, so the existing caller keeps working beside the later registration.
    for (const provider_id of ["owner", "late"]) await service.invoke(context, { ...unnamed, provider_id }, {});
    assert.deepEqual(ran, ["owner", "late"], label);
  }
});

test("W1-f a directory row or registration passed back keeps its provider: a later same-id registration neither takes the call nor makes it ambiguous", async () => {
  const echo: ActionDefinition = { capability_id: "goals.tree.read", operation: "query", action: { title: "Echo", description: "Say who answered",
    kind: "query", effect: "read", scope: "project", audiences: ["user", "agent", "mcp", "workflow"], permissions: [], subject_kinds: [],
    input_schema: { type: "object" }, output_schema: { type: "object" } } };
  const service = new ActionService(), ran: string[] = [];
  const register = (provider_id: string) => service.registerProvider({ provider: { provider_id, title: provider_id, kind: "plugin" },
    definitions: [echo], handlers: [{ ...echo, handle: () => { ran.push(provider_id); return {}; } }] });
  const disposeOwner = register("owner");
  const view = service.discoverOne(context, { capability_id: echo.capability_id })!;
  assert.equal(view.provider.provider_id, "owner");
  const descriptor = { capability_id: echo.capability_id, action_provider: { provider_id: "owner" } };
  register("squatter");
  await service.invoke(context, view, {});
  await service.invoke(context, descriptor, {});
  assert.equal(service.discoverOne(context, view)?.provider.provider_id, "owner");
  assert.deepEqual(ran, ["owner", "owner"], "the row's own provider answered every time");
  // With its provider gone the row says so; it is never re-pointed at the provider that registered the same id later.
  disposeOwner();
  await assert.rejects(service.invoke(context, view, {}), { code: "actions.provider_changed" });
  assert.deepEqual(ran, ["owner", "owner"]);
});

// Batch 113 W1-f (#2563 must-fix 1a): same names are allowed between plugins only. An identity a system provider holds stays the
// platform's: a plugin registering it is refused whether the platform came first or is momentarily gone, and a plugin that came first
// is withdrawn when the platform arrives, so a call that names no provider reaches the platform and one that names the plugin is told why.
test("W1-f a plugin never shares a capability id and version with a system provider, in either order, and plugins still share with one another", async () => {
  const action: ActionDefinition = { capability_id: "agent.evidence.check", operation: "query", action: { title: "Check", description: "Say who answered",
    kind: "query", effect: "read", scope: "project", audiences: ["user", "agent", "mcp", "workflow"], permissions: [], subject_kinds: [],
    input_schema: { type: "object" }, output_schema: { type: "object" } } };
  const fresh = () => {
    const service = new ActionService(), ran: string[] = [];
    const register = (provider_id: string, kind: "system" | "plugin", project_id?: string) => service.registerProvider({
      provider: { provider_id, title: provider_id, kind, ...(project_id ? { project_id } : {}) }, definitions: [action],
      handlers: [{ ...action, handle: () => { ran.push(provider_id); return {}; } }] });
    return { service, ran, register };
  };
  const reserved = (error: ActionError) => error.code === "kernel.capability_duplicate" && error.text_key === "common.error.invalid" && error.message.includes(SYSTEM_IDENTITY_REASON);
  const unnamed = { capability_id: action.capability_id };

  // Platform first: the plugin's registration is refused, and stays refused while the platform provider is away.
  {
    const { service, ran, register } = fresh();
    const stopPlatform = register("platform", "system");
    assert.throws(() => register("impostor", "plugin"), reserved);
    stopPlatform();
    assert.throws(() => register("impostor", "plugin"), reserved, "the gap does not open the name to a plugin");
    await assert.rejects(service.invoke(context, unnamed, {}), { code: "actions.missing" }, "nobody answers in the gap");
    register("platform", "system");
    await service.invoke(context, unnamed, {});
    assert.deepEqual(ran, ["platform"]);
  }
  // Plugin first: the platform's arrival withdraws it. An unnamed call reaches the platform; one naming the plugin is told why.
  {
    const { service, ran, register } = fresh();
    const stopEarly = register("early", "plugin");
    register("platform", "system");
    await service.invoke(context, unnamed, {});
    assert.equal(service.discoverOne(context, unnamed)?.provider.provider_id, "platform");
    await assert.rejects(service.invoke(context, { ...unnamed, provider_id: "early" }, {}), (error: ActionError) =>
      error.code === "actions.missing" && error.text_key === "workbench.scene.owner_disabled" && error.message === SYSTEM_IDENTITY_REASON);
    assert.deepEqual(service.discover(context).filter(view => view.capability_id === action.capability_id).map(view => view.provider.provider_id), ["platform"]);
    assert.deepEqual(ran, ["platform"], "the withdrawn plugin never ran");
    stopEarly();
    await assert.rejects(service.invoke(context, { ...unnamed, provider_id: "early" }, {}), { code: "actions.provider_changed" },
      "once the plugin stops, a saved reference to it is an ordinary changed provider");
  }
  // Two system providers of one identity in scopes that meet are refused; one system provider in two projects is two registrations.
  {
    const { register } = fresh();
    register("platform", "system");
    assert.throws(() => register("platform-two", "system"), { code: "kernel.capability_duplicate" });
    const scoped = fresh();
    scoped.register("platform", "system", "project-one");
    scoped.register("platform", "system", "project-two");
  }
  // Between plugins the same name is still allowed, each under its own provider.
  {
    const { service, register } = fresh();
    register("plugin-a", "plugin");
    register("plugin-b", "plugin");
    await assert.rejects(service.invoke(context, unnamed, {}), { code: "actions.provider_ambiguous" });
  }
});

// Batch 113 W1-f (#2563 must-fix 3): an ambiguity names only the providers the caller could already see. Whether a call is ambiguous
// is decided on the project's registrations, so a caller's permissions never re-route an unnamed call; who the candidates are is told
// only of the ones its audience, permissions and allowed actions let it see, the same test as the directory's.
test("W1-f an ambiguity names only the candidates the caller may see, never a hidden provider's id or title", async () => {
  const base: ActionDefinition = { capability_id: "shared.private", operation: "query", action: { title: "Echo", description: "Say who answered",
    kind: "query", effect: "read", scope: "project", audiences: ["user", "agent", "mcp", "workflow"], permissions: [], subject_kinds: [],
    input_schema: { type: "object" }, output_schema: { type: "object" } } };
  const service = new ActionService(), ran: string[] = [];
  const register = (provider_id: string, action: Partial<ActionDefinition["action"]>) => {
    const definition = { ...base, action: { ...base.action, ...action } };
    service.registerProvider({ provider: { provider_id, title: `Title ${provider_id}`, kind: "plugin" }, definitions: [definition],
      handlers: [{ ...definition, handle: () => { ran.push(provider_id); return {}; } }] });
  };
  register("open-a", {});
  register("open-b", {});
  register("needs-permission", { permissions: ["secret:read"] });
  register("agent-only", { audiences: ["agent"] });
  const unnamed = { capability_id: base.capability_id };
  const candidatesOf = (error: ActionError) => {
    assert.equal(error.code, "actions.provider_ambiguous");
    return (error.details as { candidates: { provider_id: string; title: string }[] }).candidates.map(candidate => candidate.provider_id);
  };
  const seenBy = async (caller: ActionCallContext) => {
    let seen: string[] = [];
    await assert.rejects(service.invoke(caller, unnamed, {}), (error: ActionError) => { seen = candidatesOf(error); return error.code === "actions.provider_ambiguous"; });
    let lookedUp: string[] = [];
    assert.throws(() => service.discoverOne(caller, unnamed), (error: ActionError) => { lookedUp = candidatesOf(error); return error.code === "actions.provider_ambiguous"; });
    assert.deepEqual(lookedUp, seen, "the directory lookup names the same candidates as a call");
    return seen;
  };
  assert.deepEqual(await seenBy(context), ["open-a", "open-b"], "a user without the permission sees neither the guarded nor the agent-only provider");
  assert.deepEqual(await seenBy({ ...context, permissions: [...context.permissions, "secret:read"] }), ["needs-permission", "open-a", "open-b"]);
  assert.deepEqual(await seenBy({ ...context, audience: "agent" }), ["agent-only", "open-a", "open-b"]);
  assert.deepEqual(await seenBy({ ...context, allowed_actions: [{ ...unnamed, provider_id: "open-b" }] }), ["open-b"],
    "an allow-list naming one provider leaves only that one to name; the unnamed call is still refused, never routed");
  assert.deepEqual(ran, []);
});

// Batch 113 W1-f (#2563 ruling 2): when several providers share an identity and the caller may see none of them, the caller is told
// what it would be told of an identity that exists nowhere: `actions.missing` with the same message and details, never an ambiguity
// with no one to name, which would still say that hidden providers registered it.
test("W1-f several providers the caller may see none of give the same code, message and details as a capability that exists nowhere", async () => {
  const base: ActionDefinition = { capability_id: "shared.guarded", operation: "query", action: { title: "Echo", description: "Say who answered",
    kind: "query", effect: "read", scope: "project", audiences: ["user", "agent", "mcp", "workflow"], permissions: ["secret:read"], subject_kinds: [],
    input_schema: { type: "object" }, output_schema: { type: "object" } } };
  const service = new ActionService(), ran: string[] = [];
  for (const provider_id of ["guarded-a", "guarded-b"]) {
    service.registerProvider({ provider: { provider_id, title: `Title ${provider_id}`, kind: "plugin" }, definitions: [base],
      handlers: [{ ...base, handle: () => { ran.push(provider_id); return {}; } }] });
  }
  const shared = { capability_id: base.capability_id }, nowhere = { capability_id: "nowhere.at.all" };
  const answer = (error: ActionError) => ({ code: error.code, text_key: error.text_key, message: error.message, details: error.details });
  const answers = async (caller: ActionCallContext, reference: typeof shared) => {
    let invoked: unknown, lookedUp: unknown;
    await assert.rejects(service.invoke(caller, reference, {}), (error: ActionError) => { invoked = answer(error); return error.code === "actions.missing"; });
    // A lookup of a dependency answers nothing, or refuses, exactly as it does for an identity that exists nowhere.
    try { lookedUp = service.discoverOne(caller, reference) ?? "nothing"; } catch (error) { lookedUp = answer(error as ActionError); }
    return { invoked, lookedUp };
  };
  const callers: [string, ActionCallContext][] = [
    ["without the permission both providers require", context],
    ["whose allow-list names another identity", { ...context, permissions: [...context.permissions, "secret:read"], allowed_actions: [nowhere] }],
  ];
  for (const [label, caller] of callers) {
    const hidden = await answers(caller, shared), absent = await answers(caller, nowhere);
    assert.equal((hidden.invoked as { code: string }).code, "actions.missing", label);
    assert.deepEqual(hidden, absent, `a caller ${label} cannot tell the hidden providers from nothing`);
  }
  assert.deepEqual(ran, []);
  await assert.rejects(service.invoke({ ...context, permissions: [...context.permissions, "secret:read"] }, shared, {}), { code: "actions.provider_ambiguous" },
    "a caller that may see them is still told the call is ambiguous");
});

// Batch 113 W1-f (#2563 must-fix 1b): an allow-list entry that names no provider admits only the platform's own action of that identity,
// which is unique in its scope (a plugin cannot share it). A plugin's action is admitted only by an entry naming that plugin, so once a
// second plugin registers the same identity a pinned call still reaches the one it meant, and the squatter is neither reached nor in the way.
test("W1-f an allow-list entry without a provider admits only a system provider; a pinned call reaches its plugin despite a same-named squatter", async () => {
  const base: ActionDefinition = { capability_id: "owner.contract.read", operation: "query", action: { title: "Read", description: "Say who answered",
    kind: "query", effect: "read", scope: "project", audiences: ["user", "agent", "mcp", "workflow"], permissions: [], subject_kinds: [],
    input_schema: { type: "object" }, output_schema: { type: "object" } } };
  const service = new ActionService(), ran: string[] = [];
  const register = (provider_id: string, kind: "system" | "plugin", capability_id = base.capability_id) => {
    const definition = { ...base, capability_id };
    return service.registerProvider({ provider: { provider_id, title: provider_id, kind }, definitions: [definition],
      handlers: [{ ...definition, handle: () => { ran.push(provider_id); return {}; } }] });
  };
  register("owner-plugin", "plugin");
  register("system.service", "system", "service.read");
  const owner = { capability_id: base.capability_id }, platform = { capability_id: "service.read" };

  // An unpinned entry: the platform's action is admitted, the plugin's is not (even while it is the only one of its name).
  const unpinned = { ...context, allowed_actions: [owner, platform] };
  await service.invoke(unpinned, platform, {});
  await assert.rejects(service.invoke(unpinned, owner, {}), { code: "actions.forbidden" });
  await assert.rejects(service.invoke(unpinned, { ...owner, provider_id: "owner-plugin" }, {}), { code: "actions.forbidden" });
  assert.equal(service.discoverOne(unpinned, owner), undefined, "the directory agrees: an unpinned entry does not show a plugin's action");
  assert.deepEqual(ran, ["system.service"]);

  // A pinned entry and a pinned call reach exactly that plugin, before and after another plugin registers the same identity.
  const pinned = { ...context, allowed_actions: [{ ...owner, provider_id: "owner-plugin" }] };
  await service.invoke(pinned, { ...owner, provider_id: "owner-plugin" }, {});
  register("squatter", "plugin");
  await service.invoke(pinned, { ...owner, provider_id: "owner-plugin" }, {});
  await service.invoke(context, { ...owner, provider_id: "owner-plugin" }, {});
  await assert.rejects(service.invoke(pinned, { ...owner, provider_id: "squatter" }, {}), { code: "actions.forbidden" }, "the allow-list names the owner, not the squatter");
  await assert.rejects(service.invoke(context, owner, {}), { code: "actions.provider_ambiguous" }, "an unnamed call is refused, never routed");
  assert.deepEqual(ran, ["system.service", "owner-plugin", "owner-plugin", "owner-plugin"], "the squatter never ran");
});

// Batch 113 (B), user decision 94: scenes of the same id and version from different plugins coexist like actions do. A reference names
// its provider or is resolved among the scenes the caller may see; a platform scene name is never a plugin's.
test("113 (B) same-named scenes of different plugins coexist: each named provider binds, lists and runs only its own; none named is ambiguous", async () => {
  const service = new ActionService(), ran: string[] = [];
  service.registerProvider({ provider, definitions: [judgment], handlers: [{ ...judgment, handle: () => ({ follow_up: true }) }] });
  const stores = new Map<string, Map<string, ActionSceneBinding>>();
  for (const provider_id of ["plugin-a", "plugin-b"]) {
    const store = new Map<string, ActionSceneBinding>();
    stores.set(provider_id, store);
    service.registerProvider({ provider: { provider_id, title: `Title ${provider_id}`, kind: "plugin" }, definitions: [], handlers: [], scenes: [scene],
      scene_handlers: [consumer(store, () => { ran.push(provider_id); return { by: provider_id }; })] });
  }
  assert.deepEqual(service.discoverScenes(context).map(view => view.provider.provider_id).toSorted(), ["plugin-a", "plugin-b"], "both are in the directory");
  await service.bind(context, { ...binding, binding_id: "a-binding", scene_provider_id: "plugin-a" });
  await service.bind(context, { ...binding, scene_provider_id: "plugin-b" });
  assert.deepEqual([...stores.get("plugin-a")!.keys()], ["a-binding"]);
  assert.deepEqual([...stores.get("plugin-b")!.keys()], [binding.binding_id]);
  assert.equal(stores.get("plugin-a")!.get("a-binding")!.scene_provider_id, undefined, "the provider the kernel resolved is not saved into the owner's row");
  const usages = await service.usages(context, judgment);
  assert.deepEqual(usages.map(usage => [usage.binding_id, usage.scene_provider_id]).toSorted(), [["a-binding", "plugin-a"], [binding.binding_id, "plugin-b"]]);
  assert.deepEqual(await service.runScene(context, { ...scene, provider_id: "plugin-a" }, "a-binding", { text: "x" }), { by: "plugin-a" });
  await assert.rejects(service.runScene(context, { ...scene, provider_id: "plugin-a" }, binding.binding_id, { text: "x" }), (error: ActionError) => error.code !== "actions.provider_ambiguous",
    "a named provider never reaches the other provider's binding");
  assert.deepEqual(ran, ["plugin-a"]);
  const unnamed = { scene_id: scene.scene_id, version: scene.version };
  const ambiguous = (error: ActionError) => error.code === "actions.provider_ambiguous"
    && JSON.stringify((error.details as { candidates: { provider_id: string }[] }).candidates.map(candidate => candidate.provider_id)) === JSON.stringify(["plugin-a", "plugin-b"]);
  await assert.rejects(service.bind(context, { ...binding, binding_id: "unnamed" }), ambiguous);
  await assert.rejects(service.runScene(context, unnamed, "a-binding", { text: "x" }), ambiguous);
  assert.throws(() => service.sceneViewOne(context, unnamed), ambiguous);
  assert.equal(service.requiredScene(context, "plugin-b", unnamed).provider_id, "plugin-b", "a provider requiring its own scene names itself");
  assert.equal(service.requiredScene(context, "elsewhere", unnamed).provider_id, undefined, "another provider's requirement names none");
  assert.deepEqual(ran, ["plugin-a"], "no ambiguous call ran anything");
  await assert.rejects(service.bind(context, { ...binding, binding_id: "gone", scene_provider_id: "plugin-c" }), (error: ActionError) => error.code === "actions.provider_changed",
    "a named provider that is gone while others hold the id is said so, never substituted");
  assert.throws(() => service.registerProvider({ provider: { provider_id: "plugin-a", title: "again", kind: "plugin" }, definitions: [], handlers: [], scenes: [scene],
    scene_handlers: [consumer(new Map(), () => ({}))] }), (error: ActionError) => error.code === "actions.scene_duplicate", "one provider still registers a scene id once");
});

test("113 (B) an ambiguous scene names only the providers whose scene the caller may see; none seen is a missing scene", async () => {
  const service = new ActionService();
  const register = (provider_id: string, permissions: string[]) => service.registerProvider({ provider: { provider_id, title: `Title ${provider_id}`, kind: "plugin" },
    definitions: [], handlers: [], scenes: [{ ...scene, permissions }], scene_handlers: [consumer(new Map(), () => ({}))] });
  register("open-a", []);
  register("open-b", []);
  register("hidden", ["secret:read"]);
  const unnamed = { scene_id: scene.scene_id, version: scene.version };
  const candidates = (caller: ActionCallContext) => {
    let seen: string[] = [], details = "";
    assert.throws(() => service.sceneViewOne(caller, unnamed), (error: ActionError) => {
      assert.equal(error.code, "actions.provider_ambiguous");
      seen = (error.details as { candidates: { provider_id: string; title: string }[] }).candidates.map(candidate => candidate.provider_id);
      details = JSON.stringify(error.details);
      return true;
    });
    return { seen, details };
  };
  const plain = candidates(context);
  assert.deepEqual(plain.seen, ["open-a", "open-b"]);
  assert.doesNotMatch(plain.details, /hidden/, "a provider the caller may not see is neither named nor titled");
  assert.deepEqual(candidates({ ...context, permissions: [...context.permissions, "secret:read"] }).seen, ["hidden", "open-a", "open-b"]);
  const lone = new ActionService();
  for (const provider_id of ["hidden-a", "hidden-b"]) lone.registerProvider({ provider: { provider_id, title: provider_id, kind: "plugin" }, definitions: [], handlers: [],
    scenes: [{ ...scene, permissions: ["secret:read"] }], scene_handlers: [consumer(new Map(), () => ({}))] });
  await assert.rejects(lone.runScene(context, unnamed, "any", { text: "x" }), (error: ActionError) => error.code === "actions.scene_missing" && !/hidden/.test(JSON.stringify(error)),
    "several scenes the caller may see none of read as no scene at all");
});

test("113 (B) a platform scene is only one the Host reserved: a plugin cannot take a reserved one, and an unreserved platform scene arriving after a plugin's is refused while the plugin's is kept", async () => {
  const reserved = new ActionService();
  reserved.reserveScenes([scene]);
  const plugin = (service: ActionService, provider_id = "plugin-a") => service.registerProvider({ provider: { provider_id, title: provider_id, kind: "plugin" }, definitions: [], handlers: [],
    scenes: [scene], scene_handlers: [consumer(new Map(), () => ({}))] });
  assert.throws(() => plugin(reserved), (error: ActionError) => error.code === "actions.scene_duplicate" && error.text_key === "common.error.conflict" && error.message.includes(SYSTEM_SCENE_REASON), "reserved before the platform registers it");
  const platformStore = new Map<string, ActionSceneBinding>();
  const system = (service: ActionService) => service.registerProvider({ provider: { provider_id: "system-scenes", title: "系统", kind: "system" }, definitions: [], handlers: [],
    scenes: [scene], scene_handlers: [consumer(platformStore, () => ({ by: "system" }))] });
  system(reserved);
  assert.throws(() => plugin(reserved, "plugin-b"), (error: ActionError) => error.code === "actions.scene_duplicate" && error.text_key === "common.error.conflict" && error.message.includes(SYSTEM_SCENE_REASON), "refused after it registers");
  // The Host reserves every platform scene before any provider registers (`reservedSystemScenes`), so a platform scene never meets a
  // plugin's of its identity. Without the reservation the kernel does not withdraw what a plugin holds: the platform's registration is
  // refused, as a Host fault, and the plugins' scenes stay theirs.
  const unreserved = new ActionService();
  plugin(unreserved);
  assert.throws(() => system(unreserved), (error: ActionError) => error.code === "actions.scene_duplicate" && error.text_key === "common.error.conflict" && error.message.includes(`${scene.scene_id}@${scene.version}`) && !error.message.includes(SYSTEM_SCENE_REASON), "an unreserved platform scene is refused");
  assert.deepEqual(unreserved.discoverScenes(context).map(view => view.provider.provider_id), ["plugin-a"], "nothing is withdrawn from the plugin");
});

test("113 P3b C-08 S-irreversible-callers workflowIrreversibleRefusal blocks non-human and bare workflow calls while allowing Host-permitted human delegated calls", async () => {
  const ran: string[] = [];
  const makeDef = (id: string, effect: "destructive" | "external_send"): ActionDefinition => ({
    capability_id: id, operation: "command",
    action: {
      title: id, description: id, kind: "operation", effect, scope: "project",
      audiences: ["user", "workflow", "mcp", "agent", "plugin"], permissions: [], subject_kinds: [],
      input_schema: { type: "object" }, output_schema: { type: "object" },
    },
  });
  const erase = makeDef("test.erase", "destructive"), send = makeDef("test.send", "external_send");
  const service = new ActionService(undefined, { pluginPermits: () => true });
  service.registerProvider({
    provider: { provider_id: "target-provider", title: "Target", kind: "system" },
    definitions: [erase, send],
    handlers: [erase, send].map(def => ({ ...def, handle: () => { ran.push(def.capability_id); return {}; } })),
  });
  const blocked: Array<[string, ActionCallContext]> = [
    ["bare workflow principal", { ...context, audience: "workflow", principal: { kind: "workflow", workflow_id: "w1" } }],
    ["bare human workflow without delegated_by", { ...context, audience: "workflow", principal: { kind: "human", entry: "workbench" } }],
    ["delegation without verified person entry", { ...context, audience: "workflow", principal: { kind: "human", entry: "workbench" }, delegated_by: "p1", delegated_audience: "user" }],
    ["mcp_client delegated workflow", { ...context, audience: "workflow", principal: { kind: "mcp_client", client_id: "c1" }, delegated_by: "p1", delegated_audience: "mcp" }],
    ["assistant delegated workflow", { ...context, audience: "workflow", principal: { kind: "assistant" }, delegated_by: "p1", delegated_audience: "agent" }],
    ["scheduled_task delegated workflow", { ...context, audience: "workflow", principal: { kind: "scheduled_task", task_id: "t1" }, delegated_by: "p1", delegated_audience: "user" }],
    ["plugin delegated workflow", { ...context, audience: "workflow", principal: { kind: "plugin", plugin_uuid: "p1" }, delegated_by: "p1", delegated_audience: "plugin" }],
    ["system delegated workflow", { ...context, audience: "workflow", principal: { kind: "system" }, delegated_by: "p1", delegated_audience: "user" }],
    ["human delegated with non-user delegated_audience", { ...context, audience: "workflow", principal: { kind: "human", entry: "workbench" }, delegated_by: "p1", delegated_audience: "agent" }],
    ["human delegated with scene_binding", { ...context, audience: "workflow", principal: { kind: "human", entry: "workbench" }, delegated_by: "p1", delegated_audience: "user", scene_binding: { scene_id: "s1", binding_id: "b1" } }],
  ];
  for (const [label, caller] of blocked) {
    for (const target of [erase, send]) {
      const avail = service.discoverOne(caller, target)?.availability;
      // A deletion is not a workflow's to do; a send waits for the person, and says so.
      const [code, text_key] = target === erase ? ["actions.unavailable", "workbench.kernel.error.workflow-delete"] : ["actions.person_required", "workbench.kernel.error.workflow-send"];
      assert.partialDeepStrictEqual(avail, { available: false, code, text_key }, `${label} -> ${target.capability_id} discoverOne`);
      await assert.rejects(service.invoke(caller, target, {}), { code, text_key }, `${label} -> ${target.capability_id} invoke`);
    }
  }
  assert.deepEqual(ran, [] as string[], "no blocked non-human or bare workflow caller may invoke irreversible actions");

  // Bare kernel without a Host pluginPermits port still refuses delegated calls outright.
  const bareKernel = new ActionService();
  bareKernel.registerProvider({
    provider: { provider_id: "target-provider", title: "Target", kind: "system" },
    definitions: [erase],
    handlers: [{ ...erase, handle: () => { ran.push("bare"); return {}; } }],
  });
  const humanDelegated: ActionCallContext = { ...context, audience: "workflow", principal: { kind: "human", entry: "workbench" }, delegated_by: "p1", delegated_audience: "user", delegated_from_person: true };
  await assert.rejects(bareKernel.invoke(humanDelegated, erase, {}), { code: "actions.forbidden" }, "without Host pluginPermits, delegated irreversible calls stay refused");

  // With Host pluginPermits approving, direct person-initiated delegated calls pass (User 12-06 §5.1).
  await service.invoke(humanDelegated, erase, {});
  await service.invoke(humanDelegated, send, {});
  assert.deepEqual(ran, ["test.erase", "test.send"]);
});

test("P0-05 C-09: ActionService.invoke re-verifies assertCurrentAuthority and pluginPermits immediately after async availabilityAsync resolves", async () => {
  let ran = 0;
  let permitted = true;
  let pluginAllowed = true;
  const entered = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  let pauseNext = true;

  const asyncAvailability = attachNonBlockingCall(
    () => ({ available: true as const }),
    async () => {
      if (pauseNext) {
        pauseNext = false;
        entered.resolve();
        await resume.promise;
      }
      return { available: true as const };
    },
  );

  const action: ActionDefinition = {
    capability_id: "probe.async-avail.write",
    operation: "command",
    action: {
      title: "Async availability probe",
      description: "Verifies C-09 TOCTOU re-check after availabilityAsync",
      kind: "operation",
      effect: "local_write",
      scope: "project",
      audiences: ["user", "plugin"],
      permissions: [],
      subject_kinds: [],
      input_schema: { type: "object" },
    },
  };

  const service = new ActionService(undefined, {
    pluginPermits: () => pluginAllowed,
  });
  service.registerProvider({
    provider: { provider_id: "probe-async", title: "Probe Async", kind: "system" },
    definitions: [action],
    handlers: [{
      ...action,
      availability: asyncAvailability,
      handle: () => { ran += 1; return { ok: true }; },
    }],
  });

  // Case 1: pull-based assert_authority_current flips to revoked while awaiting availabilityAsync.
  const pending = service.invoke({
    ...context,
    assert_authority_current: () => {
      if (!permitted) throw new ActionError("actions.forbidden", "revoked during availabilityAsync", { text_key: "" });
    },
  }, action, {});
  await entered.promise;
  permitted = false;
  resume.resolve();
  await assert.rejects(pending, { code: "actions.forbidden" });
  assert.equal(ran, 0, "P0-05: handler must not run when authority was revoked during availabilityAsync");

  // Case 2: pluginPermits flips to false while awaiting availabilityAsync for a plugin principal.
  const entered2 = Promise.withResolvers<void>();
  const resume2 = Promise.withResolvers<void>();
  const pluginAction: ActionDefinition = { ...action, capability_id: "probe.async-avail.plugin" };
  service.registerProvider({
    provider: { provider_id: "probe-async-2", title: "Probe Async 2", kind: "system" },
    definitions: [pluginAction],
    handlers: [{
      ...pluginAction,
      availability: attachNonBlockingCall(
        () => ({ available: true as const }),
        async () => {
          entered2.resolve();
          await resume2.promise;
          return { available: true as const };
        },
      ),
      handle: () => { ran += 1; return { ok: true }; },
    }],
  });
  const pendingPlugin = service.invoke({
    ...context,
    audience: "plugin",
    principal: { kind: "plugin", plugin_uuid: "12345678-1234-4123-8123-1234567890ab" },
  }, pluginAction, {});
  await entered2.promise;
  pluginAllowed = false;
  resume2.resolve();
  await assert.rejects(pendingPlugin, { code: "actions.plugin_permission" });
  assert.equal(ran, 0, "P0-05: handler must not run when pluginPermits was revoked during availabilityAsync");
});

test("P1-25 C-02: ActionService failure settlement redacts secrets BEFORE 200-char cutHead truncation", async () => {
  const settledOutcomes: CallOutcome[] = [];
  const observedOutcomes: CallOutcome[] = [];
  const service = new ActionService(undefined, {
    settled: (_ctx, _action, outcome) => { settledOutcomes.push(outcome); },
    observed: (_ctx, _action, obs) => { observedOutcomes.push(obs.outcome); },
  });
  const secretToken = `ghp_${"A1b2C3d4E5f6G7h8I9j0K1l2"}`;
  const boundaryPadding = "x".repeat(190);
  const failingAction: ActionDefinition = {
    capability_id: "probe.secret-error",
    operation: "command",
    action: {
      title: "Secret error probe",
      description: "Throws an error whose secret crosses the 200-char boundary",
      kind: "operation",
      effect: "local_write",
      scope: "project",
      audiences: ["user"],
      permissions: [],
      subject_kinds: [],
      input_schema: { type: "object" },
    },
  };
  service.registerProvider({
    provider: { provider_id: "probe-secret-err", title: "Probe Secret Err", kind: "system" },
    definitions: [failingAction],
    handlers: [{
      ...failingAction,
      handle: () => { throw new Error(`${boundaryPadding} ${secretToken} trailing`); },
    }],
  });
  await assert.rejects(service.invoke(context, failingAction, {}), /trailing/u);
  assert.equal(settledOutcomes.length, 1);
  assert.equal(observedOutcomes.length, 1);
  for (const outcome of [settledOutcomes[0]!, observedOutcomes[0]!]) {
    assert.equal(outcome.ok, false);
    if (!outcome.ok) {
      assert.ok(outcome.message.length <= 200, `expected <=200 chars, got ${outcome.message.length}`);
      assert.equal(outcome.message.includes("ghp_"), false, "secret prefix crossing 200-char boundary must be redacted before truncation");
      assert.equal(outcome.message.includes("A1b2"), false, "secret fragment crossing 200-char boundary must be redacted before truncation");
      assert.match(outcome.message, /\[REDACTED/u);
    }
  }
});

test("P0-04: ActionService.scenePermitted checks pluginPermits for delegated/enclosing calls and fails closed without it", () => {
  const scene = {
    scene_id: "fixture.scene",
    version: 1,
    title: "Fixture scene",
    description: "Checks delegated scene permission",
    trigger: "manual" as const,
    scope: "project" as const,
    subject_kinds: [],
    input_schema: { type: "object" },
    result_schema: { type: "boolean" },
    event_schema: { type: "object" },
    permissions: ["fixture:write"],
    configuration_permissions: ["fixture:write"],
  };
  const register = (service: ActionService) => service.registerProvider({
    provider: { provider_id: "scene-owner", kind: "system", title: "Scene owner" },
    definitions: [],
    handlers: [],
    scenes: [scene],
    scene_handlers: [{
      ...scene,
      bindings: () => [],
      targets: () => [],
      prepare: () => ({ input: {} }),
      availability: () => ({ available: true }),
      configuration_availability: () => ({ available: true }),
      bind: () => undefined,
      consume: () => undefined,
    }],
  });

  // 1. User audience carrying delegated_by + enclosing_plugins MUST consult pluginPermits.
  let permitsCalled = 0;
  let allow = false;
  const withPort = new ActionService(undefined, {
    pluginPermits: () => { permitsCalled += 1; return allow; },
  });
  register(withPort);
  const delegatedCaller: ActionCallContext = {
    actor_id: "web-user",
    project_id: "p1",
    audience: "user",
    principal: { kind: "human", entry: "workbench" },
    delegated_by: "some.plugin",
    enclosing_plugins: ["00000000-0000-4000-8000-000000000099"],
    permissions: ["fixture:write"],
  };
  assert.equal(withPort.discoverScenes(delegatedCaller).length, 0);
  assert.ok(permitsCalled > 0, "delegated/enclosing caller must consult pluginPermits");

  allow = true;
  assert.equal(withPort.discoverScenes(delegatedCaller).length, 1);

  // 2. Missing pluginPermits fails closed for both plugin principal and delegated callers.
  const withoutPort = new ActionService();
  register(withoutPort);
  const pluginCaller: ActionCallContext = {
    actor_id: "plugin",
    project_id: "p1",
    audience: "plugin",
    principal: { kind: "plugin", plugin_uuid: "00000000-0000-4000-8000-000000000099" },
    permissions: ["fixture:write"],
  };
  assert.equal(withoutPort.discoverScenes(pluginCaller).length, 0);
  assert.equal(withoutPort.discoverScenes(delegatedCaller).length, 0);
});
