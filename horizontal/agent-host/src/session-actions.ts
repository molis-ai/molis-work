import { actionDigest } from "./action-digest.js";
import { agentErrors } from "./errors.js";
import { checkOrigin } from "./input-origin.js";
import { ActionError, actionErrorFromAvailability, exactBoundActionView, type ActionDefinition, type ExactActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import type { HostCapabilityInvocation, HostPluginCaller } from "@molis-ai/molis-work-contracts/platform/app-host";
import { agentCollaborationActions } from "@molis-ai/molis-work-contracts/services/agent-collaboration";
import { AGENT_TEXT_MATERIAL_CHARS, agentOfferActions, type AgentActionClient, type AgentRunRef, type AgentRuntimeAdapter, type AgentSessionRef } from "@molis-ai/molis-work-contracts/services/agent-host";
import { agentInputActions } from "@molis-ai/molis-work-contracts/services/agent-inputs";
import { type SupplementAuthority, trustedSupplementInput } from "./original-inputs.js";
import { PROLOGUE_RUNTIME_ID } from "./adapters/prologue-adapter-capabilities.js";

type Call = { invocation: HostCapabilityInvocation };
/** The registration helper, for actions only: each of these is in the action directory, never a typed-only capability. */
type Register<C extends Call> = <Input, Output>(definition: ActionDefinition<Input, Output>, handler: (call: C, input: Input) => Output | Promise<Output>) => () => void;

/** What the Agent Host's registration already resolves for every call: who calls, in which project, through which runtime. */
interface SessionActionPorts<C extends Call> {
  pluginFor(call: C): HostPluginCaller | undefined;
  adapter(call: C, runtimeId: string): AgentRuntimeAdapter;
  projectId(call: C): string;
  /** The session is in the caller's project and is the caller's own (its plugin, installation and person). */
  ownsSession(call: C, session: AgentSessionRef): Promise<boolean>;
  /** The round belongs to this session, and the session to the caller's project and plugin; gives the session's owner. */
  requireRun(call: C, session: AgentSessionRef, run: AgentRunRef): Promise<{ owner: { actor_id: string; install_id: string } }>;
  originalInput(call: C): SupplementAuthority | undefined;
  /** The actions the plugin's rounds are granted through this runtime, as that grant reads now, carrying the session the Host checked; absent when it grants none. */
  actions(call: C, runtimeId: string, session: AgentSessionRef): Promise<AgentActionClient | undefined>;
}

const sameReference = (a: ExactActionReference, b: ExactActionReference) => a.capability_id === b.capability_id && a.provider_id === b.provider_id;

/**
 * The Agent Host's unified actions about a session's rounds: what its sessions wait for and how they go on, and what a
 * plugin tells a round or takes back. Every write checks the call is still current right before it, and once more right before
 * the runtime keeps a supplement whose round ended, or gives one back: a cancelled or revoked call writes nothing.
 */

/**
 * Whether the round was given anything to act on (a folder, actions, MCP, a tool): only such a round reads a long supplement by range.
 * A pure inference round has no reader of its own, so its long supplement travels whole (`prologue-run.ts` `reachOf`).
 */
function givenAnything(frozen: import("@molis-ai/molis-work-contracts/services/agent-host").AgentFrozenStart): boolean {
  return Boolean(frozen.directory || frozen.action_gateway || frozen.action_tools?.length || frozen.host_tools.length || frozen.mcp_tools.length);
}

export function registerSessionActions<C extends Call>(register: Register<C>, ports: SessionActionPorts<C>): Array<() => void> {
  const fresh = async (call: C) => { await call.invocation.beforeEffect(); call.invocation.assertAuthorityCurrent(); };
  return [
    // The task graph keeps the waits and continuations; these only read and ask it, for the caller's own sessions alone (R8 rules 3, 4).
    register(agentCollaborationActions.read, async (call, input) => {
      const adapter = ports.adapter(call, input.runtime_id);
      if (input.session_id && !await ports.ownsSession(call, { runtime_id: input.runtime_id, session_id: input.session_id })) throw agentErrors.session_unknown("Session not found in this project", { key: "workbench.agent-host.error.session-missing" });
      if (!adapter.collaboration) return { sessions: [] };
      const sessions = [];
      for (const view of await adapter.collaboration.read(ports.projectId(call), input.session_id))
        if (await ports.ownsSession(call, { runtime_id: input.runtime_id, session_id: view.session_id })) sessions.push(view);
      await fresh(call);
      return { sessions };
    }),
    register(agentCollaborationActions.control, async (call, input) => {
      const caller = ports.pluginFor(call);
      const adapter = ports.adapter(call, input.runtime_id);
      if (!adapter.collaboration) throw agentErrors.capability_unavailable("Runtime does not support waits or continuations", { key: "common.error.invalid" });
      // Only a wait in one of the caller's own sessions; another's is refused as a wait this project does not have.
      const waiting = (await adapter.collaboration.read(ports.projectId(call))).find(view => view.wait?.wait_id === input.wait_id);
      if (!waiting || !await ports.ownsSession(call, { runtime_id: input.runtime_id, session_id: waiting.session_id })) throw agentErrors.collaboration_unknown("Wait not found in this project", { key: "workbench.agent-host.error.wait-missing" });
      await fresh(call);
      const { runtime_id: _runtime, ...control } = input;
      return { session: await adapter.collaboration.control(ports.projectId(call), control, caller?.actor_id ?? "user") };
    }),
    // A person's change to a round's plan: the round must be this session's, and the session the caller's.
    register(agentCollaborationActions.revise, async (call, input) => {
      const { runtime_id, session_id, run_id, amendment } = input;
      const run = { session_id, run_id };
      const view = await ports.requireRun(call, { runtime_id, session_id }, run);
      const adapter = ports.adapter(call, runtime_id);
      if (!adapter.collaboration) throw agentErrors.capability_unavailable("Runtime cannot revise the plan", { key: "common.error.invalid" });
      // Checked once the call is current, so a supplement taken back while it waited is not a step's source (3d-5).
      await fresh(call);
      if (amendment.kind === "insert" && amendment.origin !== undefined) checkOrigin(amendment.origin, (await adapter.read(run)).turns);
      // The person deciding: the calling plugin's actor, else the session's owner.
      return { board: await adapter.collaboration.revise(run, amendment, ports.pluginFor(call)?.actor_id ?? view.owner.actor_id) };
    }),
    register(agentInputActions.send, async (call, input) => {
      const { runtime_id, session_id, run_id, ...send } = input;
      const run = { session_id, run_id }, offered = ports.originalInput(call);
      const session = await ports.requireRun(call, { runtime_id, session_id }, run);
      const adapter = ports.adapter(call, runtime_id);
      if (!adapter.inputs) throw agentErrors.capability_unavailable("Runtime cannot accept supplements", { key: "common.error.invalid" });
      const canReadOriginal = runtime_id === PROLOGUE_RUNTIME_ID && offered?.use === "supplement" && send.text.length > AGENT_TEXT_MATERIAL_CHARS
        && givenAnything((await adapter.read(run)).frozen);
      await fresh(call);
      try {
        return await adapter.inputs.send(run, trustedSupplementInput(send, offered, session.owner.install_id, canReadOriginal), () => call.invocation.assertAuthorityCurrent());
      } catch (error) {
        // The runtime's own code does not leave the Host (C-02); this refusal is the caller's, so it leaves under ours.
        if ((error as { code?: unknown }).code !== "RUNTIME_IDEMPOTENCY_CONFLICT") throw error;
        throw agentErrors.input_key_reused("Supplement key already used for different content", { key: "workbench.agent-host.error.supplement-resend" });
      }
    }),
    // Taking a supplement back: the round, or the session, still holds it and the model has not seen it.
    register(agentInputActions.withdraw, async (call, input) => {
      const { runtime_id, session_id, run_id, input_id } = input;
      const run = { session_id, run_id };
      await ports.requireRun(call, { runtime_id, session_id }, run);
      const adapter = ports.adapter(call, runtime_id);
      if (!adapter.inputs?.withdraw) throw agentErrors.capability_unavailable("Runtime cannot withdraw supplements", { key: "common.error.invalid" });
      await fresh(call);
      return adapter.inputs.withdraw(run, input_id, () => call.invocation.assertAuthorityCurrent());
    }),
    // The person clicked a round's suggestion (D25, D27): exactly the action it names, under the round's own grant as it is now.
    register(agentOfferActions.run, async (call, input) => {
      const caller = ports.pluginFor(call);
      if (!caller) throw new ActionError("actions.forbidden", "Only a plugin can execute offers from its session", { text_key: "common.error.forbidden" });
      const { runtime_id, session_id, run_id, offer_id, reference } = input;
      // The session is the one `requireRun` just checked against the Runtime's record (the caller's plugin, install, person and project), never one the input names apart from it.
      const session = { runtime_id, session_id };
      await ports.requireRun(call, session, { session_id, run_id });
      const view = await ports.adapter(call, runtime_id).read({ session_id, run_id });
      const offer = view.offers?.find(entry => entry.offer_id === offer_id);
      if (!offer) throw agentErrors.offer_unknown("Offer not found in this run", { key: "workbench.agent-host.error.offer-missing" });
      if (!sameReference(offer.reference, reference) || !view.frozen.action_tools?.some(entry => sameReference(entry, offer.reference))) {
        throw agentErrors.offer_mismatch("Requested action does not match the offer", { key: "common.error.forbidden" });
      }
      const client = await ports.actions(call, runtime_id, session);
      const current = client ? await exactBoundActionView(client, offer.reference) : undefined;
      if (!client || !current || !current.action.audiences.includes("agent")) throw new ActionError("actions.missing", "Action is unavailable to this run", { text_key: "workbench.agent-host.error.action-unavailable" });
      if (!current.availability.available) {
        const availability = current.availability;
        throw actionErrorFromAvailability(availability.code === "actions.model_required" ? availability : { ...availability, kind: "unavailable" });
      }
      if (actionDigest(current) !== offer.action_digest) throw new ActionError("actions.definition_changed", "Action definition changed after the offer", { text_key: "workbench.agent-host.error.offer-changed" });
      await client.check?.(offer.reference, input.input);
      await fresh(call);
      // The click's own cancellation reaches the action it runs: a click cancelled after these checks still writes nothing.
      return { output: await client.invoke(offer.reference, input.input, call.invocation.signal) };
    }),
  ];
}
