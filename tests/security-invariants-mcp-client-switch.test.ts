import assert from "node:assert/strict";
import test from "node:test";
import type { ActionCallContext, ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import { capability, type EffectClass, type UnifiedPermissionService } from "@molis-ai/molis-work-contracts/platform/permissions";
import { LocalHost, createHostPermissions, hostEnabledPlugins } from "@molis-ai/molis-work-app-local-host/testing";
import { assertMcpActionAuthority, clientSubjectKey, resolveMcpActionContext } from "../apps/local-host/dist/mcp-action-client.js";
import { authorizeMcpAction } from "../apps/local-host/dist/mcp-action-client.js";
import { mcpBackgroundAuthority } from "../apps/local-host/dist/mcp-action-client.js";
import { clientGrants } from "./fixtures/mcp-client-grants.js";
import { openTestHome } from "./fixtures/test-home.js";

// S-08 (batch 113 BLIND-14, user 12-06 「每个空间一个开关（推荐）」): what an outside MCP client may call is the permission service's answer,
// asked at every check. Its switch in a space (`client:use`) is what makes it an enabled part of the space; reads and ordinary writes then pass
// on the space default, a send out or a deletion only on the person's allow of that action (C-08), a single action the person turned off is
// refused, a folder set read-only is not written (SUP-03), and turning the switch off refuses the next check of every call, queued or under
// way, before its handler writes anything (C-09).

const PROJECT = "p1";
const CLIENT = "runtime:outside";
const person = { principal: { kind: "human" as const, entry: "workbench" as const }, project_id: PROJECT };
const caller: ActionCallContext = { actor_id: CLIENT, project_id: PROJECT, audience: "mcp", principal: { kind: "mcp_client", client_id: CLIENT }, permissions: [] };

function view(id: string, effect: ActionView["action"]["effect"], operation: "query" | "command" = "command"): ActionView {
  return { capability_id: id, operation, provider: { provider_id: "fixture-plugin", title: "Fixture", kind: "plugin" },
    availability: { available: true },
    action: { title: id, description: id, kind: operation === "query" ? "query" : "operation", effect, scope: "project", audiences: ["mcp"], permissions: [],
      subject_kinds: [], input_schema: { type: "object" }, output_schema: { type: "integer" } } };
}
const read = view("fixture.read", "read", "query"), write = view("fixture.write", "local_write"), send = view("fixture.send", "external_send"),
  remove = view("fixture.remove", "destructive");
const ref = (row: ActionView) => ({ capability_id: row.capability_id, provider_id: row.provider.provider_id });

function permissions(t: test.TestContext) {
  const held = createHostPermissions(undefined, hostEnabledPlugins({ projects: { openRuntimes: () => [] }, shelf: () => undefined }));
  t.after(() => held.close());
  return held.service;
}
const toggle = (service: UnifiedPermissionService, capabilityName: string, enabled: boolean) =>
  service.patchToggle(person, { scope: { kind: "partition", partitionId: PROJECT }, subjectKey: clientSubjectKey(CLIENT), capability: capabilityName, enabled });
const allowed = (service: UnifiedPermissionService) => (resolveMcpActionContext(caller, [read, write, send, remove], service).allowed_actions ?? []).map(row => row.capability_id);

test("S-08 C-09 an outside client whose switch in the space is off (or was never set) discovers and calls nothing there", async t => {
  const service = permissions(t);
  assert.deepEqual(allowed(service), []);
  for (const row of [read, write]) assert.throws(() => assertMcpActionAuthority(caller, [row], service, ref(row)), { code: "mcp.action_revoked", kind: "forbidden" });
  await toggle(service, capability.clientUse, true);
  assert.deepEqual(allowed(service), ["fixture.read", "fixture.write"], "switched on, it reads and writes ordinarily on the space default");
  await toggle(service, capability.clientUse, false);
  assert.deepEqual(allowed(service), []);
  assert.throws(() => assertMcpActionAuthority(caller, [read], service, ref(read)), { code: "mcp.action_revoked" });
  // The switch is per space: on in p1, the client is not on in p2.
  await toggle(service, capability.clientUse, true);
  assert.deepEqual(resolveMcpActionContext({ ...caller, project_id: "p2" }, [read], service).allowed_actions, []);
});

test("S-08 C-08 with the switch on, a send out or a deletion still waits for the person's allow of that one action", async t => {
  const service = permissions(t);
  await toggle(service, capability.clientUse, true);
  for (const row of [send, remove]) {
    assert.throws(() => assertMcpActionAuthority(caller, [row], service, ref(row)), { code: "mcp.action_revoked" }, row.capability_id);
  }
  await toggle(service, capability.actionOf(send.provider.provider_id, send.capability_id), true);
  assert.deepEqual(allowed(service), ["fixture.read", "fixture.write", "fixture.send"], "the allow opens that action and no other");
  // Turning one action off is an explicit deny: it beats the space default, and the switch staying on does not lift it.
  await toggle(service, capability.actionOf(write.provider.provider_id, write.capability_id), false);
  assert.throws(() => assertMcpActionAuthority(caller, [write], service, ref(write)), { code: "mcp.action_revoked" });
  assert.deepEqual(allowed(service), ["fixture.read", "fixture.send"]);
});

test("S-08 C-11 settings and dispatch grant the named provider only, and revocation leaves a same-named provider running", async t => {
  const home = await openTestHome(t, { catalogPolicy: false });
  const project = await home.createProject("Exact action grant");
  const ids = ["ae257821-982c-453d-be4d-7e76ed6a658c", "ec59ae3b-5b44-462f-8e68-1316eaf5d68e"];
  const rows = ids.map((provider_id, index): ActionView => ({ ...remove,
    provider: { ...remove.provider, provider_id, plugin_id: provider_id, project_id: project.project_id, title: `Provider ${index + 1}` } }));
  const writes: string[] = [];
  for (const row of rows) {
    t.after(home.host.actionRegistry(project.reference).registerProvider({ provider: row.provider, definitions: [row],
      handlers: [{ capability_id: row.capability_id, handle: () => writes.push(row.provider.provider_id) }] }));
  }
  const path = "/api/settings/mcp/actions";
  const input = { project_id: project.project_id, client_id: CLIENT };
  await home.web.post(path, { ...input, client_switch: true });
  const change = (row: ActionView, enabled: boolean) => home.web.post(path, { ...input, ...ref(row), enabled });
  const service = home.host.permissions!.service;
  const [first, second] = rows as [ActionView, ActionView];
  await service.recordGrant({ ...person, project_id: project.project_id }, { scope: { kind: "partition", partitionId: project.project_id },
    subjectKey: clientSubjectKey(CLIENT), capability: capability.action(remove.capability_id), origin: "explicit_grant" });
  await change(first, true);
  const mcp = await home.mcp(CLIENT, project.project_id);
  const invoke = (row: ActionView) => mcp.client.invoke(mcp.caller, ref(row), {});
  const settings = async () => {
    const query = new URLSearchParams(input);
    const state = await home.web.get<{ entries: Array<{ capability_id: string; provider_id: string; status: string }> }>(`${path}?${query}`);
    return Object.fromEntries(state.entries.filter(row => row.capability_id === remove.capability_id).map(row => [row.provider_id, row.status]));
  };
  assert.deepEqual(await settings(), { [ids[0]!]: "enabled", [ids[1]!]: "ungranted" });
  assert.equal(await invoke(first), 1);
  await assert.rejects(invoke(second), { code: "mcp.action_revoked" });

  const retain = mcpBackgroundAuthority(mcp.caller, () => service, rows, async () => rows, () => {});
  const unqualified = { capability_id: remove.capability_id };
  const firstWork = retain([unqualified]);
  await change(second, true);
  assert.throws(() => retain([unqualified]), { code: "actions.provider_ambiguous" });
  await change(second, false);
  await firstWork();
  await change(second, true);
  const secondWork = retain([ref(second)]);
  t.after(() => { firstWork.dispose?.(); secondWork.dispose?.(); });
  await change(first, false);
  assert.equal(firstWork.signal?.aborted, true);
  await secondWork();
  assert.equal(secondWork.signal?.aborted, false);
  assert.deepEqual(await settings(), { [ids[0]!]: "disabled", [ids[1]!]: "enabled" });
  await assert.rejects(invoke(first), { code: "mcp.action_revoked" });
  assert.equal(await invoke(second), 2);
  assert.deepEqual(writes, ids);
});

test("S-08 C-09 revoking a read in Permissions & Allowances stores off while the client switch stays on", async t => {
  const home = await openTestHome(t, { catalogPolicy: false });
  const project = await home.createProject("Revoke action grant");
  const provider = { ...read.provider, project_id: project.project_id };
  let reads = 0;
  t.after(home.host.actionRegistry(project.reference).registerProvider({ provider, definitions: [read],
    handlers: [{ capability_id: read.capability_id, handle: () => ++reads }] }));
  const path = "/api/settings/mcp/actions";
  const input = { client_id: CLIENT, project_id: project.project_id };
  await home.web.post(path, { ...input, client_switch: true });
  await home.web.post(path, { ...input, ...ref(read), enabled: true });
  const mcp = await home.mcp(CLIENT, project.project_id);
  const invoke = () => mcp.client.invoke(mcp.caller, ref(read), {});
  assert.equal(await invoke(), 1);
  const key = capability.actionOf(provider.provider_id, read.capability_id);
  const list = () => clientGrants(home.host, CLIENT);
  const grant = (await list()).find(row => row.capability === key && row.effect === "allow");
  assert.ok(grant);
  const events: string[] = [];
  t.after(home.host.permissions!.service.onRevoked(event => events.push(event.grantId)));
  await home.web.post("/api/settings/authorizations", { owner: "mcp-client", id: grant.grantId, expected: `${grant.grantId}:${grant.effect}`, answer: "deny" });
  assert.deepEqual(events, [grant.grantId]);
  assert.deepEqual((await list()).map(row => [row.capability, row.effect]).sort(), [[key, "deny"], [capability.clientUse, "allow"]]);
  assert.equal((await mcp.client.discover(mcp.caller)).some(row => row.capability_id === read.capability_id), false);
  await assert.rejects(invoke(), { code: "mcp.action_revoked" });
  assert.equal(reads, 1);
  await home.web.post(path, { ...input, ...ref(read), enabled: true });
  assert.equal(await invoke(), 2);
});

test("S-08 SUP-03 a client with its switch on writes no folder that is read-only, and only into one the person set read-write", async t => {
  const service = permissions(t);
  await toggle(service, capability.clientUse, true);
  const check = (effect: EffectClass) => service.check({ scope: { kind: "partition", partitionId: PROJECT }, subject: { kind: "mcp_client", clientId: CLIENT },
    caller: { principal: { kind: "mcp_client", client_id: CLIENT }, project_id: PROJECT }, capability: capability.dirWrite("linked"), effect });
  // A linked folder nobody set read-write is not written.
  assert.deepEqual(check("local_write"), { verdict: "deny", floorId: "directory_read_only", reasonKey: "permissions.deny.read_only" });
  await service.setDirectoryAccess(person, PROJECT, "linked", "read-only");
  assert.deepEqual(check("local_write"), { verdict: "deny", floorId: "directory_read_only", reasonKey: "permissions.deny.read_only" });
  await service.setDirectoryAccess(person, PROJECT, "linked", "read-write");
  assert.equal(check("local_write").verdict, "allow");
  assert.equal(check("destructive").verdict, "prompt", "a deletion in a read-write folder still asks (C-08)");
  await toggle(service, capability.clientUse, false);
  assert.deepEqual(check("local_write"), { verdict: "deny", floorId: "C-09", reasonKey: "permissions.deny.disabled" });
});

test("S-08 C-09 turning the switch off refuses a queued call at its last check: its handler never runs", async t => {
  const service = permissions(t);
  await toggle(service, capability.clientUse, true);
  const local = new LocalHost({ runtimeFactory: { open: () => ({}), close: () => {} } });
  t.after(() => local.close());
  const reference = { project_id: PROJECT, storage_key: "memory:p1" };
  let writes = 0;
  const stop = local.actionRegistry(reference).registerProvider({ provider: write.provider, definitions: [write],
    handlers: [{ capability_id: write.capability_id, handle: () => ++writes }] });
  t.after(stop);
  const host = { inspectActions: local.inspectActions.bind(local), actionClient: local.actionClient.bind(local), homeActionClient: local.homeActionClient.bind(local),
    permissions: { service } } as never;
  // One call that runs, then one held at its own authority check while the person turns the switch off.
  const first = await authorizeMcpAction(host, caller, ref(write), reference);
  assert.equal(await first.service.invoke(first.context, write, {}), 1);
  const second = await authorizeMcpAction(host, caller, ref(write), reference);
  const checking = Promise.withResolvers<void>(), resume = Promise.withResolvers<void>();
  t.after(() => resume.resolve());
  const held = second.service.invoke({ ...second.context, validate_authority: async target => {
    checking.resolve(); await resume.promise; await second.context.validate_authority?.(target);
  } }, write, {});
  const refused = assert.rejects(held, { code: "mcp.action_revoked", kind: "forbidden" });
  await checking.promise;
  await toggle(service, capability.clientUse, false);
  resume.resolve();
  await refused;
  assert.equal(writes, 1, "the call held when the switch went off wrote nothing");
});

test("S-08 Decision 88 D3 permission-free reversible system actions stay open when an outside client's space switch is off, while plugin and irreversible actions stay refused", t => {
  const service = permissions(t);
  const systemView = (id: string, effect: ActionView["action"]["effect"], perms: readonly string[] = []): ActionView => ({
    capability_id: id,
    operation: effect === "read" ? "query" : "command",
    provider: { provider_id: "system.platform", title: "Platform", kind: "system" },
    availability: { available: true },
    action: {
      title: id, description: id, kind: effect === "read" ? "query" : "operation", effect, scope: "home",
      audiences: ["mcp"], permissions: perms, subject_kinds: [], input_schema: { type: "object" }, output_schema: { type: "object" },
    },
  });
  const sysRead = systemView("functions.list", "read");
  const sysWrite = systemView("plugin_builder.drafts.create", "local_write");
  const sysWithPerm = systemView("system.gated", "read", ["goals:read"]);
  const sysDelete = systemView("characters.state", "destructive");
  const sysSend = systemView("system.send", "external_send");
  const catalog = [sysRead, sysWrite, sysWithPerm, sysDelete, sysSend, read, write];

  // With the external client's space switch off (never set), Decision 88 D3 keeps permission-free reversible system actions open.
  const openIds = (resolveMcpActionContext(caller, catalog, service).allowed_actions ?? []).map(row => row.capability_id);
  assert.deepEqual(openIds, ["functions.list", "plugin_builder.drafts.create"]);
  assert.doesNotThrow(() => assertMcpActionAuthority(caller, catalog, service, ref(sysRead)));
  assert.doesNotThrow(() => assertMcpActionAuthority(caller, catalog, service, ref(sysWrite)));

  // Plugin actions, permissioned system actions, and irreversible system actions remain refused with mcp.action_revoked.
  for (const blocked of [sysWithPerm, sysDelete, sysSend, read, write]) {
    assert.throws(() => assertMcpActionAuthority(caller, catalog, service, ref(blocked)), { code: "mcp.action_revoked", kind: "forbidden" }, blocked.capability_id);
  }
});
