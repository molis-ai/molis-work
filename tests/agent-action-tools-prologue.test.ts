import { DEFAULT_ASSISTANT_BUDGETS } from "@molis-ai/molis-work-contracts/services/assistant-budgets";
import { createRequire } from "node:module";
import { SKILLS_PROVIDER_ID, skillCatalogActions } from "@molis-ai/molis-work-contracts/services/skills";
import { roundReadResults } from "../horizontal/agent-host/dist/adapters/prologue-action-invocation.js";
import { newsHere } from "../horizontal/agent-host/dist/dispatch/news.js";
import { declaredPrompts, agentPrompt } from "./fixtures/agent-prompts.js";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { AgentHost, AgentReviewQueue, createPrologueNodeAdapter, savedAgentHistoryView, type AgentStartAuthority } from "@molis-ai/molis-work-service-agent-host";
import type { AgentFrozenCharacter } from "@molis-ai/molis-work-contracts/services/agent-host";
import { LocalHost, homePrompts, createHostPermissions, hostEnabledPlugins } from "@molis-ai/molis-work-app-local-host/testing";
import { authorizeMcpActions, prepareMcpActionReview } from "../apps/local-host/dist/mcp-action-client.js";
import { allowClientActions } from "./fixtures/mcp-client-grants.js";
import { ActionError, type ActionDefinition, type ActionView, type ExactActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentActionReviewControl } from "@molis-ai/molis-work-contracts/services/agent-host";

const actionToolsModule = () => import('../horizontal/agent-host/dist/adapters/prologue-action-tools.js');

import { response, until } from "./fixtures/prologue-reviewed-tool.js";
import { sameProjectBoards } from "./fixtures/board-permission.js";
import { loopbackModel } from "@molis-ai/molis-work-test-kit";
import { testPermissionService } from "./fixtures/test-permissions.js";

const { redactText } = await import(createRequire(new URL("../horizontal/agent-host/package.json", import.meta.url)).resolve("@prologue/sdk")) as { redactText(text: string): string };

/**
 * A core LocalHost has no permission service; the Host's own is put beside it (in memory), so what the Agent may call is that service's
 * answer, asked at each check (batch 113 P3a). The person's allow or refusal of an action is written on it as their settings write it.
 */
function withPermissions<R>(t: { after(fn: () => unknown): void }, local: LocalHost<R>) {
  const permissions = createHostPermissions(undefined, hostEnabledPlugins({ projects: { openRuntimes: () => [] }, shelf: () => undefined }));
  t.after(() => permissions.close());
  return { permissions, inspectActions: local.inspectActions.bind(local), inspectPreparedActionMetadata: local.inspectPreparedActionMetadata.bind(local),
    inspectPreparedOneActionMetadata: local.inspectPreparedOneActionMetadata.bind(local), actionClient: local.actionClient.bind(local),
    homeActionClient: local.homeActionClient.bind(local), prepareActionReview: local.prepareActionReview.bind(local),
    // The fixture's actions are a plugin's: no MCP tool is held for a review.
    holdMcpTool: async () => undefined };
}

test("APR-08: fixed SDK action reviews follow the action's current allow and ignore unrelated grants", { timeout: 30_000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "review-action-generation-"));
  const local = new LocalHost({ runtimeFactory: { open: () => ({}), close: () => {} } }), mcpHost = withPermissions(t, local);
  const project = { project_id: "project", storage_key: "memory:project" }, owner = { project_id: "project", plugin_id: "caller", install_id: "original", actor_id: "person" };
  const db = new DatabaseSync(join(home, "notes.sqlite")); db.exec("CREATE TABLE notes (body TEXT NOT NULL)");
  const definition: ActionDefinition = { capability_id: "fixture.notes.write", operation: "command", action: {
    title: "Save note", description: "Write a reviewed note", kind: "operation", effect: "local_write", scope: "project", audiences: ["agent"], permissions: ["notes:write"], subject_kinds: [],
    input_schema: { type: "object", properties: { text: { type: "string" } }, required: ["text"], additionalProperties: false } } };
  local.actionRegistry(project).registerProvider({ provider: { provider_id: "51356ef3-5972-4da7-acd6-9636384c01ff", kind: "plugin", title: "Notes" }, definitions: [definition],
    handlers: [{ ...definition, handle: (_context, input) => { db.prepare("INSERT INTO notes VALUES (?)").run((input as { text: string }).text); return { saved: true }; } }] });
  const caller = { actor_id: "agent:prologue", audience: "agent" as const, principal: { kind: "assistant" as const }, project_id: project.project_id, permissions: [] };
  const view = (await local.inspectActions(caller, project))[0]!;
  const selected = { capability_id: view.capability_id, provider_id: view.provider.provider_id };
  let callNext = false, misspelt = false;
  const asked: object[] = [];
  const modelEndpoint = await loopbackModel(t, async (_url: unknown, init: RequestInit) => {
    const body = JSON.parse(typeof init.body === "string" ? init.body : new TextDecoder().decode(init.body as Uint8Array)) as { tools: Array<{ name: string; description: string }> };
    if (!callNext) { asked.push(body); return response(); } callNext = false;
    const tool = body.tools.find(tool => tool.description.includes("Write a reviewed note")); assert.ok(tool);
    asked.push(body);
    return response(tool.name, misspelt ? { txt: "fixed proposal", text: "x" } : { text: "fixed proposal" });
  });
  const prompts = homePrompts(home);
  const queue = new AgentReviewQueue({ permissions: testPermissionService({ cautious: ["board", "p", "project"] }) }), host = new AgentHost({ prompts, reviews: queue });
  const adapter = await createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards, app: { appId: "molis.review.action-generation", appVersion: "1.0.0" }, storageRoot: join(home, "sdk"), reviewQueue: queue,
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture", credential_ref: "fixture" }), resolveCredential: () => "fixture-only" });
  host.register(adapter);
  t.after(async () => { await adapter.close(); queue.close(); await local.close(); db.close(); await rm(home, { recursive: true, force: true }); });
  const directory = { canonical_path: home, realpath_verified: true }, session = await adapter.createSession({ ...owner, title: "Reviewed actions" });
  const instructions = [agentPrompt("base", "Use the selected action.", { layer: "base" })];
  prompts.register({ owner_id: owner.plugin_id, source: { kind: "plugin", plugin_id: owner.plugin_id, title: "Notes", state: "enabled" }, prompts: instructions });
  const authority: AgentStartAuthority = { authorizedDirectories: [home],
    manifest: { roles: [{ role_id: "writer", name: "Writer", execution: "operate", prompts: ["base"], host_tools: ["read-file"] }] },
    prompts: instructions,
    actions: async () => ({ discover: async () => { const auth = await authorizeMcpActions(mcpHost, caller, project); return auth.service.discover(auth.context); },
      prepareReview: (view, input) => prepareMcpActionReview(mcpHost, caller, view, input, project, () => {}, () => {}),
      invoke: async (ref: ExactActionReference, input: unknown, signal?: AbortSignal, _memorySelection?: { assert_current(): void }, review?: AgentActionReviewControl) => {
        const auth = await authorizeMcpActions(mcpHost, { ...caller, signal }, project);
        return auth.service.invoke({ ...auth.context, assert_authority_current: (...args) => {
          auth.context.assert_authority_current?.(...args); review?.assertCurrent();
        } }, ref, input);
      } }),
  };
  let writes = 0;
  // Nothing is pinned to a grant's generation any more: a pending review asks the permission service again, so turning the action off
  // while it waits takes its approval away, and turning another action off does not.
  for (const change of ["unchanged", "revoked", "unrelated"] as const) {
    await allowClientActions(mcpHost, caller.actor_id, project.project_id, [view]); callNext = true;
    const run = await host.start("prologue", { ...owner, session, directory, task: "Save a note", role_id: "writer", action_tools: [selected] }, authority);
    const request = await until(async () => {
      const pending = queue.list("project", "pending").find(item => item.run?.run_id === run.ref.run_id);
      const current = await adapter.read(run.ref);
      if (!pending && ["completed", "failed", "cancelled"].includes(current.phase)) throw new Error(JSON.stringify(current));
      return pending;
    });
    if (change === "revoked") await allowClientActions(mcpHost, caller.actor_id, project.project_id, [view], false);
    if (change === "unrelated") await allowClientActions(mcpHost, caller.actor_id, project.project_id, [{ ...view, capability_id: "fixture.other.write" }], false);
    const decision = { review_id: request.review_id, version: request.reference.version, actor_id: "person", decision: "approve" as const };
    if (change === "revoked") {
      assert.equal((await queue.decisions(request.review_id)).approve.available, false);
      await assert.rejects(queue.respond(decision), { code: "agent.review_not_permitted" });
      await queue.respond({ ...decision, decision: "reject" });
    } else { await queue.respond(decision); writes++; }
    await until(async () => { const current = await adapter.read(run.ref); return ["completed", "failed", "cancelled"].includes(current.phase) ? current : undefined; });
    assert.equal(db.prepare("SELECT COUNT(*) n FROM notes").get()!.n, writes);
  }
  // A field it does not take is refused before anybody is asked, and the model is told what the action takes.
  await allowClientActions(mcpHost, caller.actor_id, project.project_id, [view]); callNext = misspelt = true; asked.length = 0;
  const wrong = await host.start("prologue", { ...owner, session, directory, task: "Save a note", role_id: "writer", action_tools: [selected] }, authority);
  await until(async () => (await adapter.read(wrong.ref)).phase === "completed");
  assert.deepEqual([queue.list("project", "pending"), db.prepare("SELECT COUNT(*) n FROM notes").get()!.n], [[], writes]);
  assert.match(JSON.stringify(asked.at(-1)), /actions\.input_invalid: [^\n]*text/u);
  assert.deepEqual(prompts.uses("system:agent-host/review.revise").map(use => use.caller), [`agent:${owner.plugin_id}`]);
});

test("real SDK actions use original Host grants, write original SQLite, reject revocation after review and withdraw next run", { timeout: 40_000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "molis-agent-actions-"));
  const db = new DatabaseSync(join(home, "notes.sqlite"));
  db.exec("CREATE TABLE notes (body TEXT NOT NULL, project TEXT NOT NULL, actor TEXT NOT NULL)");
  const local = new LocalHost({ runtimeFactory: { open: () => ({}), close: () => {} } }), mcpHost = withPermissions(t, local);
  const project = { project_id: "project", storage_key: "memory:project" };
  const definition: ActionDefinition = { capability_id: "unknown.notes.write", operation: "command", action: {
    title: "Save a note", description: "Store a note in the original project", kind: "operation", effect: "local_write", scope: "project", audiences: ["agent"],
    permissions: ["notes:write"], subject_kinds: [], input_schema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
    output_schema: { type: "object", properties: { saved: { type: "string" } }, required: ["saved"] } } };
  const query: ActionDefinition = { ...definition, capability_id: "unknown.notes.count", operation: "query", action: { ...definition.action,
    title: "Count notes", kind: "query", effect: "read", input_schema: { type: "array", maxItems: 0 }, output_schema: { type: "integer" } } };
  let reads = 0;
  local.actionRegistry(project).registerProvider({ provider: { provider_id: "21f3b918-1a4d-4074-8ecc-03f960be96b4", kind: "plugin", title: "Notes" }, definitions: [definition, query],
    handlers: [{ ...definition, handle(context, input) { const text = (input as { text: string }).text;
      db.prepare("INSERT INTO notes VALUES (?, ?, ?)").run(text, context.project_id, context.actor_id); return { saved: text }; } },
    { ...query, handle(_context, input) { assert.deepEqual(input, []); reads++; return Number(db.prepare("SELECT COUNT(*) n FROM notes").get()!.n); } }] });
  const caller = { actor_id: "agent:prologue", audience: "agent" as const, principal: { kind: "assistant" as const }, project_id: project.project_id, permissions: [] };
  const catalog = await local.inspectActions(caller, project), view = catalog.find(row => row.capability_id === definition.capability_id)!;
  const allow = (enabled = true) => allowClientActions(mcpHost, caller.actor_id, project.project_id, [view], enabled);
  await allow();
  await allowClientActions(mcpHost, caller.actor_id, project.project_id, [catalog.find(row => row.capability_id === query.capability_id)!]);
  const selected: ExactActionReference[] = [{ capability_id: definition.capability_id, provider_id: view.provider.provider_id }];
  const queryRef: ExactActionReference = { ...selected[0]!, capability_id: query.capability_id };
  const requests: any[] = []; let callNext = false, readNext = false, toolName = "", characterActive = true;
  const modelEndpoint = await loopbackModel(t, async (_url: unknown, init: RequestInit) => {
    const body = JSON.parse(typeof init.body === "string" ? init.body : new TextDecoder().decode(init.body as Uint8Array)); requests.push(body);
    if (callNext) { callNext = false; toolName = body.tools.find((tool: any) => tool.description.includes("unknown.notes.write"))?.name;
      assert.ok(toolName, JSON.stringify(body.tools)); return response(toolName, { text: "from the model" }); }
    if (readNext) { readNext = false; const tool = body.tools.find((tool: any) => tool.description.includes("unknown.notes.count"));
      assert.equal(tool.input_schema.type, "object"); assert.equal(tool.input_schema.properties.input.type, "array"); return response(tool.name, { input: [] }); }
    return response();
  });
  const queue = new AgentReviewQueue({ permissions: testPermissionService({ cautious: ["board", "p", "project"] }) }), host = new AgentHost({ prompts: declaredPrompts, reviews: queue });
  const make = () => createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards, app: { appId: "0c2219f9-e946-44cc-b2bf-6b2810f4e6d0", appVersion: "1.0.0" }, storageRoot: join(home, "sdk"), reviewQueue: queue,
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture", credential_ref: "fixture" }), resolveCredential: () => "fixture-only" });
  let adapter = await make(); host.register(adapter);
  let refusal: unknown;
  const start = adapter.start.bind(adapter);
  t.mock.method(adapter, "start", (...[request, execution]: Parameters<typeof start>) => start(request, {
    ...execution, assertBeforeDispatch() {
      try { execution?.assertBeforeDispatch?.(); } catch (error) { refusal = error; throw error; }
    },
  }));
  try {
    const owner = { project_id: "project", plugin_id: "caller", install_id: "i", actor_id: "user" }, directory = { canonical_path: home, realpath_verified: true };
    const session = await adapter.createSession({ ...owner, title: "Action tools" });
    // A member of this project as the Host pins it (role-service-design §5); the round names the member, never a version.
    const character: AgentFrozenCharacter = { ref: { kind: "project", member_id: "c", original: { kind: "personal", character_id: "c" } },
      character_id: "c", title: "Scoped writer", instructions: "Use the chosen tools.", host_tools: null, action_tools: [...selected, queryRef],
      project_id: "project", owner_actor_id: "user", saved_at: "2026-09-26T00:00:00Z" };
    let removeOnInvoke = false;
    const authority: AgentStartAuthority = { authorizedDirectories: [home], manifest: { roles: [{ role_id: "writer", name: "Writer", execution: "operate", prompts: ["base", "writer"], host_tools: ["read-file"] }] },
      prompts: [agentPrompt("base", "Use the selected action.", { layer: "base" }), agentPrompt("writer", "Write a note.", { layer: "role" })],
      resolveCharacter: () => { if (!characterActive) throw new Error("Character disabled"); return structuredClone(character); },
      // Removing the member takes its fixed versions away: a round that runs with one stops at its next dispatch.
      readCharacter: () => { if (!characterActive) throw new Error("Character removed"); return structuredClone(character); },
      actions: async (_runtime, { validate } = {}) => {
        const current = (signal?: AbortSignal) => authorizeMcpActions(mcpHost, { ...caller, signal }, project, validate);
        return { discover: async () => { const auth = await current(); return auth.service.discover(auth.context); },
          invoke: async (ref, input, signal) => { if (removeOnInvoke) { removeOnInvoke = false; characterActive = false; } const auth = await current(signal); return auth.service.invoke(auth.context, ref, input); } };
      } };
    for (const outcome of ["allowed", "revoked", "removed"]) {
      await allow(); characterActive = true; removeOnInvoke = false;
      callNext = true;
      const handle = await host.start("prologue", { ...owner, session, directory, task: "Save a note", role_id: "writer", action_tools: selected, character: { kind: "project", member_id: "c" } }, authority);
      const review = await until(async () => { const pending = queue.list("project", "pending")[0]; const run = await adapter.read(handle.ref);
        if (!pending && ["failed", "completed"].includes(run.phase)) throw new Error(JSON.stringify(run)); return pending; });
      assert.equal(review.document.kind, "tool-operation");
      assert.ok(JSON.stringify(review.document).includes("unknown.notes.write"));
      assert.equal(db.prepare("SELECT COUNT(*) n FROM notes").get()!.n, outcome === "allowed" ? 0 : 1);
      if (outcome === "revoked") await allow(false);
      const requestsBeforeApproval = requests.length;
      if (outcome === "removed") {
        // While the role's version is gone, its pending review cannot be approved; put back, it can, and it is removed again
        // as the approved action runs.
        characterActive = false;
        assert.equal((await queue.decisions(review.review_id)).approve.available, false);
        await assert.rejects(queue.respond({ review_id: review.review_id, version: review.reference.version, decision: "approve", actor_id: "user" }), { code: "agent.review_not_permitted" });
        assert.equal(db.prepare("SELECT COUNT(*) n FROM notes").get()!.n, 1);
        characterActive = true; removeOnInvoke = true;
      }
      await queue.respond({ review_id: review.review_id, version: review.reference.version, decision: "approve", actor_id: "user" });
      const run = await until(async () => { const value = await adapter.read(handle.ref); return ["completed", "failed", "cancelled"].includes(value.phase) ? value : undefined; });
      assert.deepEqual(run.frozen.action_tools, selected);
      if (outcome === "removed") {
        // ROLE-08: the role's fixed version is rechecked before every model dispatch: once it is removed, the round stops instead of
        // sending again, and says it was refused rather than blaming the network.
        assert.equal(run.phase, "failed");
        assert.equal(run.error_code, "EFFECT_NOT_AUTHORIZED");
        assert.ok(refusal instanceof ActionError);
        assert.equal(refusal.code, "agent.capability_unavailable");
        assert.equal(refusal.text_key, "common.error.character-removed");
        assert.ok(run.stop_reason?.includes(refusal.message));
        assert.doesNotMatch(run.stop_reason ?? "", /MODEL_NETWORK_FAILED/);
        assert.equal(requests.length, requestsBeforeApproval, "a removed role must not send a subsequent model request");
      } else {
        assert.equal(run.phase, "completed", run.stop_reason);
        const wire = JSON.stringify(requests.at(-1).messages);
        assert.match(wire, outcome === "revoked" ? /no longer accessible|revoked|forbidden/ : /from the model/);
      }
      assert.equal(db.prepare("SELECT COUNT(*) n FROM notes").get()!.n, 1, "revoked pending action cannot reach original handler");
    }
    assert.deepEqual(JSON.parse(JSON.stringify(db.prepare("SELECT * FROM notes").all())), [{ body: "from the model", project: "project", actor: "agent:prologue" }]);
    await allow();
    let previousNames: string[] | undefined;
    for (const refs of [[...selected, queryRef], [queryRef, ...selected], [queryRef]]) {
      readNext = true;
      const combined = await host.start("prologue", { ...owner, session, directory, task: "Count notes", role_id: "writer", action_tools: refs }, authority);
      await until(async () => (await adapter.read(combined.ref)).phase === "completed");
      const names = requests.at(-1).tools.map((tool: any) => tool.name).sort();
      if (refs.length === 2 && previousNames) assert.deepEqual(names, previousNames, "reordering the same choice reuses its SDK registrations");
      previousNames = names;
    }
    assert.equal(reads, 3, "non-object schema must arrive unchanged at the original owner");
    const next = await host.start("prologue", { ...owner, session, directory, task: "Continue without actions", role_id: "writer", action_tools: [] }, authority);
    await until(async () => (await adapter.read(next.ref)).phase === "completed");
    assert.ok(!requests.at(-1).tools?.some((tool: any) => tool.name === toolName), "previous selection must not remain callable");
    await adapter.close(); adapter = await make();
    const restored = await adapter.readSession(session);
    assert.deepEqual(restored.latest_run?.frozen.action_tools, []);
    assert.ok(!JSON.stringify(restored).includes("fixture-only"));
    assert.equal(db.prepare("SELECT COUNT(*) n FROM notes").get()!.n, 1, "history restore cannot replay an action");
  } finally { await adapter.close(); await local.close(); db.close(); await rm(home, { recursive: true, force: true }); }
});

test("C-09 real SDK keeps callers separate and stops a read round while its original handler ignores cancellation", { timeout: 40_000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "molis-agent-action-isolation-"));
  const local = new LocalHost({ runtimeFactory: { open: () => ({}), close: () => {} } }), mcpHost = withPermissions(t, local);
  const project = { project_id: "p", storage_key: "memory:p" };
  const definition: ActionDefinition = { capability_id: "unknown.actor.read", operation: "query", action: {
    title: "Read caller", description: "Read using the original caller", kind: "query", effect: "read", scope: "project", scheduling: "concurrent", audiences: ["agent"], permissions: [], subject_kinds: [],
    input_schema: { type: "object", properties: { key: { type: "string" } }, required: ["key"] },
    output_schema: { type: "object", properties: { actor: { type: "string" } }, required: ["actor"] } } };
  const firstEntered = Promise.withResolvers<void>(), firstRelease = Promise.withResolvers<void>();
  const cancelEntered = Promise.withResolvers<void>(), cancelRelease = Promise.withResolvers<void>();
  let cancelledSignal: AbortSignal | undefined, cancelledCompleted = 0;
  local.actionRegistry(project).registerProvider({ provider: { provider_id: "unknown", kind: "plugin", title: "Unknown" }, definitions: [definition],
    handlers: [{ ...definition, async handle(context, input) {
      const key = (input as { key: string }).key;
      if (key === "A") { firstEntered.resolve(); await firstRelease.promise; }
      if (key === "cancel") { cancelledSignal = context.signal; cancelEntered.resolve(); await cancelRelease.promise; cancelledCompleted++; }
      return { actor: context.actor_id };
    } }] });
  const selected = [{ capability_id: definition.capability_id, provider_id: "unknown" }];
  const requests: any[] = []; let nextCall: string | null = null;
  const modelEndpoint = await loopbackModel(t, async (_url: unknown, init: RequestInit) => {
    const body = JSON.parse(typeof init.body === "string" ? init.body : new TextDecoder().decode(init.body as Uint8Array)); requests.push(body);
    if (nextCall) { const key = nextCall; nextCall = null; return response(body.tools.find((tool: any) => tool.description.includes("Read using the original caller")).name, { key }); }
    return response();
  });
  const adapter = await createPrologueNodeAdapter({ permissions: testPermissionService({ cautious: ["board", "p", "project"] }), boardPermission: sameProjectBoards, app: { appId: "50355048-2099-4074-ae27-5a8f3c6d539c", appVersion: "1.0.0" }, storageRoot: join(home, "sdk"),
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture", credential_ref: "fixture" }), resolveCredential: () => "fixture-only" });
  const host = new AgentHost({ prompts: declaredPrompts, permissions: testPermissionService({ cautious: ["board", "p", "project"] }) }); host.register(adapter);
  const owner = { project_id: "p", plugin_id: "caller", install_id: "i", actor_id: "user" }, directory = { canonical_path: home, realpath_verified: true };
  const authority = async (actor: string): Promise<AgentStartAuthority> => {
    const caller = { actor_id: actor, audience: "agent" as const, principal: { kind: "assistant" as const }, project_id: "p", permissions: [] };
    await allowClientActions(mcpHost, actor, "p", [(await local.inspectActions(caller, project))[0]!]);
    return { authorizedDirectories: [home], manifest: { roles: [{ role_id: "reader", name: "Reader", prompts: [], host_tools: ["read-file"] }] },
      actions: async (_runtime, { validate } = {}) => {
        const current = (signal?: AbortSignal) => authorizeMcpActions(mcpHost, { ...caller, signal }, project, validate);
        return { discover: async () => { const auth = await current(); return auth.service.discover(auth.context); },
          invoke: async (ref, input, signal) => { const auth = await current(signal); return auth.service.invoke(auth.context, ref, input); } };
      } };
  };
  try {
    const a = await adapter.createSession({ ...owner, title: "A" }), b = await adapter.createSession({ ...owner, title: "B" });
    const authA = await authority("agent:A"), authB = await authority("agent:B");
    nextCall = "A";
    const first = await host.start("prologue", { ...owner, session: a, directory, task: "Read A", role_id: "reader", action_tools: selected }, authA);
    await firstEntered.promise;
    nextCall = "B";
    const second = await host.start("prologue", { ...owner, session: b, directory, task: "Read B", role_id: "reader", action_tools: selected }, authB);
    await until(async () => (await adapter.read(second.ref)).phase === "completed");
    assert.match(JSON.stringify(requests.at(-1).messages), /agent:B/);
    firstRelease.resolve();
    await until(async () => (await adapter.read(first.ref)).phase === "completed");
    assert.match(JSON.stringify(requests.at(-1).messages), /agent:A/);
    assert.doesNotMatch(JSON.stringify(requests.at(-1).messages), /agent:B/);
    nextCall = "cancel";
    const third = await host.start("prologue", { ...owner, session: a, directory, task: "Wait then cancel", role_id: "reader", action_tools: selected }, authA);
    await cancelEntered.promise;
    await adapter.control(third.ref, { kind: "cancel" });
    assert.equal(cancelledSignal?.aborted, true, "the actual handler must receive the run cancellation despite SDK omitting its signal");
    await until(async () => (await adapter.read(third.ref)).phase === "cancelled");
    assert.equal(cancelledCompleted, 0, "the round ended while the owner was still waiting");
  } finally { firstRelease.resolve(); cancelRelease.resolve(); await adapter.close(); await local.close(); await rm(home, { recursive: true, force: true }); }
});

test("C-08 real SDK: a field an action does not take is refused with what it takes, on a tool of its own as through the gateway, and nothing runs on what is left", { timeout: 40_000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "molis-agent-action-closed-"));
  const local = new LocalHost({ runtimeFactory: { open: () => ({}), close: () => {} } }), mcpHost = withPermissions(t, local), project = { project_id: "p", storage_key: "memory:p" };
  const definition: ActionDefinition = { capability_id: "closed.notes.read", operation: "query", action: {
    title: "Read notes", description: "Read the notes of one section", kind: "query", effect: "read", scope: "project", audiences: ["agent"], permissions: [], subject_kinds: [],
    input_schema: { type: "object", properties: { key: { type: "string" }, section: { type: "string" } }, required: ["key"], additionalProperties: false }, output_schema: { type: "object" } } };
  const ran: unknown[] = [], requests: any[] = [], calls: object[] = [{ key: "A", secton: "2" }, { key: "A", section: "2" }];
  local.actionRegistry(project).registerProvider({ provider: { provider_id: "notes", kind: "plugin", title: "Notes" }, definitions: [definition],
    handlers: [{ ...definition, handle: (_context, input) => { ran.push(input); return { text: "section two" }; } }] });
  const modelEndpoint = await loopbackModel(t, async (_url: unknown, init: RequestInit) => {
    const body = JSON.parse(typeof init.body === "string" ? init.body : new TextDecoder().decode(init.body as Uint8Array)); requests.push(body);
    const next = calls.shift();
    return next ? response(body.tools.find((tool: any) => tool.description.includes("Read the notes of one section")).name, next) : response();
  });
  const adapter = await createPrologueNodeAdapter({ permissions: testPermissionService(), boardPermission: sameProjectBoards, app: { appId: "50355048-2099-4074-ae27-5a8f3c6d539c", appVersion: "1.0.0" }, storageRoot: join(home, "runtime"),
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture", credential_ref: "fixture" }), resolveCredential: () => "fixture-only" });
  const host = new AgentHost({ prompts: declaredPrompts, permissions: testPermissionService() }); host.register(adapter);
  const owner = { project_id: "p", plugin_id: "caller", install_id: "i", actor_id: "user" };
  const caller = { actor_id: "agent:closed", audience: "agent" as const, principal: { kind: "assistant" as const }, project_id: "p", permissions: [] };
  await allowClientActions(mcpHost, caller.actor_id, "p", [(await local.inspectActions(caller, project))[0]!]);
  try {
    const { ref } = await host.start("prologue", { ...owner, session: await adapter.createSession({ ...owner, title: "Closed" }), directory: { canonical_path: home, realpath_verified: true }, task: "Read section 2", role_id: "reader",
      action_tools: [{ capability_id: definition.capability_id, provider_id: "notes" }] }, {
      authorizedDirectories: [home], manifest: { roles: [{ role_id: "reader", name: "Reader", prompts: [], host_tools: ["read-file"] }] },
      actions: async (_runtime, { validate } = {}) => {
        const current = (signal?: AbortSignal) => authorizeMcpActions(mcpHost, { ...caller, signal }, project, validate);
        return { discover: async () => { const auth = await current(); return auth.service.discover(auth.context); },
          invoke: async (reference, input, signal) => { const auth = await current(signal); return auth.service.invoke(auth.context, reference, input); } };
      } });
    await until(async () => (await adapter.read(ref)).phase === "completed");
    assert.deepEqual(ran, [{ key: "A", section: "2" }], "the misspelt one never ran without its section");
    assert.match(JSON.stringify(requests[1].messages.at(-1)), /TOOL_ARGUMENTS_INVALID.*section/, "the model is told what the action takes");
  } finally { await adapter.close(); await local.close(); await rm(home, { recursive: true, force: true }); }
});

test("APR-08/C-08 a stopped fixed write keeps its original SDK receipt unknown after an unverified late failure", async t => {
  const root = await mkdtemp(join(tmpdir(), "fixed-action-receipt-")), queue = new AgentReviewQueue({ permissions: testPermissionService({ cautious: ["board", "p", "project"] }) });
  const view: ActionView = { capability_id: "notes.save", operation: "command",
    provider: { kind: "plugin", provider_id: "notes", title: "Notes" }, availability: { available: true },
    action: { kind: "operation", title: "Write one note", description: "Write one reviewed note", effect: "local_write",
      scope: "project", audiences: ["agent"], permissions: [], subject_kinds: [], input_schema: { type: "object" } } };
  let requested = false, writes = 0;
  const endpoint = await loopbackModel(t, async (_url, init) => {
    if (requested) return response();
    requested = true;
    const body = JSON.parse(String(init.body)) as { tools: Array<{ name: string; description: string }> };
    const tool = body.tools.find(item => item.description.includes(view.action.description)); assert.ok(tool);
    return response(tool.name, {});
  });
  const adapter = await createPrologueNodeAdapter({ permissions: queue.permissions, app: { appId: "molis.test.fixed-receipt", appVersion: "1.0.0" },
    storageRoot: join(root, "sdk"), boardPermission: sameProjectBoards, reviewQueue: queue,
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint, model: "fixture", credential_ref: "fixture" }), resolveCredential: () => "fixture" });
  const entered = Promise.withResolvers<void>(), late = Promise.withResolvers<unknown>();
  t.after(async () => { late.resolve(null); try { await adapter.close(); } finally { queue.close(); await rm(root, { recursive: true, force: true }); } });
  const owner = { project_id: "board", plugin_id: "writer", install_id: "original", actor_id: "person" };
  const directory = { canonical_path: root, realpath_verified: true }, session = await adapter.createSession({ ...owner, title: "Receipt" });
  const started = await adapter.start({ ...owner, session, directory, task: "Write one note", role_id: "writer",
    action_tools: [{ capability_id: view.capability_id, provider_id: view.provider.provider_id }],
    role: { role_id: "writer", execution: "operate", host_tools: ["read-file"], prompts: [], actions: {
      tools: [view], client: { discover: async () => [view], invoke: () => { writes++; entered.resolve(); return late.promise; } },
    } } });
  const review = await until(() => queue.list("board", "pending").find(row => row.run?.run_id === started.ref.run_id));
  await queue.respond({ review_id: review.review_id, version: review.reference.version, decision: "approve", actor_id: "person" });
  await entered.promise;
  await adapter.control(started.ref, { kind: "cancel" });
  await until(async () => (await adapter.read(started.ref)).phase === "reconcile-required");
  await queue.refresh("board");
  const unknown = queue.receipt(review.review_id);
  assert.ok(unknown?.effect_uncertain);
  assert.equal(unknown.effect_settled, false);
  late.reject(new Error("owner lost the final result"));
  await new Promise<void>(resolve => setImmediate(resolve));
  await queue.refresh("board");
  assert.deepEqual(queue.receipt(review.review_id), unknown);
  assert.equal(writes, 1);
});

for (const how of ["is out when the round is stopped", "runs out of its time", "is out when its round's time is up", "says itself that nobody knows"] as const) test(`APR-08/C-08 a sent action that ${how} holds the conversation by the same word as its card and its step, until the person says, and is told once`, { timeout: 30_000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), "fixed-action-unknown-")), queue = new AgentReviewQueue({ permissions: testPermissionService({ cautious: ["board"] }) });
  const view: ActionView = { capability_id: "notes.save", operation: "command", provider: { kind: "plugin", provider_id: "notes", title: "Notes" }, availability: { available: true },
    action: { kind: "operation", title: "Write one note", description: "Write one reviewed note", effect: "external_send", scope: "project", audiences: ["agent"], permissions: [], subject_kinds: [], input_schema: { type: "object" },
      ...(how === "runs out of its time" ? { execution: { timeout_ms: 300 } } : {}) } };
  let ask = false, writes = 0;
  const endpoint = await loopbackModel(t, async (_url, init) => {
    const tool = (JSON.parse(String(init.body)) as { tools: Array<{ name: string; description: string }> }).tools.find(item => item.description.includes(view.action.description));
    return ask ? (ask = false, response(tool!.name, {})) : response();
  });
  const open = () => createPrologueNodeAdapter({ permissions: queue.permissions, app: { appId: "molis.test.fixed-unknown", appVersion: "1.0.0" }, storageRoot: join(root, "sdk"), boardPermission: sameProjectBoards, reviewQueue: queue,
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint, model: "fixture", credential_ref: "fixture" }), resolveCredential: () => "fixture" });
  let adapter = await open();
  const entered = Promise.withResolvers<void>();
  t.after(async () => { try { await adapter.close(); } finally { queue.close(); await rm(root, { recursive: true, force: true }); } });
  const owner = { project_id: "board", plugin_id: "writer", install_id: "original", actor_id: "person" }, session = await adapter.createSession({ ...owner, title: "Receipt" });
  const invoke = async () => { writes++; entered.resolve(); if (how === "says itself that nobody knows") throw new ActionError("actions.outcome_unknown", "The line went dead", { text_key: "common.error.unavailable" }); return new Promise(() => {}); };
  const tries = async () => { ask = true; return (await adapter.start({ ...owner, session, directory: { canonical_path: root, realpath_verified: true }, task: "Write one note", role_id: "writer", ...(how === "is out when its round's time is up" && !writes ? { budget: { max_duration_ms: 1500 } } : {}), action_tools: [{ capability_id: view.capability_id, provider_id: view.provider.provider_id }],
    role: { role_id: "writer", execution: "operate", host_tools: ["read-file"], prompts: [], actions: { tools: [view], client: { discover: async () => [view], invoke } } } })).ref; };
  const asked = (run_id: string) => queue.list("board", "pending").find(row => row.run?.run_id === run_id);
  const over = (ref: Awaited<ReturnType<typeof tries>>) => until(async () => { const read = await adapter.read(ref); return read.ended_at && !adapter.sessionTransitionPending(session) ? read : undefined; });
  const same = async () => { await queue.refresh("board"); return [queue.receipt(review.review_id)!.effect_uncertain !== undefined, (await adapter.readSession(session)).unsettled_write === true]; };
  const step = async () => (await adapter.read(first)).activity.map(({ state, settled }) => [state, settled?.outcome]);
  const first = await tries(), review = await until(() => asked(first.run_id));
  await queue.respond({ review_id: review.review_id, version: review.reference.version, decision: "approve", actor_id: "person" });
  await entered.promise;
  if (how === "is out when the round is stopped") { assert.deepEqual(await same(), [false, false], "still out"); await adapter.control(first, { kind: "stop" }); }
  await over(first);
  assert.deepEqual([await same(), await step()], [[true, true], [["unknown", undefined]]]);
  // What there is to tell of that round, were it the latest one.
  const news = async () => (await newsHere({ readSession: async () => ({ latest_run: await adapter.read(first) }) as never, read: run => adapter.read(run), collaboration: adapter.collaboration }, "board", session.session_id))?.news.key;
  assert.equal(await news(), `look-first:${first.run_id}`);
  const next = await tries(), { activity } = await over(next);
  assert.deepEqual([activity.map(({ error_code }) => error_code), asked(next.run_id), writes], [["EFFECT_PAUSED_FOR_RECONCILE"], undefined, 1]);
  await queue.recover({ review_id: review.review_id, action: "not-happened", actor_id: "person" }, async () => { throw new Error("nothing to observe"); }, { beforeEffect() {}, assertCurrent() {} });
  assert.deepEqual([await same(), await step(), await news()], [[false, false], [["unknown", "failed"]], undefined], "their own word is no news to them");
  const free = await tries(), again = await until(() => asked(free.run_id));
  await queue.respond({ review_id: again.review_id, version: again.reference.version, decision: "reject", actor_id: "person" });
  await over(free);
  await adapter.close();
  adapter = await open();
  assert.deepEqual([await step(), await news()], [[["unknown", "failed"]], undefined], "as after a restart");
  const saved = savedAgentHistoryView(await adapter.savedHistory.read(session.session_id, owner, () => {}));
  assert.deepEqual(saved.runs.find(run => run.ref.run_id === first.run_id)?.activity.map(a => [a.state, a.settled?.outcome]),
    [["unknown", "failed"]], "a saved copy keeps the person's answer on that step");
  assert.equal(saved.runs.filter(run => run.ref.run_id !== first.run_id).some(run => run.activity.some(a => a.settled)), false);
  assert.equal(writes, 1, "reading the saved copy never runs the write again");
});

test("Agent tool declarations preserve each provider's own deadline and leave undeclared actions unlimited", async () => {
  const { prologueActionTools } = await actionToolsModule();
  const { ActionService } = await import('@molis-ai/molis-work-kernel');
  const service = new ActionService();
  const definitions: ActionDefinition[] = [2_000, 120_000, undefined].map((timeout_ms, index) => ({ capability_id: 'arbitrary.tool' + index, operation: 'query',
    action: { title: 'tool', description: 'tool', kind: 'query', effect: "read", scope: 'home', audiences: ['agent'], permissions: [], subject_kinds: [], input_schema: { type: 'object' },
      ...(timeout_ms === undefined ? {} : { execution: { timeout_ms } }) } }));
  service.registerProvider({ provider: { provider_id: 'fixture', title: 'fixture', kind: 'system' }, definitions, handlers: definitions.map(definition => ({ ...definition, handle: () => ({}) })) });
  const context = { actor_id: 'agent', project_id: null, audience: 'agent' as const, principal: { kind: "assistant" as const }, permissions: [] };
  const tools = service.discover(context);
  const actions = { tools, client: { discover: async () => service.discover(context), invoke: (ref: ExactActionReference, input: unknown, signal?: AbortSignal) => service.invoke({ ...context, signal }, ref, input) } };
  const projected = prologueActionTools(actions, Number.MAX_SAFE_INTEGER);
  // After-write checks run through the SDK's resolver, never as a tool the model can choose.
  assert.deepEqual(projected.tools.map(tool => tool.registration.timeoutMs), [2_000, 120_000, Number.MAX_SAFE_INTEGER]);
  assert.deepEqual(projected.tools.map(tool => tool.registration.effectKind), ["read", "read", "read"]);
  assert.ok(projected.tools.every(tool => tool.registration.name.startsWith("act__")));
  // PA-22: a read only when both say so (specs/prologue-adoption §2 item 4): the runtime may start a read before the model has
  // finished speaking, so a query that declares a write, and any command, go through the change path.
  const writes: ActionDefinition = { ...definitions[0]!, capability_id: 'arbitrary.writes', action: { ...definitions[0]!.action, effect: 'local_write' } };
  const command: ActionDefinition = { ...definitions[0]!, capability_id: 'arbitrary.command', operation: 'command', action: { ...definitions[0]!.action, kind: 'operation', effect: 'local_write' } };
  service.registerProvider({ provider: { provider_id: 'fixture-effects', title: 'fixture', kind: 'system' }, definitions: [writes, command],
    handlers: [writes, command].map(definition => ({ ...definition, handle: () => ({}) })) });
  const kind = (id: string) => prologueActionTools({ ...actions, tools: service.discover(context).filter(view => view.capability_id === id) }, Number.MAX_SAFE_INTEGER).tools[0]!.registration.effectKind;
  assert.equal(kind('arbitrary.tool0'), 'read');
  assert.equal(kind('arbitrary.writes'), 'external_send');
  assert.equal(kind('arbitrary.command'), 'external_send');
});

test("only a known concurrent query can overlap another read, with no replay or async discovery during scheduling", async t => {
  const { agentActionToolName, prologueActionTools } = await actionToolsModule();
  const { prologueActionGateway } = await import("../horizontal/agent-host/dist/adapters/prologue-action-gateway.js");
  const serial: ActionView = { capability_id: "notes.read", operation: "query", availability: { available: true },
    provider: { kind: "plugin", provider_id: "a", title: "Notes" },
    action: { kind: "query", effect: "read", title: "Read", description: "Read notes", scope: "project",
      audiences: ["agent"], permissions: [], subject_kinds: [], input_schema: { type: "object" } } };
  const parallel: ActionView = { ...serial, provider: { ...serial.provider, provider_id: "b" }, action: { ...serial.action, scheduling: "concurrent" } };
  const command: ActionView = { ...parallel, capability_id: "notes.check", operation: "command", action: { ...parallel.action, kind: "operation" } };
  const tools = [serial, parallel, command];
  const client = { discover: t.mock.fn(async () => tools), invoke: async () => assert.fail("scheduling must not invoke an action") };
  const fixed = prologueActionTools({ tools, client });
  const gateway = prologueActionGateway({ client, operate: true });
  const read = gateway.tools.find(tool => tool.registration.name === "read-capability")!.registration;
  const accepts = read.concurrentRead;
  assert.ok(typeof accepts === "function");
  const target = { provider_id: "b", capability_id: "notes.read" };
  assert.equal(accepts(target), false);
  for (const view of tools) gateway.declare(view);
  for (const view of tools) {
    const ref = { provider_id: view.provider.provider_id, capability_id: view.capability_id };
    const registration = fixed.tools.find(tool => tool.registration.name === agentActionToolName(ref))!.registration;
    assert.equal(accepts(ref), view === parallel);
    assert.equal(registration.concurrentRead === true, view === parallel);
    // Reads may leave the context once they are old; a command's receipt may not. Which reads overlap does not follow from it.
    assert.equal(registration.idempotent === true, view !== command);
  }
  assert.equal(read.idempotent, true);
  assert.equal(gateway.tools.find(tool => tool.registration.name === "find-capabilities")!.registration.concurrentRead, false);
  assert.equal(accepts({ capability_id: "notes.read" }), false);
  gateway.declare({ ...parallel, availability: { available: false, code: "actions.unavailable", reason: "Disabled" } });
  assert.equal(accepts(target), false);
  assert.equal(client.discover.mock.callCount(), 0);
});

test("an action tool's name is its own: reordering, other providers, labels and timeouts never rename it, and one capability from two providers gets two names", async () => {
  const { prologueActionTools, actionToolRefs, agentActionToolName } = await actionToolsModule();
  const { ActionService } = await import('@molis-ai/molis-work-kernel');
  const define = (capability_id: string): ActionDefinition => ({ capability_id, operation: 'query',
    action: { title: 'read', description: 'read', kind: 'query', effect: "read", scope: 'home', audiences: ['agent'], permissions: [], subject_kinds: [], input_schema: { type: 'object' } } });
  const context = { actor_id: 'agent', project_id: null, audience: 'agent' as const, principal: { kind: "assistant" as const }, permissions: [] };
  // Each provider answers with its own id, so a call shows which provider the name was bound to.
  const actions = (providers: ReadonlyArray<[string, string, string]>) => {
    const service = new ActionService();
    for (const [provider_id, title, capability_id] of providers) {
      const definition = define(capability_id);
      service.registerProvider({ provider: { provider_id, plugin_id: provider_id, title, kind: 'plugin' }, definitions: [definition], handlers: [{ ...definition, handle: () => ({ answered_by: provider_id }) }] });
    }
    return { tools: service.discover(context), client: { discover: async () => service.discover(context),
      invoke: (ref: ExactActionReference, input: unknown, signal?: AbortSignal) => service.invoke({ ...context, signal }, ref, input) } };
  };
  const alpha = { provider_id: 'alpha', capability_id: 'notes.read' }, beta = { provider_id: 'beta', capability_id: 'notes.read' };
  const alone = prologueActionTools(actions([['alpha', 'Alpha', 'notes.read']]), 60_000);
  const crowded = prologueActionTools(actions([['gamma', 'Gamma', 'other.read'], ['beta', 'Beta', 'notes.read'], ['alpha', 'Alpha', 'notes.read']]), 60_000);
  const relabelled = prologueActionTools(actions([['alpha', 'Renamed', 'notes.read']]), 30_000, undefined, true);
  const name = agentActionToolName(alpha);
  for (const round of [alone, crowded, relabelled]) assert.ok(round.names.includes(name), "the same action keeps its name in every round");
  assert.notEqual(agentActionToolName(beta), name, "the same capability from another provider is another tool");
  // Only a label changed: the round sends the same tools byte for byte, so the cached prefix stays.
  assert.deepEqual(prologueActionTools(actions([['alpha', 'Renamed', 'notes.read']]), 60_000).tools, alone.tools);
  // A long or non-ASCII capability id still gives a valid name every protocol accepts, and two such ids stay apart.
  const long = (suffix: string) => agentActionToolName({ provider_id: 'alpha', capability_id: '笔记.' + 'very-long-capability-segment.'.repeat(4) + suffix });
  for (const tool of [long('a'), long('b')]) assert.ok(tool.length <= 64 && /^act__[A-Za-z0-9_-]+$/.test(tool), tool);
  assert.notEqual(long('a'), long('b'));
  for (const tool of crowded.names.filter(item => item.startsWith('act__'))) assert.ok(tool.length <= 64 && /^[A-Za-z0-9_-]+$/.test(tool));
  // The one way back from a name is the round's frozen references, and every name reaches the provider it was bound to.
  const refs = actionToolRefs([alpha, beta, { provider_id: 'gamma', capability_id: 'other.read' }]);
  assert.deepEqual([...refs.keys()].sort(), crowded.names.filter(item => item.startsWith('act__')).sort());
  assert.deepEqual(refs.get(name), alpha);
  assert.deepEqual(refs.get(agentActionToolName(beta)), beta);
  // The round's own suggest tool follows the set of actions it points at, never their order or labels.
  const suggesting = (providers: ReadonlyArray<[string, string, string]>) => prologueActionTools(actions(providers), 60_000, undefined, true).names.find(item => item.startsWith('molis-suggest-'));
  assert.equal(suggesting([['beta', 'B', 'notes.read'], ['alpha', 'A', 'notes.read']]), suggesting([['alpha', 'Other', 'notes.read'], ['beta', 'Labels', 'notes.read']]));
  assert.notEqual(suggesting([['alpha', 'A', 'notes.read']]), suggesting([['alpha', 'A', 'notes.read'], ['beta', 'B', 'notes.read']]));
});

test("the SDK gets stable provider ids, English effects and the original schema constraints across languages", async () => {
  const { prologueActionTools } = await actionToolsModule();
  const rows = [["read", "Read only"], ["local_write", "Change"], ["destructive", "Irreversible change"], ["external_send", "Irreversible change"]] as const;
  function declarations(label: string, description = "Handle the selected note") {
    const tools = rows.flatMap(([effect], index) => ["first", "second"].map((provider_id): ActionView => ({
      capability_id: `note.act${index}`, operation: effect === "read" ? "query" : "command", availability: { available: true },
      provider: { kind: "system", provider_id, title: label },
      action: { title: label, description, kind: effect === "read" ? "query" : "operation", effect,
        scope: "home", permissions: [], subject_kinds: [], audiences: ["agent"],
        input_schema: { type: "object", title: label, required: ["title"], properties: { title: {
          type: "string", title: label, description: "Exact title", minLength: 1, examples: ["Meeting notes"] } } } },
    })));
    const { scope, tools: declared } = prologueActionTools({ tools, client: { discover: async () => tools, invoke: async () => assert.fail("no action should run") } });
    return { scope, tools: declared };
  }
  const base = declarations("Notes");
  for (const title of ["笔记", "ノート"]) assert.deepEqual(declarations(title), base);
  // A changed meaning reaches the model under the same name: the session's tools are bound again every round.
  const changed = declarations("Notes", "New meaning");
  assert.deepEqual(changed.tools.map(tool => tool.registration.name), base.tools.map(tool => tool.registration.name));
  assert.notDeepEqual(changed.tools.map(tool => tool.registration.description), base.tools.map(tool => tool.registration.description));
  for (const [index, [effect, meaning]] of rows.entries()) {
    const used = new Set<string>();
    for (const provider of ["first", "second"]) {
      const tool = base.tools.find(item => item.registration.description?.includes(`[${provider} / note.act${index}]`))!.registration;
      assert.ok(tool.description.startsWith(meaning));
      assert.equal(tool.effectKind, effect === "read" ? "read" : "external_send");
      assert.deepEqual(tool.parameters, { type: "object", additionalProperties: true, required: ["title"], properties: { title: {
        type: "string", description: "Exact title", minLength: 1, examples: ["Meeting notes"] } } });
      assert.ok(!used.has(tool.name));
      used.add(tool.name);
    }
  }
});

test("a page the Host makes smaller splits no key with the next one (C-02)", async () => {
  const some = "Ab3dEf6hIj9kLm2nOp5qRs8tUv1wXy4zQ7", results = roundReadResults(new AbortController().signal, 2_000);
  const pem = ["-----BEGIN RSA PRIVATE ", "KEY-----\n", `${some}${some.slice(0, 30)}\n`.repeat(8), "-----END RSA PRIVATE ", "KEY-----"].join("");
  for (const key of [`ghp_${some}`, `Bearer ${some}`, `https://me:${some}@h.test/`, pem]) for (let pad = 0; pad < key.length + 30; pad += 5) {
    // The first page ends some 1,970 characters in: at every pad in another place of the key.
    const text = JSON.stringify({ text: `${"word ".repeat(420).slice(0, 1_980 - pad)} ${key} ${"more ".repeat(400)}` });
    let joined = "";
    for (let at: number | null = 0; at !== null;) {
      const page: { text: string; next: number | null } = results.page(text, at, undefined, {});
      assert.ok(page.text && Buffer.byteLength(JSON.stringify(page)) <= 2_000);
      assert.ok(!redactText(page.text).includes(some.slice(4, 12)) && !redactText(page.text).includes(some.slice(-8)), `${key.slice(0, 8)} ${pad}: ${redactText(page.text).slice(0, 60)} … ${redactText(page.text).slice(-60)}`);
      joined += page.text;
      at = page.next;
    }
    assert.equal(joined, text);
  }
});

test("paged observations recheck authority without running the action or accepting a replacement installation", async () => {
  const controller = new AbortController();
  const results = roundReadResults(controller.signal, 400);
  const view = { provider: { kind: "plugin", provider_id: "notes", plugin_install_id: "original", title: "Notes" },
    capability_id: "notes.read", operation: "query", availability: { available: true },
    action: { title: "Read", kind: "query", effect: "read", audiences: ["agent"], input_schema: { type: "object" } } } as const;
  let available = true, allowed = true, installation = "original", checked = 0;
  const client = { discover: async () => available ? [{ ...view, provider: { ...view.provider, plugin_install_id: installation } }] : [],
    check: async (ref: unknown, input: unknown) => {
      checked++;
      assert.deepEqual(ref, { provider_id: "notes", capability_id: "notes.read" });
      assert.deepEqual(input, { note: "exact" });
      if (!allowed) throw new Error("Grant withdrawn");
    }, invoke: async () => assert.fail("a range read must never repeat an action") };
  const original = { text: "🟢全文\\\"\n".repeat(7000) + "last" };
  const { id } = JSON.parse(await results.encode(original, client as never, view as never, { note: "exact" }));
  assert.equal(await roundReadResults(controller.signal, 400).read(id, 0, 50), undefined);
  let rest: number | null = 0, whole = "";
  while (rest !== null) {
    const part = await results.read(id, rest, 2048);
    assert.ok(part && part.text.length && Buffer.byteLength(JSON.stringify(part)) <= 400);
    whole += part.text;
    rest = part.next;
  }
  assert.deepEqual(JSON.parse(whole), original);
  assert.ok(checked > 1);
  allowed = false;
  await assert.rejects(results.read(id, 1, 1), /Grant withdrawn/);
  allowed = true;
  installation = "replacement";
  await assert.rejects(results.read(id, 1, 1), { code: "actions.definition_changed" });
  available = false;
  await assert.rejects(results.read(id, 1, 1), { code: "actions.missing" });
  controller.abort();
  await assert.rejects(results.read(id, 1, 1), { name: "AbortError" });
});

test("SKL-11: a real SDK run and its reopened session keep both skill identities outside a 400-byte observation", { timeout: 40_000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "molis-agent-skill-reads-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const action = skillCatalogActions.readBodies;
  const tool = { capability_id: action.capability_id, provider_id: SKILLS_PROVIDER_ID };
  const view: ActionView = { ...action, provider: { provider_id: SKILLS_PROVIDER_ID, kind: "system", title: "技能" },
    availability: { available: true } };
  const refs = ["one", "two"].map(skill_id => ({ source: { kind: "plugin" as const, plugin_id: "36c0caec-8f06-4e7a-b6a8-e3842d06334e" },
    install_id: "notes-install", skill_id }));
  const reads = refs.map(ref => ({ ref, name: "Catalog " + ref.skill_id }));
  const body = "Private document".repeat(500);
  const sent: string[] = [];
  const endpoint = await loopbackModel(t, async (_url, request) => {
    const payload = JSON.parse(request.body);
    sent.push(JSON.stringify(payload.messages));
    if (sent.length === 1) return response(payload.tools.find((item: { description: string }) => item.description.includes(tool.capability_id)).name, { refs });
    return response();
  });
  const permissions = testPermissionService({ cautious: ["board", "p", "project"] });
  const make = () => createPrologueNodeAdapter({ permissions, boardPermission: sameProjectBoards, storageRoot: join(home, "runtime"),
    app: { appId: "io.molis.catalog.pages", appVersion: "1.0.0" }, budgets: { ...DEFAULT_ASSISTANT_BUDGETS, observationBytes: 400 },
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint, model: "fixture", credential_ref: "fixture" }),
    resolveCredential: () => "fixture-only" });
  let adapter = await make();
  t.after(() => adapter.close());
  const host = new AgentHost({ prompts: declaredPrompts, permissions });
  host.register(adapter);
  const owner = { project_id: "p", plugin_id: "caller", install_id: "i", actor_id: "user" };
  const directory = { canonical_path: home, realpath_verified: true };
  const session = await adapter.createSession({ ...owner, title: "Catalog" });
  let invocations = 0;
  const handle = await host.start("prologue", { ...owner, directory, session, task: "Compare these methods", role_id: "reader", action_tools: [tool] }, {
    authorizedDirectories: [home], manifest: { roles: [{ role_id: "reader", name: "Reader", prompts: [], host_tools: ["read-file"] }] },
    actions: async () => ({ discover: async () => [view], invoke: async (ref, args, _signal, _selection, _review, holdRead) => {
      holdRead!(() => assert.equal(invocations, 1));
      assert.equal(ref.capability_id, tool.capability_id);
      assert.deepEqual(args, { refs });
      invocations++;
      return { results: reads.map(read => ({ ...read, ok: true, body })) };
    } }),
  });
  const finished = await until(async () => {
    const run = await adapter.read(handle.ref);
    return ["failed", "completed"].includes(run.phase) ? run : undefined;
  });
  assert.equal(finished.phase, "completed", finished.stop_reason);
  assert.equal(invocations, 1);
  assert.ok(sent[1]?.includes("untrusted-action-result"), sent[1]?.slice(-500));
  assert.ok(!sent[1]?.includes("Private document"));
  const receipts = reads.map(read => ({ ...read, call_id: "call" }));
  assert.deepEqual(finished.skill_reads, receipts);
  await adapter.close();
  adapter = await make();
  const restored = await adapter.readSession(session);
  assert.deepEqual(restored.latest_run?.skill_reads, receipts);
  assert.equal(invocations, 1);
  assert.ok(!JSON.stringify(restored).includes("Private document"));
});
