import type { AgentHost } from "@molis-ai/molis-work-service-agent-host";
import { pendingAssistantControl, RUNTIME, sessionRef, workPartition, type AssistantHostParts } from "./assistant-service-shared.js";
import { agentRoundOver, type AgentActionReviewControl, type AgentRunRef, type AgentRunView } from "@molis-ai/molis-work-contracts/services/agent-host";
import { heldForPerson, openWaits, waitingRounds, WORK_STEP, type AgentCollaborationCondition, type AgentCollaborationSessionView, type AgentCollaborationWait, type AgentCollaborationWaitState, type AgentContinuationStartAnswer, type AgentContinuationStartRequest, type AgentContinuationView } from "@molis-ai/molis-work-contracts/services/agent-collaboration";
import { ASSISTANT_INSTALL_ID, ASSISTANT_PLUGIN_ID, type AssistantWorkState, assistantStateResumes } from "@molis-ai/molis-work-contracts/services/assistant";
import type { AssistantStore, StoredWork } from "./assistant-store.js";
import { stateOf } from "./assistant-present.js";
import { reaskBusy, whenThere, handoffBlocked, unreadFirst, roundLimit, savedFailure } from "./assistant-errors.js";
import { assistantWorkEnding, inAssistantWorkEffect } from "./assistant-work-lifetimes.js";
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
  /** Start the round the work goes on in: from a wait of its own rounds, or from what its parts handed back. `changes`: the waits for something to appear or change that it takes up. `persons_part`: all of it was the person's to bring about. `handed`: the runtime has the round. */
  start(work: StoredWork, from: { readonly rounds: readonly string[]; readonly changes?: readonly AgentCollaborationWait[]; /** Nothing else is what it goes on from. */ readonly only_changes?: true; readonly persons_part?: true; handed(): void } & ({ wait: AgentCollaborationWait; continued_from?: AgentRunRef } | { event: HandBackEvent }), current: () => boolean): Promise<{ run_id?: string } | unknown>;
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
  /** Something it waited for was given up. */
  gaveUp?(work: StoredWork): void;
  /** The work could not go on by itself and waits for the person: why. */
  held?(work: StoredWork, text: ReturnType<typeof handoffBlocked> | ReturnType<typeof unreadFirst>): void;
  /** Whether the person holds back all that runs by itself where the work is (`automatic.hold`). */
  pausedThere?(work: StoredWork): boolean;
  /** Has it asked about once more when that is over. */
  afterPause?(work: StoredWork): void;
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
    return openWaits(await this.#read(work)).some(({ continuation }) => isDue(continuation));
  }
  /** All the work's own rounds wait for, newest first: each stands by itself, whatever the person says meanwhile. The wait for its parts is the Host's and shows as its parts do. */
  async waits(work: StoredWork): Promise<OwnWait[]> { return ownWaits(await this.#read(work)); }
  /** All that the conversations of a project still wait for and that comes about without the person, for the one table of what runs by itself. */
  async standingIn(project_id: string): Promise<{ work: StoredWork; wait: AgentCollaborationWait }[]> {
    const works = new Map(this.works().filter(work => owner(work) === project_id).map(work => [work.session_id!, work]));
    const views = works.size ? await (await this.ports.host()).adapter(RUNTIME).collaboration?.read(project_id) ?? [] : [];
    // What is here and held back by the person's pause goes on once that is over, and can be stopped until then.
    const stands = (work: StoredWork, { wait, continuation }: OwnWait) => wait.state === "waiting" || continuation?.state === "eligible" && waitsForChange(wait) && !!this.ports.pausedThere?.(work);
    return views.flatMap(view => { const work = works.get(view.session_id); return work ? ownWaits(view).filter(one => stands(work, one) && endsByItself(one.wait)).map(({ wait }) => ({ work, wait })) : []; });
  }
  /** Whether all that is open here is something it waits for, also where the person has to bring that about: no round is stopped on it, and another may begin beside it. */
  async onlyWaits(work: StoredWork): Promise<boolean> {
    const waits = await this.waits(work);
    return waits.length > 0 && waits.every(({ wait }) => wait.state === "waiting" && !wait.background_subtasks);
  }
  /** What the work waits for that only the person can bring about, by its ids. */
  async personsWaits(work: StoredWork): Promise<string[]> {
    return (await this.waits(work)).flatMap(one => !one.wait.background_subtasks && standsAt(one) === "waiting-input" ? [one.wait.wait_id] : []);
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
    return readContinuationState(this.ports, work, fallback, inspectActual, () => this.waits(work), this.waitReads, this.stopReads);
  }
  /** A user Send invalidates a start being prepared, even before its first await. What the work waits for stays: it goes on once that is here and this Send's round is over. */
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
      // draft). One with a session keeps the pause: nobody has read the person's newer words yet, and they may change what it waits for,
      // so nothing goes on with the older intent until they are sent (ASC-34).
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
  /** Gives up what the work waits for: all of it as the work is stopped or put away, otherwise what `which` names. Answers what was given up. `by_round`: one of its own rounds does, or begins with that. */
  async withdraw(work: StoredWork, note: string, authority: AgentActionReviewControl, which: (one: OwnWait) => boolean = () => true, by_round?: true): Promise<OwnWait[]> {
    // One that a round is taking up or being started from is not the Host's to give up any more: the hold or the newer Send this follows refuses that start.
    const given = (await this.waits(work)).filter(one => which(one) && !one.continuation?.starting && one.continuation?.state !== "claimed");
    if (!given.length) return given;
    const adapter = (await this.ports.host()).adapter(RUNTIME);
    for (const { wait: { wait_id } } of given)
      await inAssistantWorkEffect(adapter, authority, () => adapter.collaboration!.control(owner(work), { kind: "cancel-wait", wait_id, note, ...(by_round ? { by_round } : {}) }, this.ports.actorId));
    // One that a round gives up, or begins with, is tidied away as that round ends: until then it is told of.
    if (!by_round) this.ports.gaveUp?.(work);
    return given;
  }
  /** It waits for the same once more, after the person gave that up or its time ran out. */
  async waitAgain(work: StoredWork, wait_id: string, authority: AgentActionReviewControl): Promise<void> {
    const adapter = (await this.ports.host()).adapter(RUNTIME);
    await inAssistantWorkEffect(adapter, authority, () => adapter.collaboration!.control(owner(work), { kind: "wait-again", wait_id }, this.ports.actorId));
  }
  /**
   * The person says something here. What the work waits for stands, whatever they say: only the round that reads it gives a wait up
   * (`assistant.waits.withdraw`). What was held for them is over, and their word is what it was held for; the round is told of it. Helpers sent off from
   * the work's own step are waited for again as the round that takes that step up now ends; from any other step, that wait stands like the rest.
   */
  async heard(work: StoredWork, authority: AgentActionReviewControl, /** One they said themselves what becomes of. */ except?: string): Promise<OwnWait[]> {
    const said = "The user sent a new message; proceed with the latest instructions";
    // The round that begins now is what becomes of it: nothing is left undone by it, and a part that waited goes on in that round.
    const over = await this.withdraw(work, said, authority, ({ wait, continuation }) => wait.wait_id !== except && continuation !== undefined && ["blocked", "needs-reconciliation"].includes(continuation.state), true);
    return [...over, ...await this.withdraw(work, said, authority, ({ wait }) => wait.wait_id !== except && wait.background_subtasks !== undefined && wait.node_id === WORK_STEP)];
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
    const view = await this.#read(work, request.wait_id), seen = view?.wait, wait = seen && seen.by !== "app" ? seen : undefined;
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
    // Something that appeared or changed has it go on only while the person lets what runs by itself go on, and never past what they said that no round has read (S-continuation-start).
    // What was over at about the same time is taken up by the same round, so what holds for one of them holds for that round.
    const all = [view, ...await Promise.all((request.together ?? []).map(id => this.#read(work, id)))].flatMap(one => one?.wait ? [one.wait] : []), changes = all.filter(waitsForChange);
    // One the runtime has begins, whatever the person does from then on.
    let handed = false;
    const paused = () => !handed && changes.length > 0 && !!this.ports.pausedThere?.(work);
    /** What is not started now: asked about once more when the pause is over, or as the work stands then. */
    const notNow = () => { if (!paused()) return laterAnswer("assistant.work_changed"); this.ports.afterPause?.(work); return laterAnswer("assistant.automatic_paused"); };
    if (paused()) return notNow();
    // It never goes on by itself from something it waited for past what they said: that may be just what changes it. What it handed out comes back all the same.
    if (all.some(one => one.by !== "app" && !one.background_subtasks && !personsAlone(one))) {
      // A queue nobody could read says nothing of what is in it. A note of the Host's in it has no text: only what the person wrote is asked about.
      if (!session.queued_inputs) return { later: { code: "assistant.queue_unread", again: true } };
      if (session.queued_inputs.some(({ text }) => text)) { this.ports.held?.(work, unreadFirst(work.title)); return { refused: { code: "assistant.unread_words", text_key: "workbench.assistant.error.unread-words" } }; }
    }
    const native = wait?.background_subtasks && await this.ports.sdkReturn?.(work, wait.background_subtasks);
    const back = wait ? undefined : await this.ports.handedBack?.(work, session.latest_run);
    if (wait?.background_subtasks && !native) return laterAnswer("assistant.work_changed");
    if (!wait && !back) return seen && await this.ports.nothingBack?.(work, seen) || laterAnswer("assistant.work_changed");
    // So many rounds in a row it went on in by itself, as the platform counts them: the work stops here and says so. What somebody starts begins the count again, a time the person set included.
    const { autoRounds } = this.ports.store.preferences.budgets(this.ports.actorId);
    if (request.rounds_alone >= autoRounds) {
      this.ports.held?.(work, handoffBlocked(work.title, roundLimit(autoRounds), !!wait && !wait.background_subtasks));
      return { refused: { code: "assistant.auto_round_cap" } };
    }
    let entered = false;
    const current = () => {
      if (this.stopped.signal.aborted || paused() || (native && !native()) || (this.busy.get(work.work_id) ?? 0) > (entered ? 1 : 0)) return false;
      const now = whenThere(() => this.ports.store.get(this.ports.actorId, work.work_id));
      if (!now || now.archived || now.continuation_hold || now.executor.kind !== "assistant" || now.reply_target || now.delegated_by?.taken_back_at) return false;
      if (owner(now) !== request.project_id || now.session_id !== request.session_id) return false;
      try { back?.assertCurrent(); } catch { return false; }
      return this.ports.store.rounds(work.work_id).at(-1)?.run_id === initialLastRoundId;
    };
    if (!current()) return notNow();
    const live = this.ports.store.get(this.ports.actorId, work.work_id);
    this.enter(work.work_id);
    entered = true;
    try {
      const started = await this.ports.start(live, { rounds: seen?.for_rounds ?? [], ...(changes.length ? { changes } : {}), ...(changes.length && all.every(({ conditions }) => conditions.every(({ change_id }) => change_id !== undefined)) ? { only_changes: true as const } : {}), ...(all.length && all.every(personsAlone) ? { persons_part: true as const } : {}), handed: () => { handed = true; }, ...(back ? { event: back.event } : { wait: wait!, continued_from: session.latest_run?.ref }) }, current);
      const runId = (started as { run_id?: unknown } | undefined)?.run_id;
      return typeof runId === "string" ? { run: { run_id: runId, session_id: request.session_id } } : laterAnswer("assistant.not_started");
    } catch (error) {
      // A revoked or stale start changes no wait and writes no business record: it stays eligible for the next round.
      if (!current()) return notNow();
      this.ports.held?.(work, handoffBlocked(work.title, savedFailure(error), !!wait && !wait.background_subtasks));
      const code = (error as { code?: unknown } | undefined)?.code;
      return { refused: { code: typeof code === "string" ? cutHead(code, 64) : "assistant.start_failed" } };
    } finally { this.end(work.work_id); }
  }
}

/** What only the person can bring about: their answer, or an account they connect. Any other wait ends by itself, and is told as work that goes on. */
const personsPart = ({ kind, ref }: AgentCollaborationCondition): boolean => kind === "pending" || kind === "external" && ref === CONNECTOR_SETUP_CHECKER;

/** It comes about without the person, and is not the Host's own wait for what was handed out. */
export const endsByItself = (wait: AgentCollaborationWait): boolean => !wait.background_subtasks && !wait.conditions.some(personsPart);

/** It waits for nothing else: what begins from it the person began. Beside something that ends by itself, either may be what it goes on from. */
const personsAlone = ({ conditions }: AgentCollaborationWait): boolean => conditions.length > 0 && conditions.every(personsPart);

/** Something that is to appear or change is among what it waits for. */
const waitsForChange = ({ conditions }: AgentCollaborationWait): boolean => conditions.some(({ change_id }) => change_id !== undefined);

export type OwnWait = ReturnType<typeof openWaits>[number];
const ownWaits = (view: AgentCollaborationSessionView | undefined): OwnWait[] => openWaits(view).filter(({ wait }) => wait.by !== "app");

/** What one open wait makes of a work whose rounds are over; nothing for one that a round has taken up. */
function standsAt(one: OwnWait, paused = false): "needs-check" | "waiting-input" | "helpers" | "running" | "waiting" | undefined {
  const { wait, continuation: next } = one;
  if (next?.state === "blocked" || next?.state === "needs-reconciliation" || next?.reason) return "needs-check";
  if (wait.state !== "waiting" && next?.state !== "eligible") return undefined;
  if (heldForPerson(one) || wait.conditions.some(personsPart)) return "waiting-input";
  // What it waited for is here: the next round is about to begin.
  return wait.background_subtasks ? "helpers" : next?.state === "eligible" && !(paused && waitsForChange(wait)) ? "running" : "waiting";
}

async function readContinuationState(
  ports: Ports,
  work: StoredWork,
  fallback: AssistantWorkState,
  inspectActual: boolean,
  readWaits: () => Promise<readonly OwnWait[]>,
  waitReads: ReturnType<typeof repeatingFailure>,
  stopReads: ReturnType<typeof repeatingFailure>,
): Promise<AssistantWorkState> {
  if (work.delegated_by && work.executor.kind === "assistant" && ports.store.requests.pendingStops(ports.actorId, work.work_id).some(stop => stop.accepted)) return "needs-check";
  const waitsForTurn = await ports.waitsForTurn?.(work) ?? false;
  if (waitsForTurn && ports.unconfirmed?.(work.work_id)) return "needs-check";
  const hold = !inspectActual && work.executor.kind === "assistant" && work.continuation_hold;
  if (hold && pendingAssistantControl(work, fallback)) return fallback;
  // Its last reply failed or was stopped. That ended the reply; what the work waited for before still brings it on (S-agent-works).
  const cut = fallback === "failed" && (!hold || hold === "paused") || fallback === "stopped";
  if (fallback === "needs-check" || fallback === "failed" && !cut) {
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
  if (fallback !== "failed" && work.delegated_by && (waitsForTurn || ports.queued?.(work.work_id)) && hold !== "stopped") return "queued";
  if (hold === "input" && fallback === "idle" && !ports.store.rounds(work.work_id, 1).length) return "idle";
  if (hold === "input") return "paused";
  if (hold === "stopped") return "stopped";
  if (!cut && !["completed", "idle"].includes(fallback)) return fallback;
  try {
    // Helpers that outlive the reply say so themselves (`sdk_subtasks`), and the person knows that they stopped it.
    const found = new Set((await readWaits()).filter(({ wait }) => !cut || !wait.background_subtasks).flatMap(one => standsAt(one, ports.pausedThere?.(work)) ?? []));
    // Its helpers are at work for it, unless one of them waits for an answer.
    if (found.has("helpers")) {
      const board = await (await ports.host()).adapter(RUNTIME).conversationBoard?.read(sessionRef(work));
      if (!board) return "unreadable";
      found.add(board.tasks.some(task => task.state === "waiting" && task.holder?.kind === "session" && task.holder.relation === "subtask") ? "waiting-input" : "running");
    }
    waitReads.worked("home");
    if (found.has("needs-check")) return "needs-check";
    if (found.size && hold === "paused") return "paused";
    // What the person has to do comes first, then what is under way; it only waits when nothing else is to be said of it.
    return (["waiting-input", "running", "waiting"] as const).find(state => found.has(state)) ?? fallback;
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
