import { errorMessage } from "@molis-ai/molis-work-contracts/platform/actions";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { submittedOpening } from "./prologue-session-index.js";
import { agentRoundOver, isTerminalAgentPhase, type AgentRoundChecks, type AgentRunView, freezeAgentRunView, type AgentCommandOutputRef, type AgentRunRef, type AgentSessionView, type AgentCommandOutput } from "@molis-ai/molis-work-contracts/services/agent-host";
import { agentErrors } from "../errors.js";
import { type PrologueControlPort, type PrologueRestoredSession, type PrologueRuntimePort, type PrologueAdapterPorts, type PrologueModelConfiguration, type PrologueRunPort, type PrologueRunTiming, readResource, sameRef, type CommandEvent } from "./prologue-node-kit.js";
import { sanitizeInternalIds, savedRunIds } from "./internal-ids.js";
import { applyRunEvent, runStreamState, ACTIVITY_PREVIEW_CHARS, POST_TERMINAL_EVENTS, prologuePhaseOf, withRunFacts, type PrologueEvent, type PrologueStreamState } from "./prologue-stream.js";
import type { PrologueMemoryUsage } from "./prologue-memory-values.js";
import type { PrologueApprovalBridge } from "./prologue-approvals.js";
import { backgroundEnds, commandEndOf, endedAs } from "./prologue-common.js";
import { observeRun, type RoundObserver, type RunObservationStart } from "./prologue-run-observation.js";
import { WORKSPACE_COMMAND_RECEIPT_KIND, type ExactRef, type Runtime } from "@prologue/sdk";
import type { RunDeps } from "./prologue-node-port.js";
import { readSdkRunEvents } from "./prologue-refusals.js";
import { closeInterruptedPrologueStream, nameCapabilitySteps, replaceActivity, settleActivity, settleProloguePending, waitForApproval } from "./prologue-stream-helpers.js";

/** Restore only immutable observations. SDK reads and active execution stay with their existing owners. */
function restoredSessionRecords(restored: PrologueRestoredSession, readCall?: PrologueRuntimePort["unexecutedApprovalCall"]): { session: SessionRecord; records: RunRecord[] } {
  const session: SessionRecord = { title: restored.title, owner: restored.owner, runs: [], ...(restored.continues ? { continues: restored.continues } : {}), ...(restored.forked_from ? { forked_from: restored.forked_from } : {}),
    ...(restored.recovery ? { recovery: restored.recovery } : {}) };
  const records: RunRecord[] = [];
  for (const saved of restored.runs) {
    const { state, phase, endedAt } = restorePrologueRun(saved, waiting => readCall?.(saved.ref, waiting), Boolean(saved.frozen.action_gateway || saved.frozen.action_tools?.length));
    // Replayed records are immutable observations. A new Run continues the
    // same SDK session; old control handles cannot be resurrected.
    const unavailable = (): never => { throw agentErrors.capability_unavailable("Historical run has no active control handle", { key: "workbench.prologue.error.history-read-only" }); };
    const control: PrologueControlPort = { state: phase === "reconcile-required" ? "reconcile-required" : "running",
      stop: unavailable, pause: unavailable, resume: unavailable, steer: unavailable, subscribe: () => () => {} };
    const view: AgentRunView = { ref: saved.ref, frozen: saved.frozen, started_at: saved.started_at, ended_at: endedAt,
      phase, turns: [], activity: [], usage: state.usage, awaiting_input: [],
      ...(saved.original_input ? { original_input: structuredClone(saved.original_input) } : {}),
      ...(saved.memory_context ? { memory_spaces: [...saved.memory_context.spaces], memory_scene: saved.memory_context.current_scene, ...(saved.memory_context.carried ? { memory_carried: [...saved.memory_context.carried] } : {}) } : {}) };
    records.push({ view, state, control, unsubscribe: () => {}, listeners: new Set(), timingReady: true,
      ...(saved.memory_context ? { memory_context: saved.memory_context } : {}) });
    session.runs.push(saved.ref);
  }
  return { session, records };
}

type SavedRun = PrologueRestoredSession["runs"][number];

/** One interpretation of persisted progress for the directory, the full history, and a history read on another device (which has no setup of the round). */
export function restorePrologueRun(saved: Omit<SavedRun, "frozen"> & { frozen: Pick<SavedRun["frozen"], "skills" | "text_materials" | "action_tools"> }, readCall?: Parameters<typeof closeInterruptedPrologueStream>[1], actions = false) {
  const state = runStreamState(saved, saved.frozen);
  state.turns.push({ turn_id: "user-1", kind: "user", text: saved.task, at: saved.started_at, sequence: 0 });
  const isSubmitted = submittedOpening(saved.task_opening ?? saved.task);
  let endedAt: string | null = null;
  for (const event of saved.events ?? []) {
    if (isSubmitted(event)) continue;
    const atMs = (event as { atMs?: unknown }).atMs;
    const at = typeof atMs === "number" && Number.isFinite(atMs) ? new Date(atMs).toISOString() : null;
    applyRunEvent(state, event, at, readCall);
    if (isTerminalAgentPhase(state.phase) && typeof atMs === "number") endedAt = at;
  }
  if (state.phase === "failed" && saved.stop_category === "model-idle") {
    state.phase = "stopped";
    state.stop_category = saved.stop_category;
    state.stop_reason = tryUiText("workbench.assistant-stop.model-idle") ?? "MODEL_STREAM_IDLE";
  }
  if (saved.timing) {
    const turns = new Map(saved.timing.turns.map(item => [item.turn_id, item.at]));
    const activity = new Map(saved.timing.activity.map(item => [item.call_id, item.at]));
    state.turns = state.turns.map(item => turns.has(item.turn_id) ? { ...item, at: turns.get(item.turn_id)! } : item);
    state.activity = state.activity.map(item => activity.has(item.call_id) ? { ...item, at: activity.get(item.call_id)! } : item);
    if (isTerminalAgentPhase(state.phase)) endedAt = saved.timing.ended_at;
  }
  for (const question of saved.original_questions ?? []) {
    if (!state.awaiting_input.some(held => held.pending_id === question.pending_id)) state.awaiting_input.push({ ...question, sequence: state.next_sequence++ });
  }
  if (!saved.events || !isTerminalAgentPhase(state.phase)) {
    closeInterruptedPrologueStream(state, readCall);
    if (saved.terminal) {
      // The run is sealed. Whether its effects still need checking comes from the original effect ledger.
      state.phase = saved.stop_intent === "stopped" ? "stopped" : "failed";
      state.stop_reason = saved.uncertain_effect
        ? "The round ended with an incomplete record; its effects still need checking"
        : saved.stop_intent === "stopped"
        ? "Stopped; the service was interrupted as the round ended and the record is incomplete, nothing left to check"
        : "The round ended when the service was interrupted; the record is incomplete, nothing left to check";
      state.stop_category = saved.uncertain_effect ? "outcome-unknown" : saved.stop_intent === "stopped" ? "stopped" : "interrupted";
    } else if (saved.parked && !saved.uncertain_effect) {
      // Pure Q&A parked at a normal shutdown has no unverified external write, so it stays awaiting-input instead of reconcile-required (S2C-09).
      state.phase = "awaiting-input";
    } else {
      state.phase = "reconcile-required";
      state.stop_reason = "The round was interrupted before its event ledger was committed; its effects need checking";
      state.stop_category = "outcome-unknown";
    }
  }
  for (const step of saved.settled_steps ?? []) settleActivity(state, step);
  // Over, for the runtime, on a write nobody knows the outcome of, and the app closed before its times were saved: since the last that is known of it.
  if (saved.terminal && saved.uncertain_effect) endedAt ??= [...state.turns, ...state.activity].flatMap(({ at }) => at ?? []).sort().at(-1) ?? saved.started_at;
  if (actions) {
    const ids = savedRunIds(saved.events ?? [], saved.tool_refusals);
    for (const turn of state.turns) {
      if (turn.kind === "assistant" && turn.text) turn.text = sanitizeInternalIds(turn.text, ids, saved.task).text;
    }
  }
  if (state.phase === "cancelled" && saved.stop_intent === "stopped") {
    state.phase = "stopped";
    state.stop_reason = saved.stop_reason ?? "Stopped";
    // The Host's own stop saved its category with its reason (`watchRoundLifecycle`); a stop with neither is the person's.
    state.stop_category = saved.stop_category ?? "stopped";
  }
  return { state, endedAt, phase: saved.uncertain_effect ? "reconcile-required" as const : state.phase };
}

export interface SessionRecord {
  title: string;
  continues?: string;
  forked_from?: { session: string; run?: string };
  runs: AgentRunRef[];
  owner: AgentSessionView["owner"];
  recovery?: AgentSessionView["recovery"];
}

export interface RunRecord {
  memory_binding?: import("./prologue-memory.js").RunMemoryBinding;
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
  /** Inline internal-ID sanitizer for live person-facing replies of rounds that act through actions (`D-61` / `D18`). */
  sanitizeReply?: (text: string) => string;
  memory_context?: Pick<import("@molis-ai/molis-work-contracts/services/agent-host").AgentRecalledMemory, "consumer" | "usage" | "spaces" | "current_scene"> & { /** Given again because an earlier round opened them (`pinned`): this round did not look them up. */ carried?: string[] };
}

/**
 * How long a session nobody has read stays in memory once nothing in it is live. The runtime keeps the session's ledger, so
 * the next read restores it exactly as after a restart; a resident Host otherwise holds every round it ever followed.
 */
const IDLE_SESSION_MS = 5 * 60_000;

/** Streamed text reaches the listeners at most once a frame (60 FPS); any other change (a phase, a tool, a question) goes at once. */
const STREAM_NOTIFY_MS = 16;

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
  readonly #startingSessions = new Map<string, Promise<void>>();
  readonly #changingInputs = new Map<string, { operation: "withdraw" | "resume"; count: number }>();
  readonly #restoring = new Map<string, Promise<SessionRecord>>();
  /** Who follows a round that is being closed, by the round: they hear how it then stands (`reloadSession`). */
  readonly #following = new Map<string, RunRecord["listeners"]>();
  /** When each held session was last read or written (ms), for letting a rested one go. */
  readonly #touched = new Map<string, number>();
  /** What checks came to, of rounds not held here, while a session is being restored: one of its rounds may be among them. */
  readonly #heardChecks = new Map<string, AgentRoundChecks>();
  /** Looks for rested sessions while any is held, whether or not anything is read meanwhile. */
  #resting: ReturnType<typeof setTimeout> | undefined;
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
    runtime.listenPictures?.((run, picture) => {
      const record = this.#runs.get(run);
      if (!record) return;
      record.state.pictures = [...record.state.pictures ?? [], picture];
      this.publish(run);
    });
    runtime.listenSurfaceWaits?.((run, waiting) => {
      const record = this.#runs.get(run);
      if (!record) return;
      if (waiting) record.state.surface_wait = waiting; else delete record.state.surface_wait;
      this.publish(run);
    });
    // Its end comes when it will, also once the round is over: who follows the round hears it as they hear of a command it waited for.
    runtime.listenBackgroundEnds?.(run => { const record = this.#runs.get(run); if (record && this.#backgroundEnded(record)) this.publish(run); });
    runtime.listenChecks?.((run, checks) => {
      const record = this.#runs.get(run);
      if (!record) { if (this.#restoring.size) this.#heardChecks.set(run, checks); return; }
      record.state.checks = checks;
      this.publish(run);
    });
    // One the person asks for is made once the round is over: who follows the round hears it all the same.
    runtime.listenLooks?.((run, look) => {
      const record = this.#runs.get(run);
      if (!record) return;
      if (look) record.state.second_look = look; else delete record.state.second_look;
      this.publish(run);
    });
    // Read back after a restart, a round says for good that its write is unknown: it is read again once the person has said.
    runtime.listenSettledRuns?.((run, step) => {
      const record = this.#runs.get(run);
      if (!record) return;
      if (step) settleActivity(record.state, step);
      if (record.control.state === "reconcile-required") this.invalidateSession(record.view.ref.session_id);
    });
    // A question of the Host's own (before a next step, before work goes to another plugin) is not the runtime's: the round waits for approval like at any other one.
    runtime.listenPersonAsks?.((run, review_id, asking, why) => {
      const record = this.#runs.get(run.run_id);
      if (!record || record.view.ref.session_id !== run.session_id) return;
      if (asking ? waitForApproval(record.state, { pending_id: review_id, effect_id: review_id, why }) : settleProloguePending(record.state, review_id)) this.publish(run.run_id);
    });
  }

  get sessions(): ReadonlyMap<string, SessionRecord> { return this.#sessions; }
  get runs(): ReadonlyMap<string, RunRecord> { return this.#runs; }
  get startingSessions(): Pick<ReadonlySet<string>, "has"> { return this.#startingSessions; }

  /** Once whatever holds the session has settled: a round on its way is then running, or was refused. */
  async released(sessionId: string): Promise<void> {
    for (let held; (held = this.#startingSessions.get(sessionId));) await held;
  }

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
    let release!: () => void;
    this.#startingSessions.set(sessionId, new Promise(resolve => { release = resolve; }));
    try { return await (requiredInput ? this.withQueuedInput(sessionId, requiredInput, "resume", work) : work()); }
    finally { this.#startingSessions.delete(sessionId); release(); }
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

  invalidateSession(sessionId: string, closing = false): void {
    const session = this.#sessions.get(sessionId);
    const runIds = new Set(session?.runs.map(ref => ref.run_id));
    for (const [runId, record] of this.#runs) {
      if (!runIds.has(runId) && record.view.ref.session_id !== sessionId) continue;
      clearNotifyTimer(record);
      record.unsubscribe();
      if (closing) this.#following.set(runId, record.listeners); else record.listeners.clear();
      this.#runs.delete(runId);
    }
    this.#sessions.delete(sessionId);
    this.#touched.delete(sessionId);
  }

  /** `closing`: the person closed a round there, so whoever follows it is told that it is over. One whose kept question they answered goes on as the next round, and nobody is told that. */
  reloadSession(sessionId: string, closing = false): Promise<SessionRecord> {
    this.invalidateSession(sessionId, closing);
    return this.loadSession(sessionId);
  }

  /** An answer can close a parked child without reloading its parent. Keep the live runs and their listeners.
   * A failed read must neither lose the accepted answer nor clear a reason to block the next round. */
  async refreshRecovery(sessionId: string): Promise<void> {
    const session = this.#sessions.get(sessionId);
    if (!session?.recovery) return;
    const saved = await this.#runtime.sessions.readStatus?.(sessionId).catch(() => undefined);
    if (saved && this.#sessions.get(sessionId) === session && session.recovery) session.recovery = saved.recovery;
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
    finally { this.#restoring.delete(sessionId); if (!this.#restoring.size) this.#heardChecks.clear(); }
  }

  /** The session's latest round has ended (or it has none). */
  latestEnded(session: SessionRecord): boolean {
    const latest = session.runs.at(-1);
    return latest === undefined || agentRoundOver(this.requireRun(latest.run_id).view);
  }

  async #restoreSession(sessionId: string): Promise<SessionRecord> {
    const restored = await this.#runtime.sessions.restore?.(sessionId);
    if (!restored) return this.requireSession(sessionId);
    const { session, records } = restoredSessionRecords(restored, (run, waiting) => this.#runtime.unexecutedApprovalCall?.(run, waiting));
    for (const record of records) {
      const { run_id } = record.view.ref;
      record.listeners = this.#following.get(run_id) ?? record.listeners;
      // Written while the session was being read: what was read may be from before it.
      const checks = this.#heardChecks.get(run_id);
      if (checks) record.state.checks = checks;
      // From here on the record hears for itself. Kept, this would stand over what comes later, once the round is read back again.
      this.#heardChecks.delete(run_id);
      // One that goes on with it is on no record as that: who follows the round would take it for over.
      const look = this.#runtime.lookNow?.(run_id);
      if (look) record.state.second_look = look;
      this.#following.delete(run_id);
      this.#runs.set(run_id, record);
    }
    this.#sessions.set(sessionId, session);
    this.#touch(sessionId);
    for (const record of records) this.publish(record.view.ref.run_id, false);
    return session;
  }

  #touch(sessionId: string): void {
    this.#touched.set(sessionId, this.now().getTime());
    this.#watchRested();
  }

  /** One look after the time a session rests; another follows for as long as one is held. */
  #watchRested(): void {
    if (this.#resting || !this.#runtime.sessions.restore) return;
    this.#resting = setTimeout(() => {
      this.#resting = undefined;
      this.#releaseRested();
      if (this.#sessions.size) this.#watchRested();
    }, IDLE_SESSION_MS);
    this.#resting.unref?.();
  }

  /** The runtime closes: nothing is let go after it. */
  close(): void { clearTimeout(this.#resting); this.#resting = undefined; }

  /**
   * Let go of sessions nobody has read for `IDLE_SESSION_MS` and that hold nothing live: every round ended and saved, no one
   * following a round, no start or restore under way. Only a runtime that can restore a session from its ledger gets this;
   * `keep` is the session being read now.
   */
  #releaseRested(keep?: string): void {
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
      // Before the view: an event that changes nothing on screen (a supplement taken in, a settled question) is still something that happened.
      if (!isTerminalAgentPhase(record.state.phase) || POST_TERMINAL_EVENTS.has(event.type)) {
        try { observe?.event(event); } catch { /* A record that cannot be made never stops or slows the round it describes. */ }
      }
      if (!applyRunEvent(record.state, event, at, waiting => this.#runtime.unexecutedApprovalCall?.(ref, waiting))) return;
      if (sanitize && record.state.turns.length > sanitizedTurns) {
        for (let i = sanitizedTurns; i < record.state.turns.length; i += 1) {
          const turn = record.state.turns[i]!;
          if (turn.kind === "assistant" && turn.text) record.state.turns[i] = { ...turn, text: sanitize(turn.text) };
        }
        sanitizedTurns = record.state.turns.length;
      }
      // One that was quick is over before its start has been told of.
      if (event.type === "tool-result" && event.name === "start-command") this.#backgroundEnded(record);
      // An effect the Run is stopped on goes in front of the user before
      // anything else happens. Failing to mirror it must not look like the
      // effect was allowed, so the failure is recorded on the run instead.
      if (isAwaitingApproval(event)) void this.#mirror(ref, event);
      this.publish(ref.run_id, true, event.type === "text-delta" || event.type === "reasoning-delta");
      if (event.type === "command-receipt" && typeof event.callId === "string") void this.#commandEnded(record, event.callId);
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

  /** Takes in how what the round left in the background ended. Whether there was anything new. */
  #backgroundEnded({ view: { ref }, state: { activity } }: RunRecord): boolean {
    const ends = this.#runtime.backgroundEnds?.(ref, activity) ?? {}, over = activity.filter(item => item.command_end === undefined && !item.cut_off && Object.hasOwn(ends, item.call_id));
    for (const item of over) replaceActivity(activity, item, endedAs(ends[item.call_id]!));
    return over.length > 0;
  }

  /** How a command ended comes from its receipt, as a read of the round adds it: who follows the round hears it too. One that cannot be read stays unknown. */
  async #commandEnded(record: RunRecord, call_id: string): Promise<void> {
    const { session_id, run_id } = record.view.ref;
    const receipt = await this.#runtime.readCommandOutput?.(session_id, { run_id, call_id }).catch(() => undefined);
    const command = record.state.activity.find(item => item.call_id === call_id);
    if (!receipt || !command) return;
    replaceActivity(record.state.activity, command, { command_end: commandEndOf(receipt) });
    this.publish(run_id);
  }

  /**
   * What a read of the round took from its receipts stays with the round: a receipt never changes once written, and a round read back after a
   * restart has heard none of them (`#commandEnded`). One that could not be read is not among them, so the next read tries it again.
   * Nor is an id the round used for two calls: what was read may be the other one's.
   */
  keepCommandEnds(record: RunRecord, ends: ReadonlyMap<string, CommandEnd>): void {
    const { view: { ref: { run_id } }, state: { activity } } = record;
    const learned = activity.filter(item => item.activity_kind === "command" && item.state === "completed" && item.command_end === undefined && ends.has(item.call_id)
      && activity.filter(other => other.call_id === item.call_id).length === 1);
    // Let go of or read back again meanwhile: the record held now reads for itself.
    if (!learned.length || this.#runs.get(run_id) !== record) return;
    for (const item of learned) replaceActivity(activity, item, { command_end: ends.get(item.call_id)! });
    this.publish(run_id, false);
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
    nameCapabilitySteps(record.state);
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
    record.view = freezeAgentRunView(withRunFacts(record.state, Boolean(executionEnded), {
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
      ...(record.state.no_browser ? { no_browser: record.state.no_browser } : {}),
      ...(record.state.pictures ? { pictures: record.state.pictures } : {}),
      ...(record.state.surface_wait || record.view.surface_wait ? { surface_wait: record.state.surface_wait } : {}),
      ...(record.state.checks ? { checks: record.state.checks } : {}),
      ...(record.state.second_look ? { second_look: record.state.second_look } : record.view.second_look ? { second_look: undefined } : {}),
      command_outputs: projectCommandOutputs(record.view.command_outputs, record.state.command_calls, runId),
      usage: record.state.usage,
      // read() resolves frozen questions through the original Pending owner.
      awaiting_input: projectAwaitingInput(record.view.awaiting_input, record.state.awaiting_input, Boolean(this.#runtime.readPendingQuestion)),
      stop_reason: stopReason, stop_category: stopCategory, stop_reason_code: phase === "stopped" ? (stoppedReason ? "host" : "person") : undefined,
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
        const rawDetail = `effect_id=${event.effectRef.id}: ${errorMessage(error)}`;
        // R8 L5-16: keep only the same diagnostic excerpt as tool activity in prologue-stream.
        const detail = rawDetail.slice(0, ACTIVITY_PREVIEW_CHARS);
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

/** The open catch-all branch in `PrologueEvent` means narrowing needs a real guard. */
type AwaitingApproval = Extract<PrologueEvent, { type: "awaiting-approval" }>;

function isAwaitingApproval(event: PrologueEvent): event is AwaitingApproval {
  if (event.type !== "awaiting-approval") return false;
  const candidate = event as Partial<AwaitingApproval>;
  return typeof candidate.why === "string"
    && typeof candidate.pendingRef?.id === "string"
    && typeof candidate.effectRef?.id === "string";
}

export type CommandEnd = ReturnType<typeof commandEndOf>;
interface CommandReceiptMatch { event: CommandEvent; root: ExactRef<"authorized-root"> }

/** Resolve the requested receipt identities in one pass through the original round. */
export async function matchCommandReceipts({ runtime, index, state }: Pick<RunDeps, "runtime" | "index" | "state">, sessionId: string, runId: string, ids: Set<string>) {
  const saved = await index.read(sessionId);
  if (!saved) throw new Error("Session execution index is unavailable");
  const attempts = saved.attempts.filter(entry => entry.run_id === runId && entry.root_ref);
  const attempt = attempts[0];
  if (attempts.length !== 1 || !attempt?.root_ref) throw new Error("Run has no unique execution root");
  const session = await runtime.sessions.open(saved.ref);
  if (!session) throw new Error("The SDK session is unreadable");
  const terminalRuns = await session.terminalRuns();
  const isTerminal = terminalRuns.some(run => run.id === runId);
  const cached = isTerminal ? undefined : state.commandEvents?.get(runId);
  const events = cached?.length ? cached : await readSdkRunEvents(session, runId, terminalRuns);
  const found = new Map<string, CommandReceiptMatch | null>();
  for (const event of events) {
    if (event.type !== "command-receipt" || !ids.has(event.callId)) continue;
    found.set(event.callId, found.has(event.callId) ? null : { event, root: attempt.root_ref });
  }
  return found;
}

/** How each of these commands ended, by its own receipt or, left in the background, as the runtime followed it; one that is not known is left out, never taken for a success. */
export async function readCommandEnds(deps: Pick<RunDeps, "runtime" | "index" | "state">, run: AgentRunRef, ids: Set<string>): Promise<Record<string, CommandEnd>> {
  const ends: Record<string, CommandEnd> = {}, receipts = ids.size ? await matchCommandReceipts(deps, run.session_id, run.run_id, ids).catch(() => undefined) : undefined;
  for (const [id, match] of receipts ?? []) {
    const receipt = match && await readCommandReceipt(deps.runtime, run.run_id, match).catch(() => undefined);
    if (receipt) ends[id] = commandEndOf(receipt);
  }
  // A start in the background has no receipt of its own: what it returned names what the runtime followed.
  if (![...ids].some(id => !Object.hasOwn(ends, id)) || !deps.runtime.background.list({ session: run.session_id }).some(task => task.run?.id === run.run_id)) return ends;
  const saved = await deps.index.read(run.session_id), session = saved && await deps.runtime.sessions.open(saved.ref).catch(() => undefined), events = session && await readSdkRunEvents(session, run.run_id, await session.terminalRuns()).catch(() => undefined);
  const starts = (events ?? []).flatMap(event => event.type === "tool-result" && event.outcome === "returned" && ids.has(event.callId) && !Object.hasOwn(ends, event.callId) ? [{ call_id: event.callId, name: event.name, output: event.text }] : []);
  for (const [id, end] of Object.entries(backgroundEnds(deps.runtime, run, starts))) if (end !== "unknown") ends[id] = end;
  return ends;
}

/** A single read and a batch verify exactly the same resource, authorized root, command and effect. */
export async function readCommandReceipt(runtime: Runtime, runId: string, { event, root }: CommandReceiptMatch): Promise<AgentCommandOutput> {
  const record = await readResource(runtime, event.receiptRef);
  const receipt = record.receipt;
  if (record.kind !== WORKSPACE_COMMAND_RECEIPT_KIND || record.version !== 1 || !sameRef(record.rootRef, root)
    || typeof record.executable !== "string" || !Array.isArray(record.argv) || !record.argv.every((arg: unknown) => typeof arg === "string")
    || !receipt || receipt.commandId !== event.commandId || !sameRef(receipt.effectRef, event.effectRef)
    || typeof receipt.stdout !== "string" || typeof receipt.stderr !== "string" || typeof receipt.truncated !== "boolean"
    || typeof receipt.timedOut !== "boolean" || typeof receipt.cancelled !== "boolean"
    || receipt.exitCode !== undefined && !Number.isInteger(receipt.exitCode)
    || receipt.stopReason !== undefined && !["cancelled", "timed-out"].includes(receipt.stopReason)) throw new Error("Command receipt does not match the run");
  return { ref: { run_id: runId, call_id: event.callId }, command: [record.executable, ...record.argv.map((arg: string) => JSON.stringify(arg))].join(" "),
    exit_code: receipt.exitCode ?? null, stdout: receipt.stdout, stderr: receipt.stderr, truncated: receipt.truncated,
    timed_out: receipt.timedOut, cancelled: receipt.cancelled, ...(receipt.stopReason ? { stop_reason: receipt.stopReason } : {}) };
}
