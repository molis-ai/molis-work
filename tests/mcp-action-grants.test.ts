import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { ActionError, bindActionClient, type ActionCallContext, type ActionDefinition, type ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import { capability, type PermissionRevokedEvent, type UnifiedPermissionService } from "@molis-ai/molis-work-contracts/platform/permissions";
import { ActionService } from "@molis-ai/molis-work-kernel";
import { createPluginBackgroundClient, runInPluginAction } from "@molis-ai/molis-work-plugin-runtime";
import { actionErrorFromResponse, actionErrorResponse } from "@molis-ai/molis-work-plugin-sdk";
import { formatMcpToolError } from "@molis-ai/molis-work-app-mcp";
import { LocalHost, createHostPermissions, hostEnabledPlugins } from "@molis-ai/molis-work-app-local-host/testing";
import { resolveMcpActionContext, assertMcpActionAuthority, openByDefault, clientSubjectKey, settingsPerson } from "../apps/local-host/dist/mcp-action-client.js";
import { mcpBackgroundAuthority } from "../apps/local-host/dist/mcp-action-client.js";
import { mcpSessionsRevokedBy } from "@molis-ai/molis-work-service-connectors/testing";

import { hostOwnCall } from "./fixtures/principals.js";
const caller: ActionCallContext = { actor_id: "runtime:client-a", project_id: "a", audience: "mcp", principal: { kind: "mcp_client", client_id: "runtime:client-a" }, permissions: [] };
function view(scope: "home" | "project" = "project", _version = 1, provider = "unknown-plugin"): ActionView {
  return { capability_id: `unknown.${scope}.write`, operation: "command", provider: { provider_id: provider, title: "Unknown", kind: "plugin" },
    availability: { available: false, code: "actions.forbidden", reason: "Not authorized" },
    action: { title: "Write", description: "Write a value", kind: "operation", effect: "local_write", scope, audiences: ["mcp"], permissions: ["unknown:write"], subject_kinds: [],
      input_schema: { type: "object" }, output_schema: { type: "integer" } } };
}

/**
 * What a client may call is the permission service's answer, asked at every check (batch 113 BLIND-14): an in-memory service, and the
 * person's own settings writes on it (an outside client's switch per space, `client:use`; a provider's action turned on or off).
 */
function permissions(t: TestContext) {
  const built = createHostPermissions(undefined, hostEnabledPlugins({ projects: { openRuntimes: () => [] }, shelf: () => undefined }));
  t.after(() => built.close());
  const service: UnifiedPermissionService = built.service;
  return {
    service,
    /** The person's switch for an outside client in one space. */
    switch: (clientId: string, projectId: string, on: boolean) => service.patchToggle(settingsPerson(projectId), {
      scope: { kind: "partition", partitionId: projectId }, subjectKey: clientSubjectKey(clientId), capability: capability.clientUse, enabled: on }),
    /** The person turns one action of a client on (a lasting allow) or off (an explicit deny), in the space it works in. */
    action: (clientId: string, projectId: string | null, row: ActionView, enabled: boolean) => service.patchToggle(settingsPerson(projectId), {
      scope: row.action.scope === "home" || !projectId ? { kind: "home" } : { kind: "partition", partitionId: projectId },
      subjectKey: clientSubjectKey(clientId), capability: capability.mcpAction(row.provider.provider_id, row.capability_id), enabled }),
  };
}

const refusalOf = (work: () => void): unknown => { try { work(); } catch (error) { return error; } return assert.fail("an ungranted call must be refused"); };

test("B-03 C-09 the permission service is asked at every check: a switch or an action turned off is seen by the next check, and turning it back on recovers", async t => {
  const { service, ...person } = permissions(t);
  const row = view(), reference = { capability_id: row.capability_id, provider_id: row.provider.provider_id };
  assert.throws(() => assertMcpActionAuthority(caller, [row], service, reference), { code: "mcp.action_revoked" }, "a switch never set is off");
  await person.switch(caller.actor_id, "a", true);
  assertMcpActionAuthority(caller, [row], service, reference);
  await person.switch(caller.actor_id, "a", false);
  assert.throws(() => assertMcpActionAuthority(caller, [row], service, reference), { code: "mcp.action_revoked" }, "the switch turned off");
  await person.switch(caller.actor_id, "a", true);
  assertMcpActionAuthority(caller, [row], service, reference);
  await person.action(caller.actor_id, "a", row, false);
  assert.throws(() => assertMcpActionAuthority(caller, [row], service, reference), { code: "mcp.action_revoked" }, "the action turned off beats the space's default");
  await person.action(caller.actor_id, "a", row, true);
  assertMcpActionAuthority(caller, [row], service, reference);
  assert.throws(() => assertMcpActionAuthority(caller, [row], undefined, reference), { code: "mcp.action_revoked" }, "no permission service, no call");
});

// RAC-2490 RAC-2492: an MCP client calling an action it holds no grant for is refused as a refusal (kind `forbidden`), at the source, so a
// reader that tells refusals from failures does not need to know this code; the tool result carries its words but no transport status.
test("RAC-2490 an MCP client's call to an action it was not granted is refused with mcp.action_revoked of kind forbidden, also across the gateway hop", async t => {
  const { service } = permissions(t);
  const project = view();
  const reference = { capability_id: project.capability_id, provider_id: project.provider.provider_id };
  const refusal = refusalOf(() => assertMcpActionAuthority(caller, [project], service, reference));
  assert.ok(refusal instanceof ActionError);
  assert.deepEqual([refusal.code, refusal.kind, refusal.text_key], ["mcp.action_revoked", "forbidden", "workbench.mcp-access.error.allow"]);
  const { status, body } = actionErrorResponse(refusal);
  assert.equal(status, 403, "the status comes from the kind, by the one table in the plugin SDK");
  const received = actionErrorFromResponse(status, body);
  assert.deepEqual([received.code, received.kind, received.message, received.text_key], ["mcp.action_revoked", "forbidden", refusal.message, "workbench.mcp-access.error.allow"], "the MCP process reads the same refusal back");
});

test("RAC-2492 the MCP tool result keeps code, diagnostic and words, without kind or HTTP status", async t => {
  const { service } = permissions(t);
  const project = view();
  const reference = { capability_id: project.capability_id, provider_id: project.provider.provider_id };
  const refusal = refusalOf(() => assertMcpActionAuthority(caller, [project], service, reference));
  assert.ok(refusal instanceof ActionError);
  const expected = { error: refusal.message, code: "mcp.action_revoked", text_key: "workbench.mcp-access.error.allow" };
  assert.deepEqual(JSON.parse(formatMcpToolError(refusal)), expected);
  assert.deepEqual(JSON.parse(formatMcpToolError(refusal, "call-1")), { ...expected, call_id: "call-1" });
});

test("MCP access is exact for client and space: a switch in one space opens nothing in another, for another client or without a space; audiences stay apart", async t => {
  const { service, ...person } = permissions(t);
  const project = view(), home = view("home");
  await person.switch(caller.actor_id, "a", true);
  const resolve = (context = caller, actions: readonly ActionView[] = [project, home]) => resolveMcpActionContext(context, actions, service);
  assert.deepEqual(resolve().allowed_actions, [
    { capability_id: project.capability_id, provider_id: project.provider.provider_id },
    { capability_id: home.capability_id, provider_id: home.provider.provider_id },
  ], "a Home-wide action uses the switch of the space the call comes from");
  assert.deepEqual(resolve().permissions, ["unknown:write"]);
  assert.deepEqual(resolve({ ...caller, project_id: "b" }).permissions, [], "another space has its own switch");
  assert.deepEqual(resolve({ ...caller, actor_id: "runtime:client-b", principal: { kind: "mcp_client", client_id: "runtime:client-b" } }).permissions, [],
    "another client has its own switch");
  assert.deepEqual(resolve({ ...caller, project_id: null }).allowed_actions, [], "an outside client without a space is not enabled anywhere");
  const elsewhere: ActionView = { ...project, provider: { ...project.provider, project_id: "b" } };
  assert.deepEqual(resolve(caller, [elsewhere]).allowed_actions, [], "an action registered in another project is not this call's");
  // The owner's audience rule: a client reaches only actions of its own audience, whatever it is allowed.
  const mine = (audiences: ActionView["action"]["audiences"]): ActionView => ({ ...project, action: { ...project.action, audiences } });
  assert.deepEqual(resolve(caller, [mine(["user"])]).allowed_actions, [], "an action for the person alone is not an MCP client's");
  assert.deepEqual(resolve(caller, [mine(["agent"])]).allowed_actions, [], "a runtime: identity cannot take an Agent's action");
  const agent: ActionCallContext = { actor_id: "agent:prologue", project_id: "a", audience: "agent", principal: { kind: "assistant" }, permissions: [] };
  assert.deepEqual(resolve(agent, [mine(["mcp"])]).allowed_actions, [], "an internal Agent's identity reaches only actions for Agents");
  assert.equal(resolve(agent, [mine(["agent"])]).allowed_actions?.length, 1);
});

test("Host inspection exposes metadata without execution rights; exact scope and queued calls respect revocation", async t => {
  const { service, ...person } = permissions(t);
  const host = new LocalHost({ runtimeFactory: { open: () => ({}), close: () => {} } });
  t.after(() => host.close());
  const action = view(), other = { ...view("project"), capability_id: "unknown.project.other" }, reference = { project_id: "a", storage_key: "memory:a" };
  let writes = 0;
  const dispose = host.actionRegistry(reference).registerProvider({ provider: action.provider, definitions: [action, other],
    handlers: [action, other].map(def => ({ capability_id: def.capability_id, handle: () => ++writes })) });
  const client = host.actionClient(reference);
  assert.equal((await host.inspectActions(caller, reference)).length, 2);
  assert.deepEqual(await client.discover(caller), []);
  await assert.rejects(client.invoke(caller, action, {}), { code: "actions.forbidden" });
  await assert.rejects(host.inspectActions({ ...caller, project_id: "b" }, reference), { code: "actions.scope_mismatch" });
  await person.switch(caller.actor_id, "a", true);
  const authorized = resolveMcpActionContext(caller, [action, other], service);
  await assert.rejects(client.invoke({ ...authorized, allowed_actions: [{ capability_id: action.capability_id, provider_id: action.provider.provider_id }] }, other, {}), { code: "actions.forbidden" });
  // A Host action of the same project holds its queue, so each MCP call below waits behind it while the person revokes.
  const blocking: ActionDefinition<Record<string, never>, null> = { capability_id: "fixture.block", operation: "command",
    action: { title: "Block", description: "Hold the project's queue", kind: "operation", effect: "local_write", scope: "project", audiences: ["user"], permissions: [], subject_kinds: [],
      input_schema: { type: "object" }, output_schema: { type: "null" } } };
  let entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  t.after(() => release.resolve());
  host.registerAction(blocking, async () => { const held = release; entered.resolve(); await held.promise; return null; });
  const validate = { validate_authority: async (ref: Parameters<typeof assertMcpActionAuthority>[3]) => assertMcpActionAuthority(caller, [action], service, ref) };
  const revocations: readonly [string, () => Promise<void>, () => Promise<void>][] = [
    ["the switch turned off", () => person.switch(caller.actor_id, "a", false), () => person.switch(caller.actor_id, "a", true)],
    ["the action turned off", () => person.action(caller.actor_id, "a", action, false), () => person.action(caller.actor_id, "a", action, true)],
  ];
  for (const [what, revoke, restore] of revocations) {
    entered = Promise.withResolvers<void>(); release = Promise.withResolvers<void>();
    const first = host.actionClient(reference).invoke(hostOwnCall(reference), blocking, {}); await entered.promise;
    const mutable = { ...authorized, allowed_actions: [...authorized.allowed_actions!] };
    const queued = client.invoke({ ...mutable, ...validate }, action, {});
    const rejected = assert.rejects(queued, { code: "mcp.action_revoked" }, what);
    await revoke();
    mutable.allowed_actions.push({ ...other, provider_id: action.provider.provider_id });
    release.resolve(); await first; await rejected; assert.equal(writes, 0, `${what}: the handler never ran`);
    await restore();
  }
  assert.equal(await client.invoke({ ...authorized, ...validate }, action, {}), 1);
  dispose();
  assert.deepEqual(await host.inspectActions(caller, reference), []);
});

test("a provider replaced while authority is being checked cannot receive the original dispatch", async () => {
  const host = new LocalHost({ runtimeFactory: { open: () => ({}), close: () => {} } });
  const action = view("home"); let calls = 0;
  const registration = { provider: action.provider, definitions: [action], handlers: [{ capability_id: action.capability_id, handle: () => ++calls }] };
  const stop = host.actionRegistry().registerProvider(registration);
  const checking = Promise.withResolvers<void>(), resume = Promise.withResolvers<void>();
  try {
    const pending = host.homeActionClient().invoke({ ...caller, project_id: null, permissions: ["unknown:write"],
      validate_authority: async () => { checking.resolve(); await resume.promise; } }, action, {});
    const rejected = assert.rejects(pending, { code: "actions.provider_changed" });
    await checking.promise; stop(); host.actionRegistry().registerProvider(registration); resume.resolve();
    await rejected; assert.equal(calls, 0);
  } finally { resume.resolve(); await host.close(); }
});

test("permission-free reversible system actions stay open to every client of their audience, its switch on or off, in a space or not", async t => {
  const { service } = permissions(t);
  const base = view("home");
  const action: ActionView = { ...base, provider: { ...base.provider, kind: "system" }, action: { ...base.action, permissions: [] } };
  assert.equal(openByDefault(action), true);
  const other: ActionCallContext = { ...caller, actor_id: "runtime:other", principal: { kind: "mcp_client", client_id: "runtime:other" } };
  for (const context of [caller, { ...caller, project_id: null }, other]) {
    assert.equal(resolveMcpActionContext(context, [action], service).allowed_actions?.length, 1, `${context.actor_id} in ${context.project_id}`);
  }
  assert.equal(openByDefault({ ...action, action: { ...action.action, permissions: ["unknown:write"] } }), false, "a permission makes it no default");
  assert.equal(openByDefault({ ...action, action: { ...action.action, execution: { cost: "metered" } } }), false, "a metered action is never open by default");
  assert.deepEqual(resolveMcpActionContext(caller, [{ ...action, action: { ...action.action, execution: { cost: "metered" } } }], service).allowed_actions, [],
    "a metered permission-free system action is blocked when the switch is off");
  assert.equal(openByDefault({ ...action, provider: base.provider }), false, "a plugin's action is no default");
  assert.deepEqual(resolveMcpActionContext(caller, [{ ...action, action: { ...action.action, audiences: ["user"] } }], service).allowed_actions, [],
    "an action of another audience is not open");
});

test("PMAT-24 the built-in Agent holds project knowledge without a grant record, only in its project, and a revoked record wins", async t => {
  const { service, ...person } = permissions(t);
  const agent: ActionCallContext = { actor_id: "agent:prologue", project_id: "a", audience: "agent", principal: { kind: "assistant" }, permissions: [] };
  const knowledge: ActionView = { ...view("project"), capability_id: "knowledge.read", operation: "query", provider: { provider_id: "system.knowledge", title: "项目资料", kind: "system" },
    action: { ...view("project").action, kind: "query", effect: "read", audiences: ["agent", "mcp"], permissions: ["knowledge:read"] } };
  const reader = (project: string | undefined): ActionView => ({ ...view("project"), capability_id: "pages.subject.read", operation: "query",
    provider: { provider_id: "pages", title: "Pages", kind: "plugin", ...(project ? { project_id: project } : {}) },
    action: { ...view("project").action, kind: "query", effect: "read", audiences: ["agent", "mcp"], permissions: ["pages:read"], input_type: "molis.subject-reference.v1", output_type: "molis.subject-context.v1" } });
  const context = resolveMcpActionContext(agent, [knowledge, reader("a")], service);
  assert.deepEqual(context.allowed_actions?.map(item => item.capability_id), ["knowledge.read", "pages.subject.read"]);
  assert.deepEqual([...context.permissions].sort(), ["knowledge:read", "pages:read"]);
  assert.deepEqual(resolveMcpActionContext(agent, [reader("b")], service).allowed_actions, [], "another project's reader is not open");
  assert.deepEqual(resolveMcpActionContext({ ...agent, project_id: null }, [knowledge], service).allowed_actions, [], "no project, no project knowledge");
  assert.deepEqual(resolveMcpActionContext(caller, [knowledge, reader("a")], service).allowed_actions, [], "an external MCP client needs its switch in the space");
  await person.action(agent.actor_id, "a", reader("a"), false);
  assert.deepEqual(resolveMcpActionContext(agent, [knowledge, reader("a")], service).allowed_actions?.map(item => item.capability_id), ["knowledge.read"],
    "the person turned the reader off in 对外接入");
});

// S-irreversible-callers: a system action that needs no permission is open without a grant record only while it can be taken back.
test("S-irreversible-callers a permission-free system deletion or send is not open by default to an MCP client or a built-in Agent; the person's grant still opens it", async t => {
  const { service, ...person } = permissions(t);
  const client: ActionCallContext = { ...caller, actor_id: "runtime:client-a" };
  const agent: ActionCallContext = { actor_id: "agent:prologue", project_id: "a", audience: "agent", principal: { kind: "assistant" }, permissions: [] };
  const system = (effect: ActionView["action"]["effect"]): ActionView => ({ ...view("project"), capability_id: "characters.state", provider: { provider_id: "system.characters", title: "角色", kind: "system" },
    action: { ...view("project").action, effect, audiences: ["agent", "mcp", "workflow"], permissions: [] } });
  await person.switch(client.actor_id, "a", true);
  for (const effect of ["destructive", "external_send"] as const) {
    assert.equal(openByDefault(system(effect)), false, effect);
    for (const who of [client, agent]) {
      assert.deepEqual(resolveMcpActionContext(who, [system(effect)], service).allowed_actions, [], `${effect} for ${who.actor_id}`);
      assert.throws(() => assertMcpActionAuthority(who, [system(effect)], service, { capability_id: "characters.state", provider_id: "system.characters" }), { code: "mcp.action_revoked" });
    }
  }
  assert.equal(openByDefault(system("local_write")), true, "a change that can be taken back stays open as before");
  await person.action(client.actor_id, "a", system("destructive"), true);
  assert.equal(resolveMcpActionContext(client, [system("destructive")], service).allowed_actions?.length, 1, "the person grants it in 对外接入");
  await person.action(agent.actor_id, "a", system("external_send"), true);
  assert.equal(resolveMcpActionContext(agent, [system("external_send")], service).allowed_actions?.length, 1, "and for the built-in Agent");
});

test("P1-02 C-09 mcpBackgroundAuthority wires AbortController + UPS onRevoked and permanently fences revoked background work even after re-grant", async t => {
  const { service, ...person } = permissions(t);
  const action = view("project");
  const ref = { capability_id: action.capability_id, provider_id: action.provider.provider_id };
  const client: ActionCallContext = { ...caller, actor_id: "runtime:bg-client", project_id: "a", permissions: ["unknown:write"] };
  await person.switch(client.actor_id, "a", true);
  await person.action(client.actor_id, "a", action, true);

  const retain = mcpBackgroundAuthority(
    client,
    () => service,
    [action],
    async () => [action],
    () => undefined,
  );
  const retained = retain([ref], ["unknown:write"]);
  assert.ok(retained.signal && !retained.signal.aborted, "retained authority owns a live AbortSignal");
  await retained();
  retained.assertCurrent();

  // Revoke `client:use` (turn client switch off): retained AbortSignal aborts synchronously (`C-09`).
  await person.switch(client.actor_id, "a", false);
  assert.equal(retained.signal.aborted, true, "revoking client:use immediately aborts retained background signal");
  assert.throws(() => retained.assertCurrent(), { code: "mcp.permission_revoked" });

  // Re-granting `client:use` must NEVER revive the already-revoked background authority (revocation fence).
  await person.switch(client.actor_id, "a", true);
  assert.throws(() => retained.assertCurrent(), { code: "mcp.permission_revoked" }, "revoked background job cannot revive after re-grant");
  await assert.rejects(() => retained(), { code: "mcp.permission_revoked" });
});

test("P1-02 C-09 mcpSessionsRevokedBy matches client:use, service:connections:use, space:cross, and space:use:*", () => {
  const event = (cap: string, scopeKey: PermissionRevokedEvent["scopeKey"], subjectKey: string): PermissionRevokedEvent => ({
    scopeKey, subjectKey, capability: cap, grantId: "g-1",
  });
  const pluginUuid = "7dbf91a7-59c1-407d-97e9-67ad0b76db20";
  const clientSession = { id: "s1", project: "p1", subject: "mcp_client:codex" };
  const pluginSession = { id: "s2", project: "p1", subject: `plugin:${pluginUuid}` };
  const otherProjectSession = { id: "s3", project: "p2", subject: `plugin:${pluginUuid}` };

  const onClientUse = mcpSessionsRevokedBy(event(capability.clientUse, "partition:p1", "mcp_client:codex"));
  assert.ok(onClientUse, "client:use matches MCP sessions");
  assert.equal(onClientUse!(clientSession), true);
  assert.equal(onClientUse!(pluginSession), false);
  const connectorAction = capability.mcpAction("system.connectors#mcp:s1", "mcp.connector.shared.read");
  const onConnector = mcpSessionsRevokedBy(event(connectorAction, "partition:p1", clientSession.subject));
  assert.ok(onConnector);
  assert.equal(onConnector(clientSession), true);
  assert.equal(onConnector({ ...clientSession, id: "s2" }), false);
  assert.equal(onConnector({ ...clientSession, project: "p2" }), false);
  assert.equal(onConnector({ ...clientSession, subject: "mcp_client:another" }), false);
  assert.equal(mcpSessionsRevokedBy(event("action:mcp.connector.shared.read", "partition:p1", clientSession.subject)), undefined);

  const onConnectionsUse = mcpSessionsRevokedBy(event(capability.service("connections:use"), "partition:p1", `plugin:${pluginUuid}`));
  assert.ok(onConnectionsUse, "service:connections:use matches MCP sessions");
  assert.equal(onConnectionsUse!(pluginSession), true);
  assert.equal(onConnectionsUse!(otherProjectSession), false);

  const onSpaceCross = mcpSessionsRevokedBy(event(capability.spaceCross, "partition:personal", "space:personal"));
  assert.ok(onSpaceCross, "space:cross matches MCP sessions");
  assert.equal(onSpaceCross!(clientSession), true);
  assert.equal(onSpaceCross!(otherProjectSession), true);

  const onSpaceUseP1 = mcpSessionsRevokedBy(event(capability.spaceUse("p1"), "partition:personal", "space:personal"));
  assert.ok(onSpaceUseP1, "space:use:<id> matches MCP sessions");
  assert.equal(onSpaceUseP1!(clientSession), true);
  assert.equal(onSpaceUseP1!(otherProjectSession), false);
});

test("P1-02 C-09 UPS revocation synchronously aborts control.signal inside services.background.start() (through bound client) and normal completion disposes listener", async t => {
  const { service, ...person } = permissions(t);
  let activeListeners = 0;
  const trackedService: UnifiedPermissionService = {
    ...service,
    onRevoked: listener => {
      activeListeners++;
      const stop = service.onRevoked(listener);
      let stopped = false;
      return () => {
        if (stopped) return;
        stopped = true;
        activeListeners--;
        stop();
      };
    },
  };

  const parentDef: ActionDefinition = {
    capability_id: "bg.parent.start",
    operation: "command",
    action: {
      title: "Start Parent",
      description: "Delegate to child background job",
      kind: "operation",
      effect: "local_write",
      scope: "project",
      audiences: ["mcp"],
      permissions: ["unknown:write"],
      subject_kinds: [],
      input_schema: { type: "object" },
      output_schema: { type: "object" },
      scheduling: "concurrent",
    },
  };
  const statusDef: ActionDefinition = {
    capability_id: "bg.child.status",
    operation: "query",
    action: {
      title: "Child Status",
      description: "Inspect background job status",
      kind: "query",
      effect: "read",
      scope: "project",
      audiences: ["mcp"],
      permissions: ["unknown:write"],
      subject_kinds: [],
      input_schema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
      output_schema: { type: "object", properties: { id: { type: "string" }, state: { type: "string" } }, required: ["id", "state"] },
    },
  };
  const childDef: ActionDefinition = {
    capability_id: "bg.child.start",
    operation: "command",
    action: {
      title: "Start Child",
      description: "Start plugin background work",
      kind: "operation",
      effect: "local_write",
      scope: "project",
      audiences: ["mcp"],
      permissions: ["unknown:write"],
      subject_kinds: [],
      input_schema: { type: "object", properties: { mode: { type: "string" } } },
      output_schema: { type: "object", properties: { id: { type: "string" }, state: { type: "string" } }, required: ["id", "state"] },
      scheduling: "concurrent",
      background_job: { status: { capability_id: "bg.child.status" }, id: "id", input: "id", state: "state", done: ["done"], failed: ["failed"] },
    },
  };
  const provider = { provider_id: "bg-plugin", title: "BG Plugin", kind: "plugin" as const, project_id: "a" };
  const catalogViews: ActionView[] = [
    { ...parentDef, provider, availability: { available: true } },
    { ...childDef, provider, availability: { available: true } },
    { ...statusDef, provider, availability: { available: true } },
  ];

  const actionService = new ActionService();
  const background = createPluginBackgroundClient({
    install_id: "install-bg-e2e",
    installation_generation: "gen-1",
    installationPermissions: ["unknown:write"],
    assertActive: () => {},
    requireGrant: () => {},
  });
  t.after(() => background.close());

  const client: ActionCallContext = { ...caller, actor_id: "runtime:bg-e2e", project_id: "a", permissions: ["unknown:write"] };
  await person.switch(client.actor_id, "a", true);
  await person.action(client.actor_id, "a", catalogViews[0]!, true);
  await person.action(client.actor_id, "a", catalogViews[1]!, true);
  await person.action(client.actor_id, "a", catalogViews[2]!, true);

  let entered = Promise.withResolvers<void>();
  let hold = Promise.withResolvers<void>();
  let capturedSignal: AbortSignal | undefined;
  let abortEvents = 0;
  let lastHandle: { result: Promise<unknown>; cancel(): void } | undefined;

  const bound = bindActionClient(actionService, () => ({ ...client }));
  actionService.registerProvider({
    provider,
    definitions: [parentDef, childDef, statusDef],
    handlers: [
      { ...parentDef, handle: (context, input) => bound.invoke(childDef, input as Record<string, unknown>, context) },
      { ...statusDef, handle: () => ({ id: "job-1", state: "running" }) },
      {
        ...childDef,
        handle: (context, input) => runInPluginAction(
          { install_id: "install-bg-e2e", installation_generation: "gen-1", definition: childDef, caller: context, signal: context.signal },
          async () => {
            const mode = (input as { mode?: string } | undefined)?.mode ?? "hold";
            lastHandle = await background.client.start(async control => {
              capturedSignal = control.signal;
              if (mode === "hold") {
                control.signal?.addEventListener("abort", () => { abortEvents++; });
                entered.resolve();
                await hold.promise;
              }
              return "finished";
            });
            return { id: "job-1", state: "running" };
          },
        ),
      },
    ],
  });

  const invokeWithMcpAuthority = (mode: "hold" | "quick") => actionService.invoke({
    ...client,
    retain_background_authority: mcpBackgroundAuthority(
      client,
      () => trackedService,
      catalogViews,
      async () => catalogViews,
      () => undefined,
    ),
  }, parentDef, { mode });

  // 1. Revoking client:use synchronously aborts control.signal inside services.background.start() (no 200ms poll wait).
  await invokeWithMcpAuthority("hold");
  await entered.promise;
  assert.equal(activeListeners, 1, "one UPS onRevoked listener is attached while background job runs");
  assert.ok(capturedSignal && !capturedSignal.aborted, "control.signal is live while authorized");

  await person.switch(client.actor_id, "a", false);
  // Immediately after UPS revoke (0ms — before any 200ms poll timer), control.signal must already be aborted.
  assert.equal(capturedSignal.aborted, true, "UPS revocation synchronously aborts control.signal inside services.background.start()");
  assert.equal(abortEvents, 1, "abort listener fired synchronously upon UPS revocation");
  assert.equal(activeListeners, 0, "revocation releases UPS onRevoked listener");
  hold.resolve();
  await assert.rejects(lastHandle!.result, { code: "mcp.permission_revoked" });

  // 2. Normal completion disposes the retained authority and leaks zero onRevoked listeners.
  await person.switch(client.actor_id, "a", true);
  entered = Promise.withResolvers<void>();
  hold = Promise.withResolvers<void>();
  await invokeWithMcpAuthority("quick");
  assert.equal(await lastHandle!.result, "finished");
  assert.equal(activeListeners, 0, "normal background completion disposes UPS onRevoked listener with zero leak");
});
