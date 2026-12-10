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
  await answerPersonalAccess(home, { permissions: held } as never, CLIENT, "allow", null, noControl);
  assert.deepEqual(allowed(held, callerIn("conv-2")), ["fixture.read"]);
  assert.deepEqual(allowed(held, callerIn(null)), ["fixture.read"]);
  await held.service.patchToggle(settingsPerson(PERSONAL_SPACE_PROJECT_ID), { scope: PERSONAL, subjectKey: clientSubjectKey(CLIENT), capability: capability.clientUse, enabled: false });
  assert.deepEqual(allowed(held, callerIn("conv-1")), [], "turning the switch off ends the conversation's allow too");
  assert.equal(personalConfirmationNeeded(held.service, callerIn("conv-1")), true, "taken back, the card asks again");
});

test("S-mcp-personal-binding don't allow is remembered: the client is refused with no card until the person turns its switch on", async t => {
  const { held, home } = await withPermissions(t);
  await answerPersonalAccess(home, { permissions: held } as never, CLIENT, "conversation", "conv-1", noControl);
  await answerPersonalAccess(home, { permissions: held } as never, CLIENT, "deny", null, noControl);
  assert.equal(personalConfirmationNeeded(held.service, callerIn("conv-1")), false);
  assert.deepEqual(allowed(held, callerIn("conv-1")), [], "the conversation's allow ends with the deny");
  assert.throws(() => assertMcpActionAuthority(callerIn("conv-2"), [read], held.service, ref), refused("mcp.action_revoked"));
  assert.deepEqual(held.personalRequests.pending(), [], "a remembered no puts nothing on the page");
  await held.service.patchToggle(settingsPerson(PERSONAL_SPACE_PROJECT_ID), { scope: PERSONAL, subjectKey: clientSubjectKey(CLIENT), capability: capability.clientUse, enabled: true });
  assert.deepEqual(allowed(held, callerIn("conv-2")), ["fixture.read"], "the person's switch lifts the remembered no");
  // A conversation's allow is the person's answer to a waiting card: no other caller can record one, nor for any other switch.
  await assert.rejects(held.service.recordGrant(settingsPerson(PERSONAL_SPACE_PROJECT_ID), { scope: PERSONAL, subjectKey: clientSubjectKey(CLIENT),
    capability: capability.action("fixture.read"), origin: "explicit_grant", effect: "allow", source: "approval_card", lifespan: "conversation", conversation_id: "conv-3" }));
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
