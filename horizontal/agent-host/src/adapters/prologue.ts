import { refusalWords } from "./prologue-refusals.js";
import { queuedAnswerFor } from "@molis-ai/molis-work-contracts/services/agent-inputs";
import { agentErrors } from "../errors.js";
import { BUSINESS_HOST_TOOLS, BUSINESS_SUBAGENT_HOST_TOOLS } from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import { requireSynchronous } from "@molis-ai/molis-work-contracts/platform/actions";
import { isTerminalAgentPhase, isTerminalOrReconcilingAgentPhase, parseAgentRunBudget } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { AgentPendingQuestion } from "@molis-ai/molis-work-contracts/services/agent-interaction";
import type {
  AgentMcpLibrary,
  AgentCommandOutput,
  AgentCommandOutputRef,
  AgentCreateSessionRequest,
  AgentRunControl,
  AgentRunHandle,
  AgentRunRef,
  AgentRunView,
  AgentRuntimeAdapter,
  AgentRuntimeDescriptor,
  AgentRuntimeHealth,
  AgentSessionRef,
  AgentSessionView,
  AgentSessionStatus,
  AgentStartRequest,
  AgentStartExecution,
} from "@molis-ai/molis-work-contracts/services/agent-host";

import { freezeExecutionPlan } from "../execution-plan.js";
import { assertSessionCreation } from "./prologue-frozen.js";
import { switchRunModel } from "./prologue-model-switch.js";
import { controlFailure } from "./prologue-control-errors.js";
import { PrologueMemoryUsage } from "./prologue-memory-usage.js";
import { restorePrologueRun } from "./prologue-restored-session.js";
import { readSupplementaryInput } from "./prologue-original-inputs.js";
import { inputsPort } from "./prologue-inputs.js";
import { applyToolFailures, replaceActivity, settleProloguePending } from "./prologue-stream.js";
import { guardedCheckpoints, guardedRecovery, guardedSubagents, prologueDescriptor, PROLOGUE_RUNTIME_ID } from "./prologue-adapter-capabilities.js";
import type { PrologueAdapterOptions, PrologueAdapterPorts, PrologueRuntimePort } from "./prologue-ports.js";
import { applyUnknownCommandOutcomes } from "./prologue-plan-progress.js";
import { clearNotifyTimer, PrologueRunStore } from "./prologue-run-store.js";
import { startPrologueRun } from "./prologue-run-start.js";
import { commandEndOf } from "./prologue-command-end.js";

export { PROLOGUE_RUNTIME_ID } from "./prologue-adapter-capabilities.js";
export type {
  PrologueAdapterOptions,
  PrologueAdapterPorts,
  PrologueControlPort,
  PrologueModelConfiguration,
  PrologueRestoredSession,
  PrologueRunPort,
  PrologueRunTiming,
  PrologueRuntimePort,
  PrologueStartInput,
} from "./prologue-ports.js";

async function readOpenStepCounts(
  readStepBoard: PrologueRuntimePort["readStepBoard"],
  planned: AgentRunRef | undefined,
): Promise<AgentSessionStatus["steps"]> {
  if (!planned || !readStepBoard) return undefined;
  try {
    const board = await readStepBoard(planned);
    const open = board && !board.terminal
      ? board.nodes.filter(node => !node.scope_removed && (node.unknown_outcome || !["succeeded", "failed", "cancelled"].includes(node.state)))
      : [];
    const count = (kind: string) => open.filter(node => node.owner?.kind === kind).length;
    return open.length ? { mine: count("person"), subtasks: count("subtask"), unowned: count("none") } : undefined;
  } catch {
    return undefined;
  }
}

async function hydrateCommandReceipts(
  readCommandOutput: PrologueRuntimePort["readCommandOutput"],
  run: AgentRunRef,
  view: AgentRunView,
): Promise<void> {
  if (!readCommandOutput || !view.command_outputs?.length) return;
  const knownOutputs = new Set(view.command_outputs.map(ref => ref.call_id));
  await Promise.all([...view.activity].map(async item => {
    if ((item.name !== "start-command" && item.name !== "run-command") || item.state !== "completed" || !knownOutputs.has(item.call_id) || item.command_end !== undefined) return;
    try {
      const receipt = await readCommandOutput(run.session_id, { run_id: run.run_id, call_id: item.call_id });
      replaceActivity(view.activity, item, { command_end: commandEndOf(receipt) });
    } catch {
      // Receipt unreadable stays unknown; never synthesize success.
    }
  }));
}

/**
 * The only seam to Prologue.
 *
 * The ports (prologue-ports.ts) are what this adapter needs, not a mirror of the
 * SDK: the SDK's own shapes stay in the composition file, so this logic is
 * testable without a model, a network or a disk.
 *
 * Model, endpoint and credentials are Host facts supplied through ports. Role
 * and prompts arrive already frozen by the Host. This adapter invents neither.
 * The sessions and runs it holds are in its store (prologue-run-store.ts); a
 * round starts in prologue-run-start.ts.
 */
export class PrologueAgentAdapter implements AgentRuntimeAdapter {
  readonly subagents?: import("@molis-ai/molis-work-contracts/services/agent-host").AgentSubagentsCapability;
  readonly projectBoard?: import("@molis-ai/molis-work-contracts/services/agent-host").AgentProjectBoardCapability;
  readonly messages?: import("@molis-ai/molis-work-contracts/services/agent-host").AgentSessionMessagesCapability;
  readonly collaboration?: import("@molis-ai/molis-work-contracts/services/agent-collaboration").AgentCollaborationPort;
  readonly background?: import("@molis-ai/molis-work-contracts/services/agent-host").AgentBackgroundCapability;
  readonly conversationBoard?: import("@molis-ai/molis-work-contracts/services/agent-host").AgentConversationBoardCapability;
  readonly inputs: NonNullable<AgentRuntimeAdapter["inputs"]> = {
    notify: (input, control) => {
      if (!this.#runtime.sessions.notify) throw agentErrors.capability_unavailable("Session notifications unavailable", { key: "common.error.invalid" });
      return this.#runtime.sessions.notify(input, control);
    },
    findByKey: async (sessionId, key) => {
      const id = await this.#runtime.sessions.inputIdByKey?.(sessionId, key);
      return id ? this.inputs.read!({ session_id: sessionId, input_id: id }) : undefined;
    },
    ...inputsPort(async run => { await this.read(run); const record = this.#store.requireRun(run.run_id); return { ended: isTerminalAgentPhase(record.view.phase), control: record.control, turns: record.view.turns }; }, () => {
      const queue = this.#runtime.queue;
      return queue && { add: queue.add.bind(queue),
        withdraw: (session, input) => this.#store.withQueuedInput(session, input, "withdraw", () => queue.withdraw(session, input)) };
    }, runId => this.#store.publish(runId),
      (session, identity, facts, check) => {
        if (!this.#runtime.sessions.stageSupplement) throw agentErrors.capability_unavailable("Supplement provenance storage unavailable", { key: "common.error.invalid" });
        return this.#runtime.sessions.stageSupplement(session, identity, facts, check);
      }),
    read: (ref: import("@molis-ai/molis-work-contracts/services/agent-inputs").AgentInputRef) => readSupplementaryInput(ref, {
      locate: async input => this.#runtime.sessions.locateInput?.(input.session_id, input.input_id),
      latest: async id => this.#store.sessions.get(id)?.runs.at(-1) ?? (await this.#runtime.sessions.readStatus?.(id))?.latest?.ref,
      read: run => this.read(run),
    }),
  };
  readonly sessionLifecycle?: AgentRuntimeAdapter["sessionLifecycle"];
  readonly descriptor: AgentRuntimeDescriptor;
  readonly mcpLibrary?: AgentMcpLibrary;
  readonly recovery?: import("@molis-ai/molis-work-contracts/services/agent-host").AgentRecoveryCapability;
  readonly schedule?: import("@molis-ai/molis-work-contracts/services/agent-host").AgentScheduleCapability;
  readonly memory?: import("@molis-ai/molis-work-contracts/services/agent-host").AgentMemoryCapability;
  readonly checkpoints?: import("@molis-ai/molis-work-contracts/services/agent-host").AgentCheckpointsCapability;
  readonly #runtime: PrologueRuntimePort;
  readonly #ports: PrologueAdapterPorts;
  readonly #store: PrologueRunStore;
  readonly #memoryUsage: PrologueMemoryUsage;
  readonly #answerPending: PrologueAdapterOptions["answerPending"];
  readonly #detachApprovalAnswers: (() => void) | undefined;

  constructor(options: PrologueAdapterOptions) {
    const runtime = options.runtime;
    this.#runtime = runtime;
    this.#ports = options;
    this.#memoryUsage = new PrologueMemoryUsage(options.memoryUsage);
    this.#store = new PrologueRunStore(runtime, options.now ?? (() => new Date()), options.approvals, this.#memoryUsage);
    if (runtime.sessions.lifecycle) this.sessionLifecycle = runtime.sessions.lifecycle;
    if (runtime.projectBoard) this.projectBoard = runtime.projectBoard;
    if (runtime.messages) this.messages = runtime.messages;
    // A plan change goes through the adapter, which knows which round's graph may still change.
    if (runtime.collaboration) this.collaboration = { ...runtime.collaboration, revise: (run, amendment, actor) => this.#revise(run, amendment, actor) };
    if (runtime.background) this.background = runtime.background;
    if (runtime.conversationBoard) this.conversationBoard = this.#boards(runtime.conversationBoard);
    if (runtime.schedule) this.schedule = runtime.schedule;
    if (runtime.memory) this.memory = runtime.memory;
    if (runtime.subagents) this.subagents = guardedSubagents(runtime.subagents, run => this.read(run), this.#store);
    if (runtime.recovery) this.recovery = guardedRecovery(this.#store, runtime, runtime.recovery);
    if (runtime.checkpoints) this.checkpoints = guardedCheckpoints(this.#store, runtime.checkpoints);
    this.mcpLibrary = runtime.mcpLibrary;
    this.#answerPending = options.answerPending;
    this.#detachApprovalAnswers = options.approvals?.subscribeAnswered((run, pendingId) => {
      const record = this.#store.runs.get(run.run_id);
      if (record?.view.ref.session_id === run.session_id && settleProloguePending(record.state, pendingId)) this.#store.publish(run.run_id);
    });
    this.descriptor = prologueDescriptor(options);
  }

  async health(): Promise<AgentRuntimeHealth> {
    const configuration = await this.#ports.modelConfiguration();
    if (configuration === null) {
      return {
        ok: false,
        status: "needs_setup",
        message: refusalWords("common.error.model-required"),
        action: refusalWords("common.recovery.open-model-settings"),
      };
    }
    return { ok: true, status: "ready", message: `已配置 ${configuration.model}` };
  }

  async createSession(input: AgentCreateSessionRequest, execution?: AgentStartExecution): Promise<AgentSessionRef> {
    assertSessionCreation(input, this.#runtime.workspaceNone, this.descriptor.supports_workspace_business);
    await execution?.beforeStart?.(); requireSynchronous(execution?.assertBeforeStart?.(), "Final authorization check must be synchronous");
    const session = await this.#runtime.sessions.create(input, execution);
    this.#store.rememberSession(session.ref.id, { title: input.title, workspace: input.workspace ?? "required", runs: [], owner: { project_id: input.project_id, plugin_id: input.plugin_id, install_id: input.install_id, actor_id: input.actor_id } });
    return { session_id: session.ref.id, runtime_id: PROLOGUE_RUNTIME_ID };
  }

  async readSession(session: AgentSessionRef): Promise<AgentSessionView> {
    const record = await this.#store.loadSession(session.session_id);
    const latest = record.runs.at(-1), view = latest ? structuredClone(this.#store.current(this.#store.requireRun(latest.run_id))) : null;
    // Read only while no round is live (ended, or stopped for checking): what a live round takes is its own (specs/ai-input-receipts D31).
    const queued = view && !isTerminalOrReconcilingAgentPhase(view.phase) ? undefined : await this.#runtime.sessions.queued?.(session.session_id);
    return {
      session: { ...session }, owner: { ...record.owner }, workspace: record.workspace, title: record.title,
      runs: record.runs.map((ref) => ({ ...ref })),
      checkpoint_busy: this.#runtime.checkpoints?.busy?.(session) ?? false,
      latest_run: view,
      ...(record.recovery ? { recovery: { ...record.recovery } } : {}), ...(queued ? { queued_inputs: queued } : {}),
    };
  }

  async readOriginalInput(ref: Parameters<NonNullable<AgentRuntimeAdapter["readOriginalInput"]>>[0]) {
    return this.#runtime.sessions.readOriginalInput?.({ ...ref });
  }

  async readSessionStatus(session: AgentSessionRef): Promise<{ owner: AgentSessionView["owner"]; status: AgentSessionStatus }> {
    let projected: Awaited<ReturnType<NonNullable<PrologueRuntimePort["sessions"]["readStatus"]>>>;
    if (!this.#store.sessions.has(session.session_id) && this.#runtime.sessions.readStatus) {
      // A detail restore already under way must win over a second cold projection.
      const restoring = this.#store.restoring(session.session_id);
      if (restoring) await restoring;
      else {
        const saved = await this.#runtime.sessions.readStatus(session.session_id);
        if (!saved) { this.#store.requireSession(session.session_id); throw agentErrors.session_unknown("Session not found", { key: "workbench.prologue.error.session-missing" }); }
        // A start/detail read may have completed while the SDK reads were in flight.
        if (!this.#store.sessions.has(session.session_id)) projected = saved;
      }
    }
    const record = projected ? undefined : await this.#store.loadSession(session.session_id);
    const latest = record?.runs.at(-1);
    const planned = record ? [...record.runs].reverse().find(ref => this.#store.requireRun(ref.run_id).view.frozen.execution_plan) : projected?.planned;
    // Who holds the unfinished steps of the latest planned round: a directory shows what waits on the person.
    const steps = await readOpenStepCounts(record ? async ref => (await this.read(ref)).step_board : this.#runtime.readStepBoard, planned);
    // A live run may end while the step graph is being read; sample its phase at return.
    const facts = record ?? projected!;
    const phase = record ? (latest ? this.#store.requireRun(latest.run_id).view.phase : null)
      : (projected!.latest ? restorePrologueRun(projected!.latest, waiting => this.#runtime.unexecutedApprovalCall?.(projected!.latest!.ref, waiting)).phase : null);
    return { owner: { ...facts.owner }, status: { session_id: session.session_id, latest_phase: phase,
      recovery: Boolean(facts.recovery), checkpoint_busy: this.#runtime.checkpoints?.busy?.(session) ?? false,
      ...(steps && (steps.mine || steps.subtasks || steps.unowned) ? { steps } : {}) } };
  }

  sessionTransitionPending(session: AgentSessionRef): boolean {
    return this.#store.startingSessions.has(session.session_id);
  }

  async start(request: AgentStartRequest, execution?: AgentStartExecution): Promise<AgentRunHandle> {
    request = { ...request, budget: parseAgentRunBudget(request.budget),
      ...(request.original_input ? { original_input: structuredClone(request.original_input) } : {}),
      ...(request.resume_answer ? { resume_answer: structuredClone(request.resume_answer) } : {}),
      ...(request.continued_from ? { continued_from: structuredClone(request.continued_from) } : {}) };
    request = { ...request, execution_plan: freezeExecutionPlan(request), text_materials: structuredClone(request.text_materials ?? []) };
    const session = await this.#store.loadSession(request.session.session_id);
    if (session.workspace !== (request.workspace ?? "required") || request.role?.workspace === "none" && request.workspace !== "none"
      || request.role?.workspace === "business" && request.workspace !== "business") {
      throw agentErrors.session_unknown("Cannot change a session's original workspace mode", { key: "common.error.invalid" });
    }
    if (request.workspace === "none" && (!this.#runtime.workspaceNone || request.role?.workspace !== "none" || request.directory !== undefined
      || request.role.execution !== "read-only" || request.role.host_tools.length || request.role.actions?.tools.length || request.role.subagents?.length
      || request.action_tools?.length || request.mcp_tools?.length || request.mcp_sources?.length || request.skills?.length || request.execution_plan || request.subagent_workspaces?.length)) {
      throw agentErrors.capability_unavailable("Workspace-free sessions require frozen tool-free inference", { key: "common.error.invalid" });
    }
    // Business work: no directory, the Host's frozen actions and root-free tools only; nothing file- or child-shaped.
    if (request.workspace === "business" && (!this.descriptor.supports_workspace_business || request.role?.workspace !== "business" || request.directory !== undefined
      || !["read-only", "operate"].includes(request.role.execution) || request.role.host_tools.some(tool => !([...BUSINESS_HOST_TOOLS, ...(request.role?.subagents?.length ? BUSINESS_SUBAGENT_HOST_TOOLS : [])] as readonly string[]).includes(tool))
      || request.role.subagent_workspaces?.length || request.mcp_tools?.length || request.mcp_sources?.length
      || request.execution_plan || request.subagent_workspaces?.length)) {
      throw agentErrors.capability_unavailable("Business session requested tools outside its frozen selection", { key: "common.error.invalid" });
    }
    if (session.recovery) throw agentErrors.session_busy("Restored session requires attention", { key: "workbench.prologue.error.session-recovery" });
    if (this.#runtime.checkpoints?.busy?.(request.session) || this.#store.startingSessions.has(request.session.session_id)
      || !this.#store.latestEnded(session)) {
      throw agentErrors.session_busy("Previous round is still running or saving", { key: "workbench.prologue.error.session-busy" });
    }
    return this.#store.withSessionHeld(request.session.session_id, async () => {
      if (request.resume_answer) {
        const expected = request.resume_answer, current = await this.readSession(request.session);
        if (!expected.run_id || !expected.pending_id || !expected.queued_input_id || current.latest_run?.ref.run_id !== expected.run_id
          || !isTerminalAgentPhase(current.latest_run.phase)
          || queuedAnswerFor(current.queued_inputs, expected.run_id, expected.pending_id)?.input_id !== expected.queued_input_id) throw agentErrors.input_not_queued("Accepted answer is no longer queued on this run", { key: "workbench.prologue.error.answer-unqueued" });
        // A normal answer starts the next session turn with its other waiting inputs. A narrow subtask
        // continuation can consume only the indicated answer, even if more inputs have arrived by now.
        if (request.queued !== "carry") request = { ...request, queued: [expected.queued_input_id] };
      }
      try { return await startPrologueRun({ runtime: this.#runtime, ports: this.#ports, descriptor: this.descriptor, store: this.#store, read: run => this.read(run) }, request, session, execution); }
      catch (error) {
        // A durable start intent may exist even when no handle was returned.
        if (this.#runtime.sessions.restore) this.#store.invalidateSession(request.session.session_id);
        throw error;
      }
    }, request.resume_answer?.queued_input_id);
  }

  async read(run: AgentRunRef): Promise<AgentRunView> {
    const session = await this.#store.loadSession(run.session_id);
    if (!session.runs.some(item => item.run_id === run.run_id)) throw agentErrors.run_unknown("Run does not belong to this session", { key: "common.error.invalid" });
    const record = this.#store.requireRun(run.run_id);
    await this.#memoryUsage.record(record, session.owner);
    // A read hands its caller a view of its own; listeners share the frozen published one (`observe`).
    const view = structuredClone(this.#store.current(record));
    await hydrateCommandReceipts(this.#runtime.readCommandOutput, run, view);
    if (this.#runtime.readToolFailures) {
      const records = await this.#runtime.readToolFailures(run).catch(() => undefined);
      if (records) applyToolFailures(view.activity, records);
    }
    if (view.frozen.execution_plan) {
      try {
        view.step_board = await this.#runtime.readStepBoard?.(run);
        if (!view.step_board) throw new Error("Original step board unavailable");
        view.step_board = applyUnknownCommandOutcomes(view, view.step_board);
      } catch { view.step_board_error = refusalWords("workbench.prologue.error.steps-unreadable"); }
    }
    if (this.#runtime.readPendingQuestion) {
      view.awaiting_input = (await Promise.all(view.awaiting_input.map(async (question): Promise<AgentPendingQuestion | null> => {
        try {
          if (question.pending_revision === undefined) throw new Error("Historical question has no revision");
          const original = await this.#runtime.readPendingQuestion!(run, question.pending_id, question.pending_revision);
          return original === null ? null : { ...original, sequence: question.sequence };
        } catch {
          return { ...question, answerable: false, unavailable_code: "unreadable" as const };
        }
      }))).filter((question): question is AgentPendingQuestion => question !== null);
    }
    return view;
  }

  /**
   * The task board of a conversation (91-2T), with what the board itself cannot say: a task whose round is asking the person a
   * question or for approval is the person's. Following it listens to those rounds too, and calls back when which of them ask
   * changes, not on every change of theirs, so a streaming reply does not resend the board.
   */
  #boards(port: NonNullable<PrologueRuntimePort["conversationBoard"]>): import("@molis-ai/molis-work-contracts/services/agent-host").AgentConversationBoardCapability {
    type View = import("@molis-ai/molis-work-contracts/services/agent-host").AgentConversationBoardView;
    const asking = (run: string | undefined) => {
      const record = run === undefined ? undefined : this.#store.runs.get(run);
      return Boolean(record && !isTerminalAgentPhase(record.view.phase) && (record.state.awaiting_input.length || record.state.awaiting_approval.length));
    };
    const shown = (view: View): View => view.tasks.some(task => task.state === "running" && asking(task.attempt?.run_id))
      ? { ...view, tasks: view.tasks.map(task => task.state === "running" && asking(task.attempt?.run_id) ? { ...task, state: "waiting" } : task) } : view;
    return {
      read: async session => shown(await port.read(session.session_id)),
      observe: (session, listener, failed) => {
        let base: View | undefined, asked = "";
        const rounds = new Map<string, () => void>();
        const send = () => { if (!base) return; const view = shown(base); asked = askingOf(view); listener(view); };
        const askingOf = (view: View) => view.tasks.filter(task => task.state === "waiting" && task.attempt?.run_id).map(task => task.attempt!.run_id).join(" ");
        const changed = () => { if (base && askingOf(shown(base)) !== asked) send(); };
        const followRounds = (view: View) => {
          const wanted = new Set(view.tasks.flatMap(task => task.state === "running" && task.attempt?.run_id && this.#store.runs.has(task.attempt.run_id) ? [task.attempt.run_id] : []));
          for (const [run, stop] of rounds) if (!wanted.has(run)) { stop(); rounds.delete(run); }
          for (const run of wanted) if (!rounds.has(run)) rounds.set(run, this.observe({ session_id: this.#store.runs.get(run)!.view.ref.session_id, run_id: run }, changed));
        };
        // A board that could not be read is not sent again as current when a round starts or stops asking.
        const stop = port.watch(session.session_id, view => { base = view; send(); followRounds(view); }, error => { base = undefined; failed(error); });
        return () => { stop(); for (const off of rounds.values()) off(); rounds.clear(); };
      },
    };
  }

  observe(run: AgentRunRef, listener: (view: AgentRunView) => void): () => void {
    const record = this.#store.requireRun(run.run_id);
    record.listeners.add(listener);
    listener(this.#store.current(record));
    return () => {
      record.listeners.delete(listener);
      if (record.listeners.size === 0) clearNotifyTimer(record);
    };
  }

  /**
   * A person adjusts a plan graph while its round runs, or between rounds while the graph is unfinished and belongs to
   * the session's latest plan round (later rounds, if any, were only conversation and have ended): "继续计划" carries on
   * from that same graph, so a blocked step is decided (or a step skipped or added) before the plan continues. An
   * earlier plan's graph, or a finished one, stays the record it was.
   */
  async #revise(run: AgentRunRef, amendment: import("@molis-ai/molis-work-contracts/services/agent-host").AgentStepAmendment, actorId: string) {
    const current = await this.read(run);
    if (isTerminalAgentPhase(current.phase)) {
      const record = await this.#store.loadSession(run.session_id);
      const at = record.runs.findIndex(entry => entry.run_id === run.run_id);
      const later = record.runs.slice(at + 1).map(entry => this.#store.requireRun(entry.run_id).view);
      if (later.some(view => view.frozen.execution_plan || !isTerminalAgentPhase(view.phase))) throw agentErrors.session_busy("A newer plan or active run prevents editing", { key: "workbench.prologue.error.plan-superseded" });
      if (!current.step_board || current.step_board.terminal) throw agentErrors.session_busy("Plan board has ended", { key: "workbench.prologue.error.plan-ended" });
    }
    await this.#runtime.collaboration!.revise(run, amendment, actorId, () => this.#store.requireRun(run.run_id).state.turns);
    const updated = await this.read(run);
    if (!updated.step_board) throw agentErrors.collaboration_unknown("Updated plan board unavailable", { key: "workbench.prologue.error.steps-unreadable" });
    return updated.step_board;
  }

  async control(run: AgentRunRef, control: AgentRunControl): Promise<void> {
    try {
      await this.read(run);
      const record = this.#store.requireRun(run.run_id);
      switch (control.kind) {
        case "stop":
          await record.control.stop("stopped");
          break;
        case "cancel":
          await record.control.stop("cancelled");
          break;
        case "pause":
          record.control.pause();
          break;
        case "resume":
          record.control.resume();
          break;
        case "switch-model":
          await switchRunModel({ record, selection: control, configure: this.#ports.modelConfiguration, defaultWindow: this.#runtime.defaultContextWindowTokens,
            requested: model => { record.state.model_requested = model; record.state.model_requested_provider = control.provider_id; } });
          break;
        case "answer": {
          const answer = this.#answerPending;
          if (answer === undefined) throw agentErrors.capability_unavailable("Answer channel unavailable", { key: "workbench.agent-question-card.this-question-cannot-be-answered-right-now" });
          const question = record.state.awaiting_input.find(item => item.pending_id === control.pending_id);
          if (!question || isTerminalAgentPhase(record.view.phase) || question.pending_revision !== control.pending_revision) {
            throw agentErrors.pending_not_open("Question is not pending on this run", { key: "workbench.prologue.error.question-inactive" });
          }
          // The Run owns whether the question is closed; drop it from the view only after the execution owner accepted the
          // answer. A parked Run ended with it: the session is read again, its next round no longer waits for checking.
          if (await answer(run, control) === "queued") await this.#store.reloadSession(run.session_id);
          else settleProloguePending(record.state, control.pending_id);
          break;
        }
      }
      this.#store.publish(run.run_id);
    } catch (error) { throw controlFailure(error); }
  }

  async readWriteChecks(session: AgentSessionRef, runId: string, writeIds: string[]) {
    const record = await this.#store.loadSession(session.session_id);
    if (!record.runs.some(run => run.run_id === runId)) throw agentErrors.run_unknown("Run does not belong to this session", { key: "common.error.invalid" });
    if (!this.#runtime.readWriteChecks) throw agentErrors.capability_unavailable("Write check receipts unavailable", { key: "common.error.invalid" });
    return this.#runtime.readWriteChecks(session.session_id, runId, writeIds);
  }

  async readCommandOutput(
    session: AgentSessionRef,
    ref: AgentCommandOutputRef,
  ): Promise<AgentCommandOutput> {
    const record = await this.#store.loadSession(session.session_id);
    if (!record.runs.some(run => run.run_id === ref.run_id)) throw agentErrors.run_unknown("Run does not belong to this session", { key: "common.error.invalid" });
    if (!this.#runtime.readCommandOutput) throw agentErrors.capability_unavailable("Command receipts unavailable", { key: "common.error.invalid" });
    return this.#runtime.readCommandOutput(session.session_id, ref);
  }

  /** Release the underlying Runtime. The Host owns when this happens. */
  async close(): Promise<void> {
    this.#detachApprovalAnswers?.();
    await Promise.all([...this.#store.runs.values()].map(record => record.timingCommit));
    try {
      await this.#runtime.shutdown();
      // After a failed shutdown, a run can still deliver a receipt before the Host retries.
      for (const record of this.#store.runs.values()) {
        clearNotifyTimer(record);
        record.unsubscribe();
        record.listeners.clear();
      }
    } finally {
      await Promise.all([...this.#store.runs.values()].map(record => record.timingCommit));
      await this.#memoryUsage.flush();
    }
  }
}
