import type { AgentHost } from "@molis-ai/molis-work-service-agent-host";
import { pendingAssistantControl, RUNTIME, sessionRef, workPartition, type AssistantHostParts } from "./assistant-service-shared.js";
import { agentRoundOver, type AgentActionReviewControl, type AgentRunRef, type AgentRunView } from "@molis-ai/molis-work-contracts/services/agent-host";
import { heldForPerson, openWaits, waitingRounds, type AgentCollaborationCondition, type AgentCollaborationSessionView, type AgentCollaborationWait, type AgentCollaborationWaitState, type AgentContinuationStartAnswer, type AgentContinuationStartRequest, type AgentContinuationView } from "@molis-ai/molis-work-contracts/services/agent-collaboration";
import { ASSISTANT_INSTALL_ID, ASSISTANT_PLUGIN_ID, type AssistantWorkState, assistantStateResumes } from "@molis-ai/molis-work-contracts/services/assistant";
import type { AssistantStore, StoredWork } from "./assistant-store.js";
import { stateOf } from "./assistant-present.js";
import { reaskBusy, whenThere, handoffBlocked, roundLimit, savedFailure } from "./assistant-errors.js";
import { assistantWorkEnding, inAssistantWorkEffect } from "./assistant-work-permissions.js";
import { attentionChanged } from "@molis-ai/molis-work-service-attention";
import { CONNECTOR_SETUP_CHECKER } from "@molis-ai/molis-work-service-connectors";
import type { AssistantDelegations } from "./assistant-delegation.js";
import type { HandBackEvent } from "./assistant-inputs.js";
import { repeatingFailure } from "@molis-ai/molis-work-host-base";
import { cutHead } from "@molis-ai/molis-work-plugin-sdk/whole-units";

/** Whose sessions the Assistant's works are: the owner its continuations are registered and asked for under. */
const ASSISTANT_OWNER = { plugin_id: ASSISTANT_PLUGIN_ID, install_id: ASSISTANT_INSTALL_ID };

const owner = (work: StoredWork) => workPartition(work);

const laterAnswer = (code: string): AgentContinuationStartAnswer => ({ later: { code } });

/** A wait the runtime may continue past: one still waiting, cancelled or awaiting reconciliation starts nothing. */
const SETTLED: readonly AgentCollaborationWaitState[] = ["satisfied", "failed", "expired"];
/** What waited may go on now, or is being asked about: the runtime's own word for it. A wait the person gave up has none. */
const isDue = (next: AgentContinuationView | undefined): boolean => next?.state === "eligible" || next?.state === "claimed";

type Ports = Pick<AssistantHostParts, "serveStarts"> & {
  store: AssistantStore; actorId: string; host(): Promise<AgentHost>;
  /** Start the round the work goes on in: from a wait of its own rounds, or from what its parts handed back. */
  start(work: StoredWork, from: { readonly rounds: readonly string[] } & ({ wait: AgentCollaborationWait; continued_from?: AgentRunRef } | { event: HandBackEvent }), current: () => boolean): Promise<{ run_id?: string } | unknown>;
  handedBack?: AssistantDelegations["handedBack"];
  nothingBack?: AssistantDelegations["nothingBack"];
  sdkReturn?: import("./assistant-sdk-subtasks.js").AssistantSdkSubtasks["returnGuard"];
  delegation?: (work: StoredWork, round: Pick<AgentRunView, "ref" | "phase" | "stop_reason_code">) => void;
  unconfirmed?: (id: string) => boolean;
  queued?: (id: string) => boolean;
  /** An accepted part whose input nobody has taken up yet. */
  waitsForTurn?: (work: StoredWork) => Promise<boolean>;
  /** A part that one of these rounds handed out has not ended yet. */
  partsUnderWay?: (work: StoredWork, rounds: readonly string[]) => Promise<boolean>;
  changed(work: StoredWork, current: () => boolean): Promise<void>;
  /** A live run, subagent, or board changed: signal the Home's `/api/events` SSE stream. */
  onProgress?(): void;
  /** The work could not go on by itself and waits for the person: why. */
  held?(work: StoredWork, text: ReturnType<typeof handoffBlocked>): void;
};

/**
 * Starts this person's works again when a wait they were waiting on is over (specs/work-line/spec.md, result return): the
 * runtime asks, only when the work's session has no round going or starting, and the answer is the round started, `later`, or a
 * refusal that holds the continuation for the person. No model call is made while a wait is pending, and nothing is polled.
 */
export class AssistantContinuations {
  private readonly busy = new Map<string, number>();
  /** Works a round is being started for now: the runtime asks about one session at a time. */
  private readonly starts = new Set<string>();
  private readonly waitReads = repeatingFailure("assistant", "continuation_state_unreadable");
  private readonly stopReads = repeatingFailure("assistant", "stop_receipt_unreadable");
  /** The runtime could not be reached to serve the starter: written when it starts failing, again once it has been served. */
  private readonly starterFailures = repeatingFailure("assistant", "continuation_starter_failed");
  private readonly inputs = new Map<string, symbol>();
  private readonly stopped = new AbortController();
  private readonly observers = new Set<() => void>();
  private readonly resumed = new Map<string, () => void>();
  private serving: Promise<void> | undefined;
  private withdraw_: (() => void) | undefined;
  constructor(private readonly ports: Ports) {}
  get signal(): AbortSignal { return this.stopped.signal; }
  close(): void { this.stopped.abort(); this.withdraw_?.(); for (const off of this.observers) off(); this.observers.clear(); for (const off of this.resumed.values()) off(); }
  private works() { return this.ports.store.list(this.ports.actorId, { limit: Number.MAX_SAFE_INTEGER }).filter(work => work.executor.kind === "assistant" && work.session_id && !work.reply_target); }
  /** The existing observed-state projection makes an interrupted or waiting work start the runtime on Host restart. */
  pending(): boolean { return this.works().some(work => !work.continuation_hold && assistantStateResumes(this.ports.store.observed.of(this.ports.actorId, work.work_id))); }
  /** Serve the Home's starter for the Assistant's sessions; what became ready while nothing did is asked for then. */
  attach(): void {
    if (this.stopped.signal.aborted) return;
    this.serving ??= this.ports.host().then(host => {
      if (this.stopped.signal.aborted) return;
      this.withdraw_ = this.ports.serveStarts(host, ASSISTANT_OWNER, request => {
        // A wait is over: what the person's own pages show of it may have changed.
        attentionChanged(null);
        return this.startFor(request);
      });
      this.starterFailures.worked("home");
    }).catch(error => { this.serving = undefined; this.starterFailures.failed("home", error); throw error; });
    void this.serving.catch(() => undefined);
  }
  /** The person let the work go on again: what it could go on with is asked for once more. */
  async again(work: StoredWork): Promise<void> {
    this.attach();
    await this.serving;
    if (work.session_id) (await this.ports.host()).adapter(RUNTIME).collaboration?.ownerRuns({ project_id: owner(work), ...ASSISTANT_OWNER }, work.session_id);
  }
  /** Whether a round the work goes on in by itself is being started: a stop reaches it before there is a run to stop. */
  starting(workId: string): boolean { return this.starts.has(workId); }
  /** Whether what the work waited for is here and a round is about to take it up. The runtime lets results that come close together gather first, so a stop may come before any start. */
  async due(work: StoredWork): Promise<boolean> {
    return isDue((await this.#read(work))?.continuation);
  }
  /** What the work waits for, in its own rounds' words. The wait for its parts is the Host's and shows as its parts do; it is read by its id. */
  async view(work: StoredWork, wait_id?: string): Promise<AgentCollaborationSessionView | undefined> {
    const view = await this.#read(work, wait_id);
    return wait_id === undefined && view?.wait?.by === "app" ? undefined : view;
  }
  /** Whether it goes on from the parts these rounds handed out (`HostedPorts`). */
  async fromParts(work: StoredWork, rounds: readonly string[]): Promise<"running" | "waiting" | null> {
    const open = openWaits(await this.#read(work)).find(({ wait }) => wait.by === "app" && wait.for_rounds.some(run => rounds.includes(run)));
    return open ? heldForPerson(open) ? "waiting" : "running" : await this.ports.partsUnderWay?.(work, rounds) ? "running" : null;
  }
  /** The rounds something still waits there for, as another is about to begin. */
  async waiting(work: StoredWork): Promise<readonly string[]> { return waitingRounds(await this.#read(work)); }
  async #read(work: StoredWork, wait_id?: string): Promise<AgentCollaborationSessionView | undefined> {
    if (!work.session_id || work.executor.kind !== "assistant" || work.reply_target) return undefined;
    const adapter = (await this.ports.host()).adapter(RUNTIME);
    return (await adapter.collaboration?.read(owner(work), work.session_id, wait_id))?.[0];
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
        { ...(options?.writeDraft !== false ? { draft: text } : {}), continuation_hold: "input" }, false);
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
    // One whose round is being started is not the Host's to give up any more: the hold or the newer Send this follows refuses that start.
    if (!view?.wait || view.continuation?.starting || view.continuation?.state === "started" || view.continuation?.state === "cancelled") return false;
    const adapter = (await this.ports.host()).adapter(RUNTIME);
    const cancel = () => adapter.collaboration!.control(owner(work), { kind: "cancel-wait", wait_id: view.wait!.wait_id, note }, this.ports.actorId);
    if (authority) await inAssistantWorkEffect(adapter, authority, cancel);
    else await cancel();
    return true;
  }
  watch(work: StoredWork, run: AgentRunRef): void {
    // Whoever starts a work's rounds also starts those it goes on in by itself, in a Host nobody attached a schedule to as well.
    this.attach();
    watchContinuationRun(this.ports, this.stopped.signal, this.observers, work, run, (parentRun, workId) => this.watchSubagent(parentRun, workId));
  }
  /** A parent's original observer ends with the parent. Later commands may resume
   * several of its children. Share one subscription until all of them settle. */
  watchSubagent(parentRun: AgentRunRef, workId: string): void {
    watchSubagentRun(this.ports, this.stopped.signal, this.resumed, parentRun, workId);
  }
  /**
   * The runtime asks to start a work's continuation: a wait of its own is over, or a part it handed out came back. A work the person
   * stopped, is sending to now, or that went on by itself too many rounds in a row is not started.
   */
  async startFor(request: AgentContinuationStartRequest): Promise<AgentContinuationStartAnswer> {
    const work = this.works().find(one => owner(one) === request.project_id && one.session_id === request.session_id);
    if (!work || this.stopped.signal.aborted) return laterAnswer("assistant.continuation_not_mine");
    this.starts.add(work.work_id);
    try { return await this.startWork(request, work); } finally { this.starts.delete(work.work_id); }
  }

  private async startWork(request: AgentContinuationStartRequest, work: StoredWork): Promise<AgentContinuationStartAnswer> {
    // Capture the latest round before any await so a round started while reading view/session supersedes this continuation.
    const initialLastRoundId = this.ports.store.rounds(work.work_id).at(-1)?.run_id;
    // A wait of its own rounds; the one for its parts is the Host's, and what they brought is read from them (`handedBack`).
    const view = await this.view(work, request.wait_id), seen = view?.wait, wait = seen && seen.by !== "app" ? seen : undefined;
    // The wait is over and the runtime says go on: met, or failed or ran out with "go on anyway" (a subagent sent off in the
    // background coming back unfinished is one). Which settled waits go on is the runtime's call, made on the continuation; and so is
    // one gone on from with nothing back yet, as a sub-task asks the work something.
    if (work.continuation_hold || wait && !SETTLED.includes(wait.state) && !isDue(view?.continuation)) {
      await this.ports.changed(work, () => !this.stopped.signal.aborted).catch(() => undefined);
      return laterAnswer(work.continuation_hold ? "assistant.work_held" : "assistant.wait_open");
    }
    // Nothing says when a message that starts no round is done with.
    if (this.busy.has(work.work_id)) return { later: { code: "assistant.send_in_progress", again: true } };
    const adapter = (await this.ports.host()).adapter(RUNTIME);
    const session = await adapter.readSession({ runtime_id: RUNTIME, session_id: request.session_id });
    if (session.recovery || session.latest_run && !agentRoundOver(session.latest_run)) return laterAnswer("agent.session_busy");
    const native = wait?.background_subtasks && await this.ports.sdkReturn?.(work, wait.background_subtasks);
    const back = wait ? undefined : await this.ports.handedBack?.(work, session.latest_run);
    if (wait?.background_subtasks && !native) return laterAnswer("assistant.work_changed");
    if (!wait && !back) return seen && await this.ports.nothingBack?.(work, seen) || laterAnswer("assistant.work_changed");
    // So many rounds in a row it went on in by itself, as the platform counts them: the work stops here and says so. What somebody starts begins the count again, a time the person set included.
    const { autoRounds } = this.ports.store.preferences.budgets(this.ports.actorId);
    if (request.rounds_alone >= autoRounds) {
      this.ports.held?.(work, handoffBlocked(work.title, roundLimit(autoRounds)));
      return { refused: { code: "assistant.auto_round_cap" } };
    }
    let entered = false;
    const current = () => {
      if (this.stopped.signal.aborted || (native && !native()) || (this.busy.get(work.work_id) ?? 0) > (entered ? 1 : 0)) return false;
      const now = whenThere(() => this.ports.store.get(this.ports.actorId, work.work_id));
      if (!now || now.archived || now.continuation_hold || now.executor.kind !== "assistant" || now.reply_target || now.delegated_by?.taken_back_at) return false;
      if (owner(now) !== request.project_id || now.session_id !== request.session_id) return false;
      try { back?.assertCurrent(); } catch { return false; }
      return this.ports.store.rounds(work.work_id).at(-1)?.run_id === initialLastRoundId;
    };
    if (!current()) return laterAnswer("assistant.work_changed");
    const live = this.ports.store.get(this.ports.actorId, work.work_id);
    this.enter(work.work_id);
    entered = true;
    try {
      const started = await this.ports.start(live, { rounds: seen?.for_rounds ?? [], ...(back ? { event: back.event } : { wait: wait!, continued_from: session.latest_run?.ref }) }, current);
      const runId = (started as { run_id?: unknown } | undefined)?.run_id;
      return typeof runId === "string" ? { run: { run_id: runId, session_id: request.session_id } } : laterAnswer("assistant.not_started");
    } catch (error) {
      // A revoked or stale start changes no wait and writes no business record: it stays eligible for the next round.
      if (!current()) return laterAnswer("assistant.work_changed");
      this.ports.held?.(work, handoffBlocked(work.title, savedFailure(error)));
      const code = (error as { code?: unknown } | undefined)?.code;
      return { refused: { code: typeof code === "string" ? cutHead(code, 64) : "assistant.start_failed" } };
    } finally { this.end(work.work_id); }
  }
}

/** What only the person can bring about: their answer, or an account they connect. Any other wait ends by itself, and is told as work that goes on. */
const personsPart = ({ kind, ref }: AgentCollaborationCondition): boolean => kind === "pending" || kind === "external" && ref === CONNECTOR_SETUP_CHECKER;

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
  const waitsForTurn = await ports.waitsForTurn?.(work) ?? false;
  if (waitsForTurn && ports.unconfirmed?.(work.work_id)) return "needs-check";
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
  if (work.delegated_by && (waitsForTurn || ports.queued?.(work.work_id)) && hold !== "stopped") return "queued";
  if (hold === "input" && fallback === "idle" && !ports.store.rounds(work.work_id, 1).length) return "idle";
  if (hold === "input") return "paused";
  if (hold === "stopped") return "stopped";
  if (!["completed", "idle"].includes(fallback)) return fallback;
  try {
    const view = await readView(), next = view?.continuation;
    let state: AssistantWorkState = fallback;
    if (next?.state === "blocked" || next?.state === "needs-reconciliation" || next?.reason) state = "needs-check";
    else if (view?.wait?.state === "waiting" || next?.state === "eligible") {
      state = hold === "paused" ? "paused" : heldForPerson(view!) || view!.wait?.conditions.some(personsPart) ? "waiting-input" : "running";
      if (state === "running" && view!.wait?.background_subtasks) {
        const board = await (await ports.host()).adapter(RUNTIME).conversationBoard?.read(sessionRef(work));
        if (!board) return "unreadable";
        if (board.tasks.some(task => task.state === "waiting" && task.holder?.kind === "session" && task.holder.relation === "subtask")) state = "waiting-input";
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
    let ended = false, replaying = true, stands: AssistantWorkState | undefined;
    // What the runtime alone knows of a round, that it came to wait for the person, goes on or is over, is a change of the work like a saved one.
    const moved = () => { if (!signal.aborted) ports.store.workChanged(work.work_id); };
    const cleanup = () => { for (const stop of stops.splice(0)) { try { stop(); } catch { /* ignore */ } } observers.delete(cleanup); };
    const finish = () => {
      if (ended) return;
      ended = true;
      ports.onProgress?.();
      queueMicrotask(cleanup);
      // Told once what its end leads to is settled: whoever hears of it reads how the work stands then.
      if (!signal.aborted) void ports.changed(work, () => !signal.aborted).catch(() => undefined).then(moved);
    };
    const progress = () => { if (!replaying && !ended) ports.onProgress?.(); };
    const offRun = adapter.observe(run, view => {
      if (work.delegated_by) ports.delegation?.(work, view);
      const before = stands; stands = stateOf(view.phase, false);
      if (!agentRoundOver(view)) { if (!replaying && !ended && stands !== before) moved(); else progress(); return; }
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
