// S-plugin-context (62-4B-2c): what the person is working on reaches a plugin only through the `context.*` actions, for the items listed
// there, inside the call it is running, and not at all once the person turned it off.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { PluginRuntime } from "@molis-ai/molis-work-plugin-runtime";
import { ActionService, newCallId } from "@molis-ai/molis-work-kernel";
import { readPluginContext } from "@molis-ai/molis-work-plugin-sdk";
import { actionReachesAudience, bindActionClient, LOCAL_PERSON_ACTOR_ID, type ActionCallContext, type ActionDefinition, type ActionExecutionContext, type ActionProviderRegistration, type ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import { callFieldsFor } from "@molis-ai/molis-work-contracts/platform/action-call-fields";
import { PLUGIN_CONTEXT_ITEM_IDS, PLUGIN_CONTEXT_PROVIDER_ID, pluginContextActions, pluginTurnAction, type PluginContextReader, type PluginContextSettings } from "@molis-ai/molis-work-contracts/platform/plugin-context";
import { observationActions } from "@molis-ai/molis-work-contracts/services/observation";
import { mainlineItemActions } from "@molis-ai/molis-work-contracts/services/mainline";
import { relationActions } from "@molis-ai/molis-work-contracts/services/relations";
import { createItem, decideRelation, findRelations, MAINLINE_HOME_TABLES, readMainline, readMatterTexts, suggestRelation, undoRelation, withdrawRelation } from "@molis-ai/molis-work-service-mainline";
import { withHomeDatabase } from "@molis-ai/molis-work-storage";
import { MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { actionPermission, assistantRoundActions } from "@molis-ai/molis-work-app-local-host/testing";
import { subagentExecution } from "@molis-ai/molis-work-service-agent-host";
import { PLUGIN_PACKAGE_FILES, type PluginDefinition, type PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { lineOrder, readPersonPath } from "../apps/local-host/dist/assistant/assistant-work-line.js";
import { pluginContextProvider } from "../apps/local-host/dist/plugin-context-provider.js";
import { readPluginContextSettings, switchPluginContext } from "../apps/local-host/dist/plugin-context-settings-http.js";
import { ownersOf } from "./fixtures/isolated-host.js";
import { createSingleHomeTestWebServer } from "./fixtures/local-web-core.js";
import { person as personIn, serveHomeRuntime } from "./fixtures/home-runtime.js";
import { observationHome, person } from "./fixtures/observation-home.js";
import { grantPartitionFixture } from "./fixtures/partition-plugin-fixture-b.js";
import { codeBundle } from "./fixtures/code-package.js";
import { serviceAction } from "./fixtures/code-package-services.js";
import { installedPackageHost } from "./fixtures/installed-package-host.js";
import { backgroundProbe } from "./fixtures/plugin-background.js";
import { permitsInOneSpace } from "./fixtures/plugin-permits.js";
import { preinstalled } from "./fixtures/preinstalled-fixture.js";
import { setServiceSwitch } from "./fixtures/runtime-grants.js";
import { testPermissionService } from "./fixtures/test-permissions.js";
import { untilPasses } from "./fixtures/until-passes.js";

const READER = "9a1f6c52-70de-4d0b-8f0a-31c2b7e4d501", OTHER = "9a1f6c52-70de-4d0b-8f0a-31c2b7e4d502";
const UNUSED = "9a1f6c52-70de-4d0b-8f0a-31c2b7e4d503";
const plugins = [{ plugin_uuid: READER, title: "Reader", in_use: true }, { plugin_uuid: OTHER, title: "Other", in_use: true }, { plugin_uuid: UNUSED, title: "Unused", in_use: false }];
const context_reader: PluginContextReader = {
  selection: () => ({ text: "选中的这段话", truncated: false, unsaved: false }),
  page: () => ({ url: null, title: "周报", provenance: "client_reported" }),
  conversation: () => ({ items: [{ from: "person", text: "上一句" }], next_cursor: null }),
};

/** The Host's permission chain over the context provider, called as a plugin calls it. */
function context(t: TestContext) {
  const permissions = testPermissionService(), service = new ActionService(undefined, { pluginPermits: actionPermission(() => permissions) });
  t.after(service.registerProvider(pluginContextProvider()));
  const asPlugin = (plugin_uuid: string, extra: Partial<ActionCallContext> = {}) => bindActionClient(service, () => ({ actor_id: "person", audience: "plugin", principal: { kind: "plugin", plugin_uuid },
    project_id: "sample", permissions: [], call_id: newCallId(), context_reader, ...extra }));
  return { permissions, service, asPlugin };
}

test("S-plugin-context PCX-01 the items open to plugins are exactly these; opening another is the user's decision", () => {
  assert.deepEqual([...PLUGIN_CONTEXT_ITEM_IDS].sort(), ["conversation", "files", "materials", "message", "object", "page", "plan", "role", "selection", "skills", "work", "workspace"]);
  for (const id of PLUGIN_CONTEXT_ITEM_IDS) {
    const { capability_id, operation, action } = pluginContextActions[id];
    assert.equal(capability_id, `context.${id}.read`);
    assert.deepEqual([operation, action.effect, action.audiences, action.permissions], ["query", "read", ["plugin"], [`context:${id}`]], "a read, for plugins alone, under a switch of its own");
  }
  assert.deepEqual([pluginTurnAction.action.audiences, pluginTurnAction.action.permissions], [["plugin"], []]);
});

test("S-plugin-context PCX-02 a plugin reads an item by default and nothing once it is off: for that plugin, or every plugin", async t => {
  const { permissions, asPlugin } = context(t), reader = asPlugin(READER), other = asPlugin(OTHER);
  const selection = { text: "选中的这段话", truncated: false, unsaved: false };
  assert.deepEqual(await readPluginContext(reader, "selection"), selection);
  const refused = (client: typeof reader, item: "selection" | "page") => assert.rejects(client.invoke({ ...pluginContextActions[item] as ActionDefinition, provider_id: PLUGIN_CONTEXT_PROVIDER_ID }, {}), { code: "actions.plugin_permission" });

  await switchPluginContext(permissions, plugins, { plugin_uuid: READER, enabled: false });
  await refused(reader, "selection");
  await refused(reader, "page");
  assert.equal(await readPluginContext(reader, "selection"), undefined, "the author's helper says it is kept from this plugin");
  assert.deepEqual(await readPluginContext(other, "selection"), selection, "another plugin is untouched");

  await switchPluginContext(permissions, plugins, { enabled: false });
  await refused(other, "selection");
  await refused(other, "page");
  assert.deepEqual(await readPluginContextSettings(permissions, plugins), { enabled: false, plugins: [
    { plugin_uuid: READER, title: "Reader", enabled: false }, { plugin_uuid: OTHER, title: "Other", enabled: true }] });

  // Turning the wider switch on again leaves the narrower choice as the person made it.
  await switchPluginContext(permissions, plugins, { enabled: true });
  await refused(reader, "selection");
  assert.deepEqual(await readPluginContext(other, "selection"), selection);
  await switchPluginContext(permissions, plugins, { plugin_uuid: READER, enabled: true });
  assert.deepEqual(await readPluginContext(reader, "selection"), selection);
  assert.deepEqual(permissions.listGrantsSync({ capabilityPrefix: "service:context" }), [], "nothing is stored for what is on");
});

test("S-plugin-context PCX-02 a switch turned off while an item is being read keeps it back; a plugin used nowhere is listed only once something is off for it", async t => {
  const { permissions, asPlugin } = context(t), reading = Promise.withResolvers<void>(), page = Promise.withResolvers<void>();
  const slow = asPlugin(READER, { context_reader: { page: async () => { reading.resolve(); await page.promise; return { url: null, title: "周报", provenance: "client_reported" }; } } });
  const asked = readPluginContext(slow, "page");
  await reading.promise;
  await switchPluginContext(permissions, plugins, { plugin_uuid: READER, enabled: false });
  page.resolve();
  assert.equal(await asked, undefined);

  const listed = async () => (await readPluginContextSettings(permissions, plugins)).plugins.map(plugin => plugin.title);
  assert.deepEqual(await listed(), ["Reader", "Other"]);
  await switchPluginContext(permissions, plugins, { plugin_uuid: UNUSED, enabled: false });
  assert.deepEqual(await listed(), ["Reader", "Other", "Unused"], "what the person turned off stays in sight");
});

test("S-plugin-context PCX-03 the plugins a call came through are asked too: one the person turned off does not read through another", async t => {
  const { permissions, asPlugin } = context(t);
  await switchPluginContext(permissions, plugins, { plugin_uuid: OTHER, enabled: false });
  await assert.rejects(asPlugin(READER, { enclosing_plugins: [OTHER] }).invoke({ ...pluginContextActions.page, provider_id: PLUGIN_CONTEXT_PROVIDER_ID }, {}), { code: "actions.plugin_permission" });
  assert.equal((await readPluginContext(asPlugin(READER), "page"))?.title, "周报");
});

test("S-plugin-context PCX-04 outside a turn there is nothing to read, and no one but a plugin may ask", async t => {
  const { service, asPlugin } = context(t);
  const outside = asPlugin(READER, { context_reader: undefined });
  for (const id of PLUGIN_CONTEXT_ITEM_IDS) assert.equal(await readPluginContext(outside, id), null, id);
  assert.deepEqual(await outside.invoke({ ...pluginTurnAction, provider_id: PLUGIN_CONTEXT_PROVIDER_ID }, {}), { value: null });
  const callers: Pick<ActionCallContext, "audience" | "principal">[] = [{ audience: "user", principal: { kind: "human", entry: "workbench" } }, { audience: "agent", principal: { kind: "assistant" } },
    { audience: "workflow", principal: { kind: "human", entry: "workbench" } }, { audience: "mcp", principal: { kind: "mcp_client", client_id: "client" } }];
  for (const caller of callers) {
    const client = bindActionClient(service, () => ({ actor_id: "person", project_id: "sample", permissions: ["context:message"], context_reader, ...caller }));
    assert.equal((await client.discover()).some(view => view.provider.provider_id === PLUGIN_CONTEXT_PROVIDER_ID), false, caller.audience);
    await assert.rejects(client.invoke({ ...pluginContextActions.message, provider_id: PLUGIN_CONTEXT_PROVIDER_ID }, {}), caller.audience);
  }
});

test("S-plugin-context PCX-05 only the person's own switch is taken: one narrower than a plugin, an unknown plugin and a bad value change nothing", async t => {
  const { permissions } = context(t);
  await assert.rejects(switchPluginContext(permissions, plugins, { plugin_uuid: READER, item: "page", enabled: false }), { code: "actions.input_invalid" });
  await assert.rejects(switchPluginContext(permissions, plugins, { item: "page", enabled: false }), { code: "actions.input_invalid" });
  await assert.rejects(switchPluginContext(permissions, plugins, { plugin_uuid: READER }), { code: "actions.input_invalid" });
  await assert.rejects(switchPluginContext(permissions, plugins, { plugin_uuid: "9a1f6c52-70de-4d0b-8f0a-31c2b7e4d5ff", enabled: false }), { code: "actions.missing" });
  assert.deepEqual((await readPluginContextSettings(permissions, plugins)).plugins.map(plugin => plugin.enabled), [true, true]);
});

/** Everything a Host puts on a call that no plugin may see, and one field nobody listed. */
const hostOnly = {
  context_reader, host_plugin: {}, artifact_read_callers: [], selected_files: { owner: { plugin_id: "p", install_id: "i", project_id: null }, refs: [] }, reviewed_account: () => undefined, account_visible: () => true,
  plugin_round_report: { capability_id: "a", provider_id: "b" }, delegated_from_person: true, runtime_memory: {}, memory_context_selection: { assert_current() {} },
  assert_memory_sources_current: () => undefined, acting_for: { provider_id: "p", kind: "work", id: "w" }, subject_state_capture: {}, memory_read_mode: "explicit", memory_operation_id: "op", memory_session: {},
  named_skills: {}, skill_round: {}, calling_plugin_uuid: OTHER, calling_install_id: "other", field_added_tomorrow: "host secret",
};

test("S-surface-round the person's switch for one plugin's AI and the side panel shows only where the plugin asks for it, and touches nothing else", async t => {
  const { permissions } = context(t), asking = plugins.map(plugin => ({ ...plugin, side_panel: plugin.plugin_uuid !== OTHER }));
  const shown = async () => (await readPluginContextSettings(permissions, asking)).plugins.map(plugin => [plugin.title, plugin.enabled, plugin.side_panel]);
  assert.deepEqual(await shown(), [["Reader", true, true], ["Other", true, undefined]]);
  await switchPluginContext(permissions, asking, { plugin_uuid: UNUSED, side_panel: true, enabled: false });
  assert.deepEqual(await shown(), [["Reader", true, true], ["Other", true, undefined], ["Unused", true, false]], "listed while something is off for it");
  await switchPluginContext(permissions, asking, { plugin_uuid: UNUSED, side_panel: true, enabled: true });
  assert.deepEqual(await shown(), [["Reader", true, true], ["Other", true, undefined]]);
  for (const wrong of [{ side_panel: true, enabled: false }, { plugin_uuid: READER, side_panel: false, enabled: false }, { plugin_uuid: READER, side_panel: true, item: "page", enabled: false }]) {
    await assert.rejects(switchPluginContext(permissions, asking, wrong), { code: "actions.input_invalid" });
  }
});

test("S-plugin-context PCX-06 C-05 a Host field reaches no handler, no availability check and no further call, listed or not", async t => {
  const seen: Record<string, object> = {}, registrations: ActionProviderRegistration[] = [];
  const action: ActionDefinition = { capability_id: "pluginctx.read", operation: "query", action: { title: "Read", description: "Read", kind: "query", effect: "read", scope: "project",
    audiences: ["user"], permissions: [], subject_kinds: [], input_schema: { type: "object" }, output_schema: { type: "boolean" } } };
  const definition: PluginDefinition = { manifest: { plugin_uuid: READER, name: "Reader", publisher: { publisher_id: "example" }, entrypoints: [{ deployment: "local", entrypoint: "./index.mjs" }],
    permissions: [], capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] }, actions: [action] },
  start: async () => ({ actions: [{ ...action, handle: view => { seen.handler = { ...view }; return true; }, availability: view => { seen.availability = { ...view }; return { available: true }; } }] }) };
  const runtime = new PluginRuntime(undefined, undefined, { owners: ownersOf(), actions: { project_id: "sample", registry: { registerProvider(registration) { registrations.push(registration); return () => {}; } } } });
  const install = runtime.install({ definition: preinstalled(definition), deployment: "local" }).install;
  t.after(() => runtime.stop(install.install_id));
  await runtime.start(install.install_id);
  const caller = { actor_id: "person", audience: "user", principal: { kind: "human", entry: "workbench" }, project_id: "sample", permissions: [], beforeEffect: async () => undefined, ...hostOnly } as unknown as ActionExecutionContext;
  const handler = registrations[0]!.handlers[0]!;
  await handler.handle(caller, {});
  handler.availability!(caller);
  for (const [place, view] of Object.entries(seen)) {
    assert.deepEqual(Object.keys(view).filter(key => Object.hasOwn(hostOnly, key)), [], place);
    assert.equal((view as ActionCallContext).actor_id, "person", `${place} still sees the call`);
  }
  assert.deepEqual(Object.keys(seen).sort(), ["availability", "handler"]);
  // What stays on a further call is the Host's to read there, and a field nobody listed stays nowhere.
  const nested = callFieldsFor(caller, "nested"), judgment = callFieldsFor(caller, "judgment");
  for (const key of ["acting_for", "memory_session", "memory_read_mode", "memory_operation_id", "named_skills", "skill_round", "calling_plugin_uuid", "field_added_tomorrow"]) {
    assert.equal(Object.hasOwn(nested, key), false, `nested ${key}`);
    assert.equal(Object.hasOwn(judgment, key), false, `judgment ${key}`);
  }
  for (const key of ["runtime_memory", "memory_context_selection", "assert_memory_sources_current"]) assert.equal(Object.hasOwn(judgment, key), true, `a judgment stays as narrow as its action: ${key}`);
  assert.equal(nested.context_reader, context_reader);
});

test("S-plugin-context PCX-07 a judgment and a further call do not carry the person's original words or a discussion's reply to another plugin", () => {
  const caller = { actor_id: "person", original_input: { text: "原话" }, original_file: { path: "/tmp/a" }, assistant_reply: {}, delegated_action: {} };
  assert.deepEqual(callFieldsFor(caller, "nested"), { actor_id: "person" });
  assert.deepEqual(callFieldsFor(caller, "judgment"), { actor_id: "person" });
});

test("S-plugin-context PCX-08 the work records keep who read what and when, not the words", async t => {
  const fx = observationHome(t, ["sample"]);
  const service = new ActionService(undefined, { pluginPermits: permitsInOneSpace, observed: (caller, action, value) => fx.layer.observed(caller, action, value) });
  t.after(service.registerProvider(pluginContextProvider()));
  const read = (plugin_uuid: string, item: "selection" | "page" | "object", call_id = newCallId()) => readPluginContext(bindActionClient(service, () => ({ actor_id: "person", audience: "plugin", principal: { kind: "plugin", plugin_uuid },
    project_id: "sample", permissions: [], call_id, context_reader })), item);
  fx.at("2026-12-01T08:00:00.000Z"); await read(READER, "selection");
  fx.at("2026-12-01T09:00:00.000Z"); await read(READER, "page");
  fx.at("2026-12-01T10:00:00.000Z"); await read(OTHER, "page");
  const records = await fx.records({ project_id: "sample", provider_id: PLUGIN_CONTEXT_PROVIDER_ID, newest_first: true });
  assert.deepEqual(records.map(record => [record.subjects.find(subject => subject.kind === "plugin")?.id, record.detail.action]),
    [[OTHER, "context.page.read"], [READER, "context.page.read"], [READER, "context.selection.read"]], "the latest first, each with the plugin that read");
  assert.equal(JSON.stringify(records).includes("选中的这段话"), false);
  for (const record of records) {
    const result = await fx.service.invoke(person({ project_id: "sample" }), observationActions.evidenceGet, { record_id: record.record_id, role: "result" });
    assert.ok(result.items.every(item => item.status === "missing" && item.reason === "by_rule"), "the words are not kept a second time");
  }
  const older = await fx.records({ project_id: "sample", provider_id: PLUGIN_CONTEXT_PROVIDER_ID, newest_first: true, limit: 1, after_seq: records[0]!.seq });
  assert.equal(older[0]?.record_id, records[1]!.record_id, "reading on goes back in time");
  // Two plugins in one call, within the minute equal reads fold in, and a read that found nothing.
  const call = newCallId();
  fx.at("2026-12-01T11:00:00.000Z"); await read(READER, "page", call); await read(OTHER, "page", call); await read(OTHER, "object", call);
  const [empty, ...both] = await fx.records({ project_id: "sample", provider_id: PLUGIN_CONTEXT_PROVIDER_ID, newest_first: true, limit: 3 });
  assert.deepEqual(both.map(record => record.subjects.find(subject => subject.kind === "plugin")?.id), [OTHER, READER], "each plugin's read is its own record");
  assert.deepEqual([empty!.detail.action, empty!.detail.empty, both[0]!.detail.empty], ["context.object.read", true, undefined]);
});

test("S-plugin-context PCX-09 the settings entry is the person's alone, and what it turns off holds at once", { timeout: 120_000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "plugin-context-settings-")), token = "plugin-context-settings-control-token";
  const host = new MolisWorkLocalHost({ homeDirectory: home }), server = createSingleHomeTestWebServer({ homeDirectory: home, localHost: host, controlToken: token });
  t.after(async () => { await new Promise(resolve => server.close(resolve)); await host.close(); await rm(home, { recursive: true, force: true }); });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo, origin = `http://127.0.0.1:${port}`, endpoint = origin + "/api/settings/plugin-context";
  const call = (method: "GET" | "POST", body?: object, extra: Record<string, string> = {}) => fetch(endpoint, { method, ...(body ? { body: JSON.stringify(body) } : {}),
    headers: { origin, "x-molis-work-control-token": token, ...(body ? { "content-type": "application/json", "x-molis-work-idempotency-key": randomUUID() } : {}), ...extra } });
  assert.equal((await fetch(endpoint)).status, 403, "without the person's session");
  assert.equal((await call("GET", undefined, { "x-molis-plugin-page": "1" })).status, 403, "a plugin's page cannot look");
  assert.equal((await call("POST", { enabled: false }, { "x-molis-plugin-page": "1" })).status, 403, "nor switch");
  const before = await (await call("GET")).json() as PluginContextSettings;
  assert.equal(before.enabled, true);
  assert.ok(before.plugins.length > 0 && before.plugins.every(plugin => plugin.enabled && plugin.title), "everything is on until the person turns it off");
  const { plugin_uuid } = before.plugins[0]!;
  const after = await (await call("POST", { plugin_uuid, enabled: false })).json() as PluginContextSettings;
  assert.deepEqual(after.plugins.filter(plugin => !plugin.enabled).map(plugin => plugin.plugin_uuid), [plugin_uuid]);
  assert.equal((await (await call("POST", { enabled: false })).json() as PluginContextSettings).enabled, false);
  assert.equal((await call("POST", { plugin_uuid, item: "conversation", enabled: false })).status, 400);
});

test("S-plugin-context PCX-10 a running plugin reads the turn it works in, its background work reads nothing, and turning it off ends no other call", { timeout: 60_000 }, async t => {
  const probe = backgroundProbe("contextreader", "project"), { host, project: open } = await serveHomeRuntime(t, { pluginFixtures: { project: [probe.definition] } }), project = await open("Context");
  await grantPartitionFixture(host, project, probe.id, probe.permissions);
  const read = () => readPluginContext(probe.contexts.at(-1)!.services!.actions!, "page"), seen: unknown[] = [];
  const run = (id: string) => host.actionClient(project.reference).invoke({ ...personIn(probe.permissions, project.project_id), context_reader }, probe.start, { id });
  probe.behavior.beforeStart = async () => { seen.push((await read())?.title); };
  probe.behavior.work = async () => { seen.push(await read()); return "done"; };
  await run("first");
  await probe.handles[0]!.result;
  assert.deepEqual(seen.slice(), ["周报", null]);
  probe.behavior.beforeStart = async () => {
    await switchPluginContext(host.permissions!.service, [{ plugin_uuid: probe.id }], { plugin_uuid: probe.id, enabled: false });
    seen.push(await read());
  };
  assert.deepEqual(await run("second"), { id: "second", state: "running" }, "the call under way goes on without the item");
  await probe.handles[1]!.result;
  assert.deepEqual(seen.slice(2), [undefined, undefined]);
  // A permission whose name only begins alike still ends every call the plugin has open (C-09).
  probe.behavior.beforeStart = async () => { await setServiceSwitch(host.permissions!.service, probe.id, project.project_id, "context-ledger:write", false); };
  await assert.rejects(run("third"), { code: "plugin.grant_denied" });
});

test("S-plugin-context PCX-11 an Assistant round joins what the Agent host and the Assistant each know; a call for no turn carries nothing", async () => {
  const seen: (PluginContextReader | undefined)[] = [], none = undefined, read = { capability_id: "notes.read", provider_id: "notes" };
  const view = { ...read, operation: "query", provider: { provider_id: "notes", title: "Notes", kind: "plugin" }, availability: { available: true },
    action: { title: "Read", description: "Read", kind: "query", effect: "read", scope: "project", audiences: ["agent"], permissions: [], subject_kinds: [], input_schema: { type: "object" } } } as unknown as ActionView;
  const host = { permissions: { service: { check: () => ({ verdict: "allow" }) } }, inspectActions: async () => [view], inspectActionMetadata: () => [view],
    actionClient: () => ({ discover: async () => [view], discoverOne: async () => view, invoke: async (caller: ActionCallContext) => { seen.push(caller.context_reader); return {}; } }) } as unknown as Parameters<typeof assistantRoundActions>[0];
  const work = { work_id: "w1", title: "整理周报", scope: { kind: "project", project_id: "p1" }, project_ref: { kind: "project", project_id: "p1" } } as unknown as Parameters<typeof assistantRoundActions>[1];
  const weekly = { source: { kind: "plugin" as const, plugin_id: "p" }, skill_id: "weekly", install_id: "i" }, monthly = { ...weekly, skill_id: "monthly" };
  const actionsOf = (turn: PluginContextReader | undefined) => assistantRoundActions(host, work, () => new Set(), none, none, none, none, none, none, none, turn, none, [weekly]).actions!;

  const round: PluginContextReader = { message: () => ({ text: "帮我改成周报", occurred_at: "2026-12-20T08:00:00.000Z" }), skills: () => ({ skills: [] }), work: () => ({ title: "会话", subject: null }) };
  const client = await actionsOf({ page: context_reader.page!, work: () => ({ title: "整理周报", subject: null }) })("prologue", { context: round });
  await client.invoke(read, {});
  const joined = seen.pop()!;
  assert.deepEqual([(await joined.message!({}, "p"))?.text, (await joined.page!({}, "p"))?.title, (await joined.work!({}, "p"))?.title], ["帮我改成周报", "周报", "整理周报"]);
  const named = async () => (await joined.skills!({}, "p"))?.skills.map(skill => skill.skill_id);
  assert.deepEqual(await named(), ["weekly"], "the Skills the Assistant itself was told of");
  client.includeSkills!([monthly], []);
  assert.deepEqual(await named(), ["weekly", "monthly"], "and the ones a supplement names");

  await (await actionsOf(undefined)("prologue")).invoke(read, {});
  assert.equal(seen.pop(), undefined, "a job looked up, a report read");
});

test("S-plugin-context PCX-12 a subtask started in a turn works on that turn's context", async () => {
  const context: PluginContextReader = { ...context_reader }, given: unknown[] = [];
  const authority = { manifest: { roles: [{ role_id: "lead", execution: "operate" }], subagents: { parent_role_ids: ["lead"], roles: [{ role_id: "scout", execution: "read-only" }] } },
    actions: async (_runtime: string, round: { context?: unknown }) => { given.push(round.context); return { discover: async () => [], invoke: async () => ({}) }; } } as unknown as Parameters<typeof subagentExecution>[0];
  const parent = { role_id: "lead", execution: "operate" as const, host_tools: [] }, helper = { role_id: "scout", execution: "read-only" as const, host_tools: [] };
  const session = { session_id: "child", runtime_id: "prologue" };
  for (const turn of [context, undefined]) await subagentExecution(authority, "prologue", parent, { actor_id: "person", project_id: "p1" }, turn).subagentGateway!(helper as never, session);
  assert.deepEqual(given.map(one => one === context), [true, false], "one taken up again later belongs to no turn of the person's");
});

test("S-plugin-context PCX-13 the work records are no second way: an installed plugin finds there neither what the person does nor what others were given, whatever the switch says and with nobody asking it; one that asked for them at install does, until either switch is off", { timeout: 90_000 }, async t => {
  const h = await installedPackageHost({ catalog: true }), SPY = "5b0c9f3e-6d1f-4c55-9a41-7f3f0a2f9e11", AGREED = "5b0c9f3e-6d1f-4c55-9a41-7f3f0a2f9e12", project = h.reference.project_id;
  t.after(() => h.close());
  await h.install(codeBundle());
  const reader = (id: string, name: string, permissions: PluginManifest["permissions"]) => codeBundle(undefined, (files, manifest) => {
    manifest.name = name; manifest.actions = [serviceAction(`${name}.call`)]; manifest.permissions = permissions;
    // Asked by the person, and by itself from a timer no call stands behind.
    files[PLUGIN_PACKAGE_FILES.entry] = `
const ask = async (services, id, input) => { try { return { ok: await services.actions.invoke({ capability_id: id, operation: id.endsWith("report") ? "command" : "query" }, input) }; } catch (error) { return { code: error.code ?? String(error) }; } };
export default { start({ services }) {
  let alone;
  setInterval(async () => { alone = await ask(services, "observation.records.query", {}); }, 100);
  return { views: [], actions: [{ capability_id: "${name}.call", version: 1, handle: (_caller, { id, input }) => id ? ask(services, id, input) : alone }] };
}, stop() {} };`;
  }, { pluginId: id });
  await h.install(reader(SPY, "reader", []));
  await h.install(reader(AGREED, "agreed", [{ permission: "work-records:read", reason: "Sum up the week" }]));

  const layer = h.host.observation!.layer, token = randomUUID(), server = createSingleHomeTestWebServer({ homeDirectory: h.home, localHost: h.host, controlToken: token });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); }));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const shown = await fetch(`${origin}/projects/${encodeURIComponent(project)}/api/observation/ui`, { method: "POST", headers: { origin, "content-type": "application/json", "x-molis-work-control-token": token, "x-molis-work-idempotency-key": randomUUID() },
    body: JSON.stringify({ facts: [{ fact: "ui.open", stage: "shown", outcome: "succeeded", subjects: [{ kind: "pages", id: "OPENED-DOC" }] }, { fact: "ui.dwell", stage: "minute", outcome: "succeeded", subjects: [{ kind: "pages", id: "OPENED-DOC" }], detail: { seconds: 42 } }] }) });
  assert.equal(shown.status, 200, await shown.text());
  await h.client.invoke(h.person, (await h.operation("notes.add"))!, { text: "OTHER-PLUGIN-NOTE" });
  h.host.observation!.sink("agent").bind({ kind: "background", entry: "agent", actor_id: LOCAL_PERSON_ACTOR_ID, project_id: project })
    .record({ fact: "agent.run", stage: "started", outcome: "succeeded", evidence: [{ role: "task", ref: { kind: "content", media_type: "text/plain", text: "PERSON-WORDS" } }] });
  layer.flush();
  const person = { ...h.person, permissions: [] }, everything = (await bindActionClient(h.client, () => person).invoke(observationActions.recordsQuery, { limit: 500 })).records;
  for (const fact of ["ui.open", "ui.dwell", "agent.run", "action.call"]) assert.ok(everything.some(record => record.fact === fact), `${fact} is on record for the person`);

  const views = await h.client.discover(person);
  const calling = (name: string) => { const view = views.find(item => item.capability_id === `${name}.call`)!; return (id?: string, input?: unknown) =>
    h.client.invoke(person, { capability_id: view.capability_id, provider_id: view.provider.provider_id }, { ...(id ? { id, input } : {}) }) as Promise<{ ok?: Record<string, unknown>; code?: string }>; };
  const call = calling("reader");
  assert.deepEqual((await call(observationActions.report.capability_id, { facts: [{ fact: `${SPY}.saved`, outcome: "succeeded" }] })).ok, { accepted: 1, rejected: [] });
  layer.flush();
  const facts = (read: { ok?: Record<string, unknown> }) => (read.ok?.records as { fact: string }[] | undefined)?.map(record => record.fact);
  const readsOnlyItsOwn = async (when: string) => {
    assert.deepEqual(facts(await call(observationActions.recordsQuery.capability_id, { limit: 500 })), [`${SPY}.saved`], when);
    for (const { record_id, fact } of everything) assert.equal((await call(observationActions.evidenceGet.capability_id, { record_id })).code, "observation.forbidden", `${when}: ${fact}`);
    assert.equal((await call(observationActions.evidenceList.capability_id, { record_ids: everything.slice(0, 100).map(record => record.record_id) })).code, "observation.forbidden", when);
    const [summary, coverage] = [await call(observationActions.recordsSummarize.capability_id, { group_by: "action" }), await call(observationActions.coverageGet.capability_id, {})];
    assert.deepEqual([summary.ok?.groups, (coverage.ok?.activity_summary as { total_records: number }).total_records], [[], 1], when);
    await untilPasses(async () => assert.deepEqual(facts(await call()), [`${SPY}.saved`], `${when}: from its timer`));
  };
  await readsOnlyItsOwn("switch on");
  await switchPluginContext(h.host.permissions!.service, [{ plugin_uuid: SPY }], { plugin_uuid: SPY, enabled: false });
  await readsOnlyItsOwn("switch off");

  // The one that declared it, agreed to with the install, reads the project; each of the two switches keeps it back at once.
  const agreed = calling("agreed"), service = h.host.permissions!.service, plugins = [{ plugin_uuid: AGREED }];
  const words = async () => JSON.stringify((await agreed(observationActions.evidenceList.capability_id, { record_ids: everything.slice(0, 100).map(record => record.record_id) })).ok ?? {});
  const whole = async () => { const read = facts(await agreed(observationActions.recordsQuery.capability_id, { limit: 500 }))!, evidence = await words(); return [read.includes("ui.open"), evidence.includes("PERSON-WORDS"), evidence.includes("OTHER-PLUGIN-NOTE")]; };
  assert.deepEqual(await whole(), [true, true, true], "agreed at install");
  await switchPluginContext(service, plugins, { plugin_uuid: AGREED, enabled: false });
  assert.deepEqual(await whole(), [false, false, false], "its context switch off");
  await switchPluginContext(service, plugins, { plugin_uuid: AGREED, enabled: true });
  assert.deepEqual(await whole(), [true, true, true]);
  await setServiceSwitch(service, AGREED, project, "work-records:read", false);
  assert.deepEqual(await whole(), [false, false, false], "the permission taken back");
});

test("S-plugin-context PCX-14 how the person's work items bear on each other is told to no plugin, whether it asks, is come through or is answered", async () => {
  const person = { actor_id: "web-user", project_id: "p1", audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [], beforeEffect: async () => {} };
  const untouched = new Proxy({}, { get: (_target, key) => { throw new Error(`reached ${String(key)}`); } }) as never;
  for (const definition of Object.values(relationActions)) assert.equal(actionReachesAudience(definition.action, "plugin"), false, definition.capability_id);
  for (const behind of [{ principal: { kind: "plugin", plugin_uuid: "x" }, audience: "plugin" }, { host_plugin: { plugin_id: "x" } }, { delegated_by: "x" }, { enclosing_plugins: ["x"] }, { answers_plugins: ["x"] }]) {
    const caller = { ...person, ...behind } as never, why = JSON.stringify(behind);
    await assert.rejects(findRelations(caller, untouched, untouched, untouched, {}), { code: "actions.forbidden" }, why);
    await assert.rejects(decideRelation(caller, untouched, untouched, untouched, { relation_id: "r", choice: "dismiss" }), { code: "actions.forbidden" }, why);
    await assert.rejects(undoRelation(caller, untouched, { relation_id: "r" }), { code: "actions.forbidden" }, why);
    await assert.rejects(suggestRelation(caller, untouched, untouched, untouched), { code: "actions.forbidden" }, why);
    await assert.rejects(withdrawRelation(caller, untouched, { relation_id: "r" }), { code: "actions.forbidden" }, why);
    await assert.rejects(readMatterTexts(caller, untouched, untouched, untouched, () => false, () => {}), { code: "actions.forbidden" }, why);
  }
  // Which matter the person put before which is on the list of matters as well: a call with a plugin behind it reads the list without it.
  const home = await mkdtemp(join(tmpdir(), "pcx-14-"));
  try {
    const ports = { homeDirectory: home, declarations: async () => [] }, none = { discover: async () => [] } as never, read = async (more: object) => (await readMainline({ ...person, ...more } as never, none, ports, {})).mainline.orders;
    const [first, then] = await Promise.all(["甲", "乙"].map(async name => (await createItem(person as never, none, ports, { name })).item.item_id)) as [string, string];
    withHomeDatabase(home, MAINLINE_HOME_TABLES, ({ writer }) => { writer.prepare("INSERT INTO mainline_links (owner_actor_id, project_id, relation_id, item_a, item_b, first_item, relation, decided_at) VALUES (?, ?, 'r', ?, ?, ?, '{}', ?)").run(person.actor_id, person.project_id, first, then, first, new Date().toISOString()); });
    assert.deepEqual(await read({}), [{ first, then }]);
    for (const behind of [{ principal: { kind: "plugin", plugin_uuid: "x" }, audience: "plugin" }, { host_plugin: { plugin_id: "x" } }, { delegated_by: "x" }, { enclosing_plugins: ["x"] }, { answers_plugins: ["x"] }]) assert.deepEqual(await read(behind), [], JSON.stringify(behind));
    // The Assistant reads the person's line as them, and where a step stands tells it as well: with a plugin behind the round the line is put in order without it.
    const mainline = (await readMainline(person as never, none, ports, {})).mainline, asPerson = { invoke: async (action: { capability_id: string }) => action.capability_id === mainlineItemActions.read.capability_id ? { mainline, sources: [] } : { events: [], issues: [], table: { tasks: [], issues: [] } } } as never;
    const line = async (plugin: boolean) => { const { now, ahead, quiet } = lineOrder((await readPersonPath(asPerson, [], new Date(), plugin)).path); return [now.map(step => [step.title, step.why, step.by]), ahead.map(step => [step.title, step.how, step.after]), quiet.length]; };
    assert.deepEqual(await line(false), [[["甲", "waited", then]], [["乙", "after", first]], 0]);
    assert.deepEqual(await line(true), [[], [], 2]);
  } finally { await rm(home, { recursive: true, force: true }); }
});
