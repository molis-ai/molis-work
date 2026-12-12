import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { projectPluginRevision } from "@molis-ai/molis-work-test-kit/local-host-http";
import { ISOLATED_OWNERS } from "./fixtures/isolated-host.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { withMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { LocalMcpServer, PluginHostExecutor, pluginPagesFor, type MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { PluginRuntime } from "@molis-ai/molis-work-plugin-runtime";
import { UiHost } from "@molis-ai/molis-work-ui-host";
import type { BoundActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
import { newCallId, withCallId } from "@molis-ai/molis-work-kernel";
import { agentHostCapabilities as service } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { PluginDefinition } from "@molis-ai/molis-work-contracts/platform/plugin";
import { shelfActions } from "@molis-ai/molis-work-module-shelf/surface";
import { openTestHome, type TestHome, type TestProject } from "./fixtures/test-home.js";
import { hostOwnCall } from "./fixtures/principals.js";
import { crossEntrySchedule as subject, crossEntryTodo as todo, isCrossEntryObject } from "./fixtures/cross-entry-subjects.js";
import { runsOutsideSupervisors } from "./fixtures/outside-supervisors.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const clientId = "runtime:cross-entry";
async function scheduleSdk(t: Parameters<typeof openTestHome>[0], home: TestHome, project: TestProject) {
  let sdk: BoundActionClient | undefined;
  const actions = { registry: home.host.actionRegistry(project.reference), client: { ...home.host.actionClient(project.reference, false), ...home.host.syncActionClient(project.reference) }, project_id: project.project_id };
  const runtime = await home.host.withProject(project.reference, owner => new PluginRuntime(undefined, new PluginHostExecutor({ actions,
    project_id: project.project_id, actor_id: "schedule-sdk-owner", artifacts: owner.artifacts, processItems: owner.processItems,
    ui: new UiHost(), privateStorageFor: () => ({ get: () => null, set: () => {}, delete: () => false }) }), { owners: ISOLATED_OWNERS, actions }));
  const definition: PluginDefinition = { manifest: { plugin_uuid: "133dbe5c-6e23-4645-85f1-2a500d1ac090", name: "Schedule consumer", kind: "app",
    publisher: { publisher_id: "fixture" }, entrypoints: [{ deployment: "local", entrypoint: "./index.js" }],
    permissions: [{ permission: "schedule:read", reason: "Read the original task" }, { permission: "schedule:write", reason: "Save the authorized task" }],
    capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] }, actions: [] },
    async start(context) { sdk = context.services?.actions; return { kind: "app" }; } };
  runsOutsideSupervisors(home.host, project.project_id, runtime);
  const install = runtime.install({ definition, deployment: "local", grants: ["schedule:read", "schedule:write"] }).install;
  t.after(() => runtime.stop(install.install_id));
  await runtime.start(install.install_id); assert.ok(sdk, "the real executor bound the declared action client"); return sdk;
}

function object(value: unknown) { assert.ok(isCrossEntryObject(value), JSON.stringify(value)); return value; }
async function page(home: TestHome, path: string, input: unknown) {
  const response = await fetch(home.origin + path.replace("/list/tasks", "/tasks"), { method: "POST", headers: { origin: home.origin, "content-type": "application/json",
    "x-molis-work-control-token": home.controlToken, "x-molis-work-idempotency-key": randomUUID() }, body: JSON.stringify(input) });
  const body: unknown = await response.json();
  return { status: response.status, body: object(body), callId: response.headers.get("x-molis-work-call-id") };
}
function mcpFor(home: TestHome, project: TestProject) {
  return new LocalMcpServer(withMolisWorkProjectCatalog, "runtime", { projectId: project.project_id, databasePath: project.database_path, webBaseUrl: home.origin },
    { homeDirectory: home.home, webBaseUrl: home.origin, runtimeContext: { runtime_id: "cross-entry", stable_work_context_id: "cross-entry-session", host_declares_stable: true } }, home.host, home.origin);
}
async function mcpCall(mcp: LocalMcpServer, capabilityId: string, input: unknown, visible = true) {
  const listed = object((await mcp.handleMessage({ jsonrpc: "2.0", id: 1, method: "tools/list" }))?.result);
  assert.ok(Array.isArray(listed.tools));
  const tools: unknown[] = listed.tools;
  const name = `molis_work_v1_action_${capabilityId}`;
  assert.equal(tools.some(tool => isCrossEntryObject(tool) && tool.name === name), visible, name);
  const result = object((await mcp.handleMessage({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name, arguments: input } }))?.result);
  assert.ok(Array.isArray(result.content));
  const content: unknown[] = result.content;
  const first = object(content[0]); assert.equal(first.type, "text"); assert.equal(typeof first.text, "string");
  assert.ok(typeof first.text === "string");
  const decoded: unknown = JSON.parse(first.text);
  return { result, body: object(decoded), callId: isCrossEntryObject(result._meta) ? result._meta["molis-work/callId"] : undefined };
}
function row(home: TestHome, callId: unknown, capabilityId: string) {
  assert.ok(typeof callId === "string"); assert.match(callId, UUID); assert.ok(home.host.callLog);
  const rows = home.host.callLog.find(callId).filter(record => record.capability_id === capabilityId);
  assert.equal(rows.length, 1, `${capabilityId}: ${callId}`);
  assert.deepEqual(home.host.callLog.find(callId.slice(0, 8)), home.host.callLog.find(callId));
  const record = rows[0]!;
  assert.ok(record.call_id === callId || record.call_ids?.includes(callId), "the shown operation id is kept in the actual row");
  return record;
}

test("W3-09-1-01 T1: page, actual MCP tool and the bound plugin SDK action client creates agree on owner facts and findable operation ids", { timeout: 60_000 }, async t => {
  const home = await openTestHome(t), project = await home.createProject("Cross entry", [builtinPluginUuid("schedule")]);
  await home.grant(clientId, project.project_id, [subject.create, subject.delete, subject.list]);
  const mcp = mcpFor(home, project); t.after(() => mcp.close());
  const search: MolisWorkLocalHost["search"] = home.host.search;
  assert.ok(search);
  const changed = t.mock.method(search, "changed");
  const invalidate = t.mock.method(pluginPagesFor(home.home).events, "invalidate");
  const schedule = "4bf2ba62-9fbf-4992-afb8-a439d8224336";
  const assertChanged = (expected: number) => {
    const calls = invalidate.mock.calls.filter(({ arguments: [owner] }) => owner.plugin_uuid === schedule && owner.partition_id === project.project_id);
    assert.equal(calls.length, expected);
    for (const { arguments: [, target] } of calls) assert.deepEqual(object(target).topics, ["self", "search", "overview"]);
    assert.equal(changed.mock.calls.filter(({ arguments: [id, partition] }) => id === schedule && partition === project.project_id).length, 0);
  };
  const target = new Date(Date.now() + 12 * 60 * 60_000);
  const time = `${String(target.getHours()).padStart(2, "0")}:${String(target.getMinutes()).padStart(2, "0")}`;
  const input = subject.input("同一个真实任务", time), results: Array<{ task: Record<string, unknown>; callId: unknown; actor: string; audience: string }> = [];
  const fromPage = await page(home, subject.path(project.project_id) + "/tasks", input);
  assert.equal(fromPage.status, 201, JSON.stringify(fromPage.body));
  results.push({ task: object(fromPage.body.task), callId: fromPage.callId, actor: "web-user", audience: "user" });
  assertChanged(1);
  const fromMcp = await mcpCall(mcp, subject.create.capability_id, input);
  assert.notEqual(fromMcp.result.isError, true, JSON.stringify(fromMcp.result));
  results.push({ task: object(fromMcp.body.task), callId: fromMcp.callId, actor: clientId, audience: "mcp" });
  assertChanged(2);
  const beforeLowPort = await home.web.get(subject.path(project.project_id)), lowPortId = newCallId();
  await withCallId(lowPortId, () => assert.rejects(home.host.actionClient(project.reference).invoke(hostOwnCall(project.reference), subject.create, input), { code: "actions.forbidden" }));
  assert.equal(row(home, lowPortId, subject.create.capability_id).code, "actions.forbidden");
  assert.deepEqual(await home.web.get(subject.path(project.project_id)), beforeLowPort, "the low port borrows no ambient write permission");
  assertChanged(2);
  const sdk = await scheduleSdk(t, home, project);
  const typedId = newCallId(), fromTyped = await withCallId(typedId, () => sdk.invoke(subject.create, input));
  results.push({ task: object(fromTyped.task), callId: typedId, actor: "schedule-sdk-owner", audience: "plugin" });
  assertChanged(3);
  for (const result of results) {
    const record = row(home, result.callId, subject.create.capability_id);
    assert.deepEqual([record.ok, record.operation, record.actor_id, record.audience, record.project_id, (record as unknown as Record<string, unknown>).path],
      [true, "command", result.actor, result.audience, project.project_id, undefined]);
    assert.deepEqual([result.task.title, result.task.instructions, result.task.clock_label, result.task.enabled],
      [input.title, input.instructions, time, true]);
    assert.ok(typeof result.task.next_due_at === "string");
    assert.ok(Math.abs(Date.parse(result.task.next_due_at) - target.getTime()) < 60_000, JSON.stringify(result.task));
  }
  assert.equal(new Set(results.map(result => result.callId)).size, 3);
  const persisted = await home.web.get<{ tasks: Array<{ task_id: string; title: string; clock_label: string; enabled: boolean }> }>(subject.path(project.project_id));
  for (const result of results) assert.ok(persisted.tasks.some(task => task.task_id === result.task.task_id && task.title === input.title && task.clock_label === time && task.enabled));
});

test("113 P3 C-05 C-11 S-15 no entry takes a handed-on mark from the caller: a page request and an MCP call naming a delegating plugin are recorded and judged as the caller's own", { timeout: 60_000 }, async t => {
  // 统筹 12-05 security review (not the user's words): `delegated_by` is set only by the Host where a plugin's action directory or scene hands a
  // call on; the permission service asks that plugin too. Neither a page request (a header) nor an MCP call (its params and `_meta`) can name one.
  const home = await openTestHome(t), project = await home.createProject("Forged delegation", [builtinPluginUuid("schedule")]);
  await home.grant(clientId, project.project_id, [subject.create, subject.delete, subject.list]);
  const mcp = mcpFor(home, project); t.after(() => mcp.close());
  const forged = "133dbe5c-6e23-4645-85f1-2a500d1ac090";
  const target = new Date(Date.now() + 12 * 60 * 60_000), time = `${String(target.getHours()).padStart(2, "0")}:${String(target.getMinutes()).padStart(2, "0")}`;
  const response = await fetch(home.origin + (subject.path(project.project_id) + "/tasks").replace("/list/tasks", "/tasks"), { method: "POST", headers: { origin: home.origin, "content-type": "application/json",
    "x-molis-work-control-token": home.controlToken, "x-molis-work-idempotency-key": randomUUID(), "x-molis-work-delegated-by": forged },
    body: JSON.stringify(subject.input("页面带来的转交标记", time)) });
  assert.equal(response.status, 201, await response.clone().text());
  const fromPage = row(home, response.headers.get("x-molis-work-call-id"), subject.create.capability_id);
  assert.deepEqual([fromPage.ok, fromPage.audience, fromPage.delegated_by], [true, "user", undefined], "the page request is the person's own");
  const name = `molis_work_v1_action_${subject.create.capability_id}`;
  const result = object((await mcp.handleMessage({ jsonrpc: "2.0", id: 3, method: "tools/call",
    params: { name, arguments: subject.input("MCP 带来的转交标记", time), delegated_by: forged, _meta: { delegated_by: forged } } }))?.result);
  assert.notEqual(result.isError, true, JSON.stringify(result));
  const fromMcp = row(home, isCrossEntryObject(result._meta) ? result._meta["molis-work/callId"] : undefined, subject.create.capability_id);
  assert.deepEqual([fromMcp.ok, fromMcp.audience, fromMcp.delegated_by], [true, "mcp", undefined], "the MCP call is the client's own");
});

// R8 batches 3 and 4 (RAC-180, RAC-182): the Agent service is plugin-only actions, so the refusals here are the action service's, each
// recorded, and the identity a session is opened for is never the request's to give.
test("W3-09-1-01 T4: the Agent service records refusals, requires its original plugin identity and leaves successful reads unrecorded", { timeout: 60_000 }, async t => {
  let actions: BoundActionClient | undefined;
  const definition: PluginDefinition = {
    manifest: { plugin_uuid: "dadb60f5-d9b1-46dd-b6d8-b54f3bfaa100", name: "Typed service fixture", kind: "app",
      publisher: { publisher_id: "fixture" }, entrypoints: [{ deployment: "local", entrypoint: "./entry.mjs" }],
      permissions: [], capabilities: { provides: [] },
      artifacts: { produces: [], consumes: [] }, ui: { contributions: [] }, actions: [] },
    async start(context) { actions = context.services?.actions; return { kind: "app", views: [], actions: [] }; }, async stop() {},
  };
  const home = await openTestHome(t, { host: { pluginFixtures: { project: [definition] } } });
  const project = await home.createProject("Cross entry typed service", [builtinPluginUuid("schedule")]);
  await home.host.inspectActions({ actor_id: "web-user", project_id: project.project_id, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [] }, project.reference);
  assert.ok(actions, "the production executor opened the fixture's declared service port");
  const changed = t.mock.method(home.host.search!, "changed");
  const fields = (record: ReturnType<typeof row>) => [record.operation, record.actor_id, record.audience, record.ok, record.code, record.refused];
  // A caller that is not a plugin has no plugin identity to open a session for: refused before any Runtime is asked.
  const directId = newCallId();
  await withCallId(directId, () => assert.rejects(home.host.actionClient(project.reference).invoke(hostOwnCall(project.reference), service.createSession, ["prologue", { title: "refused" }] as never),
    { code: "actions.forbidden" }));
  assert.deepEqual(fields(row(home, directId, service.createSession.capability_id)), ["command", "local-host", "user", false, "actions.forbidden", true]);
  // The plugin's own call cannot name another owner (W1-b): the forged identity is dropped before the service, which answers exactly as it
  // does for the same call without it, as the plugin; the row names the dropped fields and none of their values.
  const native = actions, forgedId = newCallId(), plainId = newCallId();
  const forged = ["prologue", { project_id: "foreign", plugin_id: "ec816a07-64a6-4a90-a5d1-0df59fc85458", install_id: "foreign", actor_id: "foreign", title: "refused" }] as never;
  const code = (call: Promise<unknown>) => call.then(() => "ok", (error: { code?: string }) => error.code);
  const answers = [await withCallId(forgedId, () => code(native.invoke(service.createSession, forged))),
    await withCallId(plainId, () => code(native.invoke(service.createSession, ["prologue", { title: "refused" }] as never)))];
  assert.equal(answers[0], answers[1], "the forged owner changes nothing");
  assert.notEqual(answers[0], "ok");
  const forgedRow = row(home, forgedId, service.createSession.capability_id);
  assert.deepEqual(fields(forgedRow), fields(row(home, plainId, service.createSession.capability_id)));
  assert.deepEqual(fields(forgedRow).slice(1, 3), ["web-user", "plugin"]);
  assert.deepEqual([...(forgedRow as { undeclared_fields?: string[] }).undeclared_fields ?? []].sort(), ["[].actor_id", "[].install_id", "[].plugin_id", "[].project_id"]);
  assert.doesNotMatch(JSON.stringify(home.host.callLog!.find(forgedId)), /foreign|ec816a07-64a6-4a90-a5d1-0df59fc85458/u);
  // Without a forged owner the same call reaches the service as the plugin, whose refusal is recorded as the service's own.
  const missingId = newCallId();
  await withCallId(missingId, () => assert.rejects(native.invoke(service.createSession, ["no-such-runtime", { title: "own" }] as never), { code: "agent.runtime_unknown" }));
  assert.deepEqual(fields(row(home, missingId, service.createSession.capability_id)), ["command", "web-user", "plugin", false, "agent.runtime_unknown", undefined]);
  const readId = newCallId();
  assert.ok(Array.isArray(await withCallId(readId, () => native.invoke(service.listRuntimes, []))));
  assert.deepEqual(home.host.callLog!.find(readId), [], "a successful query is not a platform command");
  assert.equal(changed.mock.calls.length, 0, "the Agent service creates no plugin owner-change signal");
});

test("W3-09-1-01 T2: an owner refusal keeps its code and each page/MCP/SDK action diagnostic row without changing tasks; page and MCP show it in the owner's own words", { timeout: 60_000 }, async t => {
  const home = await openTestHome(t), project = await home.createProject("Cross entry refusals", [builtinPluginUuid("schedule")]);
  await home.grant(clientId, project.project_id, [subject.create, subject.setEnabled, subject.list]);
  const mcp = mcpFor(home, project); t.after(() => mcp.close());
  const path = subject.path(project.project_id), before = await home.web.get(path);
  // A keyed refusal reaches the page and MCP in the owner's own words for the Home's language (one translation for both); the SDK keeps the thrown error.
  const ownWords = JSON.parse(await readFile(join(import.meta.dirname, "../plugins/native/schedule/locales/zh.json"), "utf8")).messages["schedule.error.task-missing"];
  assert.equal(typeof ownWords, "string");
  const refusedPage = await page(home, path + "/tasks/missing/enabled", { enabled: false });
  assert.equal(refusedPage.status, 404); assert.equal(refusedPage.body.code, subject.missing.code); assert.equal(refusedPage.body.error, ownWords);
  assert.equal(refusedPage.callId, refusedPage.body.call_id);
  const refusedMcp = await mcpCall(mcp, subject.setEnabled.capability_id, { task_id: "missing", enabled: false });
  assert.equal(refusedMcp.result.isError, true); assert.equal(refusedMcp.body.code, subject.missing.code); assert.equal(refusedMcp.body.error, ownWords);
  const typedId = newCallId();
  const sdk = await scheduleSdk(t, home, project);
  await withCallId(typedId, () => assert.rejects(sdk.invoke(subject.setEnabled, { task_id: "missing", enabled: false }), subject.missing));
  for (const id of [refusedPage.callId, refusedMcp.body.call_id, typedId]) {
    const record = row(home, id, subject.setEnabled.capability_id);
    assert.deepEqual([record.ok, record.code, record.refused, record.operation], [false, subject.missing.code, undefined, "command"]);
  }
  const again = await page(home, path + "/tasks/missing/enabled", { enabled: false });
  assert.equal(again.status, 404); assert.notEqual(again.callId, refusedPage.callId);
  row(home, again.callId, subject.setEnabled.capability_id); row(home, refusedPage.callId, subject.setEnabled.capability_id);
  assert.deepEqual(await home.web.get(path), before, "all refused paths leave the owner's persisted tasks unchanged");
});

test("W3-09-1-01 T7: Todo writes in a project made from an earlier read land on the latest item through the page and actual MCP alike, each recorded once", { timeout: 60_000 }, async t => {
  const home = await openTestHome(t), project = await home.createProject("Home scope caller", [builtinPluginUuid("todo")]);
  // Todo answers in the partition it is in (batch 108): the page and the MCP client both reach this project's.
  const items = `/projects/${project.project_id}/api/plugins/e09bb1cc-e709-492a-a1f8-b27ed89514c8/items`;
  await home.grant(clientId, project.project_id, [todo.create, todo.get, todo.status]);
  const mcp = mcpFor(home, project); t.after(() => mcp.close());
  const created = await page(home, items, { title: "本人保留的真实待办" });
  assert.equal(created.status, 200, JSON.stringify(created.body));
  const item = object(created.body.item); assert.ok(typeof item.id === "string"); assert.ok(typeof item.revision === "number");
  const path = `${items}/${encodeURIComponent(item.id)}`;
  const updated = await page(home, path + "/status", { status: "doing" });
  assert.equal(updated.status, 200, JSON.stringify(updated.body));
  // Both callers read the item before the change above: neither is refused, and each lands on the item as it is now.
  const fromPage = await page(home, path + "/status", { status: "done" });
  assert.equal(fromPage.status, 200, JSON.stringify(fromPage.body));
  const fromMcp = await mcpCall(mcp, todo.status.capability_id, { id: item.id, status: "doing" });
  assert.notEqual(fromMcp.result.isError, true, JSON.stringify(fromMcp.result));
  for (const id of [fromPage.callId, fromMcp.callId]) {
    const record = row(home, id, todo.status.capability_id);
    assert.deepEqual([record.ok, record.project_id, record.refused], [true, project.project_id, undefined]);
  }
  assert.notEqual(fromPage.callId, fromMcp.callId);
  const state = await home.web.get<{ item: { status: string; revision: number } }>(path);
  assert.equal(state.item.status, "doing"); assert.equal(state.item.revision, item.revision + 3);
});

test("W3-09-1-01 T5: a real Shelf page caller retains the operation id on schema refusal before any owner write", { timeout: 60_000 }, async t => {
  const home = await openTestHome(t), project = await home.createProject("Literal page caller", []);
  const path = `/projects/${encodeURIComponent(project.project_id)}/api/platform/shelf`;
  const before = await home.web.get(path + "/");
  const refused = await page(home, path + "/items", { text: "原材料保留", mime: "x".repeat(201) });
  assert.equal(refused.status, 400); assert.equal(refused.body.code, "actions.input_invalid");
  assert.equal(refused.callId, refused.body.call_id);
  const record = row(home, refused.callId, shelfActions.admit.capability_id);
  // A Home plugin route under a project's prefix runs in that project, so the row names the page's project.
  assert.deepEqual([record.ok, record.code, record.refused, record.project_id, record.actor_id], [false, "actions.input_invalid", true, project.project_id, "web-user"]);
  assert.deepEqual(await home.web.get(path + "/"), before, "invalid material creates no Shelf item or job");
});

test("W3-09-1-01 T6: a stopped Runtime withdraws its actions and rejects page and saved gateway access without owner writes", { timeout: 60_000 }, async t => {
  const home = await openTestHome(t), project = await home.createProject("Disabled cross entry", [builtinPluginUuid("schedule")]);
  await home.grant(clientId, project.project_id, [subject.create, subject.list]);
  const path = subject.path(project.project_id), before = await home.web.get(path);
  const connection = await home.mcp(clientId, project.project_id);
  await home.web.delete(`/api/settings/projects/${encodeURIComponent(project.project_id)}/plugins`, { plugin_id: builtinPluginUuid("schedule"), expected_revision: await projectPluginRevision(home.web, project.project_id) });
  const input = subject.input("停用后不得新建", "23:00");
  const refusedPage = await page(home, path + "/tasks", input);
  assert.equal(refusedPage.status, 403); assert.equal(refusedPage.body.code, "actions.plugin_disabled");
  assert.equal(refusedPage.callId, null); assert.equal(refusedPage.body.call_id, undefined, "the page is rejected before entering an action");
  assert.ok(typeof refusedPage.body.error === "string");
  const gatewayId = newCallId();
  await withCallId(gatewayId, () => assert.rejects(connection.client.invoke(connection.caller, subject.create, input),
    { code: "actions.plugin_disabled" }));
  // The Host's own project client refuses the disabled partition plugin as the gateway does (`registerPluginOffHere`, BL-088).
  const hostId = newCallId();
  await withCallId(hostId, () => assert.rejects(home.host.actionClient(project.reference).invoke(hostOwnCall(project.reference), subject.create, input),
    { code: "actions.plugin_disabled" }));
  assert.equal(row(home, hostId, subject.create.capability_id).code, "actions.plugin_disabled");
  const diagnostics = await fetch(home.origin + "/settings/diagnostics?call=" + hostId.slice(0, 8));
  assert.equal(diagnostics.status, 200);
  const html = await diagnostics.text();
  assert.ok(html.includes(`data-molis-call-id="${hostId}"`));
  assert.match(html, /actions\.plugin_disabled/u); assert.match(html, /未执行/u);
  await home.web.post(`/api/settings/projects/${encodeURIComponent(project.project_id)}/plugins`, { plugin_id: builtinPluginUuid("schedule"), expected_revision: await projectPluginRevision(home.web, project.project_id) });
  assert.deepEqual(await home.web.get(path), before, "reenabling exposes the unchanged owner's task facts");
});

test("W3-09-2-01: a stopped Runtime removes the MCP tool even with a saved grant; reenabling preserves owner facts and revocation still applies", { timeout: 60_000 }, async t => {
  const home = await openTestHome(t), project = await home.createProject("Named unavailable action", [builtinPluginUuid("schedule")]);
  await home.grant(clientId, project.project_id, [subject.create, subject.list]);
  const path = subject.path(project.project_id), before = await home.web.get(path);
  const mcp = mcpFor(home, project); t.after(() => mcp.close());
  await home.web.delete(`/api/settings/projects/${encodeURIComponent(project.project_id)}/plugins`, { plugin_id: builtinPluginUuid("schedule"), expected_revision: await projectPluginRevision(home.web, project.project_id) });
  const input = subject.input("隐藏能力不得写入", "23:00"), fromMcp = await mcpCall(mcp, subject.create.capability_id, input, false);
  assert.equal(fromMcp.result.isError, true); assert.equal(fromMcp.body.code, "actions.plugin_disabled");
  assert.ok(typeof fromMcp.body.error === "string");
  const disabledRows = home.host.callLog!.recent(100).filter(row => row.capability_id === subject.create.capability_id);
  assert.ok(disabledRows.every(row => row.refused && row.code === "actions.plugin_disabled"), "disabled plugin calls are refused before execution");
  const beforeRevokedCalls = disabledRows.length;
  const ungranted = await mcp.handleMessage({ jsonrpc: "2.0", id: 3, method: "tools/call", params: {
    name: `molis_work_v1_action_${subject.delete.capability_id}`, arguments: { task_id: "missing" } } });
  assert.match(JSON.stringify(ungranted), /mcp\.tool_unknown/u);
  assert.equal(home.host.callLog!.recent(100).filter(row => row.capability_id === subject.delete.capability_id).length, 0);
  await home.web.post(`/api/settings/projects/${encodeURIComponent(project.project_id)}/plugins`, { plugin_id: builtinPluginUuid("schedule"), expected_revision: await projectPluginRevision(home.web, project.project_id) });
  assert.deepEqual(await home.web.get(path), before, "the denied calls preserve actual owner facts after reenabling");
  await home.revoke(clientId, project.project_id, [subject.create]);
  const denied = await mcp.handleMessage({ jsonrpc: "2.0", id: 4, method: "tools/call", params: {
    name: `molis_work_v1_action_${subject.create.capability_id}`, arguments: input } });
  // Removing the saved grant makes this dynamic tool unknown; no second Host row is made.
  assert.match(JSON.stringify(denied), /mcp\.tool_unknown/u);
  assert.equal(home.host.callLog!.recent(100).filter(row => row.capability_id === subject.create.capability_id).length, beforeRevokedCalls, "revoked authority never enters the Host");
});

test("W3-09-3-01/02: actual Todo MCP batch writes in a project land on the items as they are, the same as the person's page", { timeout: 60_000 }, async t => {
  const home = await openTestHome(t), project = await home.createProject("Versioned external caller", [builtinPluginUuid("todo")]);
  // Todo answers in the partition it is in (batch 108): the page and the MCP client both reach this project's.
  const items = `/projects/${project.project_id}/api/plugins/e09bb1cc-e709-492a-a1f8-b27ed89514c8/items`;
  await home.grant(clientId, project.project_id, [todo.create, todo.get, todo.status, todo.batch]);
  const mcp = mcpFor(home, project); t.after(() => mcp.close());
  const first = await page(home, items, { title: "第一个真实待办" }), second = await page(home, items, { title: "第二个真实待办" });
  assert.equal(first.status, 200); assert.equal(second.status, 200);
  const a = object(first.body.item), b = object(second.body.item);
  assert.ok(typeof a.id === "string" && typeof b.id === "string" && typeof a.revision === "number" && typeof b.revision === "number");
  const ids = [a.id, b.id], paths = ids.map(id => `${items}/${encodeURIComponent(id)}`);
  const changed = await mcpCall(mcp, todo.batch.capability_id, { ids, change: { status: "doing" } });
  assert.notEqual(changed.result.isError, true, JSON.stringify(changed.result));
  for (const [index, path] of paths.entries()) {
    const state = await home.web.get<{ item: { status: string; revision: number } }>(path);
    assert.equal(state.item.status, "doing"); assert.equal(state.item.revision, Number([a.revision, b.revision][index]) + 1);
  }
  // Without any revision the MCP write goes through, as the page's does.
  const unversioned = await mcpCall(mcp, todo.batch.capability_id, { ids, change: { status: "open" } });
  assert.notEqual(unversioned.result.isError, true, JSON.stringify(unversioned.result));
  assert.equal((await home.web.get<{ item: { status: string } }>(paths[1]!)).item.status, "open");
  const fromPerson = await page(home, paths[0]! + "/status", { status: "done" });
  assert.equal(fromPerson.status, 200);
  assert.equal((await home.web.get<{ item: { status: string } }>(paths[0]!)).item.status, "done");
});
