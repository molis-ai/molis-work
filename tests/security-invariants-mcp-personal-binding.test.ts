import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { ActionError, PERSONAL_SPACE_PROJECT_ID, type ActionCallContext, type ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import { PERSONAL_CLIENT_PROMPT_KEY, capability, type PermissionGrantRecord } from "@molis-ai/molis-work-contracts/platform/permissions";
import type { AuthorizationEntry, AuthorizationList } from "@molis-ai/molis-work-contracts/services/agent-host";
import { isRuntimeContextMcpTool, RUNTIME_MCP_TOOLS, type McpToolCallContext } from "@molis-ai/molis-work-app-mcp";
import { openMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { LocalMcpServer, MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { changeMcpClientCredential, createHostPermissions, hostEnabledPlugins, type RuntimeWorkContext } from "@molis-ai/molis-work-app-local-host/testing";
import { onAttentionChange } from "@molis-ai/molis-work-service-attention";
import { PERMISSIONS_HOME_TABLES } from "@molis-ai/molis-work-service-permissions";
import { withHomeDatabase } from "@molis-ai/molis-work-storage";
import { assertMcpActionAuthority, clientSubjectKey, personalConfirmationNeeded, resolveMcpActionContext, settingsPerson } from "../apps/local-host/dist/mcp-action-client.js";
import { authorizeMcpAction, authorizeMcpActions } from "../apps/local-host/dist/mcp-action-client.js";
import { answerPersonalAccess } from "../apps/local-host/dist/personal-access-http.js";
import { createPersonalAccessRequests, REQUEST_TTL_MS } from "../apps/local-host/dist/personal-space.js";
import { forwardMcpContext } from "../apps/local-host/dist/mcp-context-gateway.js";
import { settingsReader } from "../apps/local-host/dist/web-mcp-action-settings.js";
import { homeProbe } from "./fixtures/home-runtime.js";
import { servePartition } from "./fixtures/partition-plugin-fixture-b.js";
import { openTestHome } from "./fixtures/test-home.js";

// S-mcp-personal-binding (batch 110-3; user decisions 2026-12-10): the personal space is never an outside client's default. Its first call
// there is refused with `mcp.personal_confirmation_pending` and puts a card on the person's page. "Allow" is lasting and taken back on the
// permissions page; "this conversation only" lets the one Runtime session in, held in memory; "don't allow" is remembered, so the client is
// refused without asking again until the person turns its switch on. Binding the personal space is for one session, never a folder's default.

const CLIENT = "runtime:codex";
const PERSONAL = { kind: "partition", partitionId: PERSONAL_SPACE_PROJECT_ID } as const;
const callerIn = (conversation: string | null, projectId = PERSONAL_SPACE_PROJECT_ID): ActionCallContext => ({ actor_id: CLIENT, project_id: projectId,
  audience: "mcp", principal: { kind: "mcp_client", client_id: CLIENT }, permissions: [], ...(conversation ? { runtime_session_id: conversation } : {}) });
const read: ActionView = { capability_id: "fixture.read", operation: "query", provider: { provider_id: "fixture-plugin", title: "Fixture", kind: "plugin" },
  availability: { available: true },
  action: { title: "read", description: "read", kind: "query", effect: "read", scope: "project", audiences: ["mcp"], permissions: [],
    subject_kinds: [], input_schema: { type: "object" }, output_schema: { type: "integer" } } };
const ref = { capability_id: read.capability_id, provider_id: read.provider.provider_id };
const allowed = (held: ReturnType<typeof createHostPermissions>, caller: ActionCallContext) =>
  (resolveMcpActionContext(caller, [read], held.service).allowed_actions ?? []).map(row => row.capability_id);
const refused = (code: string) => (error: unknown) => { assert.ok(error instanceof ActionError, String(error)); assert.equal(error.code, code); return true; };
const noControl = { beforeEffect() {}, assertCurrent() {} };
const refusedHttp = (status: number, code: string) => (error: unknown) => {
  const refusal = error as { status?: number; code?: string };
  assert.deepEqual([refusal.status, refusal.code], [status, code], String(error));
  return true;
};

async function withPermissions(t: test.TestContext) {
  const held = createHostPermissions(undefined, hostEnabledPlugins({ projects: { openRuntimes: () => [] }, shelf: () => undefined }));
  const home = await mkdtemp(join(tmpdir(), "molis-work-personal-binding-"));
  t.after(async () => { held.close(); await rm(home, { recursive: true, force: true }); });
  const host = { inspectActions: async () => [read], actionClient: () => { throw new Error("not reached"); }, homeActionClient: () => { throw new Error("not reached"); },
    permissions: held } as never;
  return { held, home, host };
}

async function embeddedHost(t: test.TestContext) {
  const home = await mkdtemp(join(tmpdir(), "molis-personal-embedded-"));
  const host = new MolisWorkLocalHost({ homeDirectory: home, completeText: null });
  t.after(async () => { try { await host.close(); } finally { await rm(home, { recursive: true, force: true }); } });
  return { home, host, withCatalog: host.ensureWebCatalog(home, openMolisWorkProjectCatalog).withCatalog };
}

test("S-mcp-personal-binding a client the person has not answered is refused in the personal space and asks once on their page", async t => {
  const { held, host } = await withPermissions(t);
  const decision = held.service.check({ scope: PERSONAL, subject: { kind: "mcp_client", clientId: CLIENT }, caller: { principal: callerIn("conv-1").principal!, project_id: PERSONAL_SPACE_PROJECT_ID },
    capability: capability.clientUse, effect: "read" });
  assert.equal(decision.verdict, "prompt");
  assert.equal(decision.verdict === "prompt" && decision.promptKey, PERSONAL_CLIENT_PROMPT_KEY);
  for (const effect of ["read", "destructive"] as const) {
    const action = held.service.check({ scope: PERSONAL, subject: { kind: "mcp_client", clientId: CLIENT }, caller: callerIn("conv-1"),
      capability: capability.mcpAction(read.provider.provider_id, read.capability_id), effect });
    assert.equal(action.verdict === "deny" && action.floorId, "C-09", "no individual action can be enabled while the switch is off");
  }
  assert.deepEqual(allowed(held, callerIn("conv-1")), [], "nothing in the personal space is discovered before the person answers");
  assert.throws(() => assertMcpActionAuthority(callerIn("conv-1"), [read], held.service, ref), refused("mcp.personal_confirmation_pending"));
  await assert.rejects(authorizeMcpAction(host, callerIn("conv-1"), ref), refused("mcp.personal_confirmation_pending"));
  await assert.rejects(authorizeMcpAction(host, callerIn("conv-1"), ref), refused("mcp.personal_confirmation_pending"));
  assert.deepEqual(held.personalRequests.pending().map(request => [request.client_id, request.conversation_id]), [[CLIENT, "conv-1"]], "asking again waits on the same card");
  // An ordinary project is not the personal space: the client's switch there is the space's own, and no card is asked.
  assert.equal(personalConfirmationNeeded(held.service, callerIn("conv-1", "p1")), false);
  assert.throws(() => assertMcpActionAuthority(callerIn("conv-1", "p1"), [read], held.service, ref), refused("mcp.action_revoked"));
});

test("S-mcp-personal-binding this conversation only lets the one Runtime session in, and allow is lasting until the person takes it back", async t => {
  const { held } = await withPermissions(t);
  held.personalRequests.ask(CLIENT, "conv-1");
  await answerPersonalAccess({ permissions: held } as never, CLIENT, "conversation", "conv-1", noControl, held.personalRequests.pending()[0]!.request_id);
  assert.deepEqual(held.personalRequests.pending(), [], "the answered card goes away");
  assert.deepEqual(allowed(held, callerIn("conv-1")), ["fixture.read"]);
  assert.deepEqual(allowed(held, callerIn("conv-2")), [], "another conversation asks again");
  assert.equal(personalConfirmationNeeded(held.service, callerIn("conv-2")), true);
  held.personalRequests.ask(CLIENT, "conv-2");
  await answerPersonalAccess({ permissions: held } as never, CLIENT, "allow", null, noControl, held.personalRequests.pending()[0]!.request_id);
  assert.deepEqual(allowed(held, callerIn("conv-2")), ["fixture.read"]);
  assert.deepEqual(allowed(held, callerIn(null)), ["fixture.read"]);
  await held.service.patchToggle(settingsPerson(PERSONAL_SPACE_PROJECT_ID), { scope: PERSONAL, subjectKey: clientSubjectKey(CLIENT), capability: capability.clientUse, enabled: false });
  assert.deepEqual(allowed(held, callerIn("conv-1")), [], "turning the switch off ends the conversation's allow too");
  assert.equal(personalConfirmationNeeded(held.service, callerIn("conv-1")), true, "taken back, the card asks again");
});

test("S-mcp-personal-binding don't allow is remembered: the client is refused with no card until the person turns its switch on", async t => {
  const { held } = await withPermissions(t);
  held.personalRequests.ask(CLIENT, "conv-1");
  await answerPersonalAccess({ permissions: held } as never, CLIENT, "conversation", "conv-1", noControl, held.personalRequests.pending()[0]!.request_id);
  held.personalRequests.ask(CLIENT, "conv-2");
  await answerPersonalAccess({ permissions: held } as never, CLIENT, "deny", null, noControl, held.personalRequests.pending()[0]!.request_id);
  assert.throws(() => personalConfirmationNeeded(held.service, callerIn("conv-1")), refused("mcp.action_revoked"));
  assert.deepEqual(allowed(held, callerIn("conv-1")), [], "the conversation's allow ends with the deny");
  assert.throws(() => assertMcpActionAuthority(callerIn("conv-2"), [read], held.service, ref), refused("mcp.action_revoked"));
  assert.deepEqual(held.personalRequests.pending(), [], "a remembered no puts nothing on the page");
  await held.service.patchToggle(settingsPerson(PERSONAL_SPACE_PROJECT_ID), { scope: PERSONAL, subjectKey: clientSubjectKey(CLIENT), capability: capability.clientUse, enabled: true });
  assert.deepEqual(allowed(held, callerIn("conv-2")), ["fixture.read"], "the person's switch lifts the remembered no");
});

test("S-mcp-personal-binding only the person records a conversation's allow, only for an outside client's switch in the personal space", async t => {
  const { held } = await withPermissions(t);
  const grant = (overrides: Record<string, unknown>) => ({ scope: PERSONAL, subjectKey: clientSubjectKey(CLIENT), capability: capability.clientUse,
    origin: "explicit_grant", effect: "allow", source: "approval_card", lifespan: "conversation", conversation_id: "conv-1", ...overrides }) as never;
  // C-05: the client itself (or any caller that is not the person's own hand) cannot record its own conversation allow.
  await assert.rejects(held.service.recordGrant({ principal: callerIn("conv-1").principal!, project_id: PERSONAL_SPACE_PROJECT_ID, runtime_session_id: "conv-1" } as never, grant({})),
    (error: unknown) => { refused("actions.forbidden")(error); assert.equal((error as ActionError).details?.floor, "C-05"); return true; });
  const person = settingsPerson(PERSONAL_SPACE_PROJECT_ID);
  await assert.rejects(held.service.recordGrant(person, grant({ capability: capability.action("fixture.read") })), refused("actions.input_invalid"), "not for another switch");
  await assert.rejects(held.service.recordGrant(person, grant({ scope: { kind: "partition", partitionId: "p1" } })), refused("actions.input_invalid"), "not in a project");
  for (const id of ["runtime:cross-device:member", "agent:assistant", "local-mcp"]) {
    await assert.rejects(held.service.recordGrant(person, grant({ subjectKey: clientSubjectKey(id) })), refused("actions.input_invalid"));
  }
  await assert.rejects(held.service.recordGrant(person, grant({ effect: "deny" })), refused("actions.input_invalid"), "a no is lasting");
  await assert.rejects(held.service.recordGrant(person, grant({ conversation_id: "" })), refused("actions.input_invalid"), "it names its conversation");
  assert.deepEqual(allowed(held, callerIn("conv-1")), [], "nothing refused was recorded");
});

test("S-mcp-personal-binding an answer is taken once, for the card's own conversation: a replay, a second press or another session changes nothing", async t => {
  const { held, host } = await withPermissions(t);
  let shownId: string;
  const answer = (choice: "allow" | "conversation" | "deny", conversation: string | null) =>
    answerPersonalAccess({ permissions: held } as never, CLIENT, choice, conversation, noControl, shownId);
  await assert.rejects(authorizeMcpAction(host, callerIn("conv-1"), ref), refused("mcp.personal_confirmation_pending"));
  shownId = held.personalRequests.pending()[0]!.request_id;
  await assert.rejects(answer("conversation", "conv-2"), refused("mcp.grant_invalid"), "the answer cannot name another conversation than the card's");
  assert.deepEqual(held.personalRequests.pending().map(request => request.conversation_id), ["conv-1"], "the card still waits");
  assert.deepEqual(allowed(held, callerIn("conv-2")), []);
  // Two presses at once (two open pages): one is stored, the other finds no card.
  const both = await Promise.allSettled([answer("conversation", "conv-1"), answer("conversation", "conv-1")]);
  assert.deepEqual(both.map(result => result.status).sort(), ["fulfilled", "rejected"]);
  const lost = both.find(result => result.status === "rejected") as PromiseRejectedResult;
  refused("mcp.grant_invalid")(lost.reason);
  // A replayed answer to the card already answered is refused: a stale "don't allow" does not end the conversation's allow.
  await assert.rejects(answer("deny", null), refused("mcp.grant_invalid"));
  await assert.rejects(answer("allow", null), refused("mcp.grant_invalid"));
  assert.deepEqual(allowed(held, callerIn("conv-1")), ["fixture.read"]);
  // A new session of the same client asks on its own card; the first session's allow does not carry over.
  await assert.rejects(authorizeMcpAction(host, callerIn("conv-2"), ref), refused("mcp.personal_confirmation_pending"));
  assert.deepEqual(held.personalRequests.pending().map(request => request.conversation_id), ["conv-2"]);
  shownId = held.personalRequests.pending()[0]!.request_id;
  await assert.rejects(answer("conversation", "conv-1"), refused("mcp.grant_invalid"), "the old session cannot answer the new card");
  await answer("conversation", "conv-2");
  assert.deepEqual([allowed(held, callerIn("conv-1")), allowed(held, callerIn("conv-2")), allowed(held, callerIn("conv-3"))], [["fixture.read"], ["fixture.read"], []]);
});

test("S-mcp-personal-binding one card per client, gone when unanswered, and none for a client the card cannot answer", async t => {
  let clock = Date.parse("2026-12-10T00:00:00.000Z");
  const requests = createPersonalAccessRequests(() => new Date(clock));
  t.after(() => requests.close());
  for (let index = 0; index < 50; index += 1) requests.ask(CLIENT, `conv-${index}`);
  requests.ask("runtime:claude-code", "c-1");
  assert.deepEqual(requests.pending().map(request => [request.client_id, request.conversation_id]), [[CLIENT, "conv-0"], ["runtime:claude-code", "c-1"]],
    "conversations a client names do not add cards or push another client's card out");
  const expired = requests.pending()[0]!.request_id;
  clock += REQUEST_TTL_MS + 1;
  assert.deepEqual(requests.pending(), [], "an unanswered card goes away");
  assert.equal(requests.take(CLIENT, expired), null, "and cannot be answered");
  // A cross-device member is not a Runtime session on this computer: no card is put up that its answer could not store.
  const { held } = await withPermissions(t);
  const member = { ...callerIn("conv-1"), actor_id: "runtime:cross-device:m1", principal: { kind: "mcp_client", client_id: "runtime:cross-device:m1" } } as ActionCallContext;
  assert.throws(() => personalConfirmationNeeded(held.service, member), refused("mcp.action_revoked"));
  assert.throws(() => assertMcpActionAuthority(member, [read], held.service, ref), refused("mcp.action_revoked"));
  assert.deepEqual(held.personalRequests.pending(), []);
});

test("S-mcp-personal-binding the card's answer is refused from a plugin page, with unknown fields, for a client it cannot answer, or without its conversation", async t => {
  const home = await openTestHome(t);
  const path = "/api/settings/mcp/personal-access";
  home.host.permissions!.personalRequests.ask(CLIENT, "submitted");
  const [card] = (await home.web.get<{ personal_access: { request_id: string }[] }>("/api/attention")).personal_access;
  const request_id = card!.request_id;
  assert.ok(request_id);
  await assert.rejects(home.web.post(path, { client_id: CLIENT, answer: "allow" }), refusedHttp(400, "mcp.grant_invalid"), "missing request id");
  const pluginPage = await fetch(home.origin + path, { method: "POST", headers: { origin: home.origin, "content-type": "application/json",
    "x-molis-work-control-token": home.controlToken, "x-molis-work-idempotency-key": crypto.randomUUID(), "x-molis-plugin-page": "1" },
    body: JSON.stringify({ request_id, client_id: CLIENT, answer: "allow" }) });
  assert.equal(pluginPage.status, 403);
  assert.equal(((await pluginPage.json()) as { code?: string }).code, "actions.forbidden");
  await assert.rejects(home.web.post(path, { request_id, client_id: CLIENT, answer: "allow", scope: "home" }), refusedHttp(400, "mcp.grant_invalid"), "unknown field");
  for (const clientId of ["runtime:cross-device:m1", "agent:assistant", "plugin:x"]) {
    await assert.rejects(home.web.post(path, { request_id, client_id: clientId, answer: "allow" }), refusedHttp(400, "mcp.grant_invalid"), clientId);
  }
  await assert.rejects(home.web.post(path, { request_id, client_id: CLIENT, answer: "conversation" }), refusedHttp(400, "mcp.grant_invalid"), "this conversation only names it");
  await assert.rejects(home.web.post(path, { request_id, client_id: CLIENT, answer: "allow", conversation_id: "other" }), refusedHttp(400, "mcp.grant_invalid"));
  await home.web.post(path, { request_id, client_id: CLIENT, answer: "conversation", conversation_id: "submitted" });
  await assert.rejects(home.web.post(path, { request_id, client_id: CLIENT, answer: "allow" }), refusedHttp(400, "mcp.grant_invalid"), "no card is waiting");
  const attention = await home.web.get<{ personal_access?: unknown[] }>("/api/attention");
  assert.deepEqual(attention.personal_access, []);
});

test("S-mcp-personal-binding the personal space binds to one Runtime session, never as a working folder's default", async () => {
  const directory = await mkdtemp(join(tmpdir(), "molis-work-personal-binding-catalog-"));
  const catalog = await openMolisWorkProjectCatalog({ homeDirectory: join(directory, "home", ".molis-work") });
  try {
    const inFolder = (id: string | null): RuntimeWorkContext => ({ runtime_id: "codex", stable_work_context_id: id, host_declares_stable: id !== null,
      workspace: { canonical_path: directory, realpath_verified: false } });
    assert.throws(() => catalog.bindRuntimeContext({ context: inFolder("s-1"), project_id: PERSONAL_SPACE_PROJECT_ID, actor_id: CLIENT, binding_scope: "workspace_default" }),
      refused("work.context.personal_session_only"));
    assert.throws(() => catalog.bindRuntimeContext({ context: inFolder(null), project_id: PERSONAL_SPACE_PROJECT_ID, actor_id: CLIENT }),
      refused("work.context.personal_session_only"));
    assert.deepEqual(catalog.listRuntimeContextBindings(), [], "refused before anything is written");
    const bound = catalog.bindRuntimeContext({ context: inFolder("s-1"), project_id: PERSONAL_SPACE_PROJECT_ID, actor_id: CLIENT, binding_scope: "session" });
    assert.equal(bound.project?.project_id, PERSONAL_SPACE_PROJECT_ID);
    assert.notEqual(catalog.resolveRuntimeContext(inFolder("s-2")).project?.project_id, PERSONAL_SPACE_PROJECT_ID, "another session in the folder is not bound to it");
  } finally {
    catalog.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("S-mcp-personal-binding the action gateway rejects padded project IDs and both discovery paths check the resolved partition", async t => {
  const h = await openTestHome(t);
  for (const padded of [" personal", "personal "]) await assert.rejects(h.mcp(CLIENT, padded), refused("actions.input_invalid"));
  assert.deepEqual(h.host.permissions!.personalRequests.pending(), []);
  await assert.rejects(h.mcp(CLIENT, PERSONAL_SPACE_PROJECT_ID), refused("mcp.personal_confirmation_pending"));
  const project = await h.withCatalog({ homeDirectory: h.home }, catalog => catalog.getProject(PERSONAL_SPACE_PROJECT_ID));
  const target = { project_id: project.project_id, storage_key: project.database_path };
  const caller = callerIn("conv", "different");
  await assert.rejects(authorizeMcpAction(h.host, caller, ref, target), refused("mcp.personal_confirmation_pending"));
  await assert.rejects(authorizeMcpActions(h.host, caller, target), refused("mcp.personal_confirmation_pending"));
  assert.deepEqual(h.host.permissions!.personalRequests.pending().map(row => row.client_id), [CLIENT]);
});

test("S-mcp-personal-binding resident and embedded binding validate the session then require the same personal access decision", async t => {
  const h = await openTestHome(t);
  const requests = h.host.permissions!.personalRequests;
  const tool = "molis_work_v1_context_bind";
  const noSession: McpToolCallContext = { runtimeSessionId: null, runtimeSessionIdSource: null };
  const session: McpToolCallContext = { runtimeSessionId: "conv-bound", runtimeSessionIdSource: "threadId" };
  for (const mode of ["resident", "embedded"] as const) {
    const runtime = { homeDirectory: h.home, webBaseUrl: h.origin, runtimeContext: { runtime_id: mode, stable_work_context_id: null,
      host_declares_stable: false, workspace: { canonical_path: h.home, realpath_verified: false } } };
    const client = "runtime:" + mode;
    changeMcpClientCredential(h.home, client, "connect");
    const embedded = mode === "embedded" ? new LocalMcpServer(h.withCatalog, "runtime", null, runtime, h.host) : undefined;
    const bind = (projectId: string, scope: string, context: McpToolCallContext) => {
      const args = { project_id: projectId, binding_scope: scope };
      return embedded ? embedded.callTool(tool, args, context) : forwardMcpContext({ url: h.origin, controlToken: h.controlToken, host: runtime,
        context, operation: "tool", tool: { name: tool, arguments: args }, signal: new AbortController().signal, checkCurrent() {}, updateCache() {} });
    };
    const bindings = () => h.withCatalog({ homeDirectory: h.home }, catalog => catalog.listRuntimeContextBindings().filter(row => row.runtime_id === mode));
    try {
      await assert.rejects(bind(" personal", "session", session), refused("actions.input_invalid"));
      await assert.rejects(bind("personal", "workspace_default", session), refused("work.context.personal_session_only"));
      await assert.rejects(bind("personal", "session", noSession), refused("work.context.personal_session_only"));
      assert.deepEqual(requests.pending(), []);
      await assert.rejects(bind("personal", "session", session), refused("mcp.personal_confirmation_pending"));
      assert.deepEqual(requests.pending().map(row => [row.client_id, row.conversation_id]), [[client, session.runtimeSessionId]]);
      assert.deepEqual(await bindings(), []);
      await h.web.post("/api/settings/mcp/personal-access", { client_id: client, request_id: requests.pending()[0]!.request_id, answer: "deny" });
      await assert.rejects(bind("personal", "session", session), refused("mcp.action_revoked"));
      assert.deepEqual(requests.pending(), []);
      assert.deepEqual(await bindings(), []);
      await h.host.permissions!.service.patchToggle(settingsPerson("personal"), { scope: PERSONAL, subjectKey: clientSubjectKey(client), capability: capability.clientUse, enabled: true });
      await bind("personal", "session", session);
      assert.deepEqual((await bindings()).map(row => [row.project_id, row.stable_work_context_id]), [["personal", session.runtimeSessionId]]);
      await h.host.permissions!.service.patchToggle(settingsPerson("personal"), { scope: PERSONAL, subjectKey: clientSubjectKey(client), capability: capability.clientUse, enabled: false });
      const next = { ...session, runtimeSessionId: "next-session" };
      await assert.rejects(bind("personal", "session", next), refused("mcp.personal_confirmation_pending"));
      await h.web.post("/api/settings/mcp/personal-access", { client_id: client, request_id: requests.pending()[0]!.request_id, answer: "conversation", conversation_id: next.runtimeSessionId });
      await bind("personal", "session", next);
      assert.deepEqual((await bindings()).map(row => row.stable_work_context_id).sort(), ["conv-bound", "next-session"]);
      await assert.rejects(bind("personal", "session", session), refused("mcp.personal_confirmation_pending"));
      await h.web.post("/api/settings/mcp/personal-access", { client_id: client, request_id: requests.pending()[0]!.request_id, answer: "deny" });
    } finally { await embedded?.close(); }
  }
});

test("S-mcp-personal-binding a missing permission service refuses an external binding before the catalog writes", async t => {
  const h = await openTestHome(t);
  const runtime = { homeDirectory: h.home, runtimeContext: { runtime_id: "codex", host_declares_stable: true, stable_work_context_id: "unavailable" } };
  changeMcpClientCredential(h.home, "runtime:codex", "connect");
  const permissions = h.host.permissions!;
  const absent = t.mock.getter(h.host, "permissions", () => undefined);
  try {
    await assert.rejects(forwardMcpContext({ url: h.origin, controlToken: h.controlToken, host: runtime, operation: "tool",
      tool: { name: "molis_work_v1_context_bind", arguments: { project_id: "personal" } }, context: { runtimeSessionId: null, runtimeSessionIdSource: null },
      signal: new AbortController().signal, checkCurrent() {}, updateCache() {} }), refused("actions.service_unavailable"));
    assert.deepEqual(await h.withCatalog({ homeDirectory: h.home }, catalog => catalog.listRuntimeContextBindings()), []);
    assert.deepEqual(permissions.personalRequests.pending(), []);
  } finally { absent.mock.restore(); }
});

test("S-mcp-personal-binding tools/list keeps connection tools and a waiting hint until its own conversation is allowed", async t => {
  const h = await embeddedHost(t);
  await h.withCatalog({ homeDirectory: h.home }, catalog => {
    for (const id of ["first", "other"]) catalog.bindRuntimeContext({ project_id: "personal", actor_id: CLIENT, binding_scope: "session",
      context: { runtime_id: "codex", stable_work_context_id: id, host_declares_stable: true } });
  });
  const server = new LocalMcpServer(h.withCatalog, "runtime", null,
    { homeDirectory: h.home, runtimeContext: { runtime_id: "codex", stable_work_context_id: null, host_declares_stable: false } }, h.host);
  const list = async (sessionId: string) => {
    const message = await server.handleMessage({ jsonrpc: "2.0", id: 1, method: "tools/list", params: { _meta: { threadId: sessionId } } });
    assert.ok(message?.result, JSON.stringify(message));
    return message.result as { tools: { name: string }[]; _meta?: { "molis-work/personal-access": { code: string; message: string } } };
  };
  try {
    const pending = await list("first");
    assert.deepEqual(pending.tools.map(tool => tool.name), RUNTIME_MCP_TOOLS.map(tool => tool.name));
    assert.equal(pending._meta?.["molis-work/personal-access"].code, "mcp.personal_confirmation_pending");
    assert.ok(pending._meta["molis-work/personal-access"].message);
    const projects = JSON.parse(await server.callTool("molis_work_v1_context_list_projects", {}));
    assert.equal(projects.personal_space.project_id, "personal");
    await answerPersonalAccess(h.host, CLIENT, "conversation", "first", noControl, h.host.permissions!.personalRequests.pending()[0]!.request_id);
    const granted = await list("first");
    assert.equal(granted._meta, undefined);
    assert.ok(granted.tools.some(tool => !isRuntimeContextMcpTool(tool.name)));
    assert.deepEqual((await list("other")).tools, pending.tools);
    assert.deepEqual(h.host.permissions!.personalRequests.pending().map(row => row.conversation_id), ["other"]);
  } finally { await server.close(); }
});

test("S-mcp-personal-binding a plugin page cannot read waiting clients from GET attention", async t => {
  const probe = homeProbe("personalcard", undefined, "project");
  const h = await servePartition(t, [probe.definition]);
  await h.grant(probe);
  const opened = await h.request("/api/host/plugin-pages", { method: "POST", body: { plugin_id: probe.id } });
  assert.equal(opened.status, 200, await opened.clone().text());
  const { page_id } = await opened.json();
  h.host.permissions!.personalRequests.ask(CLIENT, "private-session");
  const person = await h.request("/api/attention");
  assert.equal(person.status, 200);
  assert.deepEqual((await person.json()).personal_access.map((row: { conversation_id: string }) => row.conversation_id), ["private-session"]);
  const plugin = await h.request("/api/attention", { headers: { "x-molis-plugin-page": page_id } });
  assert.equal(plugin.status, 403);
  const body = await plugin.json();
  assert.equal(body.code, "actions.forbidden");
  assert.equal(Object.hasOwn(body, "personal_access"), false);
});

test("S-mcp-personal-binding the twenty-first waiting client displaces the oldest card and idle expiry notifies the page", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: Date.parse("2026-12-10T00:00:00Z") });
  const requests = createPersonalAccessRequests();
  t.after(() => requests.close());
  const clients = Array.from({ length: 21 }, (_, index) => "runtime:client-" + index);
  requests.ask(clients[0]!, "session");
  const displaced = requests.pending()[0]!.request_id;
  for (const client of clients.slice(1)) { t.mock.timers.tick(1); requests.ask(client, "session"); }
  assert.deepEqual(requests.pending().map(row => row.client_id), clients.slice(1));
  assert.equal(requests.take(clients[0]!, displaced), null);
  await new Promise<void>(resolve => setImmediate(resolve));
  let changes = 0;
  const stop = onAttentionChange(null, () => { changes++; });
  t.after(stop);
  t.mock.timers.tick(REQUEST_TTL_MS);
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(changes, 1, "expiry wakes the page without a client call or a pending-list read");
  assert.deepEqual(requests.pending(), []);
});

test("S-mcp-personal-binding a failed stored answer restores the original card and preserves earlier consent until retry", async t => {
  const h = await embeddedHost(t), held = h.host.permissions!;
  const answer = (choice: "conversation" | "deny", conversation: string) => answerPersonalAccess(h.host, CLIENT, choice, conversation, noControl, held.personalRequests.pending()[0]!.request_id);
  held.personalRequests.ask(CLIENT, "already-allowed");
  await answer("conversation", "already-allowed");
  held.personalRequests.ask(CLIENT, "waiting");
  const original = held.personalRequests.pending();
  const sql = (statement: string) => withHomeDatabase(h.home, PERMISSIONS_HOME_TABLES, library => library.writer.exec(statement));
  sql("CREATE TEMP TRIGGER refuse_card BEFORE INSERT ON permission_grants BEGIN SELECT RAISE(ABORT, 'card write failed'); END");
  try {
    await assert.rejects(answer("deny", "waiting"), /card write failed/);
    assert.deepEqual(held.personalRequests.pending(), original);
    assert.deepEqual(allowed(held, callerIn("already-allowed")), ["fixture.read"]);
    assert.deepEqual(allowed(held, callerIn("waiting")), []);
  } finally { sql("DROP TRIGGER refuse_card"); }
  await answer("deny", "waiting");
  assert.deepEqual(held.personalRequests.pending(), []);
  assert.deepEqual(allowed(held, callerIn("already-allowed")), []);
});

test("S-mcp-personal-binding settings list and revoke an individual conversation by grant ID and a fresh Host keeps only lasting grants", async t => {
  const h = await openTestHome(t), held = h.host.permissions!;
  const query = { scopeKey: "partition:personal", subjectKey: clientSubjectKey(CLIENT) } as const;
  const reader = settingsReader("personal"), person = settingsPerson("personal");
  await held.service.recordGrant(person, { scope: PERSONAL, subjectKey: query.subjectKey, capability: capability.mcpAction("fixture", "fixture.read"), origin: "explicit_grant" });
  for (const session of ["first", "second"]) {
    held.personalRequests.ask(CLIENT, session);
    await h.web.post("/api/settings/mcp/personal-access", { client_id: CLIENT, request_id: held.personalRequests.pending()[0]!.request_id, answer: "conversation", conversation_id: session });
  }
  const grants: PermissionGrantRecord[] = [];
  let cursor: string | null = null;
  do {
    const page = await held.service.listGrants(reader, query, { page_size: 1, cursor });
    assert.equal(page.items.length, 1);
    grants.push(...page.items);
    cursor = page.next_cursor;
  } while (cursor);
  assert.equal(new Set(grants.map(row => row.grantId)).size, 3);
  assert.deepEqual(grants.flatMap(row => row.lifespan === "conversation" ? [row.conversationId] : []).sort(), ["first", "second"]);
  assert.deepEqual((await held.service.listGrants(reader, { ...query, effect: "deny" })).items, []);
  assert.deepEqual((await held.service.listGrants(reader, { ...query, scopeKey: "home" })).items, []);
  const first = grants.find(row => row.lifespan === "conversation" && row.conversationId === "first")!;
  const path = "/api/settings/authorizations";
  const list = async (): Promise<AuthorizationList> => {
    const result = await fetch(h.origin + path + "?owner=mcp-client&project=personal", { headers: { "x-molis-work-control-token": h.controlToken } });
    assert.equal(result.status, 200);
    return result.json();
  };
  const entry = (await list()).entries.find(row => row.id === first.grantId)!;
  assert.equal(entry.lifetime, "conversation");
  assert.ok(entry.reason?.includes("first"));
  assert.ok(entry.title.length && !entry.title.includes(capability.clientUse));
  assert.deepEqual(entry.scope, [capability.clientUse]);
  assert.deepEqual(entry.changes, ["revoke"]);
  const revoked = await h.web.post<AuthorizationEntry>(path, { owner: entry.owner, id: entry.id, expected: entry.expected, kind: "revoke" });
  assert.equal(revoked.status, "revoked");
  assert.ok(!(await list()).entries.some(row => row.id === first.grantId));
  assert.deepEqual(allowed(held, callerIn("first")), []);
  assert.deepEqual(allowed(held, callerIn("second")), ["fixture.read"]);
  const reopened = createHostPermissions(h.home, hostEnabledPlugins({ projects: { openRuntimes: () => [] }, shelf: () => undefined }), { register: false });
  try {
    assert.deepEqual((await reopened.service.listGrants(reader, query)).items.map(row => row.lifespan), ["permanent"]);
    assert.deepEqual(allowed(reopened, callerIn("second")), []);
  } finally { reopened.close(); }
});

test("S-mcp-personal-binding an older dialog cannot answer a replacement request by the same tool in the same session", async t => {
  const { held, host } = await withPermissions(t);
  const cards = held.personalRequests;
  for (const answer of ["allow", "conversation", "deny"] as const) {
    cards.ask(CLIENT, "again");
    const old = cards.pending()[0]!;
    await answerPersonalAccess(host, CLIENT, "conversation", "again", noControl, old.request_id);
    await held.service.patchToggle(settingsPerson("personal"), { scope: PERSONAL, subjectKey: clientSubjectKey(CLIENT), capability: capability.clientUse, enabled: false });
    cards.ask(CLIENT, "again");
    const next = cards.pending()[0]!;
    await assert.rejects(answerPersonalAccess(host, CLIENT, answer, "again", noControl, old.request_id), refused("mcp.grant_invalid"));
    assert.deepEqual(cards.pending(), [next]);
    assert.deepEqual(allowed(held, callerIn("again")), []);
    await answerPersonalAccess(host, CLIENT, "conversation", "again", noControl, next.request_id);
    assert.deepEqual(allowed(held, callerIn("again")), ["fixture.read"]);
  }
});
