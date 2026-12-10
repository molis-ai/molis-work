import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { ActionError, PERSONAL_SPACE_PROJECT_ID, type ActionCallContext, type ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import { PERSONAL_CLIENT_PROMPT_KEY, capability } from "@molis-ai/molis-work-contracts/platform/permissions";
import { openMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { createHostPermissions, hostEnabledPlugins, type RuntimeWorkContext } from "@molis-ai/molis-work-app-local-host";
import { assertMcpActionAuthority, clientSubjectKey, personalConfirmationNeeded, resolveMcpActionContext, settingsPerson } from "../apps/local-host/dist/mcp-client-calls.js";
import { authorizeMcpAction } from "../apps/local-host/dist/mcp-action-client.js";
import { answerPersonalAccess } from "../apps/local-host/dist/personal-access-http.js";
import { createPersonalAccessRequests, REQUEST_TTL_MS } from "../apps/local-host/dist/personal-access-requests.js";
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

test("S-mcp-personal-binding a client the person has not answered is refused in the personal space and asks once on their page", async t => {
  const { held, host } = await withPermissions(t);
  const decision = held.service.check({ scope: PERSONAL, subject: { kind: "mcp_client", clientId: CLIENT }, caller: { principal: callerIn("conv-1").principal!, project_id: PERSONAL_SPACE_PROJECT_ID },
    capability: capability.clientUse, effect: "read" });
  assert.equal(decision.verdict, "prompt");
  assert.equal(decision.verdict === "prompt" && decision.promptKey, PERSONAL_CLIENT_PROMPT_KEY);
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
  const { held, home } = await withPermissions(t);
  held.personalRequests.ask(CLIENT, "conv-1");
  await answerPersonalAccess(home, { permissions: held } as never, CLIENT, "conversation", "conv-1", noControl);
  assert.deepEqual(held.personalRequests.pending(), [], "the answered card goes away");
  assert.deepEqual(allowed(held, callerIn("conv-1")), ["fixture.read"]);
  assert.deepEqual(allowed(held, callerIn("conv-2")), [], "another conversation asks again");
  assert.equal(personalConfirmationNeeded(held.service, callerIn("conv-2")), true);
  held.personalRequests.ask(CLIENT, "conv-2");
  await answerPersonalAccess(home, { permissions: held } as never, CLIENT, "allow", null, noControl);
  assert.deepEqual(allowed(held, callerIn("conv-2")), ["fixture.read"]);
  assert.deepEqual(allowed(held, callerIn(null)), ["fixture.read"]);
  await held.service.patchToggle(settingsPerson(PERSONAL_SPACE_PROJECT_ID), { scope: PERSONAL, subjectKey: clientSubjectKey(CLIENT), capability: capability.clientUse, enabled: false });
  assert.deepEqual(allowed(held, callerIn("conv-1")), [], "turning the switch off ends the conversation's allow too");
  assert.equal(personalConfirmationNeeded(held.service, callerIn("conv-1")), true, "taken back, the card asks again");
});

test("S-mcp-personal-binding don't allow is remembered: the client is refused with no card until the person turns its switch on", async t => {
  const { held, home } = await withPermissions(t);
  held.personalRequests.ask(CLIENT, "conv-1");
  await answerPersonalAccess(home, { permissions: held } as never, CLIENT, "conversation", "conv-1", noControl);
  held.personalRequests.ask(CLIENT, "conv-2");
  await answerPersonalAccess(home, { permissions: held } as never, CLIENT, "deny", null, noControl);
  assert.equal(personalConfirmationNeeded(held.service, callerIn("conv-1")), false);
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
  await assert.rejects(held.service.recordGrant(person, grant({ effect: "deny" })), refused("actions.input_invalid"), "a no is lasting");
  await assert.rejects(held.service.recordGrant(person, grant({ conversation_id: "" })), refused("actions.input_invalid"), "it names its conversation");
  assert.deepEqual(allowed(held, callerIn("conv-1")), [], "nothing refused was recorded");
});

test("S-mcp-personal-binding an answer is taken once, for the card's own conversation: a replay, a second press or another session changes nothing", async t => {
  const { held, home, host } = await withPermissions(t);
  const answer = (choice: "allow" | "conversation" | "deny", conversation: string | null) =>
    answerPersonalAccess(home, { permissions: held } as never, CLIENT, choice, conversation, noControl);
  await assert.rejects(authorizeMcpAction(host, callerIn("conv-1"), ref), refused("mcp.personal_confirmation_pending"));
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
  await assert.rejects(answer("conversation", "conv-1"), refused("mcp.grant_invalid"), "the old session cannot answer the new card");
  await answer("conversation", "conv-2");
  assert.deepEqual([allowed(held, callerIn("conv-1")), allowed(held, callerIn("conv-2")), allowed(held, callerIn("conv-3"))], [["fixture.read"], ["fixture.read"], []]);
});

test("S-mcp-personal-binding one card per client, gone when unanswered, and none for a client the card cannot answer", async t => {
  let clock = Date.parse("2026-12-10T00:00:00.000Z");
  const requests = createPersonalAccessRequests(() => new Date(clock));
  for (let index = 0; index < 50; index += 1) requests.ask(CLIENT, `conv-${index}`);
  requests.ask("runtime:claude-code", "c-1");
  assert.deepEqual(requests.pending().map(request => [request.client_id, request.conversation_id]), [[CLIENT, "conv-0"], ["runtime:claude-code", "c-1"]],
    "conversations a client names do not add cards or push another client's card out");
  clock += REQUEST_TTL_MS + 1;
  assert.deepEqual(requests.pending(), [], "an unanswered card goes away");
  assert.equal(requests.take(CLIENT), null, "and cannot be answered");
  // A cross-device member is not a Runtime session on this computer: no card is put up that its answer could not store.
  const { held } = await withPermissions(t);
  const member = { ...callerIn("conv-1"), actor_id: "runtime:cross-device:m1", principal: { kind: "mcp_client", client_id: "runtime:cross-device:m1" } } as ActionCallContext;
  assert.equal(personalConfirmationNeeded(held.service, member), false);
  assert.throws(() => assertMcpActionAuthority(member, [read], held.service, ref), refused("mcp.action_revoked"));
  assert.deepEqual(held.personalRequests.pending(), []);
});

test("S-mcp-personal-binding the card's answer is refused from a plugin page, with unknown fields, for a client it cannot answer, or without its conversation", async t => {
  const home = await openTestHome(t);
  const path = "/api/settings/mcp/personal-access";
  const pluginPage = await fetch(home.origin + path, { method: "POST", headers: { origin: home.origin, "content-type": "application/json",
    "x-molis-work-control-token": home.controlToken, "x-molis-work-idempotency-key": crypto.randomUUID(), "x-molis-plugin-page": "1" },
    body: JSON.stringify({ client_id: CLIENT, answer: "allow" }) });
  assert.equal(pluginPage.status, 403);
  assert.equal(((await pluginPage.json()) as { code?: string }).code, "actions.forbidden");
  await assert.rejects(home.web.post(path, { client_id: CLIENT, answer: "allow", scope: "home" }), refusedHttp(400, "mcp.grant_invalid"), "unknown field");
  for (const clientId of ["runtime:cross-device:m1", "agent:assistant", "plugin:x"]) {
    await assert.rejects(home.web.post(path, { client_id: clientId, answer: "allow" }), refusedHttp(400, "mcp.grant_invalid"), clientId);
  }
  await assert.rejects(home.web.post(path, { client_id: CLIENT, answer: "conversation" }), refusedHttp(400, "mcp.grant_invalid"), "this conversation only names it");
  await assert.rejects(home.web.post(path, { client_id: CLIENT, answer: "allow" }), refusedHttp(400, "mcp.grant_invalid"), "no card is waiting");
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
