import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { actionReferenceOfGrant } from "@molis-ai/molis-work-contracts/platform/permissions";
import { ActionError, bindActionClient, retainActionAuthority, type ActionDefinition, type RetainedActionAuthority } from "@molis-ai/molis-work-contracts/platform/actions";
import { recordedCallId, withCallId } from "@molis-ai/molis-work-kernel";
import { formActions } from "@molis-ai/molis-work-plugin-form";
import { revokeMcpAction, setMcpClientSwitch } from "@molis-ai/molis-work-test-kit/local-host-http";
import { clientGrants } from "./fixtures/mcp-client-grants.js";
import { openFormStore } from "./fixtures/plugin-home-stores.js";
import type { FormRecord } from "@molis-ai/molis-work-plugin-form/contract";
import { openTestHome } from "./fixtures/test-home.js";

const peer: ActionDefinition = { capability_id: "fixture.form.peer", operation: "query", action: {
  title: "Granted peer", description: "An independently granted action with the same permissions", kind: "query", effect: "read", scope: "project",
  audiences: ["mcp"], permissions: ["form:read", "form:write", "model:invoke"], subject_kinds: [],
  input_schema: { type: "object" }, output_schema: { type: "boolean" },
} };
const wrapper: ActionDefinition = { ...peer, capability_id: "fixture.form.wrapper", operation: "command", action: {
  ...peer.action, title: "Generate through an originating action", kind: "operation", effect: "local_write", scheduling: "concurrent",
  output_schema: formActions.draft.action.output_schema,
} };

function facts(home: string, projectId: string, formId: string) {
  const store = openFormStore(home, projectId);
  try { return { form: store.get(formId), forms: store.list(), submissions: store.listSubmissions(formId) }; }
  finally { store.close(); }
}

/** The single actions a client holds an allow or a deny for, as the permission service stores them now. */
const heldActions = async (host: Parameters<typeof clientGrants>[0], clientId: string) => new Map((await clientGrants(host, clientId))
  .flatMap(row => {
    const action = actionReferenceOfGrant(row.capability);
    return action ? [[action.capability_id, row.effect] as const] : [];
  }));

// What a retained background task may still do is asked of the permission service at each check (batch 113 BLIND-14): the person turning
// the action off (or, for the permissions it kept, the client's switch, since a permission is held through every action the client may
// call) refuses it there, by its kind.
for (const additional of [false, true]) test(`ACA005-03/07 accepted MCP background ${additional ? "permission source" : "action"} is refused once the person turns it off`,
  { timeout: 30_000 }, async t => {
    const home = await openTestHome(t), project = await home.createProject("Retained MCP grant", [builtinPluginUuid("form")]);
    const accept: ActionDefinition = { ...wrapper, capability_id: "fixture.form.retain", action: {
      ...wrapper.action, permissions: ["form:read"], output_schema: { type: "null" },
    } };
    let retained: RetainedActionAuthority | undefined;
    const dispose = home.host.actionRegistry(project.reference).registerProvider({
      provider: { provider_id: "f6926df7-ae74-4fc7-a20f-f636b853ce8c", title: "Retained authority", kind: "system" }, definitions: [accept, peer],
      handlers: [{ ...accept, handle: caller => { retained = caller.retainBackgroundAuthority!(additional ? ["model:invoke"] : []); return null; } },
        { ...peer, handle: () => true }],
    });
    t.after(dispose);
    const clientId = "runtime:retained-generation";
    await home.grant(clientId, project.project_id, [accept, peer]);
    const mcp = await home.mcp(clientId, project.project_id);
    await mcp.client.invoke(mcp.caller, accept, {});
    assert.ok(retained); const original = retained;
    await original(); original.assertCurrent();
    if (additional) await setMcpClientSwitch(home.web, { clientId, projectId: project.project_id, on: false });
    else await home.revoke(clientId, project.project_id, [accept]);
    const code = additional ? "mcp.permission_revoked" : "mcp.action_revoked";
    // RAC-2670: either refusal is one by its kind, the withdrawn permission of a retained background task (mcp-background-authority.ts) included.
    assert.throws(() => original.assertCurrent(), { code, kind: "forbidden" }); await assert.rejects(original(), { code, kind: "forbidden" });
    await assert.rejects(mcp.client.invoke(mcp.caller, accept, {}), { code: "mcp.action_revoked", kind: "forbidden" }, "a new call is refused too");
    await home.grant(clientId, project.project_id, [accept, peer]);
    await mcp.client.invoke(mcp.caller, accept, {});
    assert.ok(retained); assert.notEqual(retained, original);
    await retained(); retained.assertCurrent();
  });

for (const nested of [false, true]) test(nested
  ? "W3-09-AUTH-03 real MCP bind/control and retained origin cannot borrow the nested Form action's grant"
  : "W3-09-AUTH-01/02 real MCP revocation after exact authorization cannot borrow a peer's permissions and regrant recovers", { timeout: 30_000 }, async t => {
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  let returnedFromModel = false, held = true, models = 0;
  const home = await openTestHome(t, { host: {
    completeText: async (_prompt, options) => {
      await options?.beforeDispatch?.();
      models++; returnedFromModel = true;
      return JSON.stringify({ status: "done", questions: [{ title: "Only a currently granted call may add this question", type: "text" }] });
    },
    actionAvailability: async (caller, action) => {
      // The authority/permission inspectors use the raw transport caller, without allowed_actions.
      // Hold only the real executing call's later Host policy, after its model has returned.
      if (held && returnedFromModel && action.capability_id === "form.questions.draft"
        && caller.allowed_actions?.some(reference => reference.capability_id === "form.questions.draft")) {
        entered.resolve(); await release.promise;
      }
      return { available: true };
    },
  } });
  t.signal.addEventListener("abort", () => release.resolve(), { once: true });
  const project = await home.createProject("Exact effect authority", [builtinPluginUuid("form")]);
  const { form } = await home.web.post<{ form: FormRecord }>(`/projects/${project.project_id}/api/plugins/320281a5-951e-4d88-8059-982a0578e75e/forms`, { title: "Original facts" });
  const input = { id: form.id, prompt: "One question", expected_version: form.version };
  const dispose = home.host.actionRegistry(project.reference).registerProvider({
    provider: { provider_id: "e5a443ea-643e-476d-bfb0-0ed9ed94fd16", title: "Grantable fixture actions", kind: "system", project_id: project.project_id },
    definitions: [peer, wrapper], handlers: [{ ...peer, handle: () => true }, { ...wrapper, handle: caller => {
      const retained = retainActionAuthority(caller, { ...wrapper, provider_id: "e5a443ea-643e-476d-bfb0-0ed9ed94fd16" }, caller.beforeEffect);
      return bindActionClient(home.host.actionClient(project.reference, true), () => retained).invoke(formActions.draft, input, caller);
    } }],
  });
  try {
    const clientId = "runtime:effect-authority", target = nested ? wrapper : formActions.draft;
    const saved = await home.grant(clientId, project.project_id, [...(nested ? [wrapper] : []), formActions.draft, peer]);
    const exact = saved.find(grant => grant.capability_id === target.capability_id);
    const other = saved.find(grant => grant.capability_id === peer.capability_id);
    assert.ok(exact?.enabled); assert.ok(other?.enabled);
    assert.deepEqual([...target.action.permissions].sort(), [...peer.action.permissions].sort(), "the peer declares the same permissions as the action turned off");
    const mcp = await home.mcp(clientId, project.project_id), callId = randomUUID();
    const before = facts(home.home, project.project_id, form.id);
    const pending = withCallId(callId, async () => {
      try { return { result: await mcp.client.invoke(mcp.caller, target, nested ? {} : input), error: undefined, recorded: recordedCallId() }; }
      catch (error) { return { result: undefined, error, recorded: recordedCallId() }; }
    });
    // A premature rejection/success cannot masquerade as entering the intended production interleaving.
    const settled = pending.then(() => { throw new Error("Operation settled before the later availability barrier"); });
    await Promise.race([entered.promise, settled]);
    // The person turns the action off on the settings page they already have open: loading a new directory here would wait on the test's
    // own held availability check, so what is stored is read from the permission service itself.
    await revokeMcpAction(home.web, { clientId, projectId: project.project_id, action: exact });
    const afterGrants = await heldActions(home.host, clientId);
    assert.equal(afterGrants.get(target.capability_id), "deny");
    assert.equal(afterGrants.get(peer.capability_id), "allow");
    assert.equal(await mcp.client.invoke(mcp.caller, peer, {}), true, "B remains genuinely usable but cannot authorize A");
    held = false; release.resolve(); const outcome = await pending;
    assert.deepEqual(facts(home.home, project.project_id, form.id), before, "all original Form facts, including failure bookkeeping, remain unchanged");
    assert.ok(outcome.error instanceof ActionError, "the real MCP operation must refuse after revocation");
    assert.equal(outcome.error.code, "mcp.action_revoked");
    assert.equal(outcome.recorded, callId, "the returned number names an actual Host diagnostic row");
    assert.ok(home.host.callLog);
    const rows = home.host.callLog.find(callId);
    assert.deepEqual(rows.map(row => [row.capability_id, row.code, row.ok, row.refused] as const).sort(([a], [b]) => a.localeCompare(b)), nested
      ? [[wrapper.capability_id, "mcp.action_revoked", false, undefined], [formActions.draft.capability_id, "mcp.action_revoked", false, undefined]]
      : [[formActions.draft.capability_id, "mcp.action_revoked", false, undefined]]);
    assert.ok(rows.every(row => row.call_id === callId && row.actor_id === clientId && row.project_id === project.project_id && (Reflect.get(row, "path") ?? "action") === "action"));
    await home.grant(clientId, project.project_id, [target]);
    const recovered = await mcp.client.invoke(mcp.caller, target, nested ? {} : input);
    assert.ok(recovered && typeof recovered === "object" && "form" in recovered);
    const after = facts(home.home, project.project_id, form.id);
    assert.deepEqual(after.form, recovered.form);
    assert.equal(after.form.version, before.form.version + 1);
    assert.equal(after.form.questions.length, before.form.questions.length + 1);
    assert.equal(after.form.questions.at(-1)?.title, "Only a currently granted call may add this question");
    assert.deepEqual(after.submissions, before.submissions); assert.equal(models, 2);
  } finally { held = false; release.resolve(); dispose(); }
});
