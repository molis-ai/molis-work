import { pageText } from "./fixtures/page-text.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { changeMcpClientCredential } from "@molis-ai/molis-work-app-local-host/testing";
import assert from "node:assert/strict";
import test from "node:test";
import { capability } from "@molis-ai/molis-work-contracts/platform/permissions";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openMolisWorkProjectCatalog, withMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { LocalMcpServer, MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { molisWorkHostProjectReference } from "@molis-ai/molis-work-app-local-host/testing";
import { ActionError, type ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import { createSingleHomeTestWebServer as createMolisWorkWebServer } from "./fixtures/local-web-core.js";
import { clientGrants } from "./fixtures/mcp-client-grants.js";
import { molisWorkActionToolName } from "@molis-ai/molis-work-app-mcp";

type AccessEntry = { capability_id: string; provider_id: string; status: string; reason?: string; can_enable: boolean; can_revoke: boolean; everywhere?: true };
type Access = { client_id: string; project_id: string | null; client_switch: boolean | null; actions: Array<{ capability_id: string; availability: { available: boolean }; action: { effect: string }; provider: { provider_id: string } }>; entries: AccessEntry[] };

/**
 * What a client may call is the permission service's answer (batch 113 BLIND-14, user 12-06 「每个空间一个开关（推荐）」): the person turns an
 * outside client's switch in one space on or off, and turns single actions on (a lasting allow) or off (an explicit deny). The route takes
 * each request changes one stable provider's action grant. Versions and permission-set changes keep that identity.
 */
test("local management discovers an unknown plugin, turns a client on in one space and one action off and on, and takes no supplied permissions", { timeout: 30_000 }, async () => {
  const home = await mkdtemp(join(tmpdir(), "mcp-action-settings-")), token = "mcp-action-grant-test-control-token";
  const host = new MolisWorkLocalHost({ homeDirectory: home });
  const access = host.ensureWebCatalog(home, openMolisWorkProjectCatalog);
  const catalog = await host.configurePersonalPlanning(home, access.withCatalog)({ homeDirectory: home }, current => current);
  const created = await catalog.createProject({ display_name: "授权范围", actor_id: "test" });
  catalog.addProjectPlugin({ project_id: created.project_id, plugin_id: builtinPluginUuid("goals"), actor_id: "test" });
  const project = catalog.getProject(created.project_id);
  const ref = molisWorkHostProjectReference({ projectId: project.project_id, databasePath: project.database_path });
  let connected = true, calls = 0;
  const id = `unknown.${randomUUID()}`;
  const definition: ActionDefinition = { capability_id: id, operation: "command", action: {
    title: "Unknown", description: "A new plugin's declared operation", kind: "operation", effect: "local_write", scope: "project", audiences: ["mcp"], permissions: ["fixture:write"], subject_kinds: [],
    input_schema: { type: "object", properties: { payload: { type: "string" } }, required: ["payload"] }, output_schema: { type: "integer" },
  } };
  const stop = host.actionRegistry(ref).registerProvider({ provider: { provider_id: id, title: "未知插件", kind: "plugin" }, definitions: [definition],
    handlers: [{ capability_id: id, handle: () => ++calls, availability: () => connected ? { available: true } : { available: false, code: "fixture.offline", reason: "服务未连接" } }] });
  const server = createMolisWorkWebServer({ homeDirectory: home, localHost: host, controlToken: token });
  try {
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address(); assert.ok(address && typeof address === "object"); const origin = `http://127.0.0.1:${address.port}`;
    const input = { client_id: "runtime:external", project_id: project.project_id, capability_id: id, provider_id: id, enabled: true };
    const endpoint = `${origin}/api/settings/mcp/actions`;
    const send = (value: unknown, authorized = true) => fetch(endpoint, { method: "POST", body: JSON.stringify(value), headers: {
      origin, "content-type": "application/json", "x-molis-work-idempotency-key": randomUUID(), ...(authorized ? { "x-molis-work-control-token": token } : {}),
    } });
    const turn = (client: string, on: boolean, projectId: string | null = input.project_id) => send({ client_id: client, project_id: projectId, client_switch: on });
    const read = async (client = input.client_id): Promise<Access> => {
      const response = await fetch(`${endpoint}?client_id=${client}&project_id=${input.project_id}`); assert.equal(response.status, 200); return response.json() as Promise<Access>;
    };
    const entry = (state: Access) => state.entries.find(row => row.capability_id === id)!;
    const initial = await read(); assert.ok(initial.actions.some(row => row.capability_id === id)); assert.equal(calls, 0);
    assert.equal(initial.client_switch, false, "a switch never set is off");
    assert.deepEqual([entry(initial).status, entry(initial).can_enable, entry(initial).can_revoke], ["ungranted", false, false]);
    assert.equal((await send(input, false)).status, 403);
    // The route takes the change alone: no permissions from the request, no version token, no set of peers.
    for (const extra of [{ permissions: ["everything"] }, { expected: { expected_absent: true } }, { with: [] }]) {
      const refused = await send({ ...input, ...extra });
      assert.equal(refused.status, 400, JSON.stringify(extra));
      assert.equal((await refused.json() as { code?: string }).code, "mcp.grant_invalid");
    }
    const homeSwitch = await turn(input.client_id, true, null);
    assert.equal(homeSwitch.status, 400, "a switch is for one space");
    assert.equal((await homeSwitch.json() as { code?: string }).code, "mcp.grant_invalid");
    // The Host's own Agent asks at every send, deletion and program: no lasting allow answers those, so none is offered; turning one off and back on is.
    const own = await read("agent:prologue"), asked = own.actions.filter(row => ["external_send", "destructive", "exec"].includes(row.action.effect));
    const ofAsked = (state: Access) => asked.map(row => state.entries.find(one => one.capability_id === row.capability_id && one.provider_id === row.provider.provider_id)!);
    assert.ok(asked.length > 1);
    assert.deepEqual(ofAsked(own).filter(row => row.status !== "ungranted" || row.can_enable || !row.can_revoke), []);
    const { capability_id, provider: { provider_id } } = asked[0]!, theirs = { client_id: "agent:prologue", project_id: input.project_id, capability_id, provider_id };
    const off = await send({ ...theirs, enabled: false }); assert.equal(off.status, 200, capability_id + await off.clone().text());
    assert.deepEqual([ofAsked(await read("agent:prologue"))[0]!].map(row => [row.status, row.can_enable]), [["disabled", true]]);
    assert.equal((await send({ ...theirs, enabled: true })).status, 200);
    assert.deepEqual([ofAsked(await read("agent:prologue"))[0]!].map(row => [row.status, row.can_enable, row.can_revoke]), [["ungranted", false, true]], "back on, it still asks each time and does not say otherwise");
    const agentSwitch = await turn("agent:prologue", true);
    assert.equal(agentSwitch.status, 400, "the built-in Agent has no switch");
    assert.equal((await agentSwitch.json() as { code?: string }).code, "mcp.grant_invalid");
    const openDefault = initial.entries.find(row => row.status === "public" && !row.can_enable && !row.can_revoke);
    assert.ok(openDefault, "expected at least one permission-free reversible system action entry");
    const refusedOpen = await send({ client_id: input.client_id, project_id: input.project_id, capability_id: openDefault.capability_id, provider_id: openDefault.provider_id, enabled: false });
    assert.equal(refusedOpen.status, 400, "permission-free reversible system actions cannot be toggled off per external client (User 12-06 §5.6)");
    assert.equal((await refusedOpen.json() as { code?: string }).code, "mcp.grant_invalid");
    assert.deepEqual(await clientGrants(host, input.client_id), [], "nothing refused was stored");

    const switched = await turn(input.client_id, true); assert.equal(switched.status, 200, await switched.clone().text());
    assert.deepEqual(await switched.json(), { client_id: input.client_id, project_id: input.project_id, client_switch: true });
    // A second client is turned on too and never turned off: one client's change leaves the other's alone.
    const never = { ...input, client_id: "runtime:never-revoked" };
    assert.equal((await turn(never.client_id, true)).status, 200);
    assert.equal(calls, 0, "metadata discovery and turning a client on must not invoke the plugin");
    const enabled = await read();
    assert.equal(enabled.client_switch, true);
    assert.equal(enabled.actions.find(row => row.capability_id === id)?.availability.available, true);
    assert.deepEqual([entry(enabled).status, entry(enabled).can_revoke], ["public", true], "an ordinary write passes on the space's default once the client is on");
    // R-12: what the client reaches beyond this space stands in the same list, marked, and is taken back there; the answer holds in every space.
    const beyond = (state: Access) => state.entries.filter(row => row.everywhere);
    const shelf = beyond(enabled).find(row => row.capability_id === "shelf.subject.read")!;
    assert.deepEqual([shelf.status, shelf.can_revoke], ["public", true], "the Shelf is open to it from any space that is on");
    assert.equal(entry(enabled).everywhere, undefined);
    const listed = await fetch(`${endpoint}?client_id=${input.client_id}&project_id=${input.project_id}&format=html`).then(response => response.json()) as { html: string };
    assert.ok(listed.html.indexOf(id) < listed.html.indexOf("data-mcp-everywhere-group") && listed.html.indexOf("data-mcp-everywhere-group") < listed.html.lastIndexOf("shelf.subject.read"));
    const taken = await send({ ...input, capability_id: shelf.capability_id, provider_id: shelf.provider_id, enabled: false });
    assert.equal(taken.status, 200, await taken.clone().text());
    assert.deepEqual([beyond(await read()).find(row => row.capability_id === shelf.capability_id)!.status, beyond(await read(never.client_id)).find(row => row.capability_id === shelf.capability_id)!.status], ["disabled", "public"]);
    const everywhereElse = await fetch(`${endpoint}?client_id=${input.client_id}`).then(response => response.json()) as Access;
    assert.equal(everywhereElse.entries.find(row => row.capability_id === shelf.capability_id)!.status, "disabled");
    connected = false;
    assert.equal(entry(await read()).status, "unavailable");
    assert.equal(entry(await read()).reason, pageText("zh")("common.error.unavailable"),
      "a refusal that names no words reads as the shared sentence, never the owner's developer reason");
    connected = true;
    const page = await fetch(`${origin}/settings/runtimes?client=${input.client_id}&project=${input.project_id}`);
    assert.equal(page.status, 200);
    assert.match(await page.text(), /runtime:external/);
    changeMcpClientCredential(home, "runtime:external", "connect");
    const external = new LocalMcpServer(withMolisWorkProjectCatalog, "runtime", { projectId: project.project_id,
      databasePath: project.database_path, webBaseUrl: origin }, { homeDirectory: home,
      runtimeContext: { runtime_id: "external", stable_work_context_id: null, host_declares_stable: false } }, host);
    try {
      const reply = await external.handleMessage({ id: 1, method: "tools/call", params: {
        name: molisWorkActionToolName(definition), arguments: { payload: "a legitimate plugin field" },
      } }) as any;
      assert.equal(reply.result.isError, false, JSON.stringify(reply));
      assert.deepEqual(reply.result.structuredContent, { result: 1 });
      // W3-01 D: the command left a row, so its result names the operation; a refused call names it in the error text; and a number the
      // Runtime puts in `_meta` is not taken.
      const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
      const ranId = String(reply.result._meta?.["molis-work/callId"]);
      assert.match(ranId, UUID);
      const ranRow = host.callLog!.find(ranId)[0];
      assert.deepEqual([ranRow?.capability_id, ranRow?.ok, ranRow?.operation, ranRow?.audience], [id, true, "command", "mcp"]);
      const forged = "11111111-2222-4333-8444-555555555555";
      const refusedReply = await external.handleMessage({ id: 2, method: "tools/call", params: { name: molisWorkActionToolName(definition), arguments: { payload: 5 },
        _meta: { "molis-work/callId": forged, call_id: forged, callId: forged } } }) as { result: { isError: boolean; content: Array<{ text: string }>; _meta?: Record<string, unknown> } };
      assert.equal(refusedReply.result.isError, true);
      assert.equal(refusedReply.result._meta, undefined, "an error carries its number in its text, not in `_meta`");
      const refusedId = /"call_id":"([0-9a-f-]{36})"/.exec(refusedReply.result.content[0].text)?.[1];
      assert.match(String(refusedId), UUID, refusedReply.result.content[0].text);
      assert.notEqual(refusedId, forged);
      assert.deepEqual(host.callLog!.find(forged), []);
      const refusedRow = host.callLog!.find(refusedId!)[0];
      assert.deepEqual([refusedRow?.refused, refusedRow?.code, refusedRow?.capability_id], [true, "actions.input_invalid", id]);
      // A failure before any action was reached is no call: it leaves no row, so its text names no number.
      const unknown = await external.handleMessage({ id: 3, method: "tools/call", params: { name: "molis_work_v1_action_nobody.has.this", arguments: {} } }) as
        { result: { isError: boolean; content: Array<{ text: string }> } };
      assert.equal(unknown.result.isError, true);
      assert.doesNotMatch(unknown.result.content[0]!.text, /call_id/);

      // The person turns this one action off: an explicit deny that beats the space's default, for this client only (C-09).
      const off = await send({ ...input, enabled: false }); assert.equal(off.status, 200, await off.clone().text());
      assert.deepEqual(await off.json(), { client_id: input.client_id, project_id: input.project_id, capability_id: id, provider_id: id, enabled: false });
      assert.deepEqual([entry(await read()).status, entry(await read()).can_enable], ["disabled", true]);
      assert.equal(entry(await read(never.client_id)).status, "public", "turning one client's action off leaves the other client's");
      const afterOff = await external.handleMessage({ id: 4, method: "tools/call", params: { name: molisWorkActionToolName(definition), arguments: { payload: "x" } } }) as
        { result: { isError: boolean; content: Array<{ text: string }> } };
      assert.equal(afterOff.result.isError, true);
      assert.equal(calls, 1, "the call turned off never ran");
      const on = await send(input); assert.equal(on.status, 200, await on.clone().text());
      assert.deepEqual([entry(await read()).status, entry(await read()).can_revoke], ["enabled", true], "turned back on, it is the person's own allow");
      // The switch off refuses every action of the client in the space, the one allowed by hand included.
      assert.equal((await turn(input.client_id, false)).status, 200);
      const switchedOff = await read();
      assert.equal(switchedOff.client_switch, false);
      assert.equal(entry(switchedOff).status, "ungranted");
      assert.equal(entry(switchedOff).reason, "请先开启此空间的开关。");
    } finally { await external.close(); }
    assert.equal((await send({ ...input, provider_id: "replacement" })).status, 404);
    stop();
    assert.equal((await read()).entries.some(row => row.capability_id === id), false, "an action whose provider left is no longer listed");
    // As the Host's deletion service does (project-deletion-service.ts): the open project is released before its row and files go.
    await host.closeProject(project.database_path);
    await catalog.deleteProject({ project_id: project.project_id, actor_id: "test", delete_confirmed: true, idempotency_key: "delete-grant-scope" });
    const orphan = await read(never.client_id);
    assert.deepEqual([orphan.entries, orphan.client_switch], [[], null]);
    const orphanPage = await fetch(`${origin}/settings/runtimes?client=${never.client_id}&project=${never.project_id}`);
    assert.equal(orphanPage.status, 200);
    assert.match(await orphanPage.text(), /所选项目已不存在/);
    assert.equal(calls, 1);
  } finally {
    if (server.listening) await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    await host.close(); await rm(home, { recursive: true, force: true });
  }
});

test("an action that works through other actions is turned on with the ones it needs that are not let through yet; turning it off turns off that one action", { timeout: 30_000 }, async () => {
  const home = await mkdtemp(join(tmpdir(), "mcp-action-settings-together-")), token = "mcp-action-grant-together-control-token";
  const host = new MolisWorkLocalHost({ homeDirectory: home });
  const access = host.ensureWebCatalog(home, openMolisWorkProjectCatalog);
  const catalog = await host.configurePersonalPlanning(home, access.withCatalog)({ homeDirectory: home }, current => current);
  const created = await catalog.createProject({ display_name: "一起打开", actor_id: "test" });
  catalog.addProjectPlugin({ project_id: created.project_id, plugin_id: builtinPluginUuid("goals"), actor_id: "test" });
  const project = catalog.getProject(created.project_id), projectId = project.project_id;
  const ref = molisWorkHostProjectReference({ projectId, databasePath: project.database_path });
  const provider_id = `together.${randomUUID()}`;
  const action = (name: string, effect: ActionDefinition["action"]["effect"], required?: readonly ActionDefinition[]): ActionDefinition => ({
    capability_id: `${provider_id}.${name}`, operation: effect === "read" ? "query" : "command", action: {
      title: name, description: `The ${name} step`, kind: effect === "read" ? "query" : "operation", effect, scope: "project", audiences: ["mcp"], permissions: [], subject_kinds: [],
      input_schema: { type: "object" }, output_schema: { type: "integer" },
      ...(required ? { required_actions: required.map(row => ({ capability_id: row.capability_id, provider_id })) } : {}) } });
  const look = action("look", "read"), send = action("send", "external_send"), main = action("main", "local_write", [look, send]);
  const stop = host.actionRegistry(ref).registerProvider({ provider: { provider_id, title: "一起", kind: "plugin" }, definitions: [look, send, main],
    handlers: [look, send, main].map(row => ({ capability_id: row.capability_id, handle: () => 1 })) });
  const server = createMolisWorkWebServer({ homeDirectory: home, localHost: host, controlToken: token });
  try {
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address(); assert.ok(address && typeof address === "object"); const origin = `http://127.0.0.1:${address.port}`;
    const endpoint = `${origin}/api/settings/mcp/actions`;
    const post = (value: unknown) => fetch(endpoint, { method: "POST", body: JSON.stringify(value), headers: {
      origin, "content-type": "application/json", "x-molis-work-idempotency-key": randomUUID(), "x-molis-work-control-token": token } });
    const client = "runtime:together";
    const statuses = async () => {
      const state = await (await fetch(`${endpoint}?client_id=${client}&project_id=${projectId}`)).json() as Access;
      return [look, send, main].map(row => state.entries.find(entry => entry.capability_id === row.capability_id)?.status);
    };
    const change = (row: ActionDefinition, enabled: boolean) => post({ client_id: client, project_id: projectId, capability_id: row.capability_id, provider_id, enabled });
    assert.equal((await post({ client_id: client, project_id: projectId, client_switch: true })).status, 200);
    assert.deepEqual(await statuses(), ["public", "ungranted", "unavailable"],
      "a send waits for the person's allow (C-08); a read passes on the default; the write that needs the send cannot run yet");
    const on = await change(main, true); assert.equal(on.status, 200, await on.clone().text());
    assert.deepEqual(await statuses(), ["public", "enabled", "enabled"], "the send it needs is turned on with it; the read already passes and is left alone");
    assert.deepEqual((await clientGrants(host, client)).filter(row => row.capability !== "client:use").map(row => row.capability).sort(),
      [capability.mcpAction(provider_id, main.capability_id), capability.mcpAction(provider_id, send.capability_id)]);
    const off = await change(main, false); assert.equal(off.status, 200, await off.clone().text());
    assert.deepEqual(await statuses(), ["public", "enabled", "disabled"], "turning it off turns off that one action");
    assert.equal((await change(send, false)).status, 200);
    assert.deepEqual(await statuses(), ["public", "disabled", "disabled"]);
    assert.equal((await change(main, true)).status, 200);
    assert.deepEqual(await statuses(), ["public", "enabled", "enabled"], "a dependency the person turned off is turned on again with the action that needs it");
  } finally {
    stop();
    if (server.listening) await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    await host.close(); await rm(home, { recursive: true, force: true });
  }
});

test("RAC-1332 an oversized body answers 413 and a POST naming a missing project answers 404, both with their codes", { timeout: 30_000 }, async () => {
  const home = await mkdtemp(join(tmpdir(), "mcp-action-limits-")), token = "mcp-action-limits-test-control-token";
  const host = new MolisWorkLocalHost({ homeDirectory: home });
  const server = createMolisWorkWebServer({ homeDirectory: home, localHost: host, controlToken: token });
  try {
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address(); assert.ok(address && typeof address === "object"); const origin = `http://127.0.0.1:${address.port}`;
    const send = (body: string) => fetch(`${origin}/api/settings/mcp/actions`, { method: "POST", body, headers: {
      origin, "content-type": "application/json", "x-molis-work-idempotency-key": randomUUID(), "x-molis-work-control-token": token,
    } });
    const oversized = await send(JSON.stringify({ client_id: "runtime:external", project_id: null, padding: "x".repeat(300_000) }));
    assert.equal(oversized.status, 413, await oversized.clone().text());
    assert.equal((await oversized.json() as { code?: string }).code, "actions.input_too_large");
    const missing = await send(JSON.stringify({ client_id: "runtime:external", project_id: "no-such-project", capability_id: "x", provider_id: "x", enabled: true }));
    assert.equal(missing.status, 404, await missing.clone().text());
    assert.equal((await missing.json() as { code?: string }).code, "catalog.project_not_found");
    const missingSwitch = await send(JSON.stringify({ client_id: "runtime:external", project_id: "no-such-project", client_switch: true }));
    assert.equal(missingSwitch.status, 404, await missingSwitch.clone().text());
    assert.equal((await missingSwitch.json() as { code?: string }).code, "catalog.project_not_found");
  } finally {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    await host.close();
    await rm(home, { recursive: true, force: true });
  }
});

test("RAC-1333 the whole-read failures of the MCP settings answer by kind over HTTP, and an unknown failure keeps its text out", { timeout: 30_000 }, async () => {
  const home = await mkdtemp(join(tmpdir(), "mcp-action-get-")), token = "mcp-action-get-test-control-token";
  const host = new MolisWorkLocalHost({ homeDirectory: home });
  const access = host.ensureWebCatalog(home, openMolisWorkProjectCatalog);
  const catalog = await host.configurePersonalPlanning(home, access.withCatalog)({ homeDirectory: home }, current => current);
  const created = await catalog.createProject({ display_name: "整次读取", actor_id: "test" });
  catalog.addProjectPlugin({ project_id: created.project_id, plugin_id: builtinPluginUuid("goals"), actor_id: "test" });
  const project = catalog.getProject(created.project_id);
  const ref = molisWorkHostProjectReference({ projectId: project.project_id, databasePath: project.database_path });
  const id = `whole-read.${randomUUID()}`;
  const definition: ActionDefinition = { capability_id: id, operation: "command", action: {
    title: "Whole read", description: "An action that is discoverable but currently unavailable", kind: "operation", effect: "local_write", scope: "project", audiences: ["mcp"],
    permissions: [], subject_kinds: [], input_schema: { type: "object", properties: {} }, output_schema: { type: "integer" },
  } };
  const stop = host.actionRegistry(ref).registerProvider({ provider: { provider_id: id, title: "整次读取的插件", kind: "plugin" }, definitions: [definition],
    handlers: [{ capability_id: id, handle: () => 1, availability: () => ({ available: false as const, code: "fixture.offline", reason: "服务未连接" }) }] });
  const server = createMolisWorkWebServer({ homeDirectory: home, localHost: host, controlToken: token });
  const originalInspect = host.inspectActions;
  const replaceInspect = (next: typeof host.inspectActions) => Object.defineProperty(host, "inspectActions", { configurable: true, value: next });
  try {
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address(); assert.ok(address && typeof address === "object"); const origin = `http://127.0.0.1:${address.port}`;
    const read = () => fetch(`${origin}/api/settings/mcp/actions?client_id=runtime:external&project_id=${project.project_id}`);
    const post = (body: Record<string, unknown>) => fetch(`${origin}/api/settings/mcp/actions`, { method: "POST", body: JSON.stringify(body), headers: {
      origin, "content-type": "application/json", "x-molis-work-idempotency-key": randomUUID(), "x-molis-work-control-token": token,
    } });
    // The normal GET and the two business outcomes (single unavailable action, a project that is not there) are still 200.
    const initial = await read();
    assert.equal(initial.status, 200);
    const initialEntry = ((await initial.json()) as { entries: Array<{ capability_id: string; status: string }> }).entries.find(entry => entry.capability_id === id);
    assert.ok(initialEntry, "the single unavailable action is still listed as a business read");
    assert.equal(initialEntry.status, "ungranted");
    assert.equal((await fetch(`${origin}/api/settings/mcp/actions?client_id=runtime:external&project_id=no-such-project`)).status, 200);
    // A whole read that says the service is unavailable answers 503 with its code and the shared words for its kind.
    replaceInspect(async () => { throw new ActionError("actions.unavailable", "插件停用了", { text_key: "" }); });
    const unavailable = await read();
    assert.equal(unavailable.status, 503, await unavailable.clone().text());
    const unavailableBody = await unavailable.json() as { code?: string; error?: string };
    assert.equal(unavailableBody.code, "actions.unavailable");
    assert.equal(unavailableBody.error, pageText("zh")("common.error.unavailable"), "the raise's message never reaches the person; the shared words for the kind do");
    // Any other failure is the Host's unhandled answer: 500 with a diagnostic id on both methods, never the internal text.
    replaceInspect(async () => { throw new Error("内部秘密"); });
    for (const response of [await read(), await post({ client_id: "runtime:external", project_id: project.project_id, capability_id: id, provider_id: id, enabled: true })]) {
      assert.equal(response.status, 500, await response.clone().text());
      const body = await response.json() as { code?: string; error?: string; diagnostic_id?: string };
      assert.equal(body.code, "actions.execution_failed");
      assert.equal(typeof body.diagnostic_id, "string");
      assert.ok(body.diagnostic_id);
      assert.doesNotMatch(body.error ?? "", /内部秘密/);
    }
    // Restored: the normal read is 200 again and no grant was written.
    replaceInspect(originalInspect);
    const restored = await read();
    assert.equal(restored.status, 200);
    assert.equal(((await restored.json()) as Access).entries.find(entry => entry.capability_id === id)?.status, "ungranted");
    assert.deepEqual(await clientGrants(host, "runtime:external"), []);
  } finally {
    stop();
    replaceInspect(originalInspect);
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    await host.close();
    await rm(home, { recursive: true, force: true });
  }
});
