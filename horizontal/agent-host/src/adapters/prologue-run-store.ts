import { submittedOpening } from "./prologue-session-opening.js";
import { isTerminalAgentPhase } from "@molis-ai/molis-work-contracts/services/agent-host";
import { restoredSessionRecords } from "./prologue-restored-session.js";
import type { PrologueMemoryUsage } from "./prologue-memory-usage.js";
import { agentErrors } from "../errors.js";
import type { AgentCommandOutputRef, AgentRunRef, AgentRunView, AgentSessionView } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { PrologueApprovalBridge } from "./prologue-approvals.js";
import type { PrologueAdapterPorts, PrologueControlPort, PrologueModelConfiguration, PrologueRunPort, PrologueRunTiming, PrologueRuntimePort } from "./prologue-ports.js";
import { observeRun, type RoundObserver, type RunObservationStart } from "./prologue-run-observation.js";
import {
  applyRunEvent,
  prologuePhaseOf,
  replaceActivity,
  withRunFacts,
  type PrologueEvent,
  type PrologueStreamState,
} from "./prologue-stream.js";

export interface SessionRecord {
  workspace: "required" | "none" | "business";
  title: string;
  runs: AgentRunRef[];
  owner: AgentSessionView["owner"];
  recovery?: AgentSessionView["recovery"];
}

export interface RunRecord {
  memory_binding?: import("./prologue-run-memory.js").RunMemoryBinding;
  view: AgentRunView;
  state: PrologueStreamState;
  control: PrologueControlPort;
  /** The model this Run started with (live runs only): what a switch has to stay compatible with. */
  model?: PrologueModelConfiguration;
  unsubscribe: () => void;
  listeners: Set<(view: AgentRunView) => void>;
  timingCommit?: Promise<void>;
  timingReady?: boolean;
  timingError?: string;
  observedEndAt?: string;
  /** Streamed text waiting to reach the listeners: deltas are handed on at most once per `STREAM_NOTIFY_MS`. */
  notifyTimer?: ReturnType<typeof setTimeout>;
  /** Streamed text arrived while nobody listened: the view is built again when it is next read. */
  stale?: boolean;
  /** Inline internal-ID sanitizer for live person-facing business replies (`D-61` / `D18`). */
  sanitizeReply?: (text: string) => string;
  memory_context?: Pick<import("@molis-ai/molis-work-contracts/services/agent-host").AgentRecalledMemory, "consumer" | "usage"> & Partial<Pick<import("@molis-ai/molis-work-contracts/services/agent-host").AgentRecalledMemory, "class_restrictions" | "current_scene">>;
}

/**
 * How long a session nobody has read stays in memory once nothing in it is live. The runtime keeps the session's ledger, so
 * the next read restores it exactly as after a restart; a resident Host otherwise holds every round it ever followed.
 */
export const IDLE_SESSION_MS = 5 * 60_000;

/** Streamed text reaches the listeners at most once a frame (60 FPS); any other change (a phase, a tool, a question) goes at once. */
export const STREAM_NOTIFY_MS = 16;

/**
 * The adapter's sessions and runs as this process holds them: restored from the runtime, followed while live, published to
 * their observers as views, and let go again once a session has rested for `IDLE_SESSION_MS`.
 */
export class PrologueRunStore {
  readonly #sessions = new Map<string, SessionRecord>();
  readonly #runs = new Map<string, RunRecord>();
  /** Each followed round's way to record a model request it or a subagent it dispatched sent, by run id. */
  readonly #requests = new Map<string, RoundObserver["request"]>();
  /** Sessions starting a round, closing an interrupted one or preparing a rewind: one at a time each. */
  readonly #startingSessions = new Set<string>();
  readonly #changingInputs = new Map<string, { operation: "withdraw" | "resume"; count: number }>();
  readonly #restoring = new Map<string, Promise<SessionRecord>>();
  /** When each held session was last read or written (ms), for letting a rested one go. */
  readonly #touched = new Map<string, number>();
  readonly #runtime: PrologueRuntimePort;
  readonly #approvals: PrologueApprovalBridge | undefined;
  readonly now: () => Date;

  constructor(runtime: PrologueRuntimePort, now: () => Date, approvals: PrologueApprovalBridge | undefined, private readonly memoryUsage: PrologueMemoryUsage) {
    this.#runtime = runtime;
    this.now = now;
    this.#approvals = approvals;
    // A subagent's request goes to the nearest round above it that is followed here, as the child's own work. A request of a run with no
    // followed round above it (none is started outside this store) is not recorded. The store lives as long as the runtime it listens to,
    // so the listener is never taken off; each round's entry in `#requests` goes when the round is no longer followed.
    runtime.listenModelRequests?.((request, lineage) => {
      try {
        const own = this.#requests.get(request.runId);
        if (own) { own(request); return; }
        const parents = lineage(), above = parents.find(id => this.#requests.has(id));
        if (above) this.#requests.get(above)!(request, parents[0]);
      } catch { /* a record that cannot be made never touches the round */ }
    });
  }

  get sessions(): ReadonlyMap<string, SessionRecord> { return this.#sessions; }
  get runs(): ReadonlyMap<string, RunRecord> { return this.#runs; }
  get startingSessions(): ReadonlySet<string> { return this.#startingSessions; }

  rememberSession(sessionId: string, session: SessionRecord): void {
    this.#sessions.set(sessionId, session);
    this.#touch(sessionId);
  }

  rememberRun(session: SessionRecord, record: RunRecord): void {
    this.#runs.set(record.view.ref.run_id, record);
    session.runs.push(record.view.ref);
    this.#touch(record.view.ref.session_id);
  }

  /** The caller has just checked its original busy conditions; hold until all of its work has settled. */
  async withSessionHeld<T>(sessionId: string, work: () => Promise<T>, requiredInput?: string): Promise<T> {
    this.#startingSessions.add(sessionId);
    try { return await (requiredInput ? this.withQueuedInput(sessionId, requiredInput, "resume", work) : work()); }
    finally { this.#startingSessions.delete(sessionId); }
  }

  /** The SDK drops a carry withdrawn during launch. A required answer must survive from validation to acceptance.
   * Only a conflicting operation on that exact receipt waits for a retry. Duplicate withdrawals stay idempotent. */
  async withQueuedInput<T>(sessionId: string, inputId: string, operation: "withdraw" | "resume", work: () => Promise<T>): Promise<T> {
    const key = JSON.stringify([sessionId, inputId]);
    const pending = this.#changingInputs.get(key) ?? { operation, count: 0 };
    if (pending.operation !== operation) throw agentErrors.session_busy("Answer is already being processed", { key: "workbench.prologue.error.answer-busy" });
    pending.count++;
    this.#changingInputs.set(key, pending);
    try { return await work(); }
    finally { if (!--pending.count) this.#changingInputs.delete(key); }
  }

  invalidateSession(sessionId: string): void {
    const session = this.#sessions.get(sessionId);
    const runIds = new Set(session?.runs.map(ref => ref.run_id));
    for (const [runId, record] of this.#runs) {
      if (!runIds.has(runId) && record.view.ref.session_id !== sessionId) continue;
      clearNotifyTimer(record);
      record.unsubscribe();
      record.listeners.clear();
      this.#runs.delete(runId);
    }
    this.#sessions.delete(sessionId);
    this.#touched.delete(sessionId);
  }

  reloadSession(sessionId: string): Promise<SessionRecord> {
    this.invalidateSession(sessionId);
    return this.loadSession(sessionId);
  }

  /** A detail restore under way, which a cold status read must wait for rather than race. */
  restoring(sessionId: string): Promise<SessionRecord> | undefined {
    return this.#restoring.get(sessionId);
  }

  requireSession(sessionId: string): SessionRecord {
    const record = this.#sessions.get(sessionId);
    if (!record) throw agentErrors.session_unknown("Session not found", { key: "workbench.prologue.error.session-missing" });
    this.#touch(sessionId);
    return record;
  }

  /** The run's published view as of now: one left stale by text streamed while nobody listened is built first. */
  current(record: RunRecord): AgentRunView {
    if (record.stale) this.publish(record.view.ref.run_id, false);
    return record.view;
  }

  requireRun(runId: string): RunRecord {
    const record = this.#runs.get(runId);
    if (!record) throw agentErrors.run_unknown("Run not found", { key: "workbench.prologue.error.run-missing" });
    this.#touch(record.view.ref.session_id);
    return record;
  }

  async loadSession(sessionId: string): Promise<SessionRecord> {
    this.#releaseRested(sessionId);
    const existing = this.#sessions.get(sessionId);
    if (existing) {
      this.#touch(sessionId);
      return existing;
    }
    const held = this.#restoring.get(sessionId);
    if (held) return held;
    const loading = this.#restoreSession(sessionId);
    this.#restoring.set(sessionId, loading);
    try { return await loading; }
    finally { this.#restoring.delete(sessionId); }
  }

  /** The session's latest round has ended (or it has none). */
  latestEnded(session: SessionRecord): boolean {
    const latest = session.runs.at(-1);
    return latest === undefined || isTerminalAgentPhase(this.requireRun(latest.run_id).view.phase);
  }

  async #restoreSession(sessionId: string): Promise<SessionRecord> {
    const restored = await this.#runtime.sessions.restore?.(sessionId);
    if (!restored) return this.requireSession(sessionId);
    const { session, records } = restoredSessionRecords(restored, (run, waiting) => this.#runtime.unexecutedApprovalCall?.(run, waiting));
    for (const record of records) {
      this.#runs.set(record.view.ref.run_id, record);
      this.publish(record.view.ref.run_id, false);
    }
    this.#sessions.set(sessionId, session);
    this.#touch(sessionId);
    return session;
  }

  #touch(sessionId: string): void {
    this.#touched.set(sessionId, this.now().getTime());
  }

  /**
   * Let go of sessions nobody has read for `IDLE_SESSION_MS` and that hold nothing live: every round ended and saved, no one
   * following a round, no start or restore under way. Only a runtime that can restore a session from its ledger gets this;
   * `keep` is the session being read now.
   */
  #releaseRested(keep: string): void {
    if (!this.#runtime.sessions.restore) return;
    const cutoff = this.now().getTime() - IDLE_SESSION_MS;
    for (const [sessionId, session] of this.#sessions) {
      if (sessionId === keep || (this.#touched.get(sessionId) ?? 0) > cutoff) continue;
      if (this.#startingSessions.has(sessionId) || this.#restoring.has(sessionId)) continue;
      const records = session.runs.map(ref => this.#runs.get(ref.run_id));
      if (!records.every(record => record && isTerminalAgentPhase(record.state.phase) && isTerminalAgentPhase(record.view.phase) && record.listeners.size === 0
        && (!record.timingCommit || record.timingReady) && !record.notifyTimer && !this.#requests.has(record.view.ref.run_id))) continue;
      for (const record of records) {
        record!.unsubscribe();
        this.#runs.delete(record!.view.ref.run_id);
      }
      this.#sessions.delete(sessionId);
      this.#touched.delete(sessionId);
    }
  }

  /**
   * Follow a live round: each event the runtime sends is projected into its view and published, an effect it stops on goes
   * in front of the person, and a control change is published too.
   */
  follow(record: RunRecord, start: RunObservationStart, run: PrologueRunPort, ports: PrologueAdapterPorts, opening = start.task): void {
    const ref = record.view.ref, frozen = record.view.frozen;
    let observe: RoundObserver | undefined;
    try {
      const recorder = ports.observeRun?.({ owner: this.requireSession(ref.session_id).owner, ...(frozen.call_id ? { call_id: frozen.call_id } : {}) });
      observe = recorder && observeRun(recorder, ref, frozen, start, record.model);
      if (observe) this.#requests.set(ref.run_id, observe.request);
    } catch { /* No recorder for this round: it runs unrecorded, never held back by the records. */ }
    const isSubmitted = submittedOpening(opening);
    const sanitize = ports.sanitizeReply ? (text: string) => ports.sanitizeReply!(ref.run_id, ref.session_id, text) : undefined;
    record.sanitizeReply = sanitize;
    let sanitizedTurns = record.state.turns.length;
    const unsubscribeEvents = run.subscribe((event) => {
      if (isSubmitted(event)) return;
      const at = this.now().toISOString();
      if (!applyRunEvent(record.state, event, at, waiting => this.#runtime.unexecutedApprovalCall?.(ref, waiting))) return;
      if (sanitize && record.state.turns.length > sanitizedTurns) {
        for (let i = sanitizedTurns; i < record.state.turns.length; i += 1) {
          const turn = record.state.turns[i]!;
          if (turn.kind === "assistant" && turn.text) record.state.turns[i] = { ...turn, text: sanitize(turn.text) };
        }
        sanitizedTurns = record.state.turns.length;
      }
      try { observe?.event(event); } catch { /* A record that cannot be made never stops or slows the round it describes. */ }
      // A held ending reads as what was wrong with it; one that ended still only announcing says nothing was done.
      if (event.type === "model-response-repair" && event.reason === "stop-held") {
        const label = ports.stopHeld?.(ref.run_id), held = [...record.state.activity].reverse().find(item => item.call_id.startsWith("model-held-"));
        if (label && held) replaceActivity(record.state.activity, held, label);
      }
      if (event.type === "completed" && ports.endedOnPromise?.(ref.run_id, ref.session_id)) {
        record.state.ended_without_acting = true;
        const sequence = record.state.next_sequence++;
        record.state.activity.push({ call_id: `model-end-${sequence}`, name: "ended-on-promise", target: "续做后仍没有执行", state: "failed",
          summary: "这一轮只说了接下来要做什么，续做一次后仍没有调用任何工具：什么都没有执行", at, sequence });
      }
      // An effect the Run is stopped on goes in front of the user before
      // anything else happens. Failing to mirror it must not look like the
      // effect was allowed, so the failure is recorded on the run instead.
      if (isAwaitingApproval(event)) void this.#mirror(ref, event);
      this.publish(ref.run_id, true, event.type === "text-delta" || event.type === "reasoning-delta");
      if (event.type === "memory-context") void this.memoryUsage.record(record, this.requireSession(ref.session_id).owner).then(() => this.publish(ref.run_id));
      releaseIfSettled();
    });
    const unsubscribeControl = record.control.subscribe(() => {
      this.publish(ref.run_id);
      releaseIfSettled();
    });
    let unsubscribed = false;
    function releaseIfSettled(): void {
      // Keep the control/reconciliation subscription alive while an ended run still waits on reconcile-required effects.
      if (isTerminalAgentPhase(record.state.phase) && isTerminalAgentPhase(record.view.phase)) record.unsubscribe();
    }
    record.unsubscribe = () => {
      if (unsubscribed) return;
      unsubscribed = true;
      clearNotifyTimer(record);
      record.memory_binding?.close();
      unsubscribeEvents();
      unsubscribeControl();
      this.#requests.delete(ref.run_id);
    };
    releaseIfSettled();
  }

  /**
   * Control owns pause/stop intent. A terminal event is published only after
   * Prologue has committed the session ledger. Never expose a terminal control
   * state before that event: the next Run would read incomplete history.
   */
  publish(runId: string, stampTerminal = true, streamed = false): void {
    const record = this.#runs.get(runId);
    if (!record) return;
    // Streamed text changes nothing but the answer being written: with nobody listening, the view waits for its next read.
    if (streamed && record.listeners.size === 0) {
      record.stale = true;
      return;
    }
    record.stale = false;
    const controlPhase = prologuePhaseOf(record.control.state);
    const ledgerEnded = isTerminalAgentPhase(record.state.phase);
    if (isTerminalAgentPhase(controlPhase) || ledgerEnded) record.memory_binding?.close();
    const awaitingCommit = isTerminalAgentPhase(controlPhase) && !ledgerEnded;
    // The SDK marks a tripped guard as failed on its control before publishing its stopped ledger event.
    const phase = controlPhase === "running" || awaitingCommit || (record.state.phase === "stopped" && controlPhase === "failed") ? record.state.phase : controlPhase;
    const hostStop = record.control.hostStop;
    const stoppedReason = (record.state.phase === "stopped" && record.state.stop_reason) || hostStop?.reason;
    // For developers: the person reads the round's phase and `stop_category`, never these words.
    let stopReason = awaitingCommit
      ? controlPhase === "stopped" || controlPhase === "cancelled" ? "Stop requested; saving the execution record" : "Saving the execution record"
      // A round the runtime (a guardrail) or the Host stopped keeps the reason it gave; one the person stopped says so.
      : phase === "stopped" ? stoppedReason || "Stopped" : record.state.stop_reason;
    // "person" is the stop with no reason of its own; a runtime/Host stop keeps its reason. The page checks this code, never the words.
    // A run still being committed is not a stop yet: no code until the phase is actually stopped, so two reads of the same ended run
    // cannot differ only by a transient code.
    if (stampTerminal && ledgerEnded && this.#runtime.saveRunTiming && !record.timingReady) {
      if (!record.timingCommit) {
        record.observedEndAt = record.view.ended_at ?? this.now().toISOString();
        const timing: PrologueRunTiming = {
          turns: record.state.turns.map(({ turn_id, at }) => ({ turn_id, at })),
          activity: record.state.activity.map(({ call_id, at }) => ({ call_id, at })),
          ended_at: record.observedEndAt,
        };
        record.timingCommit = Promise.resolve()
          .then(() => this.#runtime.saveRunTiming!(record.view.ref, timing, record.state.stop_category))
          .catch(() => { record.timingError = "Display timing was not saved; the result is in the runtime, some times may be unknown after a restart"; })
          .then(() => { record.timingReady = true; this.publish(runId); });
      }
    }
    if (record.timingError) stopReason = [stopReason, record.timingError].filter(Boolean).join("; ");
    // The category comes with the stop: from the event that ended the round, from the runtime's own reason, or the person's stop.
    const stopCategory = awaitingCommit ? undefined
      : phase !== "stopped" ? record.state.stop_category
      : record.state.phase === "stopped" && record.state.stop_reason ? record.state.stop_category
      : hostStop ? hostStop.category
      : "stopped";
    // Display timing can finish later; execution facts and work authority follow the SDK ledger.
    const executionEnded = ledgerEnded;
    record.view = deepFreeze(withRunFacts(record.state, Boolean(executionEnded), {
      ...record.view,
      phase: phase === "starting" ? "running" : phase,
      turns: [...record.state.turns, ...(record.state.streaming === "" ? [] : [{
        turn_id: `assistant-${record.state.turns.length + 1}`,
        kind: "assistant" as const,
        text: record.sanitizeReply ? record.sanitizeReply(record.state.streaming) : record.state.streaming,
        at: record.state.streaming_at,
        sequence: record.state.streaming_sequence,
      }])],
      activity: [...record.state.activity],
      command_outputs: projectCommandOutputs(record.view.command_outputs, record.state.command_calls, runId),
      usage: record.state.usage,
      // read() resolves frozen questions through the original Pending owner.
      awaiting_input: projectAwaitingInput(record.view.awaiting_input, record.state.awaiting_input, Boolean(this.#runtime.readPendingQuestion)),
      stop_reason: stopReason, stop_category: stopCategory, ...(record.state.ended_without_acting ? { ended_without_acting: true as const } : {}), stop_reason_code: phase === "stopped" ? (stoppedReason ? "host" : "person") : undefined,
      ...(stampTerminal && executionEnded && record.view.ended_at === null
        ? { ended_at: record.observedEndAt ?? this.now().toISOString() }
        : {}),
    }));
    // Every listener gets the same frozen view; streamed text is gathered for `STREAM_NOTIFY_MS` so a long answer is built once a frame.
    if (record.listeners.size === 0) {
      clearNotifyTimer(record);
      return;
    }
    if (streamed) {
      record.notifyTimer ??= setTimeout(() => {
        record.notifyTimer = undefined;
        notify(record);
      }, STREAM_NOTIFY_MS);
      record.notifyTimer.unref?.();
      return;
    }
    clearNotifyTimer(record);
    notify(record);
  }

  async #mirror(run: AgentRunRef, event: AwaitingApproval): Promise<void> {
    const bridge = this.#approvals;
    if (bridge === undefined) return;
    try {
      await bridge.mirrorPending({
        pendingRef: event.pendingRef,
        owner: this.requireSession(run.session_id).owner,
        run: { ...run },
      });
    } catch (error) {
      const record = this.#runs.get(run.run_id);
      if (record) {
        const rawDetail = `effect_id=${event.effectRef.id}: ${error instanceof Error ? error.message : String(error)}`;
        // R8 L5-16: keep only the same diagnostic excerpt as tool activity in prologue-stream.
        const detail = rawDetail.slice(0, 16_384);
        record.state.activity.push({
          call_id: `approval-mirror-${event.pendingRef.id}`,
          sequence: record.state.next_sequence++,
          name: "approval",
          target: "",
          state: "failed",
          error_code: "agent.approval_mirror_failed",
          summary: "approval · agent.approval_mirror_failed",
          output: detail,
          ...(rawDetail.length > detail.length ? { output_truncated: true } : {}),
          at: this.now().toISOString(),
        });
        this.publish(run.run_id);
      }
    }
  }
}

const EMPTY_COMMAND_OUTPUTS: AgentCommandOutputRef[] = [];
Object.freeze(EMPTY_COMMAND_OUTPUTS);
const EMPTY_AWAITING_INPUT: AgentRunView["awaiting_input"] = Object.freeze([]);

function projectCommandOutputs(
  previous: AgentCommandOutputRef[] | undefined,
  calls: readonly string[],
  runId: string,
): AgentCommandOutputRef[] {
  if (calls.length === 0) return EMPTY_COMMAND_OUTPUTS;
  if (previous && previous.length === calls.length
    && previous.every((entry, index) => entry.call_id === calls[index] && entry.run_id === runId)) {
    return previous;
  }
  return calls.map(call_id => ({ call_id, run_id: runId }));
}

function projectAwaitingInput(
  previous: AgentRunView["awaiting_input"],
  questions: PrologueStreamState["awaiting_input"],
  loading: boolean,
): AgentRunView["awaiting_input"] {
  if (questions.length === 0) return EMPTY_AWAITING_INPUT;
  if (previous.length === questions.length && previous.every((entry, index) => {
    const question = questions[index]!;
    return entry.pending_id === question.pending_id
      && entry.pending_revision === question.pending_revision
      && entry.sequence === question.sequence
      && entry.kind === question.kind
      && entry.prompt === question.why
      && entry.allows_free_text === (question.kind === "text")
      && (loading ? entry.answerable === false && entry.unavailable_code === "loading"
        : entry.answerable === undefined && entry.unavailable_code === undefined);
  })) {
    return previous;
  }
  return questions.map((question) => ({
    pending_id: question.pending_id,
    pending_revision: question.pending_revision,
    sequence: question.sequence,
    kind: question.kind,
    prompt: question.why,
    options: [],
    allows_free_text: question.kind === "text",
    ...(loading ? { answerable: false, unavailable_code: "loading" as const } : {}),
  }));
}

/** Cancel any pending coalesced delta notification timer for `record`. */
export function clearNotifyTimer(record: RunRecord): void {
  if (record.notifyTimer !== undefined) {
    clearTimeout(record.notifyTimer);
    record.notifyTimer = undefined;
  }
}

/** Every listener reads the same published view: it is frozen, so none can change what another sees. */
function notify(record: RunRecord): void {
  for (const listener of [...record.listeners]) listener(record.view);
}

/**
 * A published view and everything in it is read-only. Its entries are shared with the run's state, which replaces an entry rather
 * than change it (`replaceActivity`), so each entry is frozen once and a frozen part is not walked again.
 */
function deepFreeze<T>(value: T): T {
  if (value === null || typeof value !== "object" || Object.isFrozen(value)) return value;
  Object.freeze(value);
  for (const child of Object.values(value)) deepFreeze(child);
  return value;
}

/** The open catch-all branch in `PrologueEvent` means narrowing needs a real guard. */
type AwaitingApproval = Extract<PrologueEvent, { type: "awaiting-approval" }>;

function isAwaitingApproval(event: PrologueEvent): event is AwaitingApproval {
  if (event.type !== "awaiting-approval") return false;
  const candidate = event as Partial<AwaitingApproval>;
  return typeof candidate.why === "string"
    && typeof candidate.pendingRef?.id === "string"
    && typeof candidate.effectRef?.id === "string";
}
