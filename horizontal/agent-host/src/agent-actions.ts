import { sameActionReference } from "@molis-ai/molis-work-plugin-sdk";
import { actionDigest } from "./review-decisions.js";
import { agentErrors, notThePerson } from "./errors.js";
import { type RelayedWords, type SupplementAuthority, trustedSupplementInput } from "./material-instructions.js";
import { ActionError, actionErrorFromAvailability, exactBoundActionView, requireSynchronous, type ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import type { HostCapabilityInvocation, HostPluginCaller } from "@molis-ai/molis-work-contracts/platform/app-host";
import { agentCollaborationActions, type AgentCollaborationOpenWait, type AgentCollaborationSessionView } from "@molis-ai/molis-work-contracts/services/agent-collaboration";
import { AGENT_TEXT_MATERIAL_CHARS, agentOfferActions, type AgentActionClient, type AgentActionReviewControl, type AgentRunRef, type AgentRuntimeAdapter, type AgentSessionRef, agentHostCapabilities, type AgentSessionView, type AgentReviewRequest, agentWriteCheckerActions, type AgentWriteChecker, type SavedAgentWriteChecker, type AgentWriteCheckerStore } from "@molis-ai/molis-work-contracts/services/agent-host";
import { agentInputActions, type AgentSteerReceipt } from "@molis-ai/molis-work-contracts/services/agent-inputs";
import { PROLOGUE_RUNTIME_ID } from "./adapters/prologue-adapter-capabilities.js";
import type { AgentCallPorts } from "./capability-registration.js";
import type { AgentStartAuthority } from "./index.js";
import { withinCharacter } from "./rounds/character-scope.js";
import { mayKeepWriting, mayWriteFiles } from "./tool-catalog.js";
import { posix } from "node:path";
import type { ProjectWorkspaceRef } from "@molis-ai/molis-work-contracts/modules/projects";

type Call = { invocation: HostCapabilityInvocation };

/** The registration helper, for actions only: each of these is in the action directory, never a typed-only capability. */
type Register<C extends Call> = <Input, Output>(definition: ActionDefinition<Input, Output>, handler: (call: C, input: Input) => Output | Promise<Output>) => () => void;

/** What the Agent Host's registration already resolves for every call: who calls, in which project, through which runtime. */
interface SessionActionPorts<C extends Call> {
  pluginFor(call: C): HostPluginCaller | undefined;
  /** The person asked for it: their own action, or the calling plugin's open page (`from_page`). */
  byPerson(call: C): Promise<boolean>;
  adapter(call: C, runtimeId: string): AgentRuntimeAdapter;
  projectId(call: C): string;
  /** What a session of the caller's waits for, as it can go on now (`PluginDispatches.seen`). */
  seen(call: C, view: AgentCollaborationSessionView): Promise<AgentCollaborationSessionView>;
  /** The session is in the caller's project and is the caller's own (its plugin, installation and person). */
  ownsSession(call: C, session: AgentSessionRef): Promise<boolean>;
  /** How the person's own press has the session go on from that wait; undefined for anybody else's call, and where only the plugin or whoever handed the work out can. */
  goOnNow(call: C, session: AgentSessionRef, from: AgentCollaborationOpenWait): Promise<(() => Promise<unknown>) | undefined>;
  /** The round belongs to this session, and the session to the caller's project and plugin; gives the session's owner. */
  requireRun(call: C, session: AgentSessionRef, run: AgentRunRef): Promise<{ owner: { actor_id: string; install_id: string } }>;
  originalInput(call: C): SupplementAuthority | undefined;
  relayedInput(call: C): RelayedWords | undefined;
  /** The actions the plugin's rounds are granted through this runtime, as that grant reads now, carrying the session the Host checked; absent when it grants none. */
  actions(call: C, runtimeId: string, session: AgentSessionRef): Promise<AgentActionClient | undefined>;
}

const sameReference = sameActionReference;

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

/** Whose words a supplement carries, as the Host says it beside the call (`trustedSupplementInput`). */
export interface SuppliedWords { readonly offered?: SupplementAuthority; readonly relayed?: RelayedWords }

/** Tell a round something: whose words they are is the Host's to say, and never what is sent. */
export async function sendSupplement(adapter: AgentRuntimeAdapter, run: AgentRunRef, send: Parameters<typeof trustedSupplementInput>[0], install_id: string, { offered, relayed }: SuppliedWords,
  { beforeEffect, assertCurrent }: Pick<AgentActionReviewControl, "beforeEffect" | "assertCurrent">): Promise<AgentSteerReceipt> {
  if (!adapter.inputs) throw agentErrors.capability_unavailable("Runtime cannot accept supplements", { key: "common.error.invalid" });
  const canReadOriginal = adapter.descriptor.runtime_id === PROLOGUE_RUNTIME_ID && offered?.use === "supplement" && send.text.length > AGENT_TEXT_MATERIAL_CHARS
    && givenAnything((await adapter.read(run)).frozen);
  await beforeEffect();
  try {
    return await adapter.inputs.send(run, trustedSupplementInput(send, offered, install_id, canReadOriginal, relayed), () => { requireSynchronous(assertCurrent()); });
  } catch (error) {
    // The runtime's own code does not leave the Host (C-02); this refusal is the caller's, so it leaves under ours.
    if ((error as { code?: unknown }).code !== "RUNTIME_IDEMPOTENCY_CONFLICT") throw error;
    throw agentErrors.input_key_reused("Supplement key already used for different content", { key: "workbench.agent-host.error.supplement-resend" });
  }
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
      for (const view of await adapter.collaboration.read(ports.projectId(call), input.session_id, input.wait_id))
        if (await ports.ownsSession(call, { runtime_id: input.runtime_id, session_id: view.session_id })) sessions.push(await ports.seen(call, view));
      await fresh(call);
      return { sessions };
    }),
    register(agentCollaborationActions.control, async (call, input) => {
      const caller = ports.pluginFor(call);
      const adapter = ports.adapter(call, input.runtime_id);
      if (!adapter.collaboration) throw agentErrors.capability_unavailable("Runtime does not support waits or continuations", { key: "common.error.invalid" });
      // Only a wait in one of the caller's own sessions; another's is refused as a wait this project does not have.
      const waiting = (await adapter.collaboration.read(ports.projectId(call), undefined, input.wait_id))
        .find(view => view.wait?.wait_id === input.wait_id || view.waits?.some(one => one.wait.wait_id === input.wait_id));
      if (!waiting || !await ports.ownsSession(call, { runtime_id: input.runtime_id, session_id: waiting.session_id })) throw agentErrors.collaboration_unknown("Wait not found in this project", { key: "workbench.agent-host.error.wait-missing" });
      // It is the person's to say: ended by the plugin's code alone, the wait would be over with nothing begun.
      if (input.kind === "continue-now" && !await ports.byPerson(call)) throw notThePerson("Only the person has a session go on before what it waits for is over");
      const { runtime_id, ...control } = input, from = [waiting, ...waiting.waits ?? []].find(one => one.wait?.wait_id === input.wait_id) as AgentCollaborationOpenWait;
      const start = control.kind === "continue-now" ? await ports.goOnNow(call, { runtime_id, session_id: waiting.session_id }, from) : undefined;
      await fresh(call);
      return { session: await adapter.collaboration.control(ports.projectId(call), control, caller?.actor_id ?? "user", start) };
    }),
    register(agentCollaborationActions.step, async (call, { runtime_id, session_id, node }) => {
      const session = { runtime_id, session_id };
      if (!await ports.ownsSession(call, session)) throw agentErrors.session_unknown("Session not found in this project", { key: "workbench.agent-host.error.session-missing" });
      const board = ports.adapter(call, runtime_id).conversationBoard;
      if (!board) throw agentErrors.capability_unavailable("Runtime keeps no board to read", { key: "common.error.invalid" });
      const work = await board.step(session, node);
      await fresh(call);
      return work;
    }),
    // A person's change to a conversation's board: the conversation must be the caller's own, and the plugin's code alone changes none.
    register(agentCollaborationActions.revise, async (call, input) => {
      const { runtime_id, session_id, change } = input, session = { runtime_id, session_id };
      if (!await ports.ownsSession(call, session)) throw agentErrors.session_unknown("Session not found in this project", { key: "workbench.agent-host.error.session-missing" });
      if (!await ports.byPerson(call)) throw agentErrors.capability_unavailable("Only the person changes the steps of a conversation's board", { key: "common.error.invalid" });
      const { collaboration } = ports.adapter(call, runtime_id);
      if (!collaboration) throw agentErrors.capability_unavailable("Runtime keeps no board to change", { key: "common.error.invalid" });
      await fresh(call);
      return collaboration.revise(session_id, change, ports.pluginFor(call)?.actor_id ?? "user");
    }),
    register(agentInputActions.send, async (call, input) => {
      const { runtime_id, session_id, run_id, ...send } = input;
      const run = { session_id, run_id }, offered = ports.originalInput(call);
      const session = await ports.requireRun(call, { runtime_id, session_id }, run);
      return sendSupplement(ports.adapter(call, runtime_id), run, send, session.owner.install_id, { offered, relayed: ports.relayedInput(call) }, { beforeEffect: () => fresh(call), assertCurrent: () => call.invocation.assertAuthorityCurrent() });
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
      // A gateway round could name any action it may use, so what it may use now is asked below; one with its own actions named one of those.
      if (!sameReference(offer.reference, reference) || !view.frozen.action_gateway && !view.frozen.action_tools?.some(entry => sameReference(entry, offer.reference))) {
        throw agentErrors.offer_mismatch("Requested action does not match the offer", { key: "common.error.forbidden" });
      }
      const granted = await ports.actions(call, runtime_id, session);
      const client = granted && withinCharacter(granted, view.frozen.character);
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

interface MessageCaller {
  readonly project_id: string;
  readonly plugin_id: string;
  readonly install_id: string;
  readonly actor_id: string;
}

function ownerMatches(owner: AgentSessionView["owner"] | undefined, caller: MessageCaller): boolean {
  return owner?.project_id === caller.project_id
    && owner.plugin_id === caller.plugin_id
    && owner.install_id === caller.install_id
    && owner.actor_id === caller.actor_id;
}

/** Per-call cached session ownership check: only sessions belonging to the caller's (project, plugin, install, actor) (R8 rules 3, 4). */
function messageScope(adapter: AgentRuntimeAdapter, runtimeId: string, caller: MessageCaller) {
  const owners = new Map<string, Promise<boolean>>();
  const owns = (session_id: string): Promise<boolean> => {
    let found = owners.get(session_id);
    if (!found) {
      const session = { runtime_id: runtimeId, session_id };
      const read = adapter.sessionLifecycle?.readOwner
        ? adapter.sessionLifecycle.readOwner(session)
        : adapter.readSessionStatus
          ? adapter.readSessionStatus(session).then(view => view.owner)
          : adapter.readSession(session).then(view => view.owner);
      found = read.then(owner => ownerMatches(owner, caller), () => false);
      owners.set(session_id, found);
    }
    return found;
  };
  return {
    owns,
    async require(session_id: string): Promise<void> {
      if (!(await owns(session_id))) throw agentErrors.session_unknown("Session not found in this project", { key: "workbench.agent-host.error.session-missing" });
    },
    async ownsLetter(letter: { from_session: string; to_session: string }): Promise<boolean> {
      return (await owns(letter.from_session)) && (await owns(letter.to_session));
    },
  };
}

/** Messages between the project's sessions, and their background commands, scoped strictly to the calling plugin's own sessions (R8 rules 3, 4). */
export function registerMessageActions<C extends Call>(register: Register<C>, ports: AgentCallPorts<C>): Array<() => void> {
  const { pluginFor, denied } = ports;
  const fresh = async (context: C) => { await context.invocation.beforeEffect(); context.invocation.assertAuthorityCurrent(); };
  const callerOf = (context: C): MessageCaller => {
    const caller = pluginFor(context);
    if (!caller) throw denied();
    return { project_id: ports.projectId(context), plugin_id: caller.plugin_id, install_id: caller.install_id, actor_id: caller.actor_id };
  };
  return [
    register(agentHostCapabilities.readMessages, async (context, [runtimeId, sessionId]) => {
      const caller = callerOf(context);
      const adapter = ports.agentHost(context).adapter(runtimeId);
      const scope = messageScope(adapter, runtimeId, caller);
      if (sessionId !== undefined) await scope.require(sessionId);
      if (!adapter.messages) return [];
      const letters = await adapter.messages.read(caller.project_id, sessionId);
      const kept = await Promise.all(letters.map(letter => scope.ownsLetter(letter)));
      await fresh(context);
      return letters.filter((_letter, index) => kept[index]);
    }),
    register(agentHostCapabilities.prioritizeSession, async (context, [runtimeId, sessionId]) => {
      const caller = callerOf(context);
      const adapter = ports.agentHost(context).adapter(runtimeId);
      await messageScope(adapter, runtimeId, caller).require(sessionId);
      if (!adapter.messages?.prioritize) throw agentErrors.capability_unavailable("Runtime does not support session priority", { key: "common.error.invalid" });
      await fresh(context);
      return adapter.messages.prioritize(caller.project_id, sessionId, caller.actor_id);
    }),
    register(agentHostCapabilities.sendPeopleMessage, async (context, [runtimeId, input]) => {
      const caller = callerOf(context);
      const adapter = ports.agentHost(context).adapter(runtimeId);
      const scope = messageScope(adapter, runtimeId, caller);
      await scope.require(input.from_session);
      await scope.require(input.to_session);
      if (!adapter.messages?.sendForPeople) throw agentErrors.capability_unavailable("Runtime cannot send session messages", { key: "common.error.invalid" });
      if (input.in_reply_to !== undefined) {
        const parent = (await adapter.messages.read(caller.project_id)).find(letter => letter.message_id === input.in_reply_to);
        if (!parent || !(await scope.ownsLetter(parent))) throw agentErrors.session_unknown("Session message not found in this project", { key: "workbench.agent-host.error.message-missing" });
      }
      await fresh(context);
      return adapter.messages.sendForPeople(caller.project_id, input, caller.actor_id);
    }),
    register(agentHostCapabilities.actOnPeopleMessage, async (context, [runtimeId, messageId, action, detail]) => {
      const caller = callerOf(context);
      const adapter = ports.agentHost(context).adapter(runtimeId);
      if (!adapter.messages?.act) throw agentErrors.capability_unavailable("Runtime cannot act on session messages", { key: "common.error.invalid" });
      const scope = messageScope(adapter, runtimeId, caller);
      const letter = (await adapter.messages.read(caller.project_id)).find(entry => entry.message_id === messageId);
      if (!letter || !(await scope.ownsLetter(letter))) throw agentErrors.session_unknown("Session message not found in this project", { key: "workbench.agent-host.error.message-missing" });
      await fresh(context);
      return adapter.messages.act(caller.project_id, messageId, action, detail ?? {}, caller.actor_id);
    }),
    register(agentHostCapabilities.cancelMessage, async (context, [runtimeId, messageId]) => {
      const caller = callerOf(context);
      const adapter = ports.agentHost(context).adapter(runtimeId);
      if (!adapter.messages) throw agentErrors.capability_unavailable("Runtime does not support session messages", { key: "common.error.invalid" });
      const scope = messageScope(adapter, runtimeId, caller);
      const letter = (await adapter.messages.read(caller.project_id)).find(entry => entry.message_id === messageId);
      if (!letter || !(await scope.ownsLetter(letter))) throw agentErrors.session_unknown("Session message not found in this project", { key: "workbench.agent-host.error.message-missing" });
      await fresh(context);
      await adapter.messages.cancel(caller.project_id, messageId);
    }),
    register(agentHostCapabilities.readBackground, async (context, [runtimeId, sessionId]) => {
      const caller = callerOf(context);
      const adapter = ports.agentHost(context).adapter(runtimeId);
      const scope = messageScope(adapter, runtimeId, caller);
      if (sessionId !== undefined) await scope.require(sessionId);
      if (!adapter.background) return [];
      const tasks = await adapter.background.read(caller.project_id, sessionId);
      const kept = await Promise.all(tasks.map(task => scope.owns(task.session_id)));
      await fresh(context);
      return tasks.filter((_task, index) => kept[index]);
    }),
    register(agentHostCapabilities.stopBackground, async (context, [runtimeId, taskId]) => {
      const caller = callerOf(context);
      const adapter = ports.agentHost(context).adapter(runtimeId);
      if (!adapter.background) throw agentErrors.capability_unavailable("Runtime has no background commands", { key: "common.error.invalid" });
      const scope = messageScope(adapter, runtimeId, caller);
      const task = (await adapter.background.read(caller.project_id)).find(entry => entry.task_id === taskId);
      if (!task || !(await scope.owns(task.session_id))) throw agentErrors.session_unknown("Background command not found in this project", { key: "workbench.agent-host.error.command-missing" });
      await fresh(context);
      return adapter.background.stop(caller.project_id, taskId);
    }),
  ];
}

/**
 * The directories a checkpoint may be in: the project's read-write folders, and the Host's worktrees of its default directory when a
 * checkpoint is elsewhere (a writing child's).
 * Read once per call, and only when needed: reading the worktrees runs Git.
 */
function checkpointPlaces(authority: AgentStartAuthority): (path: string) => Promise<boolean> {
  let trees: Promise<readonly string[]> | undefined;
  return async path => authority.authorizedDirectories.includes(path)
    || (await (trees ??= authority.worktrees ? authority.worktrees().then(list => list.map(tree => tree.canonical_path)) : Promise.resolve([]))).includes(path);
}

/** What a session's rounds left behind: command receipts, interrupted rounds, checkpoints to rewind to, and their reviews. */
export function registerRecoveryActions<C extends Call>(register: Register<C>, ports: AgentCallPorts<C>): Array<() => void> {
  const { readScopedSession, requireRun } = ports;
  return [
    // A receipt of a command already run, never a way to run one. When the
    // Runtime reports `command` as unsupported the adapter throws, which is the
    // honest answer: the Plugin sees unavailable, not an empty transcript.
    register(agentHostCapabilities.readCommandOutput, async (context, [session, ref]) => {
      await readScopedSession(context, session);
      return ports.agentHost(context).adapter(session.runtime_id).readCommandOutput(session, ref);
    }),

    register(agentHostCapabilities.readWriteChecks, async (context, [session, runId, writeIds]) => {
      await requireRun(context, session, { session_id: session.session_id, run_id: runId });
      const adapter = ports.agentHost(context).adapter(session.runtime_id);
      if (!adapter.readWriteChecks) throw agentErrors.capability_unavailable("Runtime does not provide write check receipts", { key: "common.error.invalid" });
      return adapter.readWriteChecks(session, runId, writeIds);
    }),

    // Evidence another owner cites (a Goal's requirement report): only of the session the Host bound this caller's round to, so a
    // round can cite what its own session ran and nothing else. A plugin, a person or a workflow of its own has no such session.
    register(agentHostCapabilities.checkEvidence, async (context, input) => {
      const sessionId = context.invocation.runtime_session_id, host = ports.agentHost(context);
      if (!sessionId || context.invocation.plugin) throw ports.denied();
      let found: { session: { runtime_id: string; session_id: string }; owner_plugin_id: string } | undefined, unread: unknown;
      for (const { runtime_id } of host.descriptors()) {
        const session = { runtime_id, session_id: sessionId };
        // Only "this runtime has no such session" lets the search go on. A read that failed says nothing about whose round it is,
        // and is never answered as "not this session's": the asker would take that for another worker's round.
        const view = await host.adapter(runtime_id).readSession(session).catch((error: unknown) => {
          if (!(error instanceof ActionError && error.code === "agent.session_unknown")) unread ??= error;
          return undefined;
        });
        if (view?.owner?.project_id !== ports.projectId(context) || !view.runs.some(run => run.run_id === input.run_id && run.session_id === sessionId)) continue;
        found = { session, owner_plugin_id: view.owner.plugin_id };
        break;
      }
      if (!found && unread !== undefined) throw agentErrors.capability_unavailable("Cannot read the caller's session to verify the run", { key: "workbench.agent-host.error.session-unreadable" });
      if (!found) throw agentErrors.run_unknown("Run not found in the caller's session", { key: "workbench.agent-host.error.run-missing" });
      const adapter = host.adapter(found.session.runtime_id), run = await adapter.read({ session_id: sessionId, run_id: input.run_id });
      const kept = new Set((run.command_outputs ?? []).map(output => output.call_id)), cited = new Set(input.command_call_ids);
      const commands = await Promise.all(input.command_call_ids.map(async call_id => {
        const unknown = { call_id, recorded: false, exit_code: null, timed_out: false, cancelled: false, changed_after: true };
        if (!kept.has(call_id)) return unknown;
        const receipt = await adapter.readCommandOutput(found.session, { run_id: input.run_id, call_id }).catch(() => undefined);
        if (!receipt) return unknown;
        // Without the call's own position nothing says what came after it, so it is not taken as "nothing did".
        const at = run.activity.find(item => item.call_id === call_id)?.sequence;
        // The other cited commands are the check itself; anything else after it that may write a file means it did not see what was left.
        // A background command or a child started earlier may still be writing: nothing here says when its work ended.
        const changed_after = at === undefined || run.activity.some(item => !cited.has(item.call_id) && item.state !== "failed"
          && (mayKeepWriting(item.name, item.activity_kind) || mayWriteFiles(item.name) && (item.sequence ?? Infinity) > at))
          || (run.turn_changes ?? []).some(change => change.sequence > at);
        return { call_id, recorded: true, exit_code: receipt.exit_code, timed_out: receipt.timed_out === true || receipt.stop_reason === "timed-out",
          cancelled: receipt.cancelled === true || receipt.stop_reason === "cancelled", changed_after };
      }));
      await context.invocation.beforeEffect(); context.invocation.assertAuthorityCurrent();
      return { owner_plugin_id: found.owner_plugin_id, run: { session_id: sessionId, run_id: input.run_id }, commands };
    }),

    register(agentHostCapabilities.inspectRecovery, async (context, [session]) => {
      await readScopedSession(context, session);
      const recovery = ports.agentHost(context).adapter(session.runtime_id).recovery;
      if (!recovery) throw agentErrors.capability_unavailable("Runtime does not support recovery inspection", { key: "common.error.invalid" });
      return recovery.inspect(session);
    }),
    register(agentHostCapabilities.checkSteps, async (context, [session, runId]) => {
      const run = { session_id: session.session_id, run_id: runId };
      await requireRun(context, session, run);
      const recovery = ports.agentHost(context).adapter(session.runtime_id).recovery;
      if (!recovery) throw agentErrors.capability_unavailable("Runtime does not support recovery inspection", { key: "common.error.invalid" });
      return recovery.checkSteps(run);
    }),
    register(agentHostCapabilities.recoverRun, async (context, [session, run, expectedVersion]) => {
      const view = await readScopedSession(context, session);
      const recovery = ports.agentHost(context).adapter(session.runtime_id).recovery;
      if (!recovery) throw agentErrors.capability_unavailable("Runtime does not support recovery", { key: "common.error.invalid" });
      // The session's own round, or the interrupted round of one of its subtasks as this session's recovery lists it.
      const own = run.session_id === session.session_id && view.runs.some(entry => entry.run_id === run.run_id && entry.session_id === session.session_id);
      if (!own && (run.session_id !== session.session_id || !(await recovery.inspect(session)).runs.some(entry => entry.run_id === run.run_id && entry.subagent))) {
        throw agentErrors.run_unknown("Run not found in this session", { key: "workbench.agent-host.error.run-missing" });
      }
      await context.invocation.beforeEffect(); context.invocation.assertAuthorityCurrent();
      return recovery.close(session, run.run_id, expectedVersion);
    }),
    register(agentHostCapabilities.listCheckpoints, async (context, [session]) => {
      await readScopedSession(context, session);
      const authority = await ports.authority(context);
      const checkpoints = ports.agentHost(context).adapter(session.runtime_id).checkpoints;
      if (!checkpoints) throw agentErrors.capability_unavailable("Runtime does not provide checkpoints", { key: "common.error.invalid" });
      const allowed = checkpointPlaces(authority), listed = await checkpoints.list(session);
      const kept = await Promise.all(listed.map(async item => Boolean(item.directory?.realpath_verified && await allowed(item.directory.canonical_path))));
      return listed.filter((_item, index) => kept[index]);
    }),
    register(agentHostCapabilities.prepareRewind, async (context, [session, checkpointId, roleId]) => {
      await readScopedSession(context, session);
      const authority = await ports.authority(context);
      const role = authority.manifest.roles.find(role => role.role_id === roleId);
      if (!role || !["text-edit", "operate"].includes(role.execution ?? "read-only")) throw agentErrors.capability_unavailable("Current execution mode cannot rewind files", { key: "workbench.agent-host.error.rewind-mode" });
      const checkpoints = ports.agentHost(context).adapter(session.runtime_id).checkpoints;
      if (!checkpoints) throw agentErrors.capability_unavailable("Runtime does not support checkpoint rewind", { key: "common.error.invalid" });
      const checkpoint = (await checkpoints.list(session)).find(item => item.checkpoint_id === checkpointId);
      if (!checkpoint?.directory?.realpath_verified || !await checkpointPlaces(authority)(checkpoint.directory.canonical_path)) throw agentErrors.directory_unauthorized("Checkpoint is outside the authorized workspace", { key: "workbench.agent-host.error.rewind-folder" });
      await context.invocation.beforeEffect(); context.invocation.assertAuthorityCurrent();
      return checkpoints.prepareRewind(session, checkpointId);
    }),

    register(agentHostCapabilities.readRunReviews, async (context, [session, run]) => {
      const view = await requireRun(context, session, run);
      const queue = ports.agentHost(context).reviews, projectId = ports.projectId(context);
      await queue.refresh(projectId);
      // The round's own reviews. A plugin's reviewed operation that takes this round as its source is that plugin's to read
      // (through that plugin's own read of its integration results, batch 109-2), never this round's: the platform names no plugin kind here.
      const ofRound = (request: AgentReviewRequest) => request.run !== null
        && request.run.session_id === run.session_id && request.run.run_id === run.run_id;
      return queue.list(projectId).filter(request => ofRound(request)
        && request.plugin_id === view.owner.plugin_id && request.reference.owner.install_id === view.owner.install_id)
        .map(request => ({ request, receipt: queue.receipt(request.review_id) }));
    }),
  ];
}

/** The project's workspaces as the Host reads them at this call, and where their checkers are kept. */
interface WriteCheckerPorts<C extends Call> {
  pluginFor(call: C): HostPluginCaller | undefined;
  projectId(call: C): string;
  writeCheckers(call: C): Promise<{ workspaces: readonly ProjectWorkspaceRef[]; store: AgentWriteCheckerStore }>;
}

const FILE = "{file}";

/*
 * Whether the SDK runs a check comes down to rules it does not export yet (BL-220 asks Prologue for one function that says).
 * They are copied here, so a checker that could never run is refused when it is saved, not after each review:
 * - `prepareCommand` (`workspace/core/mutate-command`): no whitespace or shell character in the executable;
 * - the Host's `runCommand` (`host/core/process-io`): a bare name, never a path, and never one of its `NEVER_RUN` or `ROOT_BOUND` mutators
 *   (the SDK is stricter than `NEVER_RUN` only via `ROOT_BOUND` for `rm`/`rmdir`/`chmod`, which are never valid diagnostic checkers);
 * - `normalizeRelativePath` (`host/core/workspace-path`): the directory trimmed, inside the root, not in `PROTECTED_SEGMENTS`
 *   (`[".git", "node_modules"]`, plus `.prologue` kept protected for checkers), and written the way it gives it back: no trailing `/`,
 *   and `./` is `.`. It is kept in that form, since the executor compares it with the written path as it is kept, and a `src/` would never match a file.
 */
const NOT_A_NAME = /[\s;&|><$`\\/]/;

// Mirrors SDK `host/core/process-io.js` `NEVER_RUN` (mkfs..chown) + `ROOT_BOUND` (rm, rmdir, chmod); `@prologue/sdk` does not re-export them.
const NEVER_RUN = ["rm", "rmdir", "mkfs", "dd", "shutdown", "reboot", "sudo", "su", "chown", "chmod"];

// Mirrors SDK `host/core/workspace-path.js` `PROTECTED_SEGMENTS` plus `.prologue`; `@prologue/sdk` does not re-export it.
const PROTECTED = [".git", "node_modules", ".prologue"];

/** What the actions' schema cannot say about one checker, and the defaults the stored list carries (§6.0p.2, §6.0p.3). */
function checkedChecker(checker: AgentWriteChecker): SavedAgentWriteChecker {
  const name = checker.display_name;
  // A bare name found on the Host's PATH (S-38), run without a shell: anything else would be kept and never run.
  if (NOT_A_NAME.test(checker.executable) || [".", ".."].includes(checker.executable)) {
    throw agentErrors.write_checker_invalid("Checker executable is not a bare program name", { key: "workbench.write-checkers-refusal.program-name", args: { name } });
  }
  if (NEVER_RUN.includes(checker.executable)) throw agentErrors.write_checker_invalid("Checker executable is prohibited", { key: "workbench.write-checkers-refusal.never-run", args: { name, program: checker.executable } });
  // One file per check (§6.0p.9): a command without the file would check the whole project and call that a diagnosis.
  if (checker.args.filter(arg => arg === FILE).length !== 1) throw agentErrors.write_checker_invalid("Checker requires exactly one file argument", { key: "workbench.write-checkers-refusal.one-file", args: { name, file: FILE } });
  if (checker.args.some(arg => arg !== FILE && arg.includes(FILE))) throw agentErrors.write_checker_invalid("Checker file placeholder must be a separate argument", { key: "workbench.write-checkers-refusal.file-alone", args: { name, file: FILE } });
  // The SDK trims the directory, then refuses one that starts with a drive and a separator (`C:/`, `C:\`), exactly that:
  // kept with spaces around it, it would run somewhere other than it says; on a drive, not at all. Both are checked on the
  // normalized value, the one that is kept, since normalizing can bring either to an end (`./ /etc`, `./C:/x`).
  // The trailing separator is dropped as the SDK does (`src/` is `src`, `./` is `.`): after the drive is looked at, since `C:/`
  // is one and `C:` is not, and before the rest, so `src /` is caught as spaces at an end and a bare `/` stays absolute.
  const normalized = posix.normalize(checker.cwd ?? ".");
  const cwd = normalized.length > 1 && normalized.endsWith("/") ? normalized.slice(0, -1) : normalized;
  if (cwd !== cwd.trim() || /^[A-Za-z]:[\\/]/.test(normalized)) throw agentErrors.write_checker_invalid("Checker directory must be relative to the workspace", { key: "workbench.write-checkers-refusal.relative-folder", args: { name } });
  if (posix.isAbsolute(cwd) || cwd === ".." || cwd.startsWith("../") || cwd.includes("\\")) throw agentErrors.write_checker_invalid("Checker directory must be relative to the workspace", { key: "workbench.write-checkers-refusal.relative-folder", args: { name } });
  if (cwd.split("/").some(segment => PROTECTED.includes(segment))) throw agentErrors.write_checker_invalid("Checker directory is protected", { key: "workbench.write-checkers-refusal.protected-folder", args: { name } });
  return { ...checker, args: [...checker.args], applies_to: [...checker.applies_to], cwd };
}

/**
 * The person's after-write checkers (specs/prologue-adoption §6.0p.2): read and saved only by the person, in settings, and
 * only for a workspace the project has authorized, with its real path verified, at this call. The action service already
 * turns away every audience but `user`; a plugin's call is refused here too, since a plugin's own route reaches the Host as
 * a plugin. Saving is not where checks are made safe: the executor checks the authorization again when it runs one.
 */
export function registerWriteCheckerActions<C extends Call>(register: Register<C>, ports: WriteCheckerPorts<C>): Array<() => void> {
  const person = (call: C) => { if (ports.pluginFor(call)) throw new ActionError("actions.forbidden", "Only a person may manage write checkers", { text_key: "workbench.write-checkers-refusal.person-only" }); };
  return [
    register(agentWriteCheckerActions.list, async (call) => {
      person(call);
      const { workspaces, store } = await ports.writeCheckers(call);
      const projectId = ports.projectId(call);
      return { lists: await Promise.all(workspaces.filter(workspace => workspace.realpath_verified).map(workspace => store.read(projectId, workspace.workspace_id))) };
    }),
    register(agentWriteCheckerActions.save, async (call, input) => {
      person(call);
      const ids = input.checkers.map(checker => checker.checker_id);
      if (new Set(ids).size !== ids.length) throw agentErrors.write_checker_invalid("Duplicate checker id", { key: "workbench.write-checkers-refusal.duplicate-id" });
      const checkers = input.checkers.map(checkedChecker);
      const { workspaces, store } = await ports.writeCheckers(call);
      if (!workspaces.some(workspace => workspace.workspace_id === input.workspace_id && workspace.realpath_verified)) {
        throw agentErrors.directory_unauthorized("Checker workspace is not authorized", { key: "workbench.write-checkers-refusal.folder-not-authorized" });
      }
      // A call cancelled or revoked by now saves nothing.
      await call.invocation.beforeEffect(); call.invocation.assertAuthorityCurrent();
      return store.save(ports.projectId(call), input.workspace_id, input.expected_version, checkers);
    }),
  ];
}
