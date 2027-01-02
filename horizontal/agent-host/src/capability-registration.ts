import { requireSynchronous, setOffByItself, type ActionDefinition, ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { HostCapabilityInvocation, HostPluginCaller } from "@molis-ai/molis-work-contracts/platform/app-host";
import type { AgentHost, AgentStartAuthority } from "./index.js";
import { type AgentAsideInput, type AgentConversationAskResult, agentConversationActions as actions } from "@molis-ai/molis-work-contracts/services/agent-conversations";
import { type AgentMcpLibrary, type AgentRunRef, type AgentRunView, type AgentSessionListed, type AgentSessionRef, type AgentSessionView, type AgentStepUndo, type AgentSkillOwner, agentHostCapabilities, type AgentProjectConversation, type AgentRuntimeAdapter, agentRoundOver, isTerminalAgentPhase } from "@molis-ai/molis-work-contracts/services/agent-host";
import { type AgentAnswerControl, answerWords, writtenAnswers } from "@molis-ai/molis-work-contracts/services/agent-interaction";
import { exportConversation } from "./conversation-export.js";
import { conversationText, goesOnFrom, type SupplementAuthority, typedFor } from "./material-instructions.js";
import { heldForPerson, openWaits, queuedByPerson } from "@molis-ai/molis-work-contracts/services/agent-collaboration";
import { standing } from "./dispatch/hand-over.js";
import { withParts } from "./dispatch/part-view.js";
import { agentErrors, notThePerson } from "./errors.js";
import { goOnNow, withDefaults } from "./rounds/going-on.js";
import { placeOf, sessionSubagentExecution } from "./run-start.js";
import { lookerFor } from "./second-look-round.js";
import { waitForSubagentChange, waitForRunChange } from "./run-wait.js";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { registerMessageActions, registerRecoveryActions, registerSessionActions } from "./agent-actions.js";
import { checkPickedMaterials } from "./start-materials.js";

/** The actual runtime's Host storage keeps this invocation across its own waits; no authority is inferred from input. */
function withAgentEffect<T>(host: AgentHost, invocation: HostCapabilityInvocation, operation: () => Promise<T>): Promise<T> {
  const control = { beforeEffect: () => invocation.beforeEffect(), assert_current: () => requireSynchronous(invocation.assertAuthorityCurrent(), "Final authorization check must be synchronous") };
  const call = host.descriptors().reduce((next, descriptor) => {
    const adapter = host.adapter(descriptor.runtime_id);
    return adapter.withEffect ? () => adapter.withEffect!(control, next) : next;
  }, operation);
  return call();
}

type Call = { invocation: HostCapabilityInvocation };

/** The registration helper, for actions only: each of these is in the action directory, never a typed-only capability. */
type Register<C extends Call> = <Input, Output>(definition: ActionDefinition<Input, Output>, handler: (call: C, input: Input) => Output | Promise<Output>) => () => void;

/** What a question beside a conversation is answered from: the conversation so far, where its tasks stand, and the questions before it. */
export interface AsideMaterial {
  readonly question: string;
  readonly earlier: ReadonlyArray<{ readonly question: string; readonly answer: string }>;
  readonly conversation: string;
  readonly tasks: ReadonlyArray<{ readonly title: string; readonly state: string }>;
}

/** What it is answered with: the conversation's own model (absent: the person's default) and the folder it works in, which the Host opens only while it may be read. */
export interface AsideMeans {
  readonly model?: { readonly provider_id: string; readonly model_id: string };
  readonly folder?: string;
}

/**
 * What the Agent Host's registration resolves for every call (capability-registration.ts), shared by the families of
 * actions it registers: who calls, in which project, with which start authority, and whether a session or round is the caller's.
 */
/** How many sessions' standings are read beside each other. */
const STATUS_BATCH = 100;

export interface AgentCallPorts<C extends Call> {
  /** The calling plugin, held to this project and still active; absent for a call made without one. */
  pluginFor(call: C): (HostPluginCaller & { readonly project_id: string }) | undefined;
  /** The refusal for a caller that is not the owner (or no plugin at all). */
  denied(): Error;
  agentHost(call: C): AgentHost;
  projectId(call: C): string;
  /** The calling plugin's own start authority, checked current again before it is returned. */
  authority(call: C): Promise<AgentStartAuthority>;
  /** The person's words the Host stamped on this very call. */
  originalInput(call: C): SupplementAuthority | undefined;
  /** After an owner's MCP servers changed: republished for that owner alone, never undoing the change. */
  mcpChanged(call: C, runtimeId: string, library: AgentMcpLibrary, owner: AgentSkillOwner): Promise<void>;
  /** One answer from the model named, read from the material and the folder alone. */
  answerAside(call: C, aside: AsideMaterial, means: AsideMeans): Promise<AgentConversationAskResult>;
  /** The session is in this project and is the caller's own (its plugin, installation and person). */
  readScopedSession(call: C, session: AgentSessionRef): Promise<AgentSessionView>;
  /** As readScopedSession, and the round is one of that session's own. */
  requireRun(call: C, session: AgentSessionRef, run: AgentRunRef): Promise<AgentSessionView>;
  /** The run with its capability steps' titles in the reader's language. */
  readableRun(call: C, run: AgentRunView): Promise<AgentRunView>;
  takeBack(call: C, run: AgentRunView, undoId: string): Promise<AgentStepUndo>;
}

/** The page chooses by ID only. An unavailable selection never sends the model back to a different folder. */
async function asideFolder(authority: AgentStartAuthority, choice: AgentAsideInput["folder_selection"], last: AgentRunView | undefined) {
  if (!choice || last && !agentRoundOver(last)) return last?.frozen.directory?.canonical_path;
  if (authority.noFolderFor || !authority.directories) return undefined;
  if (choice.worktree_id === undefined) return authority.directories.folders.find(row => row.workspace_id === choice.workspace_id)?.canonical_path;
  if (choice.workspace_id !== authority.directories.default.workspace_id) return undefined;
  return (await authority.worktrees?.())?.find(tree => tree.worktree_id === choice.worktree_id)?.canonical_path;
}

/** The model a round's calls go to now, where one was chosen: switched to, or started with. */
function modelNow({ model_switch, frozen }: AgentRunView): AsideMeans["model"] {
  const provider_id = model_switch?.now_provider_id ?? frozen.provider_id, model_id = model_switch?.now ?? frozen.model_id;
  return provider_id ? { provider_id, model_id } : undefined;
}

/** A conversation's goal, step pause and sessions, for the plugin that owns it (agent-conversations). */
function registerConversationActions<C extends Call>(register: Register<C>, ports: AgentCallPorts<C>): Array<() => void> {
  const own = async (call: C, session: AgentSessionRef) => {
    if (!ports.pluginFor(call)) throw ports.denied();
    const capability = ports.agentHost(call).adapter(session.runtime_id).conversation;
    if (!capability) throw agentErrors.capability_unavailable("Runtime keeps no conversation state", { key: "common.error.invalid" });
    await ports.readScopedSession(call, session);
    return capability;
  };
  return [
    register(actions.read, async (call, { session }) => (await own(call, session)).read(session)),
    register(actions.setGoal, async (call, { session, goal }) => {
      const conversation = await own(call, session);
      await conversation.setGoal(session, goal, withDefaults((await ports.authority(call)).manifest).conversation.done);
      return conversation.read(session);
    }),
    register(actions.closeGoal, async (call, { session }) => {
      const conversation = await own(call, session);
      await conversation.closeGoal(session);
      return conversation.read(session);
    }),
    register(actions.setStepPause, async (call, { session, mode }) => {
      const conversation = await own(call, session);
      await conversation.setStepPause(session, mode);
      return conversation.read(session);
    }),
    register(actions.setCharacter, async (call, { session, ...picked }) => {
      const conversation = await own(call, session), { owner } = await ports.readScopedSession(call, session);
      // What was handed to a role goes on under what it was handed with, and as no other (S-agent-handout).
      if (!personAsks(call, await ports.authority(call)) || await ports.agentHost(call).dispatches(owner)?.carries(session.session_id)) throw notThePerson("Only the person may pick the role, and not of what was handed to one");
      await call.invocation.beforeEffect(); call.invocation.assertAuthorityCurrent();
      await ports.agentHost(call).adapter(session.runtime_id).collaboration!.boards!.handouts.pick(session.session_id, picked);
      return conversation.read(session);
    }),
    register(actions.undo, async (call, { session, run, undo_id }) => {
      await ports.requireRun(call, session, run);
      if (!personAsks(call, await ports.authority(call))) throw notThePerson("Only the person may take a change back");
      return { undo: await ports.takeBack(call, await ports.agentHost(call).adapter(session.runtime_id).read(run), undo_id) };
    }),
    register(actions.lookOver, async (call, { session, run, only, angles }) => {
      const { owner } = await ports.requireRun(call, session, run), given = await ports.authority(call), host = ports.agentHost(call), { lookOver } = host.adapter(session.runtime_id);
      if (!personAsks(call, given)) throw notThePerson("Only the person may have the work looked over");
      const looker = await lookerFor(host, owner, session, run, working(given));
      if (!looker || !lookOver) throw agentErrors.capability_unavailable("This conversation's work is not looked over", { key: "common.error.invalid" });
      await call.invocation.beforeEffect(); call.invocation.assertAuthorityCurrent();
      await lookOver(run, looker, { ...(only ? { only } : {}), ...(angles ? { angles } : {}) }, given.revocationSignal);
      return {};
    }),
    register(actions.stopLook, async (call, { session, run }) => {
      await ports.requireRun(call, session, run);
      await ports.agentHost(call).adapter(session.runtime_id).stopLook?.(run);
      return {};
    }),
    register(actions.settleFinding, async (call, { session, run, finding, waived }) => {
      await ports.requireRun(call, session, run);
      if (!personAsks(call, await ports.authority(call))) throw notThePerson("Only the person may leave a finding as it is");
      await call.invocation.beforeEffect(); call.invocation.assertAuthorityCurrent();
      await ports.agentHost(call).adapter(session.runtime_id).settleFinding?.(run, finding, waived);
      return {};
    }),
    register(actions.continue, async (call, { session }) => (await own(call, session)).continue(session)),
    register(actions.fork, async (call, { session, run_id }) => (await own(call, session)).fork(session, run_id)),
    register(actions.compact, async (call, { session }) => {
      await own(call, session);
      return ports.agentHost(call).compactConversation(session, ports.pluginFor(call)!.plugin_id, working(await ports.authority(call)), call.invocation.signal);
    }),
    register(actions.export, async (call, { session, saved_history = [], format, title }) => {
      if (!ports.pluginFor(call)) throw ports.denied();
      if (!session && !saved_history.length) throw new ActionError("actions.input_invalid", "Missing conversation", { text_key: "common.error.invalid" });
      const local = session && { view: await ports.readScopedSession(call, session), adapter: ports.agentHost(call).adapter(session.runtime_id) };
      return exportConversation(local, saved_history, format, title, run => ports.readableRun(call, run));
    }),
    register(actions.ask, async (call, { session, question, earlier = [], model_selection, folder_selection }) => {
      const adapter = ports.agentHost(call).adapter(session.runtime_id);
      if (!ports.pluginFor(call)) throw ports.denied();
      const last = await goesOnFrom(adapter, await ports.readScopedSession(call, session));
      const tasks = (await adapter.conversationBoard?.read(session))?.tasks.map(({ title, state }) => ({ title, state })) ?? [], conversation = await conversationText(adapter, session);
      const authority = await ports.authority(call);
      authority.assertMayStart?.();
      const model = model_selection ?? (last && modelNow(last)), folder = await asideFolder(authority, folder_selection, last);
      return ports.answerAside(call, { question, earlier, tasks, conversation }, { ...(model ? { model } : {}), ...(folder ? { folder } : {}) });
    }),
  ];
}

const mcpControl = ({ invocation }: Call) => ({
  signal: invocation.signal,
  beforeDispatch: () => invocation.beforeEffect(),
  assertCurrent: () => invocation.assertAuthorityCurrent(),
});

/**
 * The caller's own MCP servers (`mcp_owner`): no input names another's. Saving or connecting a server checks its directory is one
 * the Host authorized for the caller, and what the servers offer is republished after.
 */
function registerLibraryActions<C extends Call>(register: Register<C>, ports: AgentCallPorts<C>): Array<() => void> {
  return [
    register(agentHostCapabilities.listMcp, async (context, [runtimeId]) => {
      const { library, owner } = ports.agentHost(context).mcpLibrary(runtimeId, await ports.authority(context));
      const servers = await library.list(owner);
      await ports.mcpChanged(context, runtimeId, library, owner);
      return servers;
    }),
    register(agentHostCapabilities.saveMcp, async (context, [runtimeId, input]) => {
      const authority = await ports.authority(context);
      // A stdio server is a process started in its directory: a read-write folder only, as a round (SSC-15); a read-only one is refused as such.
      if (input.transport === "stdio") placeOf(input.directory, authority, []);
      const { library, owner } = ports.agentHost(context).mcpLibrary(runtimeId, authority);
      await context.invocation.beforeEffect();
      // Every check passed: a default location not made yet is made for the process (§3 「碰磁盘的调用方」).
      if (input.transport === "stdio" && input.directory) await authority.prepareFolder?.(input.directory.canonical_path);
      context.invocation.assertAuthorityCurrent();
      const saved = await library.save(owner, input, mcpControl(context));
      await ports.mcpChanged(context, runtimeId, library, owner);
      return saved;
    }),
    register(agentHostCapabilities.controlMcp, async (context, [runtimeId, id, action]) => {
      const authority = await ports.authority(context);
      const { library, owner } = ports.agentHost(context).mcpLibrary(runtimeId, authority);
      let starts: string | undefined;
      if (action === "connect") {
        const server = (await library.list(owner)).find(item => item.id === id);
        if (server?.transport === "stdio" && !authority.authorizedDirectories.includes(server.directory?.canonical_path ?? "")) throw agentErrors.directory_unauthorized("MCP workspace is no longer authorized", { key: "workbench.agent-host.error.service-folder-missing" });
        starts = server?.transport === "stdio" ? server.directory?.canonical_path : undefined;
      }
      await context.invocation.beforeEffect();
      // Connecting starts the process in its folder: a default location not made yet is made once every check passed (§3 「碰磁盘的调用方」).
      if (starts) await authority.prepareFolder?.(starts);
      context.invocation.assertAuthorityCurrent();
      await library.control(owner, id, action, mcpControl(context));
      await ports.mcpChanged(context, runtimeId, library, owner);
    }),
  ];
}

/** Whose conversations a plugin may see and whose waits it may give up: the sessions its installation started for this person. */
interface ProjectBoardCaller { readonly plugin_id: string; readonly install_id: string; readonly actor_id: string }

/**
 * The project's board as one plugin caller may use it (R8 rules 3 and 4, coordinator 10-23): only the caller's own conversations.
 * Another plugin's conversations are neither read nor released by a plugin; giving up someone else's queued round would be the person's or the
 * platform's action. Each session's owner is read once per call.
 */
function projectBoardScope(adapter: AgentRuntimeAdapter, runtimeId: string, project: string, caller: ProjectBoardCaller) {
  const owners = new Map<string, Promise<boolean>>();
  const owns = (session_id: string) => {
    let found = owners.get(session_id);
    if (!found) {
      const session = { runtime_id: runtimeId, session_id };
      found = (adapter.readSessionStatus ? adapter.readSessionStatus(session) : adapter.readSession(session)).then(({ owner }) => owner?.project_id === project
        && owner.plugin_id === caller.plugin_id && owner.install_id === caller.install_id && owner.actor_id === caller.actor_id, () => false);
      owners.set(session_id, found);
    }
    return found;
  };
  const mine = async <T>(entries: readonly T[], conversation: (entry: T) => AgentProjectConversation) => {
    const kept = await Promise.all(entries.map(entry => owns(conversation(entry).session_id)));
    return entries.filter((_, index) => kept[index]);
  };
  return {
    /** The caller's own conversations, and which overlap a round the caller is about to start in one of its own sessions. */
    async read(probe?: { session_id?: string; directory: string; text: string }) {
      if (probe?.session_id && !(await owns(probe.session_id))) throw agentErrors.session_unknown("Session not found in this project", { key: "workbench.agent-host.error.session-missing" });
      const { items, overlaps } = await adapter.projectBoard!.read(project, probe);
      return { items: await mine(items, item => item), overlaps: await mine(overlaps, overlap => overlap.conversation) };
    },
    /** Refuses, as not found, a wait that is not there or that is someone else's conversation's. */
    async requireOwn(waitId: string) {
      const { items } = await adapter.projectBoard!.read(project);
      const waiting = items.find(item => item.wait_id === waitId);
      if (!waiting || !(await owns(waiting.session_id))) throw agentErrors.session_unknown("Wait not found in this project", { key: "workbench.agent-host.error.wait-missing" });
    },
  };
}

/** The sub-tasks of a session's rounds, with the parts they handed to roles among them (dispatch/part-view.ts). */
/** The person asks for it: by their own action, or by the calling plugin's open page while that request runs. */
const personAsks = ({ invocation }: Call, given?: Pick<AgentStartAuthority, "startedBy">): boolean => invocation.from_page === true || given?.startedBy === "person";

const subtasksOf = (host: AgentHost, view: Pick<AgentSessionView, "owner">, runtimeId: string) => {
  const adapter = host.adapter(runtimeId), parts = host.dispatches(view.owner);
  return parts ? withParts(adapter.subagents, adapter, parts) : adapter.subagents;
};

/** Same public owner for installed plugins and the Assistant's trusted Host adapter. */
function registerSubagentActions<C extends Call>(register: Register<C>, ports: AgentCallPorts<C>): Array<() => void> {
  return [
    register(agentHostCapabilities.readSubagentConversation, async (context, [session, run, id]) => {
      const port = subtasksOf(ports.agentHost(context), await ports.requireRun(context, session, run), session.runtime_id);
      if (!port?.conversation) throw agentErrors.capability_unavailable("Runtime has no subtask conversation service", { key: "common.error.invalid" });
      return port.conversation(run, id);
    }),
    register(agentHostCapabilities.waitSubagentConversation, async (context, [session, run, id, since, timeoutMs]) => {
      const view = await ports.requireRun(context, session, run);
      const caller = ports.pluginFor(context), port = subtasksOf(ports.agentHost(context), view, session.runtime_id);
      if (!caller) throw ports.denied();
      if (!port) throw agentErrors.capability_unavailable("Subagent updates unavailable", { key: "common.error.invalid" });
      const answer = await waitForSubagentChange(port, run, id, since, timeoutMs, context.invocation.signal);
      await context.invocation.beforeEffect(); context.invocation.assertAuthorityCurrent();
      return answer;
    }),
    register(agentHostCapabilities.checkSubagentRequest, async (context, [session, run, id, request]) => {
      const view = await ports.requireRun(context, session, run);
      const caller = ports.pluginFor(context), port = subtasksOf(ports.agentHost(context), view, session.runtime_id);
      if (!caller) throw ports.denied();
      if (!port?.checkRequest) throw agentErrors.capability_unavailable("Runtime cannot read original subtask requests", { key: "common.error.invalid" });
      return port.checkRequest(run, id, request, caller.actor_id);
    }),
    register(agentHostCapabilities.commandSubagent, async (context, [session, run, id, input]) => {
      const view = await ports.requireRun(context, session, run);
      const caller = ports.pluginFor(context), adapter = ports.agentHost(context).adapter(session.runtime_id), port = subtasksOf(ports.agentHost(context), view, session.runtime_id);
      if (!caller) throw ports.denied();
      if (!port?.command) throw agentErrors.capability_unavailable("Runtime cannot control subtasks", { key: "common.error.invalid" });
      const given = await ports.authority(context), by_person = personAsks(context, given), authority = input.kind === "stop" ? given : working(given), parent = await adapter.read(run), original = authority.original_input;
      if ((input.kind === "send" || input.kind === "continue") && (!original || original.install_id !== caller.install_id
        || original.written_by !== "person" || original.input_id !== input.request_id || original.text !== input.text)) {
        throw agentErrors.capability_unavailable("Missing proof of original subtask input", { key: "common.error.invalid" });
      }
      // Another plugin's AI takes the answer as the person's, and a part they stopped stays so until they go on with it: the plugin's own code does neither,
      // unless its open page or an action of the person's asks (S-agent-handover, S-agent-handout).
      if (!by_person && (input.kind === "answer" || input.kind === "retry")
        && (await ports.agentHost(context).dispatches(view.owner)?.parts(run.session_id))?.some(({ part }) => part.id === id && (input.kind === "retry" || part.taken))) {
        throw agentErrors.capability_unavailable("Only the person starts a part again, and answers what another plugin's AI asks", { key: "common.error.invalid" });
      }
      // What the person has it do in their own words is theirs, and one done again is for what the call that asks for that is: theirs too where they press it.
      const forWork = input.kind === "continue" ? [] : input.kind === "retry" ? authority.nobody_there ? setOffByItself(authority.pieces_of_work) : authority.pieces_of_work ?? [] : undefined;
      const execution = sessionSubagentExecution(ports.agentHost(context), authority, view, parent, forWork);
      return port.command(run, id, input, { actor_id: caller.actor_id, by_person, original_text: original?.text,
        execution: { ...execution, beforeStart: async () => { await context.invocation.beforeEffect(); await execution.beforeStart?.(); },
          assertBeforeStart: () => { context.invocation.assertAuthorityCurrent(); execution.assertBeforeStart?.(); } } });
    }),
  ];
}

/** Whether what this answer says in words is what the person wrote on the plugin's page: the Host's stamp on this very call has the same card and the same words, in order. */
async function answeredByPerson(adapter: AgentRuntimeAdapter, run: AgentRunRef, control: AgentAnswerControl, offered: SupplementAuthority | undefined, install_id: string): Promise<"written" | undefined> {
  if (offered?.use !== "answer" || offered.written_by !== "person" || offered.install_id !== install_id || offered.input_id !== control.pending_id) return undefined;
  const asked = (await adapter.read(run)).awaiting_input.find(one => one.pending_id === control.pending_id);
  return !!asked && answerWords(writtenAnswers(asked.questions ?? [], control)) === offered.text ? "written" : undefined;
}

/**
 * Following, waiting on and controlling the caller's own rounds, their subtasks, and the project's queued work as far as it
 * is the caller's. A wait's answer is dropped if the caller lost its authority while it waited.
 */
function registerRunActions<C extends Call>(register: Register<C>, ports: AgentCallPorts<C>): Array<() => void> {
  const { pluginFor, denied, readScopedSession, requireRun } = ports;
  return [
    ...registerSubagentActions(register, ports),
    register(agentHostCapabilities.readRun, async (context, [session, run]) => {
      await requireRun(context, session, run);
      const adapter = ports.agentHost(context).adapter(session.runtime_id), view = await adapter.read(run);
      // A round is read all the same where what stood before it is not to be had.
      const before = await adapter.workBefore?.(view).catch(() => undefined), { second_look: _then, ...read } = view, second_look = await adapter.secondLook?.(run).catch(() => undefined);
      return ports.readableRun(context, { ...read, ...(before ? { before } : {}), ...(second_look ? { second_look } : {}) });
    }),

    // Following a live round (run-wait.ts). The answer is dropped if the caller lost its authority while it waited.
    register(agentHostCapabilities.waitRun, async (context, [session, run, since, timeoutMs]) => {
      const caller = pluginFor(context);
      if (!caller) throw denied();
      await requireRun(context, session, run);
      const { version, view: changed } = await waitForRunChange(ports.agentHost(context).adapter(session.runtime_id), run, since, timeoutMs, context.invocation.signal);
      const view = await ports.readableRun(context, changed);
      await context.invocation.beforeEffect(); context.invocation.assertAuthorityCurrent();
      return { version, view };
    }),
    register(agentHostCapabilities.listSubagents, async (context, [session, run]) => {
      const port = subtasksOf(ports.agentHost(context), await requireRun(context, session, run), session.runtime_id);
      if (!port) throw agentErrors.capability_unavailable("Runtime has no subagent service", { key: "common.error.invalid" });
      return port.list(run);
    }),
    // The project's board and giving up a wait, as far as it is the caller's own (project-board-scope.ts); no one else's.
    register(agentHostCapabilities.readProjectBoard, async (context, [runtimeId, probe]) => {
      const caller = pluginFor(context), adapter = ports.agentHost(context).adapter(runtimeId);
      if (!caller) throw denied();
      return adapter.projectBoard ? projectBoardScope(adapter, runtimeId, ports.projectId(context), caller).read(probe) : { items: [], overlaps: [] };
    }),
    register(agentHostCapabilities.queueProjectRound, async (context, [runtimeId, input]) => {
      if (input.session.runtime_id !== runtimeId) throw agentErrors.session_unknown("Queue request and session runtimes differ", { key: "common.error.invalid" });
      const view = await readScopedSession(context, input.session), adapter = ports.agentHost(context).adapter(runtimeId);
      if (!adapter.projectBoard) throw agentErrors.capability_unavailable("Runtime cannot schedule waits", { key: "common.error.invalid" });
      const { startedBy, original_input } = await ports.authority(context);
      // The round that starts from it stands as the person's own (`queuedByPerson`): it may use the side panel, and no stop holds it. So only
      // the person queues one, never a job of the plugin or an Agent (S-surface-round).
      if (startedBy !== "person") throw new ActionError("actions.forbidden", "Only the person queues a round behind another conversation", { text_key: "common.error.forbidden" });
      const words = typedFor(input.task, view.owner.install_id, original_input);
      await context.invocation.beforeEffect(); context.invocation.assertAuthorityCurrent();
      return adapter.projectBoard.queue(ports.projectId(context), input, pluginFor(context)?.actor_id ?? view.owner.actor_id, words);
    }),
    register(agentHostCapabilities.releaseProjectRound, async (context, [runtimeId, waitId, note]) => {
      const caller = pluginFor(context), adapter = ports.agentHost(context).adapter(runtimeId);
      if (!caller) throw denied();
      if (!adapter.projectBoard) throw agentErrors.capability_unavailable("Runtime cannot schedule waits", { key: "common.error.invalid" });
      await projectBoardScope(adapter, runtimeId, ports.projectId(context), caller).requireOwn(waitId);
      await context.invocation.beforeEffect(); context.invocation.assertAuthorityCurrent();
      await adapter.projectBoard.release(ports.projectId(context), waitId, caller.actor_id, note);
    }),
    register(agentHostCapabilities.controlRun, async (context, [session, run, control]) => {
      const { owner } = await requireRun(context, session, run);
      const adapter = ports.agentHost(context).adapter(session.runtime_id);
      if (control.kind === "take-up") {
        const scene = ports.agentHost(context).dispatches(owner);
        if (!scene) throw agentErrors.capability_unavailable("Conversations of this installation are not served", { key: "common.error.unavailable" });
        await scene.takeUp(await scene.own(session.session_id), run.run_id, control.pending_id, working(await ports.authority(context)));
        return;
      }
      const heard = control.kind === "answer" && await answeredByPerson(adapter, run, control, ports.originalInput(context), owner.install_id) || undefined;
      await context.invocation.beforeEffect(); context.invocation.assertAuthorityCurrent();
      if (control.kind === "switch-model" && !adapter.withEffect) throw agentErrors.capability_unavailable("Runtime cannot switch models under the original grant", { key: "common.error.invalid" });
      await adapter.control(run, control, undefined, heard);
    }),
  ];
}

/**
 * Registers the Agent Host's actions with a Host registry: every one is offered to plugins only (R8).
 *
 * Plugins reach the Agent Host only through these, never by holding it. The
 * Host resolves start authority from the calling Plugin's own declarations, so
 * a Plugin cannot name a role or a directory that is not already its own.
 *
 * Deciding an approval is deliberately absent: that is a user action in the
 * Host's review surface, and exposing it as a Capability would let a Plugin
 * approve its own effect.
 */
interface AgentCapabilityRegistrar<Context> {
  register<Input, Output>(
    definition: ActionDefinition<Input, Output>,
    handler: (context: Context, input: Input, invocation: HostCapabilityInvocation) => Output | Promise<Output>,
  ): () => void;
}

interface AgentCapabilityPorts<Context> {
  /** Protected original of the current plugin Action; never read from capability arguments. */
  originalInput?(context: Context, caller?: HostPluginCaller): import("./material-instructions.js").SupplementAuthority | undefined;
  /** Words a page wrote for the person that the Host stamped on this very call. */
  relayedInput?(context: Context, caller?: HostPluginCaller): import("./material-instructions.js").RelayedWords | undefined;
  /** The Agent Host serving this context. */
  agentHost(context: Context): AgentHost;
  /**
   * Start authority for the Plugin making this call: its own Agent Manifest,
   * the directories the Host authorized for it, and its Prompt bodies.
   *
   * May be async: the authorized directory comes from the project catalog,
   * which is opened per call rather than held open.
   */
  authority(context: Context, pluginId: string, caller?: HostPluginCaller): AgentStartAuthority | Promise<AgentStartAuthority>;
  /** The board this context belongs to, used to scope the review queue. */
  projectId(context: Context): string;
  /**
   * After an owner's MCP servers were listed, saved or connected/disconnected: what they offer now may be republished
   * (the Host's action directory follows it), for that owner alone and idempotently. `check` is the call's final authority
   * check, run again right before anything is written. A failure here never undoes the change itself.
   */
  mcpChanged?(context: Context, runtimeId: string, library: AgentMcpLibrary, owner: AgentSkillOwner, check: () => void): void | Promise<void>;
  /** A run as a page hands it to its reader: its capability steps with their titles in the reader's language. */
  readableRun?(context: Context, run: AgentRunView): Promise<AgentRunView>;
  /** Takes back what a step of that round changed without asking (`AgentToolActivity.undos`), as the person, who asked for it: the owner's own undo, once. */
  takeBack?(context: Context, run: AgentRunView, undoId: string, invocation: HostCapabilityInvocation): Promise<AgentStepUndo>;
  /** Answers a question beside a conversation with one call of the configured model; the call's own checks run before it is sent. */
  answerAside?(context: Context, aside: AsideMaterial, means: AsideMeans, invocation: HostCapabilityInvocation): Promise<AgentConversationAskResult>;
}

export function registerAgentHostCapabilities<Context>(
  registrar: AgentCapabilityRegistrar<Context>,
  owners: AgentCapabilityPorts<Context>,
): () => void {
  type Call = { source: Context; invocation: HostCapabilityInvocation };
  const denied = () => agentErrors.session_unknown("Caller does not own the plugin or session", { key: "common.error.invalid" });
  // The Host-issued caller itself, never a copy: the Host knows its own issued callers by identity, so a round's reads as the plugin
  // (`skills:read`, specs/archive/capability-pack §3.1) carry the very one this call was admitted with.
  const pluginFor = (call: Call): (HostPluginCaller & { readonly project_id: string }) | undefined => {
    const caller = call.invocation.plugin;
    if (call.invocation.consumer === "plugin" && !caller) throw denied();
    if (!caller) return undefined;
    caller.assertActive();
    if (!inProject(caller) || caller.project_id !== owners.projectId(call.source)) throw denied();
    return caller;
  };
  const ports = {
    agentHost: (call: Call) => owners.agentHost(call.source),
    readableRun: async (call: Call, run: AgentRunView) => await owners.readableRun?.(call.source, run) ?? run,
    takeBack: async (call: Call, run: AgentRunView, undoId: string) => {
      if (!owners.takeBack) throw agentErrors.capability_unavailable("This Host keeps no undo", { key: "common.error.invalid" });
      await call.invocation.beforeEffect(); call.invocation.assertAuthorityCurrent();
      return owners.takeBack(call.source, run, undoId, call.invocation);
    },
    projectId: (call: Call) => owners.projectId(call.source),
    // After the call's last check, and checked again before anything is written: a cancelled, revoked or stopped call republishes nothing.
    mcpChanged: async (call: Call, runtimeId: string, library: AgentMcpLibrary, owner: AgentSkillOwner) => {
      const check = () => call.invocation.assertAuthorityCurrent();
      await call.invocation.beforeEffect(); check();
      try { await owners.mcpChanged?.(call.source, runtimeId, library, owner, check); }
      catch {
        // The change itself succeeded; whoever follows it catches up on the next list. A call no longer current is refused, though.
        check();
      }
    },
    /** The calling plugin's own start authority: its declarations and grants, never a plugin an input names (R8 rule 1). */
    authority: async (call: Call): Promise<AgentStartAuthority> => {
      const caller = pluginFor(call);
      if (!caller) throw denied();
      const authority = await owners.authority(call.source, caller.plugin_id, caller);
      await call.invocation.beforeEffect(); call.invocation.assertAuthorityCurrent();
      return invocationAuthority(authority, call.invocation, caller);
    },
  };
  const register = <Input, Output>(definition: ActionDefinition<Input, Output>, handler: (call: Call, input: Input) => Output | Promise<Output>) =>
    registrar.register(definition, async (source, input, invocation) => {
      if (!invocation || typeof invocation.beforeEffect !== "function" || typeof invocation.assertAuthorityCurrent !== "function") throw denied();
      // Plugin hooks can run at every await. Validate and execute the same data,
      // even if a hook mutates the original request after its owner was checked.
      const snapshot = structuredClone(input);
      const call = { source, invocation };
      pluginFor(call);
      await invocation.beforeEffect(); invocation.assertAuthorityCurrent();
      const result = await withAgentEffect(owners.agentHost(source), invocation, async () => handler(call, snapshot)); invocation.assertAuthorityCurrent(); return result;
    });
  /** Who a session or round is for: the calling plugin's installation and person, never an input (R8 rule 1). */
  const ownerOf = (call: Call) => {
    const caller = pluginFor(call);
    if (!caller) throw denied();
    return { caller, owner: { project_id: caller.project_id, plugin_id: caller.plugin_id, install_id: caller.install_id, actor_id: caller.actor_id } };
  };
  const assertSessionOwner = (context: Call, owner: AgentSessionView["owner"]) => {
    if (owner?.project_id !== ports.projectId(context)) throw agentErrors.session_unknown("Session not found in this project", { key: "workbench.agent-host.error.session-missing" });
    const caller = pluginFor(context);
    if (caller && (owner.plugin_id !== caller.plugin_id || owner.install_id !== caller.install_id || owner.actor_id !== caller.actor_id)) throw denied();
  };
  const readScopedSession = async (context: Call, session: AgentSessionRef) => {
    const view = await ports.agentHost(context).adapter(session.runtime_id).readSession(session);
    assertSessionOwner(context, view.owner);
    await context.invocation.beforeEffect(); context.invocation.assertAuthorityCurrent();
    return view;
  };
  const requireRun = async (context: Call, session: AgentSessionRef, run: AgentRunRef) => {
    const view = await readScopedSession(context, session);
    if (run.session_id !== session.session_id || !view.runs.some(entry => entry.run_id === run.run_id && entry.session_id === session.session_id)) {
      throw agentErrors.run_unknown("Run not found in this session", { key: "workbench.agent-host.error.run-missing" });
    }
    return view;
  };
  const answerAside = (call: Call, aside: AsideMaterial, means: AsideMeans) => owners.answerAside?.(call.source, aside, means, call.invocation)
    ?? Promise.reject(agentErrors.capability_unavailable("No model answers questions beside a conversation", { key: "common.error.model-required" }));
  const calls: AgentCallPorts<Call> = { ...ports, originalInput: call => owners.originalInput?.(call.source, pluginFor(call)), answerAside, pluginFor, denied, readScopedSession, requireRun };
  const disposers = [
    register(agentHostCapabilities.listActions, async (context, [runtimeId]) => {
      const authority = await ports.authority(context);
      if (!ports.agentHost(context).adapter(runtimeId).descriptor.supports_action_tools || !authority.actions) return [];
      return (await authority.actions(runtimeId)).discover();
    }),
    register(agentHostCapabilities.listRuntimes, (context) => { if (!pluginFor(context)) throw denied(); return ports.agentHost(context).descriptors(); }),
    // Read from the caller's own declarations, which are public Manifest data.
    register(agentHostCapabilities.availableRoles, async (context, [runtimeId]) =>
      ports.agentHost(context).availableRoles(runtimeId, (await ports.authority(context)).manifest)
        .map(role => role.available ? role : { ...role, reason: tryUiText(role.text_key) ?? role.code })),

    register(agentHostCapabilities.createSession, async (context, [runtimeId, input]) => {
      const { owner } = ownerOf(context), authority = await ports.authority(context);
      await context.invocation.beforeEffect(); context.invocation.assertAuthorityCurrent();
      // Only what the contract names reaches the Runtime: a session takes no folder or anything else a caller adds (SSC-15).
      return ports.agentHost(context).createSession(runtimeId, { title: input.title, ...(input.role_id === undefined ? {} : { role_id: input.role_id }), ...(input.session_item === undefined ? {} : { session_item: input.session_item }), ...owner }, authority);
    }),

    ...registerLifecycleActions(register, {
      adapter: (context: Call, runtime: string) => ports.agentHost(context).adapter(runtime),
      caller: pluginFor, assertOwner: assertSessionOwner, denied,
      check: async (context: Call) => { await context.invocation.beforeEffect(); context.invocation.assertAuthorityCurrent(); },
      assertCurrent: (context: Call) => context.invocation.assertAuthorityCurrent(),
      goesOn: async (context: Call, owner, session) => { await ports.agentHost(context).workLifetimes(session.runtime_id)?.resumeSessionWork(owner, session.session_id, { beforeEffect: () => context.invocation.beforeEffect(), assertCurrent: () => context.invocation.assertAuthorityCurrent() }); },
      over: (context: Call, owner, session) => { ports.agentHost(context).dispatches(owner)?.over(session.session_id); },
      endParts: async (context: Call, owner, session) => { await ports.agentHost(context).dispatches(owner)?.end(session.session_id, { beforeEffect: () => context.invocation.beforeEffect(), assertCurrent: () => context.invocation.assertAuthorityCurrent() }); },
    }),
    register(agentHostCapabilities.readFinishedRuns, async (context, [sessions]) => {
      const host = ports.agentHost(context), live = new Set(host.descriptors().map(runtime => runtime.runtime_id));
      const rows = [];
      for (const session of sessions) {
        if (!live.has(session.runtime_id)) continue;
        const view = await readScopedSession(context, session);
        for (const ref of view.runs) {
          await context.invocation.beforeEffect(); context.invocation.assertAuthorityCurrent();
          const run = view.latest_run?.ref.run_id === ref.run_id ? view.latest_run : await host.adapter(session.runtime_id).read(ref);
          if (isTerminalAgentPhase(run.phase) && run.ended_at) rows.push({ ...session, run_id: ref.run_id, phase: run.phase, ended_at: run.ended_at });
        }
      }
      return rows;
    }),
    register(agentHostCapabilities.readSession, async (context, [session]) => {
      const view = await readScopedSession(context, session);
      return view.latest_run ? { ...view, latest_run: await ports.readableRun(context, view.latest_run) } : view;
    }),

    register(agentHostCapabilities.listPendingReviewIds, (context, [sessions]) => {
      const { owner } = ownerOf(context);
      return ports.agentHost(context).reviews.pendingIds(owner, sessions);
    }),

    register(agentHostCapabilities.endSessionWork, async (context, [session]) => {
      const { owner } = ownerOf(context), host = ports.agentHost(context);
      const assertIdle = async () => {
        const view = await readScopedSession(context, session);
        if (view.checkpoint_busy || view.recovery || view.unsettled_write || view.latest_run && !isTerminalAgentPhase(view.latest_run.phase)) {
          throw agentErrors.work_changed("Session still has an active run or an unresolved result", { key: "workbench.agent-host.error.archive-pending" });
        }
      };
      await assertIdle();
      const control = { beforeEffect: assertIdle, assertCurrent: () => context.invocation.assertAuthorityCurrent() };
      await host.dispatches(owner)?.end(session.session_id, control);
      await host.workLifetimes(session.runtime_id)?.endSessionWork(owner, session.session_id, control);
    }),

    register(agentHostCapabilities.readSessionStatuses, async (context, [runtimeId, sessionIds]) => {
      const adapter = ports.agentHost(context).adapter(runtimeId), board = ports.projectId(context), caller = pluginFor(context);
      const one = async (session_id: string) => {
        const session = { runtime_id: runtimeId, session_id };
        try {
          if (adapter.readSessionStatus) {
            const { owner, status } = await adapter.readSessionStatus(session);
            if (owner?.project_id !== board) throw agentErrors.session_unknown("Session not found in this project", { key: "workbench.agent-host.error.session-missing" });
            // The fast path answers the same caller check as a full scoped read.
            if (caller && (owner.plugin_id !== caller.plugin_id || owner.install_id !== caller.install_id
              || owner.actor_id !== caller.actor_id)) throw denied();
            return status;
          }
          const view = await readScopedSession(context, session);
          return { session_id, latest_phase: view.latest_run?.phase ?? null, recovery: Boolean(view.recovery), checkpoint_busy: view.checkpoint_busy === true };
        } catch (error) {
          const code = error instanceof ActionError ? error.code : "actions.execution_failed";
          const text_key = error instanceof ActionError && error.text_key ? error.text_key : "workbench.agent-host.error.session-unreadable";
          const args = error instanceof ActionError ? error.text_args : undefined;
          return { session_id, code, text_key, ...(args && { text_args: args }), error: tryUiText(text_key, args) ?? code };
        }
      };
      // A directory may hold any number of sessions: they are read some at a time, never all at once.
      const answered: Awaited<ReturnType<typeof one>>[] = [];
      for (let at = 0; at < sessionIds.length; at += STATUS_BATCH) answered.push(...await Promise.all(sessionIds.slice(at, at + STATUS_BATCH).map(one)));
      return answered;
    }),

    register(agentHostCapabilities.listSessions, async (context, [runtimeId]) => {
      const { owner } = ownerOf(context), adapter = ports.agentHost(context).adapter(runtimeId);
      if (!adapter.sessionsOf) throw agentErrors.capability_unavailable("Runtime keeps no list of sessions", { key: "common.error.invalid" });
      const { sessions, damaged } = await adapter.sessionsOf(owner), own = new Set(sessions.map(one => one.session_id)), scene = ports.agentHost(context).dispatches(owner), waiting = new Map(await Promise.all((await adapter.collaboration?.read(owner.project_id) ?? []).filter(view => own.has(view.session_id)).map(async view => [view.session_id, await scene?.seen(view) ?? view] as const)));
      const unread = (error: unknown) => tryUiText(error instanceof ActionError && error.text_key ? error.text_key : "workbench.agent-host.error.session-unreadable", error instanceof ActionError ? error.text_args : undefined) ?? "Session cannot be read";
      const listed = await Promise.all(sessions.map(async ({ owner: _own, ...one }): Promise<AgentSessionListed> => {
        if ("unreadable" in one) return { session_id: one.session_id, title: "", state: null, error: unread(one.unreadable), changed_at: one.changed_at };
        const session = { runtime_id: runtimeId, session_id: one.session_id };
        try {
          const { status: { latest_phase, recovery } } = adapter.readSessionStatus ? await adapter.readSessionStatus(session) : await adapter.readSession(session).then(view => ({ status: { latest_phase: view.latest_run?.phase ?? null, recovery: Boolean(view.recovery) } }));
          const seen = waiting.get(one.session_id), wait = openWaits(seen).find(view => !queuedByPerson(view.wait));
          return { ...one, state: standing(latest_phase, recovery, wait && { held: heldForPerson(wait) || seen?.asks_approval === true || seen?.asks !== undefined }) };
        } catch (error) { return { ...one, state: null, error: unread(error) }; }
      }));
      await context.invocation.beforeEffect(); context.invocation.assertAuthorityCurrent();
      return { sessions: listed, ...(damaged ? { incomplete: true as const } : {}) };
    }),

    // The round is the caller's, in a session that is the caller's (readScopedSession), on the runtime that session is on.
    register(agentHostCapabilities.startRun, async (context, [runtimeId, input]) => {
      const { owner } = ownerOf(context);
      if (runtimeId !== input.session.runtime_id) throw agentErrors.session_unknown("Run and session runtimes differ", { key: "common.error.invalid" });
      const authority = working(await ports.authority(context));
      await readScopedSession(context, input.session);
      // A plugin's conversation has what the space has (decision 118), unless its caller says which actions the round is held to.
      const { action_gateway = input.action_tools === undefined && Boolean(authority.actions && ports.agentHost(context).adapter(runtimeId).descriptor.supports_action_tools) } = input;
      return ports.agentHost(context).start(runtimeId, { ...input, ...owner, action_gateway }, authority);
    }),
    // Picks a plugin carries for a later round, read now as that plugin reads them (the readers its start would get, never wider).
    register(agentHostCapabilities.checkMaterials, async (context, input) => {
      const authority = await ports.authority(context);
      // It ends with the plugin and with the call that asked for it.
      const signals = [authority.revocationSignal, context.invocation.signal].filter((signal): signal is AbortSignal => signal !== undefined);
      return checkPickedMaterials(input, authority.materialReaders, signals.length > 1 ? AbortSignal.any(signals) : signals[0]);
    }),

    ...registerConversationActions(register, calls),
    ...registerLibraryActions(register, calls),
    ...registerRunActions(register, calls),
    ...registerMessageActions(register, calls),
    // What this project's sessions wait for and how they go on, and what a plugin tells one of their rounds (session-actions).
    ...registerSessionActions(register, { pluginFor, byPerson: async call => personAsks(call) || personAsks(call, await ports.authority(call)), seen: async (call, view) => await ports.agentHost(call).dispatches(ownerOf(call).owner)?.seen(view) ?? view, originalInput: call => owners.originalInput?.(call.source, pluginFor(call)), relayedInput: call => owners.relayedInput?.(call.source, pluginFor(call)), adapter: (call, runtimeId) => ports.agentHost(call).adapter(runtimeId), projectId: ports.projectId, requireRun,
      goOnNow: async (call, session, from) => {
        const host = ports.agentHost(call), { owner } = ownerOf(call), authority = working(await ports.authority(call));
        // What was handed to a role goes on under what it was handed with, and no other way (S-agent-handout).
        return await host.dispatches(owner)?.carries(session.session_id) ? undefined : goOnNow(host, session, from, owner, authority);
      },
      ownsSession: (call, session) => readScopedSession(call, session).then(() => true, () => false), actions: async (call, runtimeId, session) => { const authority = await ports.authority(call); return authority.actions ? authority.actions(runtimeId, { session }) : undefined; } }),
    ...registerRecoveryActions(register, calls),
  ];
  return () => {
    for (const dispose of disposers) dispose();
  };
}

/** Canonical lifecycle never restores Run controls or loads transcript history for an owner check. */
function registerLifecycleActions<Context>(register: <Input, Output>(definition: ActionDefinition<Input, Output>,
  handler: (context: Context, input: Input) => Output | Promise<Output>) => () => void, ports: {
  adapter(context: Context, runtime: string): import("@molis-ai/molis-work-contracts/services/agent-host").AgentRuntimeAdapter;
  caller(context: Context): HostPluginCaller | undefined;
  assertOwner(context: Context, owner: AgentSessionView["owner"]): void;
  denied(): Error; check(context: Context): Promise<void>; assertCurrent(context: Context): void;
  /** What the conversation handed out and is not done ends before it is put away, whichever plugin's it is. */
  endParts(context: Context, owner: AgentSessionView["owner"], session: AgentSessionRef): Promise<void>;
  /** Its owner brings it back: what ended with the archive goes on. */
  goesOn(context: Context, owner: AgentSessionView["owner"], session: AgentSessionRef): Promise<void>;
  /** It was put away: nothing of it is told as still standing. */
  over(context: Context, owner: AgentSessionView["owner"], session: AgentSessionRef): void;
}) {
  const operations = [["read", agentHostCapabilities.readSessionLifecycle], ["archive", agentHostCapabilities.archiveSession],
    ["unarchive", agentHostCapabilities.unarchiveSession]] as const;
  const lifecycle = operations.map(([command, definition]) => register(definition, async (context, [session]) => {
    if (!ports.caller(context)) throw ports.denied();
    const adapter = ports.adapter(context, session.runtime_id), capability = adapter.sessionLifecycle;
    if (!capability || !adapter.withEffect) throw agentErrors.capability_unavailable("Runtime does not support session lifecycle changes", { key: "common.error.invalid" });
    const current = await capability.read(session); ports.assertOwner(context, current.owner);
    await ports.check(context);
    if (command === "archive") await ports.endParts(context, current.owner, session);
    // Before the session itself comes back: one brought back whose work stayed ended could never go on, and nobody would ask again.
    if (command === "unarchive") await ports.goesOn(context, current.owner, session);
    if (command !== "read") await capability[command](session);
    if (command === "archive") ports.over(context, current.owner, session);
    const result = await capability.read(session);
    ports.assertOwner(context, result.owner); ports.assertCurrent(context);
    return result.view;
  }));
  // Ending and deleting a conversation: its owner only; the round stops before any cell is cancelled.
  const conversation = ([["end", agentHostCapabilities.endConversation], ["remove", agentHostCapabilities.removeConversation]] as const)
    .map(([command, definition]) => register(definition, async (context, [session]) => {
      if (!ports.caller(context)) throw ports.denied();
      const capability = ports.adapter(context, session.runtime_id).sessionLifecycle;
      if (!capability) throw agentErrors.capability_unavailable("Runtime has no conversation board", { key: "common.error.invalid" });
      const { owner } = await capability.read(session); ports.assertOwner(context, owner);
      await ports.check(context);
      await ports.endParts(context, owner, session);
      const ended = await capability[command](session);
      ports.over(context, owner, session);
      return ended;
    }));
  return [...lifecycle, ...conversation];
}

/** A caller issued for a project, not the Home. */
const inProject = (caller: HostPluginCaller): caller is HostPluginCaller & { readonly project_id: string } => caller.project_id !== null;

/** The same for what has the plugin's AI work: the person lets it, asked in the step that hands it over. A stop is never refused for a right that was taken away. */
const working = (authority: AgentStartAuthority): AgentStartAuthority => ({ ...authority,
  assertBeforeStart: () => { requireSynchronous(authority.assertBeforeStart?.(), "Final authorization check must be synchronous"); authority.assertMayStart?.(); } });

function invocationAuthority({ nobody_there, ...authority }: AgentStartAuthority, invocation: HostCapabilityInvocation, caller?: HostPluginCaller): AgentStartAuthority {
  // A Host whose authority carries a revocation signal decides how the caller's stop reaches the round (it already follows the caller);
  // without one, the caller's own stop ends it.
  const revocationSignal = authority.revocationSignal ?? caller?.signal;
  return { ...authority,
    // The person has the plugin's page open, and it asks.
    ...(nobody_there && !invocation.from_page ? { nobody_there } : {}),
    ...(revocationSignal ? { revocationSignal } : {}),
    beforeStart: async () => { await authority.beforeStart?.(); await invocation.beforeEffect(); },
    assertBeforeStart: () => { requireSynchronous(authority.assertBeforeStart?.(), "Final authorization check must be synchronous"); invocation.assertAuthorityCurrent(); },
    assertBeforeDispatch: () => { caller?.assertActive(); requireSynchronous(authority.assertBeforeDispatch?.(), "Final authorization check must be synchronous"); },
    beforeDispatch: async () => {
      caller?.assertActive();
      const fence = await authority.beforeDispatch?.();
      caller?.assertActive();
      return () => { caller?.assertActive(); requireSynchronous(fence?.(), "Final dispatch check must be synchronous"); caller?.assertActive(); };
    },
  };
}
