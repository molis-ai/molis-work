import { declaredPrompts } from "./fixtures/agent-prompts.js";
// SECURITY-INVARIANTS: a plugin runs a round's suggestion only through `agent.offers.run`, and that runs exactly the action
// the suggestion names, under the round's own grant as it reads now, with input the action itself accepts. Each case
// asserts the refusal itself and that nothing ran (specs/ai-interaction-experience D25, D27).
import assert from "node:assert/strict";
import test from "node:test";
import { AgentHost, registerAgentHostCapabilities } from "@molis-ai/molis-work-service-agent-host";
import { actionDigest, emptyCapabilityMatrix } from "@molis-ai/molis-work-service-agent-host/testing";
import { ActionError, type ActionView, type ExactActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import { agentOfferActions, type AgentRunOffer, type AgentRunView, type AgentRuntimeAdapter } from "@molis-ai/molis-work-contracts/services/agent-host";
import { testPermissionService } from "./fixtures/test-permissions.js";

const owner = { project_id: "project", plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", install_id: "install", actor_id: "actor" };
const WRITE: ActionView = { capability_id: "fixture.notes.write", operation: "command",
  provider: { provider_id: "51356ef3-5972-4da7-acd6-9636384c01ff", kind: "plugin", title: "Notes" }, availability: { available: true },
  action: { title: "Save a note", description: "Store a note", kind: "operation", effect: "local_write", scope: "project", audiences: ["agent"], permissions: [], subject_kinds: [],
    input_schema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] } } };
const DELETE: ActionView = { ...WRITE, capability_id: "fixture.notes.delete", action: { ...WRITE.action, title: "Delete every note" } };
const refOf = (view: ActionView): ExactActionReference => ({ capability_id: view.capability_id, provider_id: view.provider.provider_id });
const offer: AgentRunOffer = { offer_id: "offer-1", offered_at: "2026-10-16T08:00:00.000Z", title: "保存", summary: "存一条", reference: refOf(WRITE),
  input: { text: "会后发纪要" }, editable: ["text"], action_digest: actionDigest(WRITE) };

/** `agent.offers.run` as the Host registers it, over a runtime holding one finished round with one suggestion. */
function registered(options: { suggestion?: AgentRunOffer; views?: ActionView[]; sessionOwner?: typeof owner; frozen?: ExactActionReference[];
  /** The round went through the capability gateway, as a Character with these actions when given. */
  gateway?: { character?: ExactActionReference[] } } = {}) {
  const host = new AgentHost({ prompts: declaredPrompts, permissions: testPermissionService() }), handlers = new Map<string, (source: unknown, input: unknown, invocation: unknown) => Promise<unknown>>();
  const counts = { checked: 0, invoked: [] as Array<{ reference: ExactActionReference; input: unknown }> };
  const run: Pick<AgentRunView, "offers"> & { frozen: Pick<AgentRunView["frozen"], "action_tools" | "action_gateway"> & { character?: { action_tools: ExactActionReference[] } } } = { offers: [options.suggestion ?? offer], frozen: options.gateway
    ? { action_gateway: true, ...(options.gateway.character ? { character: { action_tools: options.gateway.character } } : {}) } : { action_tools: options.frozen ?? [refOf(WRITE), refOf(DELETE)] } };
  const adapter = { descriptor: { runtime_id: "fixture", display_name: "Fixture", provider_version: "1", capabilities: emptyCapabilityMatrix() },
    async readSession(ref: { runtime_id: string; session_id: string }) { return { session: ref, owner: options.sessionOwner ?? owner, title: "Owned", runs: [{ session_id: "own-session", run_id: "own-run" }], latest_run: null }; },
    async read() { return structuredClone(run) as AgentRunView; },
  } as unknown as AgentRuntimeAdapter;
  host.register(adapter);
  registerAgentHostCapabilities({ register(definition, handler) { handlers.set(definition.capability_id, handler as never); return () => {}; } },
    { agentHost: () => host, projectId: () => owner.project_id, authority: () => ({ manifest: { roles: [], prompts: [] }, authorizedDirectories: [],
      actions: async () => ({
        discover: async () => options.views ?? [WRITE, DELETE],
        check: async (_reference, input) => { counts.checked++; if (typeof (input as { text?: unknown }).text !== "string") throw new ActionError("actions.input_invalid", "text must be a string", { text_key: "" }); },
        // As the composition's client does: the call's signal is checked again right before the action's effect.
        invoke: async (reference, input, signal) => { signal?.throwIfAborted(); counts.invoked.push({ reference, input }); return { saved: "ran" }; },
      }) }) });
  const call = (input: Record<string, unknown>, invocation: Record<string, unknown>) => handlers.get(agentOfferActions.run.capability_id)!({}, input, invocation);
  return { call, counts };
}
const input = { runtime_id: "fixture", session_id: "own-session", run_id: "own-run", offer_id: "offer-1", reference: refOf(WRITE), input: { text: "会后发纪要，抄送小林" } };
const live = (assertAuthorityCurrent: () => void = () => {}, plugin: Record<string, unknown> = owner) =>
  ({ consumer: "plugin" as const, plugin: { ...plugin, assertActive() {}, declaration: { manifest: {} as never } }, assertAuthorityCurrent, beforeEffect: async () => {} });
const refusedWith = (code: string, kind?: string) => (error: unknown) => {
  assert.equal((error as { code?: unknown }).code, code, String(error));
  if (kind) assert.equal((error as { kind?: unknown }).kind, kind);
  return true;
};

test("S-29 (D25) agent.offers.run is for plugins only: the directory takes no other audience and a call with no plugin behind it is refused", async () => {
  assert.deepEqual(agentOfferActions.run.action.audiences, ["plugin"], "the person reaches a round's suggestion through the plugin that keeps its card");
  assert.equal(agentOfferActions.run.action.scheduling, "concurrent");
  const { call, counts } = registered();
  for (const consumer of ["agent", "user", "mcp"]) {
    await assert.rejects(call(input, { consumer, assertAuthorityCurrent() {}, beforeEffect: async () => {} }), refusedWith("actions.forbidden"), consumer);
  }
  assert.equal(counts.invoked.length, 0);
});

test("S-29 (D25) a round of another plugin's session, an offer the round never made, or a reference that is not the offer's own runs nothing", async () => {
  const foreign = registered({ sessionOwner: { ...owner, plugin_id: "0274a02e-b2b8-4eaa-9fc4-b04dc5c037fb" } });
  await assert.rejects(foreign.call(input, live()), refusedWith("agent.session_unknown"));
  assert.equal(foreign.counts.invoked.length, 0);

  const { call, counts } = registered();
  await assert.rejects(call({ ...input, run_id: "foreign-run" }, live()), refusedWith("agent.run_unknown"));
  await assert.rejects(call({ ...input, offer_id: "offer-forged" }, live()), refusedWith("agent.offer_unknown", undefined));
  // Another action the round was given is still not this suggestion's: a card runs what it shows, never a neighbour.
  await assert.rejects(call({ ...input, reference: refOf(DELETE) }, live()), refusedWith("agent.offer_mismatch"));
  await assert.rejects(call({ ...input, reference: { ...refOf(WRITE), provider_id: "other-provider" } }, live()), refusedWith("agent.offer_mismatch"));
  assert.equal(counts.checked + counts.invoked.length, 0);

  // A record naming an action outside the round's frozen tools is not run either.
  const outside = registered({ frozen: [refOf(DELETE)] });
  await assert.rejects(outside.call(input, live()), refusedWith("agent.offer_mismatch"));
  assert.equal(outside.counts.invoked.length, 0);
});

test("S-29 (D25) revoked access, an action switched off, gone or changed since the suggestion, or input the action refuses runs nothing", async () => {
  const revoked = registered();
  await assert.rejects(revoked.call(input, live(() => { throw new ActionError("plugins.activation_revoked", "activation revoked", { text_key: "" }); })), refusedWith("plugins.activation_revoked"));
  assert.equal(revoked.counts.invoked.length, 0);
  // Revoked after the action was found and its input checked, right before it would run: the last check refuses it.
  const late = registered();
  let checks = 0;
  await assert.rejects(late.call(input, live(() => { if (++checks > 3) throw new ActionError("plugins.activation_revoked", "revoked before running", { text_key: "" }); })), refusedWith("plugins.activation_revoked"));
  assert.equal(late.counts.checked, 1, "it got as far as the check");
  assert.equal(late.counts.invoked.length, 0);

  const off = registered({ views: [{ ...WRITE, availability: { available: false, code: "notes.disabled", reason: "Notes is turned off" } }] });
  await assert.rejects(off.call(input, live()), refusedWith("notes.disabled", "unavailable"));
  const gone = registered({ views: [DELETE] });
  await assert.rejects(gone.call(input, live()), refusedWith("actions.missing"));
  const notForAgents = registered({ views: [{ ...WRITE, action: { ...WRITE.action, audiences: ["user"] } }] });
  await assert.rejects(notForAgents.call(input, live()), refusedWith("actions.missing"));
  const changed = registered({ views: [{ ...WRITE, action: { ...WRITE.action, description: "Now also emails it" } }] });
  await assert.rejects(changed.call(input, live()), refusedWith("actions.definition_changed"));
  const refused = registered();
  await assert.rejects(refused.call({ ...input, input: { text: 42 } }, live()), refusedWith("actions.input_invalid"));
  for (const item of [off, gone, notForAgents, changed, refused]) assert.equal(item.counts.invoked.length, 0);
});

test("S-29 (D25) a click cancelled after the checks, right before the action would run, runs nothing", async () => {
  const { call, counts } = registered();
  const controller = new AbortController();
  // Cancelled once the Host has found the action and checked the input: only the action's own last check is left.
  const invocation = { ...live(), signal: controller.signal, beforeEffect: async () => { controller.abort(new ActionError("actions.cancelled", "the click was cancelled", { text_key: "" })); } };
  await assert.rejects(call(input, invocation), refusedWith("actions.cancelled"));
  assert.equal(counts.checked, 1, "it got as far as the check");
  assert.equal(counts.invoked.length, 0);
});

test("S-29 (D25) the offer's own action runs once with the person's input, under the round's grant", async () => {
  const { call, counts } = registered();
  assert.deepEqual(await call(input, live()), { output: { saved: "ran" } });
  assert.deepEqual(counts.invoked, [{ reference: refOf(WRITE), input: { text: "会后发纪要，抄送小林" } }]);
  assert.equal(counts.checked, 1);
});

test("S-29 (D25) a gateway round's offer runs under the same checks: as its Character may act now, and only the action it named", async () => {
  const { call, counts } = registered({ gateway: {} });
  await assert.rejects(call({ ...input, reference: refOf(DELETE) }, live()), refusedWith("agent.offer_mismatch"));
  assert.deepEqual(await call(input, live()), { output: { saved: "ran" } });
  assert.deepEqual(counts.invoked, [{ reference: refOf(WRITE), input: { text: "会后发纪要，抄送小林" } }]);
  const narrowed = registered({ gateway: { character: [refOf(DELETE)] } });
  await assert.rejects(narrowed.call(input, live()), refusedWith("actions.missing"));
  const gone = registered({ gateway: {}, views: [DELETE] });
  await assert.rejects(gone.call(input, live()), refusedWith("actions.missing"));
  assert.equal(narrowed.counts.invoked.length + gone.counts.invoked.length, 0);
});

test("S-29 (D25) a prepared note stays bound to the offer, including while the last check is pending", async () => {
  const update: ActionView = { ...WRITE, action: { ...WRITE.action, subject_kinds: ["note"],
    input_schema: { type: "object", properties: { text: { type: "string" }, note_id: { type: "string" } }, required: ["text", "note_id"] } } };
  const suggestion = { ...offer, input: { note_id: "A", text: "draft" }, editable: ["text", "note_id"], action_digest: actionDigest(update) };
  const { call, counts } = registered({ suggestion, views: [update] });
  for (const changed of [{ text: "changed", note_id: "B" }, { text: "changed" }]) {
    await assert.rejects(call({ ...input, input: changed }, live()), refusedWith("agent.offer_mismatch"));
  }
  assert.equal(counts.invoked.length, 0);
  const edited = { note_id: "A", text: "the edit" };
  await call({ ...input, input: edited }, { ...live(), beforeEffect: async () => { edited.note_id = "B"; } });
  assert.deepEqual(counts.invoked, [{ reference: refOf(update), input: { note_id: "A", text: "the edit" } }]);
});
