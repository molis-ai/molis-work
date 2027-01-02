import { settleOnBoard } from "./prologue-unknown-writes.js";
import { roundOver } from "./prologue-round-over.js";
import type { OwnedPrompt } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { composePrompt } from "@molis-ai/molis-work-service-prompts";
import { createSameModelCompactor, isTerminalEventType, type ContextCompactor, type ModelTarget, type Runtime, type TerminalRunState, type ExactRef, type DynamicTool } from "@prologue/sdk";
import { COMPACTION_PAGE, COMPACTION_STRETCH } from "../run-prompts.js";
import type { TrackTextRun } from "./prologue-inference.js";
import { pushUniqueReceipt, sayStopping, stopControl, stopNotSubmitted } from "./prologue-common.js";
import { appliedSupplements, runControls, steerNotice } from "./prologue-subagents.js";
import { RUN_MATERIAL_BYTES } from "./prologue-frozen.js";
import { requireSynchronous } from "@molis-ai/molis-work-contracts/platform/actions";
import { isTerminalAgentPhase, type AgentRunInstructions } from "@molis-ai/molis-work-contracts/services/agent-host";
import { agentErrors } from "../errors.js";
import { projectPeerNotice } from "./prologue-recovery.js";
import { executionReminders } from "./prologue-execution-reminders.js";
import { projectHostInput } from "./prologue-inputs.js";
import { type PersonAskListener, type PrologueHostStop, sameRef } from "./prologue-node-kit.js";
import { workPaths } from "./prologue-conversation-board.js";
import { withInteractionRepairLimit } from "./prologue-questions.js";
import { roundGateway } from "./prologue-round-gateway.js";
import type { SurfaceAttachment } from "./prologue-surfaces.js";
import { prologuePhaseOf, type PrologueEvent, type PrologueUsageReceipt } from "./prologue-stream.js";
import type { PrologueRuntimePort, PrologueStartInput } from "./prologue.js";
import type { RoundMcp } from "./prologue-mcp-dispatch.js";
import type { PrologueWork } from "./prologue-work-lifetimes.js";
import type { RunDeps, Started, Session } from "./prologue-node-port.js";
import { roundMaterials } from "./prologue-round-setup.js";
import { writeForWaiting } from "./prologue-wakes.js";
import type { SelectPrompt } from "../model-dispatch.js";
import { TOOL_PROMPTS, toolReply } from "../gateway-prompts.js";
import { goalAbles } from "./prologue-board-view.js";
import { assertJsonMatches, errorCode } from "@molis-ai/molis-work-plugin-sdk";
import { SUBMIT_RESULT_TOOL, type AgentRoleDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import { createHash } from "node:crypto";

/** A switch takes effect at the SDK's model boundary. An accepted request can still be superseded before then. */
export interface CompactionConnection {
  current: ModelTarget;
  pending?: ModelTarget;
}

const SUMMARIES = { stretch: COMPACTION_STRETCH, page: COMPACTION_PAGE };
type Summary = keyof typeof SUMMARIES;
/** Every summary `compactor` writes goes through `around`. */
export function aroundSummaries(compactor: ContextCompactor, around: <Request extends Pick<Parameters<ContextCompactor>[0], "reportUsage">, Text>(
  request: Request, write: (request: Request) => Promise<Text>, summary: Summary) => Promise<Text>): ContextCompactor {
  const { limits, stretch, page } = compactor.segments!;
  // Of a conversation that is written matter by matter no summary of the whole is asked for. The runtime's type wants one: it is the page's.
  return Object.assign<ContextCompactor, Pick<ContextCompactor, "segments">>(request => around(request, async one => compactor(one), "page"), { segments: { limits,
    stretch: request => around(request, async one => stretch(one), "stretch"), page: request => around(request, async one => page(one), "page") } });
}

/** Freeze the Manifest's emphasis with the role. Resolve the round's effective target for each summary. */
export function createPrologueCompactor(input: {
  runtime: Pick<Runtime, "sessions">;
  connection: CompactionConnection;
  prompt: string;
  /** Cold calls take this limit. Same-prefix calls inherit it from the round, including after a model switch. */
  maxOutputTokens?: number;
  /** The person has thinking off for the model it starts on: a cold call to that one does not think either. Another model may refuse the field. */
  thinking?: "disabled";
  /** How long one cold call may take. Absent: the runtime's own limit. */
  timeoutMs?: number;
  selectPrompt?(prompt: OwnedPrompt): void;
  /** Track ephemeral cold-compaction runs so `assertDirectoriesIdle` recognizes them as directory-less model calls (P1-14). */
  trackTextRun?: TrackTextRun;
}): ContextCompactor {
  const sessions = () => {
    const base = input.runtime.sessions;
    const track = input.trackTextRun;
    if (!track) return base;
    return {
      ...base,
      async create(...args: Parameters<typeof base.create>) {
        const session = await base.create(...args);
        const startRun = session.startRun.bind(session);
        return {
          ...session,
          async startRun(...runArgs: Parameters<typeof session.startRun>) {
            const starting = startRun(...runArgs);
            const forget = track(session.ref.id, starting.then(run => run.ref.id, () => undefined));
            try {
              const run = await starting;
              let done = false;
              const release = () => { if (!done) { done = true; forget(); } };
              const unsubscribe = run.subscribe(event => {
                if (isTerminalEventType(event.type)) {
                  queueMicrotask(unsubscribe);
                  release();
                }
              });
              const state = (run as { state?: string }).state;
              if (state === "completed" || state === "failed" || state === "cancelled" || state === "tripped") {
                queueMicrotask(unsubscribe);
                release();
              }
              return run;
            } catch (error) {
              forget();
              throw error;
            }
          },
        };
      },
    };
  };
  // On either path the SDK rejects a summary cut at the output limit and charges its usage to the round.
  const [stretch, page] = [COMPACTION_STRETCH, COMPACTION_PAGE].map(({ body }) => composePrompt(body, input.prompt));
  const first = input.connection.current;
  const compact = createSameModelCompactor({
    sessions,
    target: () => input.connection.current,
    prompt: page!,
    segments: { stretch: stretch!, page: page! },
    maxOutputTokens: input.maxOutputTokens,
    get params() {
      const { protocol, endpoint, model } = input.connection.current;
      return input.thinking && protocol === first.protocol && endpoint === first.endpoint && model === first.model ? { thinking: input.thinking } : undefined;
    },
    ...(input.timeoutMs === undefined ? {} : { timeoutMs: input.timeoutMs }),
  });
  return aroundSummaries(compact, (request, write, summary) => {
    input.selectPrompt?.(SUMMARIES[summary]);
    return write(request).catch(error => {
      if (error?.code === "CANCELLED") throw Object.assign(error, { text_key: "workbench.assistant-stop.compaction-cancelled" });
      if (error?.code === "CONTEXT_COMPACTION_INVALID" || error?.code === "MODEL_OUTPUT_TRUNCATED") {
        throw Object.assign(error, { text_key: "workbench.assistant-stop.compaction-failed" });
      }
      throw error;
    });
  });
}

/** A round from the moment the SDK started it to its end: attached to the live state, watched, reminded, controlled, and let go. */

/** After the SDK started the run: its root, its id in the index, its controls, and in a main round its project work. */
export async function attachStartedRound(deps: RunDeps, input: PrologueStartInput, at: {
  readonly started: Started; readonly session: Session; readonly root: { ref: ExactRef<"authorized-root"> } | undefined; readonly attemptIndex: number;
  readonly actionController: AbortController; readonly surface: SurfaceAttachment; readonly hasActions: boolean; readonly projectDirectory?: string;
  readonly plan: PrologueStartInput["provenance"]["frozen"]["execution_plan"]; readonly stepBoard: Awaited<ReturnType<typeof roundMaterials>>["stepBoard"]; readonly stopping: () => boolean;
  readonly appliedPolicies: Map<string, () => void>; readonly mcp?: RoundMcp;
}): Promise<void> {
  const { state } = deps;
  const { started, session } = at;
  if (at.root) state.runRoots.set(started.run.ref.id, at.root.ref);
  try { await deps.index.update(input.session_id, saved => { saved.attempts[at.attemptIndex]!.run_id = started.run.ref.id; }); }
  catch (error) { at.actionController.abort(); stopControl(started.run, started.control, "cancelled"); throw error; }
  if (at.hasActions) state.actionControllers.set(started.run.ref.id, at.actionController);
  // A round is live until it ends: before its first model event it is still "prepared", and it hears a steer then too.
  state.sessionRuns.add(started.run.ref.id); state.runSessions.set(started.run.ref.id, session.ref.id); state.runRefs.set(started.run.ref.id, started.run.ref); at.surface.noteRun(started.run.ref.id);
  const assertAuthority = () => {
    if (at.stopping()) throw agentErrors.review_not_permitted("Run is stopping", { key: "workbench.prologue.error.round-stopping" });
    requireSynchronous(input.assertBeforeDispatch?.(), "Final authorization check must be synchronous");
  };
  state.activeRuns.set(started.run.ref.id, { ...runControls(started, input.selectPrompt), compact: () => { assertAuthority(); started.control.compact(); },
    usePolicy: (id, assert) => { at.appliedPolicies.set(id, assert); },
    mcp: at.mcp, signal: at.actionController.signal, ...(input.goal_check ? { checkGoal: input.goal_check } : {}), ...(input.second_look ? { secondLook: input.second_look } : {}),
    ables: goalAbles(input.provenance.frozen.execution, input.character.tools),
    asked: input.original_input?.written_by === "person",
    assertAuthority, steer: steerNotice(deps.index, input.session_id, started.control, assertAuthority) });
  if (at.stepBoard) deps.stepBoards.follow(at.stepBoard, { session_id: session.ref.id, run_id: started.run.ref.id });
  // A round is live in its conversation until it ends, wherever it works. What a main round covers in a folder is its conversation's scope; a subtask's is its parent's.
  state.liveSessions.set(session.ref.id, started.run.ref.id);
  if (at.root) await deps.folderChecks?.roundStarted(session.ref.id, started.run.ref.id).catch(() => { /* Without its folder's record a round has no checks to run; the write itself asks for the folder again. */ });
  if (at.projectDirectory) {
    const named = `${input.task}\n${(at.plan?.steps ?? []).map(step => `${step.title}\n${step.acceptance}`).join("\n")}`;
    // The scope carries the task's text: it is written only while the round's caller is still current (C-09).
    const registered = state.activeRuns.get(started.run.ref.id);
    if (registered !== undefined && passes(registered.assertAuthority)) await deps.conversationBoards.project.begin(session.ref.id, { run_id: started.run.ref.id, ...(input.session_title ? { title: input.session_title } : {}), task: input.task, directory: at.projectDirectory, paths: workPaths(named) },
      () => registered.assertAuthority())
      .catch(() => { /* the scope is a courtesy to the other conversations; a failed save leaves the round running */ });
  }
}

const passes = (check: (() => void) | undefined): boolean => { try { check?.(); return true; } catch { return false; } };

/** When the round ends: its actions and plan let go, the page released, and its messages settled. */
function roundEnded(deps: RunDeps, at: RoundLifecycle, type: TerminalRunState): void {
  const { started, session, stepBoard, actionController, surface, onAborted } = at;
  const { state } = deps;
  const end = type === "completed" || type === "failed" ? type : "stopped";
  // Asked before the round's controls go, and before an abort marks it stopping (which every later ask would refuse): a
  // round whose caller is no longer current writes no more (C-09); one no longer registered has no caller to ask, and
  // counts as withdrawn. A stopped round also leaves its conversation's cell as it was.
  const registered = state.activeRuns.get(started.run.ref.id);
  const authorized = registered !== undefined && passes(registered.assertAuthority);
  if (type === "cancelled" || type === "tripped") onAborted();
  const current = end !== "stopped" && authorized;
  // Tried again only as this round's own act: not once its caller is withdrawn (C-09), nor when a newer round of the session has the word.
  // Asked of the caller alone: a round a guardrail stopped counts as stopping, and those who wait on it are told all the same.
  const forWaiting = (what: Parameters<typeof writeForWaiting>[1], write: () => Promise<unknown>) => void writeForWaiting(deps.options.unwoken, what, session.ref.id, write,
    () => { try { at.assertCallerCurrent(); return !state.liveSessions.has(session.ref.id); } catch { return false; } });
  actionController.abort(roundOver(current)); state.actionControllers.delete(started.run.ref.id); state.dispatchChecks.delete(started.run.ref.id); state.activeRuns.delete(started.run.ref.id);
  deps.options.reviewQueue?.releaseRun(started.run.ref.id);
  state.childAdmissions.delete(started.run.ref.id); state.heldSteps.delete(started.run.ref.id);
  state.laterSteps.drop(started.run.ref.id);
  void deps.folderChecks?.roundEnded(started.run.ref.id).catch(() => undefined);
  if (stepBoard) deps.stepBoards.unfollow(started.run.ref.id);
  // While the Host closes nothing more is settled: it is as it starts again.
  if (type === "completed" && current) deps.options.roundCompleted?.({ session_id: session.ref.id, run_id: started.run.ref.id });
  if (type === "failed") void settleOnBoard(deps, deps.workGraphs.port, started.run.ref.id).catch(() => undefined);
  // A step's end is reported, and the work that delegated it woken, only while the caller is still authorized (`C-09`, `ai-05`).
  // The one exception (S-subtask-stop-record, user 2026-12-09): a round that ended stopped because the person ended its work
  // still records that its step stopped, with no work content, so the work that delegated it is told next round instead of
  // waiting on it. A revoked round, a withdrawn caller or an ended work records nothing, stopped or not.
  const stoppedByPerson = registered !== undefined && end === "stopped" && at.stoppedByPerson !== undefined && passes(at.stoppedByPerson);
  // What a round that was cut off (the Host's own stop, its grant gone) was given ends where whoever handed it out looks again (`catchUp`).
  if (authorized) deps.workGraphs.ended(started.run.ref, type, at.assertCallerCurrent);
  else if (stoppedByPerson) deps.workGraphs.ended(started.run.ref, type, at.stoppedByPerson);
  if (state.liveSessions.get(session.ref.id) === started.run.ref.id) {
    state.liveSessions.delete(session.ref.id);
    for (const notify of state.viewChanges) notify(session.ref.id);
    // Whoever queued behind this conversation waits on its project cell, which goes once nothing else is in hand. A round
    // stopped or withdrawn leaves that cell as it was: what it had in hand waits for the person's next step (S-18, C-09).
    if (current) forWaiting("project-cell", () => deps.conversationBoards.project.ended(session.ref.id));
  }
  // The side panel stops saying the Assistant is using the page the moment its round is over. The SDK drops this run's
  // run-bound approvals itself when the run ends.
  void surface.release(end).catch(() => undefined);
  state.runRefs.delete(started.run.ref.id); state.runRoots.delete(started.run.ref.id);
  // A round that finished normally saw every message given to it; unanswered requests are settled.
  if (at.projectDirectory && type === "completed" && current) forWaiting("letters-settled", () => deps.messages.settle(session.ref.id));
  // A failure or a guardrail stop will not answer the requests someone waits on; they are ended so the waiting session wakes.
  // A person's cancellation stays on its existing wait-cancellation path. A caller withdrawn by now writes neither (C-09):
  // its requests stay open, as a cancelled round's do, and its next round is reminded of them.
  if (at.projectDirectory && type !== "completed" && type !== "cancelled" && authorized) forWaiting("letters-ended", () => deps.messages.endUnanswered(session.ref.id, type));
}

interface RoundLifecycle {
  readonly compactionConnection: CompactionConnection;
  readonly projectDirectory?: string;
  readonly started: Started; readonly session: Session; readonly attemptIndex: number; readonly actionController: AbortController; readonly surface: SurfaceAttachment;
  readonly stepBoard: { ref: { id: string } } | undefined; readonly onAborted: () => void;
  readonly actionReviews: ReturnType<typeof roundGateway>["reviews"];
  readonly extensions?: { close(): Promise<void> };
  readonly codeIntelligence?: { close(): Promise<void> };
  readonly work?: PrologueWork;
  readonly assertCallerCurrent: () => void;
  /**
   * Passes only for a round whose work the person ended while its caller stayed current: not revoked (its revocation signal or
   * the plugin's own), and the original caller's own check still passing.
   */
  readonly stoppedByPerson?: () => void;
  readonly onSettled?: () => void;
  /** The platform's execution reminders for this round (62-4B-1f); absent when every one is off or the round has no directory. */
  readonly reminders?: ReturnType<typeof executionReminders>;
}

/** Single internal lifecycle observer for one round: repair-limit stop, command receipts, and idempotent terminal cleanup. */
export function watchRoundLifecycle(deps: RunDeps, input: PrologueStartInput, at: RoundLifecycle): { readonly hostStop: () => PrologueHostStop | undefined; readonly markReady: () => void; readonly dispose: (type: TerminalRunState) => void; readonly isSettled: () => boolean } {
  const { started } = at;
  const control = started.control;
  // The Host stops a round itself (an interaction refused twice) before its next model call, then keeps why it did,
  // so the stop reads back with its reason live and after a restart; a failed save leaves only the live reason.
  let hostStop: PrologueHostStop | undefined;
  let ready = false;
  let settled = false;
  let pendingTerminal: TerminalRunState | undefined;
  let unsubscribe: (() => void) | undefined;
  const outputs: ExactRef<"resource">[] = [];
  const stopForHost = (category: PrologueHostStop["category"], reason: string) => {
    if (hostStop || isTerminalAgentPhase(prologuePhaseOf(control.state))) return;
    hostStop = { category, reason };
    at.onAborted();
    void at.surface.release("stopped").catch(() => undefined);
    stopControl(started.run, control, "stopped");
    void deps.index.update(input.session_id, index => {
      Object.assign(index.attempts[at.attemptIndex]!, { stop_intent: "stopped", stop_reason: reason, stop_category: category });
    }).catch(() => undefined);
  };
  const settle = (type: TerminalRunState) => {
    if (settled) return;
    settled = true;
    queueMicrotask(() => { unsubscribe?.(); offAnswers?.(); deps.state.personAsks.delete(hostAsks); });
    if (at.actionReviews.releaseRun(started.run.ref.id) && deps.state.actionReviews.get(at.session.ref.id) === at.actionReviews) {
      deps.state.actionReviews.delete(at.session.ref.id);
    }
    void at.extensions?.close().catch(() => undefined);
    void at.codeIntelligence?.close().catch(() => undefined);
    // Nothing more is computed for the round, and its reminders it never read are taken back (62-4B-1f).
    void at.reminders?.dispose().catch(() => undefined);
    at.onSettled?.();
    void deps.roundResources.expire(outputs).catch(() => undefined);
    roundEnded(deps, at, type);
  };
  const observeSupplement = appliedSupplements(deps.index, input.session_id, input.selectPrompt,
    () => stopForHost("supplement-unavailable", "An instruction or method the supplement named is unavailable"),
    [input.action_gateway?.client, input.actions?.client], input.materialDispatch?.replay);
  const offAnswers = deps.approvals?.subscribeAnswered((run, pendingId) => { if (run.run_id === started.run.ref.id) at.surface.steps?.answered(pendingId); });
  const hostAsks: PersonAskListener = (run, reviewId, asking) => { if (run.run_id === started.run.ref.id) at.surface.steps?.hostAsks(reviewId, asking); };
  deps.state.personAsks.add(hostAsks);
  unsubscribe = started.run.subscribe(withInteractionRepairLimit(stopForHost, (event) => {
    if (event.type === "model-switched" && at.compactionConnection.pending) {
      at.compactionConnection.current = at.compactionConnection.pending;
      at.compactionConnection.pending = undefined;
    }
    observeSupplement(event);
    if (event.type === "steer-applied" || event.type === "steer-withdrawn") at.surface.words?.over(event.steerId);
    at.surface.steps?.observe(event);
    at.reminders?.observe(event);
    deps.state.laterSteps.observe(started.run.ref.id, event);
    deps.folderChecks?.observe(input.session_id, started.run.ref.id, event);
    if (event.type === "tool-result" && event.resourceRef) outputs.push(event.resourceRef);
    if (event.type === "command-receipt") {
      const events = deps.state.commandEvents.get(started.run.ref.id) ?? [];
      pushUniqueReceipt(events, event, sameRef);
      deps.state.commandEvents.set(started.run.ref.id, events);
    }
    if (isTerminalEventType(event.type)) {
      if (ready) settle(event.type);
      else pendingTerminal ??= event.type;
    }
  }));
  return {
    hostStop: () => hostStop,
    markReady: () => {
      ready = true;
      if (pendingTerminal) settle(pendingTerminal);
    },
    dispose: (type) => {
      ready = true;
      settle(pendingTerminal ?? type);
    },
    isSettled: () => settled,
  };
}

/**
 * The platform's execution reminders of a round that works in a directory (62-4B-1f): each step asks the round, as it is registered
 * now, whether it may still act; a note goes in at the conversation's tail through the round's own supplement channel; a note it
 * never read is taken back from the round, or from the session's queue once the round has ended.
 */
export function roundReminders(deps: RunDeps, input: PrologueStartInput, switches: NonNullable<PrologueStartInput["provenance"]["frozen"]["execution_reminders"]>,
  started: Started, session: Session, root: { ref: ExactRef<"authorized-root"> }) {
  const runId = started.run.ref.id;
  const active = () => {
    const registered = deps.state.activeRuns.get(runId);
    if (!registered?.live()) throw agentErrors.review_not_permitted("Run is stopping", { key: "workbench.prologue.error.round-stopping" });
    return registered;
  };
  return executionReminders({
    switches,
    assertCurrent: () => { active().assertAuthority(); },
    readIndex: () => deps.index.read(input.session_id),
    updateIndex: change => deps.index.update(input.session_id, change),
    readBytes: (path, offset, length) => deps.effects.host.readBytes({ rootRef: root.ref, path, offset, length }),
    listDir: async path => (await deps.effects.host.listDir({ rootRef: root.ref, path })).entries,
    // The step is the board cell the round holds now, its current handling, with the writes the board recorded for it; else the round.
    step: () => {
      const at = deps.runtime.boards.attemptOf(started.run.ref);
      if (!at) return { key: `run:${runId}`, checkpoints: [] };
      const node = deps.runtime.boards.get(at.board).nodes.find(one => one.id === at.node);
      return { key: `${at.board.id}:${at.node}:${at.generation}`, checkpoints: (node?.attempts ?? []).filter(attempt => attempt.generation === at.generation)
        .flatMap(attempt => (attempt.receipts ?? []).flatMap(receipt => receipt.kind === "file" ? [receipt.checkpointId] : [])) };
    },
    checkpointPaths: async ids => (await deps.effects.host.listCheckpoints({ rootRef: root.ref }))
      .filter(checkpoint => ids.includes(checkpoint.checkpointId)).flatMap(checkpoint => checkpoint.paths),
    // A manifest's texts are previewed within the model-material buffer the Host already keeps (L5-16): never cut, refused over it.
    previewRewind: (checkpointId, contents) => deps.effects.host.previewRewind({ rootRef: root.ref, checkpointId, ...(contents ? { includeContents: true, maxBytes: RUN_MATERIAL_BYTES.item } : {}) }),
    steer: (text, prompt, reminder) => active().steer(text, prompt, { reminder }),
    // Only "withdrawn" settles it: a note that went into a call the round never got the answer to is "already-applied" here, yet goes
    // back to the session's queue when the round ends, as does one the ended round no longer holds ("not-found").
    withdraw: async steerId => {
      if ((await started.control.withdrawSteer(steerId)).outcome === "withdrawn") return;
      await session.withdrawQueuedInput(steerId).catch((error: unknown) => {
        if (errorCode(error) !== "SESSION_INPUT_NOT_QUEUED") throw error;
      });
    },
  });
}

/** The run and its controls as the adapter sees them; stopping saves the person's intent before the SDK stops the run. */
export function roundHandle(deps: RunDeps, input: PrologueStartInput, at: {
  readonly compactionConnection: CompactionConnection;
  readonly started: Started; readonly session: Session; readonly attemptIndex: number; readonly actionController: AbortController; readonly surface: SurfaceAttachment;
  readonly stopping: { current: Promise<void> | undefined; replyOnly?: true }; readonly onAborted: () => void;
  readonly actionReviews: ReturnType<typeof roundGateway>["reviews"];
  readonly hostStop: () => PrologueHostStop | undefined;
}): Awaited<ReturnType<PrologueRuntimePort["startAgentRun"]>> {
  const { started, actionController } = at;
  const control = started.control;
  // Raw pause/resume notifications can precede the SDK's journal write. Only its published event advances the view.
  let publishedControl: typeof control.state = "running";
  return {
    memory: started.memory,
    run: {
      ref: { id: started.run.ref.id },
      subscribe: (listener: (event: PrologueEvent) => void) =>
        started.run.subscribe((event) => {
          if (event.type === "agent-control") publishedControl = event.state;
          if (event.type === "usage" || event.type === "usage-recorded") {
            const receipt: PrologueUsageReceipt = event.receipt;
            listener({ ...event, receipt });
          } else if (event.type === "failed" && event.error.reason === "idle-timeout") {
            listener({ ...event, error: { ...event.error, stop_category: "model-idle" } });
          } else {
            listener(projectHostInput(deps.index, input.session_id, projectPeerNotice(deps.runtime, at.session.ref, event)));
          }
        }),
      cancel: () => {
        at.onAborted();
        actionController.abort();
        void at.surface.release("stopped").catch(() => undefined);
        sayStopping(started.run.ref.id);
        return started.run.cancel();
      },
    },
    control: {
      get state() {
        const state = control.state;
        if (state === "running" || state === "pausing" || state === "paused" || state === "sleeping") return publishedControl;
        if (state === "reconcile-required" && deps.state.settledRuns.has(started.run.ref.id)
          && !deps.runtime.effects.openEffects().some(effect => effect.proposal.origin?.run === started.run.ref.id)) return "failed";
        return state;
      },
      get hostStop() { return at.hostStop(); },
      stop(reason, replyOnly) {
        if (isTerminalAgentPhase(prologuePhaseOf(control.state))) return Promise.resolve();
        // Persist user intent before cancellation; the SDK still owns when
        // the run actually ends. Repeated clicks reuse the first request.
        return at.stopping.current ??= (async () => {
          // Known before the write: a background child that asks meanwhile must not take a stopped reply for a stopped run.
          if (replyOnly && reason === "stopped") at.stopping.replyOnly = true;
          try { await deps.index.update(input.session_id, index => { index.attempts[at.attemptIndex]!.stop_intent = reason; }); }
          catch (error) { throw stopNotSubmitted(error); }
          // The accepted Run owns its terminal settlement after this control invocation returns.
          deps.effects.detach(() => { actionController.abort(); void at.surface.release("stopped").catch(() => undefined); stopControl(started.run, control, reason, replyOnly); });
        })().catch(error => { at.stopping.current = undefined; delete at.stopping.replyOnly; throw error; });
      },
      pause: () => control.pause(), resume: () => control.resume(),
      // The new model's key is exchanged first; the runtime refuses a target or frozen settings it cannot carry.
      beforeModelSwitch: deps.effects.beforeEffect,
      get sight() { return at.surface.sight; },
      switchModel: async (target, beforeAccept) => {
        const credentialRef = await deps.credentials.modelRefFor(target.credential_ref);
        await deps.effects.beforeEffect();
        const connection = { protocol: target.protocol, endpoint: target.endpoint, model: target.model, credentialRef };
        await control.switchModel(connection, { beforeAccept: () => {
          deps.effects.assertCurrent(); beforeAccept();
          at.compactionConnection.pending = connection;
        } });
        // The runtime's own event names the model alone: kept here, the round reads back with whose it was after a restart too. The switch is
        // taken by now, so a failed save costs only that.
        await deps.index.update(input.session_id, index => { index.attempts[at.attemptIndex]!.switched_to = { provider_id: target.provider_id, model_id: target.model }; }).catch(() => undefined);
      },
      steer: async input => {
        const taken = await deps.effects.untilInputReceipt(() => control.steer(input));
        // The person's words end a wait for the page, also those the Host hands on with what came with them (a file, a selection, a Skill). A note of
        // the Host's own is read whenever the round goes on.
        if (input.source !== "app" || input.original?.source === "person") at.surface.words?.accepted(taken.steerId);
        return taken;
      },
      withdrawSteer: steerId => deps.effects.untilInputReceipt(() => control.withdrawSteer(steerId)),
      subscribe(listener) {
        const controlSubscription = control.subscribe(listener), settledSubscription = deps.state.settledRuns.observe(started.run.ref.id, listener);
        return () => { controlSubscription(); settledSubscription(); };
      },
    },
  };
}

/** A receipt on the run itself. Only the owner later decides what to do with the submitted data. */
export function resultSubmissionTool(schema: NonNullable<AgentRoleDeclaration["result_schema"]>, sessionId: string, beforeEffect: () => Promise<void>, select?: SelectPrompt, refuse?: PrologueStartInput["refuse_result"]): DynamicTool {
  return {
    registration: { name: SUBMIT_RESULT_TOOL, description: TOOL_PROMPTS.submitResult.body,
      parameters: { ...schema }, effectKind: "read", timeoutMs: 10_000 },
    run: async ({ origin, args, signal }) => {
      if (origin?.session !== sessionId) throw new Error(toolReply(TOOL_PROMPTS.submitSession, select));
      assertJsonMatches(schema, args, (_kind, reason) => { throw new Error(reason); });
      const held = origin.run === undefined ? undefined : await refuse?.(args as Record<string, unknown>, { session_id: sessionId, run_id: origin.run });
      if (typeof held === "string") throw new Error(held);
      await beforeEffect();
      signal?.throwIfAborted();
      await held?.keep();
      return toolReply(TOOL_PROMPTS.submitReceipt, select);
    },
  };
}

type Packed = Awaited<ReturnType<Runtime["startAgentRun"]>>["pack"];

/**
 * What a round records of the repository's instruction files (specs/coding-harness-optimization/batch12-design.md §3.6): the items
 * the runtime packed as project instructions, each with the length and hash of the packed text, never the file on disk. A round that
 * was not trusted records `files: []`; a round without a directory records nothing.
 */
export function roundInstructions(input: Pick<PrologueStartInput, "root_path" | "project_trusted">, pack: Packed | undefined): AgentRunInstructions | undefined {
  if (input.root_path === undefined || !pack) return undefined;
  const trusted = input.project_trusted === true;
  return { trusted, files: trusted ? pack.items.filter(item => item.source === "project-instructions").map(item => ({
    path: item.origin, chars: item.chars, truncated: item.truncated, sha256: createHash("sha256").update(item.text).digest("hex"),
  })) : [] };
}
