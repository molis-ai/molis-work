import type { AgentHost } from "@molis-ai/molis-work-service-agent-host";
import { pendingAssistantControl, RUNTIME, sessionRef, workPartition } from "./assistant-service-shared.js";
import { isTerminalAgentPhase, type AgentActionReviewControl, type AgentRunRef } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { AgentCollaborationSessionView, AgentCollaborationWait, AgentCollaborationWaitState, AgentContinuationStartAnswer, AgentContinuationStartRequest } from "@molis-ai/molis-work-contracts/services/agent-collaboration";
import { ASSISTANT_INSTALL_ID, ASSISTANT_PLUGIN_ID, type AssistantWorkState, assistantStateResumes, ASSISTANT_NEXT_STEP_REVIEW, type AssistantPendingReview } from "@molis-ai/molis-work-contracts/services/assistant";
import type { AssistantStore, StoredWork } from "./assistant-store.js";
import { reaskBusy, whenThere, handoffBlocked, roundLimit, assistantErrors } from "./assistant-errors.js";
import { assistantWorkEnding, inAssistantWorkEffect } from "./assistant-work-permissions.js";
import { agentContinuationStarts } from "../agent-continuation-starts.js";
import { attentionChanged } from "../attention-reader.js";
import { roundsOnItsOwn } from "./assistant-delegation.js";
import { repeatingFailure } from "@molis-ai/molis-work-host-base";
import { cutHead } from "@molis-ai/molis-work-plugin-sdk/whole-units";
import { randomUUID } from "node:crypto";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";

/** Whose sessions the Assistant's works are: the owner its continuations are registered and asked for under. */
const ASSISTANT_OWNER = { plugin_id: ASSISTANT_PLUGIN_ID, install_id: ASSISTANT_INSTALL_ID };

const owner = (work: StoredWork) => workPartition(work);

const laterAnswer = (code: string): AgentContinuationStartAnswer => ({ later: { code } });

/** A wait the runtime may continue past: one still waiting, cancelled or awaiting reconciliation starts nothing. */
const SETTLED: readonly AgentCollaborationWaitState[] = ["satisfied", "failed", "expired"];

type Ports = {
  store: AssistantStore; actorId: string; host(): Promise<AgentHost>;
  start(work: StoredWork, wait: AgentCollaborationWait, current: () => boolean, continuedFrom?: AgentRunRef): Promise<{ run_id?: string } | unknown>;
  sdkReturn?: import("./assistant-work-subtasks.js").AssistantSdkSubtasks["returnGuard"];
  delegation?: (work: StoredWork, run: string, phase: import("@molis-ai/molis-work-contracts/services/agent-host").AgentRunPhase) => void;
  unconfirmed?: (id: string) => boolean;
  queued?: (id: string) => boolean;
  changed(work: StoredWork, current: () => boolean): Promise<void>;
  /** A live run, subagent, or board changed: signal the Home's `/api/events` SSE stream. */
  onProgress?(): void;
  /** A notice for the person (the work stopped going on by itself), raised once per key. */
  notify?(work: StoredWork, text: ReturnType<typeof handoffBlocked>, key: string): void;
};

/**
 * Starts this person's works again when a wait they were waiting on is over (specs/work-line/spec.md, result return): the
 * runtime asks, only when the work's session has no round going or starting, and the answer is the round started, `later`, or a
 * refusal that holds the continuation for the person. No model call is made while a wait is pending, and nothing is polled.
 */
export class AssistantContinuations {
  private readonly busy = new Map<string, number>();
  private readonly starts = new Map<string, { requestKey: string; promise: Promise<AgentContinuationStartAnswer> }>();
  private readonly waitReads = repeatingFailure("assistant", "continuation_state_unreadable");
  private readonly stopReads = repeatingFailure("assistant", "stop_receipt_unreadable");
  /** The runtime could not be reached to serve the starter: written when it starts failing, again once it has been served. */
  private readonly starterFailures = repeatingFailure("assistant", "continuation_starter_failed");
  /** A work that could not be taken up stays where it was; said once per work until one take-up of it works again. */
  private readonly takeUpFailures = repeatingFailure("assistant", "continuation_take_up_failed");
  private readonly inputs = new Map<string, symbol>();
  private readonly stopped = new AbortController();
  private readonly observers = new Set<() => void>();
  private readonly resumed = new Map<string, () => void>();
  private serving: Promise<void> | undefined;
  private withdraw_: (() => void) | undefined;
  /**
   * 「每步先问我」 (PWA-156): the steps a work would go on to by itself, held for the person's yes. A yes to a hand-back reads the
   * work's graph again (as a round ending does); a yes to a continuation takes it up here.
   */
  readonly stepGate: AssistantStepGate;
  constructor(private readonly ports: Ports) {
    this.stepGate = new AssistantStepGate({ store: ports.store, actorId: ports.actorId, now: () => new Date(),
      goOn: async (work, gate) => { if (gate.path === "hand-back") await ports.changed(work, () => !this.stopped.signal.aborted); else await this.takeUp(work); } });
  }
  get signal(): AbortSignal { return this.stopped.signal; }
  close(): void { this.stopped.abort(); this.withdraw_?.(); for (const off of this.observers) off(); this.observers.clear(); for (const off of this.resumed.values()) off(); }
  private works() { return this.ports.store.list(this.ports.actorId, { limit: Number.MAX_SAFE_INTEGER }).filter(work => work.executor.kind === "assistant" && work.session_id && !work.reply_target); }
  /** The existing observed-state projection makes an interrupted or waiting work start the runtime on Host restart. */
  pending(): boolean { return this.works().some(work => !work.continuation_hold && assistantStateResumes(this.ports.store.observed.of(this.ports.actorId, work.work_id))); }
  /**
   * Serve the Home's starter for the Assistant's sessions, then take up what may go on now: a continuation that became eligible
   * while nothing served the starter was answered `later`, and the runtime asks again only after the session's next round.
   */
  attach(): void {
    if (this.stopped.signal.aborted) return;
    this.serving ??= this.ports.host().then(host => {
      if (this.stopped.signal.aborted) return;
      this.withdraw_ = agentContinuationStarts(host).serve(ASSISTANT_OWNER, request => {
        // A wait is over: what the person's own pages show of it may have changed.
        attentionChanged(null);
        return this.startFor(request);
      });
      this.starterFailures.worked("home");
    }).catch(error => { this.serving = undefined; this.starterFailures.failed("home", error); throw error; });
    void this.serving.then(() => this.takeUpWaiting()).catch(() => undefined);
  }
  async view(work: StoredWork): Promise<AgentCollaborationSessionView | undefined> {
    if (!work.session_id || work.executor.kind !== "assistant" || work.reply_target) return undefined;
    const adapter = (await this.ports.host()).adapter(RUNTIME);
    const view = (await adapter.collaboration?.read(owner(work), work.session_id))?.[0];
    return view?.wait?.by === "app" ? undefined : view;
  }
  state(work: StoredWork, fallback: AssistantWorkState, inspectActual = false): Promise<AssistantWorkState> {
    return readContinuationState(this.ports, work, fallback, inspectActual, () => this.view(work), this.waitReads, this.stopReads);
  }
  /** A user Send invalidates a start being prepared, even before its first await. Its SDK wait is withdrawn separately. */
  begin(work: StoredWork, text?: string, options?: { writeDraft: boolean }) {
    // Re-asking an old card is never an instruction to replace a send in progress.
    if (text === undefined && this.inputs.has(work.work_id)) throw reaskBusy();
    const token = Symbol(); this.inputs.set(work.work_id, token);
    this.enter(work.work_id);
    const current = () => this.inputs.get(work.work_id) === token;
    const end = () => { if (current()) this.inputs.delete(work.work_id); this.end(work.work_id); };
    try {
      const before = work.continuation_hold;
      // A re-ask belongs to one question. A refusal must not pause a different
      // turn or erase its review. Only acceptance may lift the previous hold.
      const updated = text === undefined ? work : this.ports.store.update(this.ports.actorId, work.work_id, null,
        { ...(options?.writeDraft !== false ? { draft: text } : {}), continuation_hold: "input", step_gate: undefined }, false);
      const settle = (to: StoredWork["continuation_hold"]) => {
        if (current() && updated.continuation_hold !== to
          && this.ports.store.get(this.ports.actorId, work.work_id).continuation_hold === updated.continuation_hold)
          this.ports.store.update(this.ports.actorId, work.work_id, null, { continuation_hold: to }, false);
      };
      // Taken: the round goes on. Not taken (the Send failed before a round took the words): a conversation with no session yet is as
      // it was before, so one whose first words never ran is not left looking paused, and so on the line (it keeps the words as its
      // draft). One with a session keeps the pause: the person's newer words stand over whatever it was waiting on, so that wait does
      // not go on with the older intent (ASC-34).
      return { work: updated, current, accept: () => settle(undefined), release: () => { if (!updated.session_id) settle(before); }, end };
    } catch (error) { end(); throw error; }
  }
  invalidateInput(id: string): void { this.inputs.delete(id); }
  /** A tool keeps only the Send token present when its authority was assembled, never a later Send's token. */
  currentInput(id: string): () => boolean {
    const token = this.inputs.get(id);
    return () => token !== undefined && this.inputs.get(id) === token;
  }
  blockStart(id: string): () => void { this.enter(id); return () => this.end(id); }
  private enter(id: string): void { this.busy.set(id, (this.busy.get(id) ?? 0) + 1); }
  end(id: string): void { const count = this.busy.get(id) ?? 0; if (count > 1) this.busy.set(id, count - 1); else this.busy.delete(id); }
  async withdraw(work: StoredWork, note: string, authority?: AgentActionReviewControl): Promise<boolean> {
    const view = await this.view(work);
    if (!view?.wait || view.continuation?.state === "started" || view.continuation?.state === "cancelled") return false;
    const adapter = (await this.ports.host()).adapter(RUNTIME);
    const cancel = () => adapter.collaboration!.control(owner(work), { kind: "cancel-wait", wait_id: view.wait!.wait_id, note }, this.ports.actorId);
    if (authority) await inAssistantWorkEffect(adapter, authority, cancel);
    else await cancel();
    return true;
  }
  watch(work: StoredWork, run: AgentRunRef): void {
    watchContinuationRun(this.ports, this.stopped.signal, this.observers, work, run, (parentRun, workId) => this.watchSubagent(parentRun, workId));
  }
  /** A parent's original observer ends with the parent. Later commands may resume
   * several of its children. Share one subscription until all of them settle. */
  watchSubagent(parentRun: AgentRunRef, workId: string): void {
    watchSubagentRun(this.ports, this.stopped.signal, this.resumed, parentRun, workId);
  }
  /** What may go on now among this person's works, taken up once each (the runtime asks again only after a round). */
  private async takeUpWaiting(): Promise<void> {
    for (const work of this.works()) {
      if (this.stopped.signal.aborted) return;
      await this.takeUp(work).then(() => this.takeUpFailures.worked(work.work_id), (error: unknown) => this.takeUpFailures.failed(work.work_id, error));
    }
  }

  /** Start the work's continuation if it may go on now (after the Host attached, or once the person said yes to it). */
  async takeUp(work: StoredWork): Promise<AgentContinuationStartAnswer | undefined> {
    const view = await this.view(work), next = view?.continuation;
    if (!view?.wait || !next || next.state !== "eligible" || !next.auto || next.reason) return undefined;
    return this.startFor({ runtime_id: RUNTIME, project_id: owner(work), session_id: work.session_id!, owner: ASSISTANT_OWNER,
      request_key: next.request_key, wait_id: view.wait.wait_id, taskboard_id: next.taskboard_id, node_id: next.node_id, rounds_alone: roundsOnItsOwn(this.ports.store.rounds(work.work_id)) });
  }

  /**
   * The runtime asks to start a work's continuation. A wait the Host armed for a work's parts is the hand-back's (assistant-delegation.ts)
   * and is left to it; a work the person stopped, is sending to now, or that went on by itself too many rounds in a row is not started.
   */
  async startFor(request: AgentContinuationStartRequest): Promise<AgentContinuationStartAnswer> {
    for (;;) {
      const work = this.works().find(one => owner(one) === request.project_id && one.session_id === request.session_id);
      if (!work || this.stopped.signal.aborted) return laterAnswer("assistant.continuation_not_mine");
      // One start of a work at a time: the runtime's ask and the Host's own take-up after attaching may arrive together.
      // After the in-flight attempt settles, reuse its settled outcome for the same request_key or re-evaluate fresh state
      // instead of returning `later` unconditionally (the SDK does not re-ask after `later` until another round ends).
      const before = this.starts.get(work.work_id);
      if (before) {
        const prior = await before.promise.catch(() => undefined);
        if (this.stopped.signal.aborted) return laterAnswer("assistant.continuation_not_mine");
        if (before.requestKey === request.request_key && prior && !("later" in prior)) return prior;
        continue;
      }
      const entry = { requestKey: request.request_key, promise: this.startWork(request, work) };
      this.starts.set(work.work_id, entry);
      try {
        return await entry.promise;
      } finally {
        if (this.starts.get(work.work_id) === entry) this.starts.delete(work.work_id);
      }
    }
  }

  private async startWork(request: AgentContinuationStartRequest, work: StoredWork): Promise<AgentContinuationStartAnswer> {
    // Capture the latest round before any await so a round started while reading view/session supersedes this continuation.
    const initialLastRoundId = this.ports.store.rounds(work.work_id).at(-1)?.run_id;
    const view = await this.view(work);
    if (!view?.wait || view.wait.wait_id !== request.wait_id) return laterAnswer("assistant.handback_by_delegations");
    // The wait is over and the runtime says go on: met, or failed or ran out with "go on anyway" (a subagent sent off in the
    // background coming back unfinished is one). Which settled waits go on is the runtime's call, made on the continuation.
    if (work.continuation_hold || !SETTLED.includes(view.wait.state)) {
      await this.ports.changed(work, () => !this.stopped.signal.aborted).catch(() => undefined);
      return laterAnswer(work.continuation_hold ? "assistant.work_held" : "assistant.wait_open");
    }
    if (this.busy.has(work.work_id)) return laterAnswer("assistant.send_in_progress");
    const adapter = (await this.ports.host()).adapter(RUNTIME);
    const session = await adapter.readSession({ runtime_id: RUNTIME, session_id: request.session_id });
    if (session.recovery || session.latest_run && !isTerminalAgentPhase(session.latest_run.phase)) return laterAnswer("agent.session_busy");
    const native = view.wait.background_subtasks && await this.ports.sdkReturn?.(work, view.wait.background_subtasks);
    if (view.wait.background_subtasks && !native) return laterAnswer("assistant.work_changed");
    // So many rounds in a row that no person wrote: the work stops here and says so; the person's next word starts the count again.
    const auto = roundsOnItsOwn(this.ports.store.rounds(work.work_id));
    const { autoRounds } = this.ports.store.preferences.budgets(this.ports.actorId);
    if (auto >= autoRounds) {
      this.ports.notify?.(work, handoffBlocked(work.title, roundLimit(autoRounds)), `auto-cap-${request.request_key}`.slice(0, 80));
      return { refused: { code: "assistant.auto_round_cap" } };
    }
    if (!this.stepGate.pass(work, "continuation", request.request_key, session.latest_run?.ref.run_id ?? null)) {
      const asked = whenThere(() => this.ports.store.get(this.ports.actorId, work.work_id));
      if (asked) await this.ports.changed(asked, () => !this.stopped.signal.aborted).catch(() => undefined);
      if (!asked || asked.archived || asked.continuation_hold || asked.executor.kind !== "assistant" || asked.session_id !== request.session_id) {
        return laterAnswer("assistant.work_changed");
      }
      return laterAnswer("assistant.step_asked");
    }
    let entered = false;
    const current = () => {
      if (this.stopped.signal.aborted || (native && !native()) || (this.busy.get(work.work_id) ?? 0) > (entered ? 1 : 0)) return false;
      const now = whenThere(() => this.ports.store.get(this.ports.actorId, work.work_id));
      if (!now || now.archived || now.continuation_hold || now.executor.kind !== "assistant" || now.reply_target || now.delegated_by?.taken_back_at) return false;
      if (owner(now) !== request.project_id || now.session_id !== request.session_id) return false;
      if (now.step_gate) return false;
      if (now.ask_each_step && !(now.step_answer?.request_key === request.request_key && now.step_answer.decision === "approve")) return false;
      return this.ports.store.rounds(work.work_id).at(-1)?.run_id === initialLastRoundId;
    };
    if (!current()) return laterAnswer("assistant.work_changed");
    const live = this.ports.store.get(this.ports.actorId, work.work_id);
    this.enter(work.work_id);
    entered = true;
    try {
      const started = await this.ports.start(live, view.wait, current, session.latest_run?.ref);
      const runId = (started as { run_id?: unknown } | undefined)?.run_id;
      return typeof runId === "string" ? { run: { run_id: runId, session_id: request.session_id } } : laterAnswer("assistant.not_started");
    } catch (error) {
      // A revoked or stale start changes no wait and writes no business record: it stays eligible for the next round.
      if (!current()) return laterAnswer("assistant.work_changed");
      const code = (error as { code?: unknown } | undefined)?.code;
      return { refused: { code: typeof code === "string" ? cutHead(code, 64) : "assistant.start_failed" } };
    } finally { this.end(work.work_id); }
  }
}

async function readContinuationState(
  ports: Ports,
  work: StoredWork,
  fallback: AssistantWorkState,
  inspectActual: boolean,
  readView: () => Promise<AgentCollaborationSessionView | undefined>,
  waitReads: ReturnType<typeof repeatingFailure>,
  stopReads: ReturnType<typeof repeatingFailure>,
): Promise<AssistantWorkState> {
  if (work.delegated_by && work.executor.kind === "assistant" && ports.store.requests.pendingStops(ports.actorId, work.work_id).some(stop => stop.accepted)) return "needs-check";
  if (work.pending_delegation && ports.unconfirmed?.(work.work_id)) return "needs-check";
  const hold = !inspectActual && work.executor.kind === "assistant" && work.continuation_hold;
  if (hold && pendingAssistantControl(work, fallback)) return fallback;
  if (fallback === "needs-check" || fallback === "failed") {
    if (hold !== "stopped") return fallback;
    try {
      const end = await assistantWorkEnding(await ports.host(), work)?.read();
      stopReads.worked("home");
      return end?.lifecycle === "ended" && end.ended_reason === "stopped" ? "stopped" : fallback;
    } catch (error) {
      stopReads.failed("home", error, { work_id: work.work_id });
      return fallback;
    }
  }
  if (work.delegated_by && (work.pending_delegation || ports.queued?.(work.work_id)) && hold !== "stopped") return "queued";
  if (hold === "input" && fallback === "idle" && !ports.store.rounds(work.work_id, 1).length) return "idle";
  if (hold === "input") return "paused";
  if (hold === "stopped") return "stopped";
  if (work.step_gate && work.executor.kind === "assistant") return "waiting-review";
  if (!["completed", "idle"].includes(fallback)) return fallback;
  try {
    const view = await readView(), next = view?.continuation;
    let state: AssistantWorkState = fallback;
    if (next?.state === "blocked" || next?.state === "needs-reconciliation" || next?.reason) state = "needs-check";
    else if (view?.wait?.state === "waiting" || next?.state === "eligible") {
      state = hold === "paused" ? "paused" : "waiting-input";
      if (state !== "paused" && view?.wait?.background_subtasks && (next?.state !== "eligible" || next.auto)) {
        const board = await (await ports.host()).adapter(RUNTIME).conversationBoard?.read(sessionRef(work));
        if (!board) return "unreadable";
        if (!board.tasks.some(task => task.state === "waiting" && task.holder?.kind === "session" && task.holder.relation === "subtask")) state = "running";
      }
    }
    waitReads.worked("home");
    return state;
  } catch (error) {
    if (inspectActual) throw error;
    waitReads.failed("home", error, { work_id: work.work_id });
    return "unreadable";
  }
}

function watchContinuationRun(
  ports: Ports,
  signal: AbortSignal,
  observers: Set<() => void>,
  work: StoredWork,
  run: AgentRunRef,
  onSubagent: (parentRun: AgentRunRef, workId: string) => void,
): void {
  void ports.host().then(async host => {
    if (signal.aborted) return;
    const adapter = host.adapter(RUNTIME);
    const stops: Array<() => void> = [];
    let ended = false, replaying = true;
    const cleanup = () => { for (const stop of stops.splice(0)) { try { stop(); } catch { /* ignore */ } } observers.delete(cleanup); };
    const finish = () => {
      if (ended) return;
      ended = true;
      ports.onProgress?.();
      queueMicrotask(cleanup);
      if (!signal.aborted) void ports.changed(work, () => !signal.aborted).catch(() => undefined);
    };
    const progress = () => { if (!replaying && !ended) ports.onProgress?.(); };
    const offRun = adapter.observe(run, view => {
      if (work.delegated_by) ports.delegation?.(work, run.run_id, view.phase);
      if (!isTerminalAgentPhase(view.phase)) { progress(); return; }
      if (!ended && view.activity.some(step => step.child_run && step.state === "started")) onSubagent(run, work.work_id);
      finish();
    });
    stops.push(offRun);
    replaying = false;
    if (ended) { cleanup(); return; }
    observers.add(cleanup);
    const graph = work.delegated_by?.taskboard_id ?? work.taskboard_id;
    if (graph) {
      try { const offBoard = adapter.collaboration?.boards?.watch(graph, progress); if (offBoard) stops.push(offBoard); }
      catch { /* no graph to hear */ }
    }
    if (adapter.subagents?.subscribe) {
      try {
        const offSub = await adapter.subagents.subscribe(run, kind => {
          if (ended || signal.aborted) return;
          if (kind === "delta") progress();
          else ports.store.subtasksChanged(work.work_id);
        });
        if (ended || signal.aborted) offSub(); else stops.push(offSub);
      } catch { /* subagent subscription optional */ }
    }
  }).catch(() => undefined);
}

function watchSubagentRun(
  ports: Ports,
  signal: AbortSignal,
  resumed: Map<string, () => void>,
  parentRun: AgentRunRef,
  workId: string,
): void {
  void ports.host().then(async host => {
    if (signal.aborted) return;
    const port = host.adapter(RUNTIME).subagents;
    if (!port?.subscribe) return;
    const key = JSON.stringify([parentRun.session_id, parentRun.run_id]);
    resumed.get(key)?.();
    let off: (() => void) | undefined, done = false, checking = false, changed = false;
    const cleanup = () => { if (done) return; done = true; resumed.delete(key); off?.(); };
    resumed.set(key, cleanup);
    const check = async () => {
      if (done) return;
      ports.store.subtasksChanged(workId);
      changed = true;
      if (checking) return;
      checking = true;
      try {
        while (!done && changed) {
          changed = false;
          const children = await port.list(parentRun);
          if (!changed && !children.some(child => child.state === "running")) cleanup();
        }
      } catch { cleanup(); } finally { checking = false; }
    };
    try {
      off = await port.subscribe(parentRun, kind => {
        if (done) return;
        if (kind === "delta") ports.onProgress?.();
        else void check();
      });
    } catch (error) { cleanup(); throw error; }
    if (done) { off(); return; }
    await check();
  }).catch(() => undefined);
}

type Gate = NonNullable<StoredWork["step_gate"]>;

type StepGatePorts = {
  store: Pick<AssistantStore, "get" | "update">; actorId: string; now: () => Date;
  /** Start the step that was held, as it would have started by itself: the hand-back of the work's parts, or the runtime's continuation. */
  goOn(work: StoredWork, gate: Gate): Promise<void>;
};

/**
 * 「每步先问我」 (PWA-156, user decision 2026-11-15): a work the person switched it on for goes on by itself only after a yes. Each
 * time it would — its parts handed back, or a wait it was waiting on ended — the step is held and the work asks 「接着做下一步？」
 * on its task and in its conversation, as a confirmation the Host keeps (not the runtime's: nothing ran yet). A yes starts that
 * step the way it would have started; a no leaves it for the person's next word. The limit on rounds in a row still applies.
 */
const MAX_PASS_ATTEMPTS = 4;

export class AssistantStepGate {
  constructor(private readonly ports: StepGatePorts) {}

  /**
   * Whether the step under `request_key` may start now. With the switch off it always may; with it on, only after a yes for that
   * step. The first time it is held the ask is written on the work against its current `revision` (retrying bounded CAS conflicts
   * from unrelated updates such as auto-titling or draft saves, while never overwriting an existing ask, an approved/rejected step,
   * or a newer step answer).
   */
  pass(work: StoredWork, path: Gate["path"], request_key: string, run_id: string | null): boolean {
    const initialAnswer = work.step_answer;
    let candidate = work;
    if (!candidate.ask_each_step) {
      const latest = whenThere(() => this.ports.store.get(this.ports.actorId, work.work_id));
      if (!latest?.ask_each_step) return true;
      candidate = latest;
    }
    const decideExisting = (row: StoredWork): boolean | undefined => {
      if (row.archived || row.continuation_hold || row.executor.kind !== "assistant" || row.session_id !== work.session_id) return false;
      if (!row.ask_each_step) return true;
      if (row.step_gate) return false;
      if (row.step_answer?.request_key === request_key) return row.step_answer.decision === "approve";
      return undefined;
    };
    for (let attempt = 0; attempt < MAX_PASS_ATTEMPTS; attempt++) {
      const immediate = decideExisting(candidate);
      if (immediate !== undefined) return immediate;
      if (candidate.step_answer?.request_key !== initialAnswer?.request_key || candidate.step_answer?.decision !== initialAnswer?.decision) return false;
      try {
        this.ports.store.update(this.ports.actorId, candidate.work_id, candidate.revision,
          { step_gate: { id: `next-step-${randomUUID()}`, path, request_key, run_id, asked_at: this.ports.now().toISOString() } }, false);
        return false;
      } catch (error) {
        if (!(error instanceof ActionError && error.code === "assistant.conflict")) throw error;
        const current = whenThere(() => this.ports.store.get(this.ports.actorId, work.work_id));
        if (!current) return false;
        candidate = current;
      }
    }
    return decideExisting(candidate) ?? false;
  }

  /** The person's answer to the ask (through the conversation's card or the task's row): the same answer either way. */
  async answer(workId: string, review_id: string, version: string, decision: "approve" | "reject", assertCurrent?: () => void): Promise<boolean> {
    const work = this.ports.store.get(this.ports.actorId, workId), gate = work.step_gate;
    if (!gate || gate.id !== review_id) return false;
    if (gate.request_key !== version) throw assistantErrors.stale("Step question changed or closed", { key: "workbench.assistant.error.step-changed" });
    if (!["approve", "reject"].includes(decision)) throw assistantErrors.invalid("Missing step decision", { key: "workbench.assistant.error.step-decision" });
    assertCurrent?.();
    const now = this.ports.store.update(this.ports.actorId, workId, null, { step_gate: undefined, step_answer: { request_key: gate.request_key, decision } }, false);
    if (decision === "approve") await this.ports.goOn(now, gate);
    return true;
  }

  /** Transfer refuses only the displayed step, without starting it or changing the person's preference. */
  withdrawForHandoff(work: StoredWork): StoredWork {
    const gate = work.step_gate;
    if (!gate) throw assistantErrors.stale("The step is no longer waiting", { key: "workbench.assistant.error.step-changed" });
    return this.ports.store.update(this.ports.actorId, work.work_id, work.revision,
      { step_gate: undefined, step_answer: { request_key: gate.request_key, decision: "reject", handoff: gate } }, false);
  }

  /** Switch it on or off. Off while a step is held answers yes for it: nothing asks any more, so the step goes on. */
  async set(workId: string, on: unknown): Promise<StoredWork> {
    if (typeof on !== "boolean") throw assistantErrors.invalid("Step gate requires a boolean", { key: "common.error.invalid" });
    const work = this.ports.store.get(this.ports.actorId, workId);
    if (work.executor.kind === "plugin" || work.reply_target) throw assistantErrors.invalid("Plugin controls its own steps", { key: "workbench.assistant.error.plugin-steps" });
    const updated = this.ports.store.update(this.ports.actorId, workId, null, { ask_each_step: on ? true : undefined }, false);
    if (!on && work.step_gate) await this.answer(workId, work.step_gate.id, work.step_gate.request_key, "approve");
    return whenThere(() => this.ports.store.get(this.ports.actorId, workId)) ?? updated;
  }
}

/** The held step as a confirmation of the work's (its conversation's card and its task's row read it like any other), in the reader's language. */
export function stepReview(work: Pick<StoredWork, "step_gate">): AssistantPendingReview[] {
  const gate = work.step_gate;
  return gate ? [{ review_id: gate.id, version: gate.request_key, decisions: { approve: { available: true }, reject: { available: true } }, kind: ASSISTANT_NEXT_STEP_REVIEW, run_id: gate.run_id, summary: uiText.text("workbench.assistant-step-gate.ask"),
    fields: [{ label: uiText.text("workbench.assistant-step-gate.why-label"), value: uiText.text(gate.path === "hand-back" ? "workbench.assistant-step-gate.why-hand-back" : "workbench.assistant-step-gate.why-continuation") }],
    requested_at: gate.asked_at }] : [];
}
