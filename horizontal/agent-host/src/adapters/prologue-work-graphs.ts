import type { UnwokenReport } from "./prologue-wakes.js";
import { type ExactRef, type Runtime, isTerminalEventType, type TerminalRunState, type BackgroundTask, type HeldWait, type SubagentHandle, type WaitCondition } from "@prologue/sdk";
import { waitingRounds, type AgentConversationBoardPort, type AgentBoardCell, type AgentCollaborationCondition, type AgentCollaborationControl, type AgentCollaborationPort, type AgentCollaborationSessionView, type AgentCollaborationWait, type AgentContinuationView, type AgentSubagentReturn } from "@molis-ai/molis-work-contracts/services/agent-collaboration";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { agentErrors } from "../errors.js";
import { projectPeerNotice } from "./prologue-recovery.js";
import { followedOf } from "./prologue-followed-cell.js";
import { readSdkRunEvents } from "./prologue-refusals.js";
import type { ExactActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import { ACTION_QUERY_CHECKER, jobQueryRef, jobQueryTool, FILE_PRESENT_CHECKER, matchedState } from "./prologue-checkers.js";
import type { ConversationBoards } from "./prologue-conversation-board.js";
import { answersTo } from "./prologue-network.js";
import { goingOnFrom, stillThere, type ContinuationKinds, type ContinuationStarts, type DueContinuation } from "./prologue-collaboration.js";
import type { RoundState } from "./prologue-node-kit.js";
import { TOOL_PROMPTS, toolReply } from "../gateway-prompts.js";
import { planOfCell, sameSessionOwner, type SessionIndexStore } from "./prologue-session-index.js";
import { calledBy, isPartStep, personsOwn, WAITS_FOR_PARTS } from "../dispatch/parts.js";
import { projectQuestion } from "./prologue-questions.js";
import { askedForFacts } from "@molis-ai/molis-work-contracts/services/agent-interaction";
import type { AgentBackgroundTask } from "@molis-ai/molis-work-contracts/services/agent-host";

type Board = ReturnType<Runtime["boards"]["get"]>;

type Node = Board["nodes"][number];

const JOB = "job.";

const OVER: readonly Node["state"][] = ["succeeded", "failed", "cancelled", "needs-reconciliation"];

const boardRef = (id: string) => ({ kind: "task-board", id, revision: 1 }) as ExactRef<"task-board">;

/** The Host's wait that ends a followed job's step: the latest one the step was followed by. */
const jobWait = (runtime: Runtime, graph: string, node: string) => runtime.waits.list({ board: graph, node }).filter(one => one.by === "app" && one.afterwards === "end-step").at(-1);

/** The job a step follows, as its wait asks about it: the owner's status query and its input. None for a step that is not a followed job. */
export function followedJobOf(runtime: Runtime, graph: string, node: Node): { readonly action: ExactActionReference; readonly input: unknown } | undefined {
  if (!node.id.startsWith(JOB) || node.assignee !== undefined) return undefined;
  const on = jobWait(runtime, graph, node.id)?.on.find(one => one.kind === "external");
  const params = on?.kind === "external" ? on.check.params as { readonly input?: unknown } : undefined, query = params && jobQueryRef(params);
  return query && { action: query.action, input: params.input };
}

/**
 * The jobs a work follows (specs/prologue-adoption §6.0o): background work one of its actions started, each a step
 * `job.<key>` under the work's root that no session holds and no round runs. The Host's wait on the step (SDK
 * `afterwards: "end-step"`) asks the owner's read-only status query on the SDK's bounded schedule and ends the step the
 * way the job ended; nothing goes on from it. The graph and the SDK's wait are the only record: which job, how it was
 * asked about, when it was followed and how it ended are all read back from them; what the owner said is not kept.
 */
function createWorkJobs(runtime: Runtime, root: string, isWorkGraph: (graph: string) => Promise<boolean>) {
  const now = async () => (await runtime.readClock()).wallTimeMs;
  const isJob = (node: Node) => node.id.startsWith(JOB) && node.parent === root && node.assignee === undefined;
  const waitOf = (graph: string, node: string) => jobWait(runtime, graph, node);
  /** A step that ended as a followed job: one a Host wait followed (a step whose wait could not be armed was never one). */
  const endedJob = (graph: string, node: Node | undefined) => node !== undefined && isJob(node) && OVER.includes(node.state) && waitOf(graph, node.id) !== undefined;
  const end = async (graph: string, node: string, note: string) => {
    const ref = boardRef(graph), step = runtime.boards.get(ref).nodes.find(one => one.id === node);
    if (!step || OVER.includes(step.state)) return;
    await runtime.boards.report({ ref, expectedVersion: runtime.boards.get(ref).version, nodeId: node, by: undefined, note, atMs: await now(), to: "cancelled" });
  };
  return {
    /**
     * What a job's step says about it, for the work graph's view. None for a step that is not a followed job: one no
     * Host wait follows (its wait could not be armed) has no job and no time it was followed from.
     */
    view(graph: string, node: Node): AgentBoardCell["job"] {
      const wait = isJob(node) ? waitOf(graph, node.id) : undefined;
      const on = wait?.on.find(one => one.kind === "external");
      if (!wait || on?.kind !== "external" || !on.check.source) return undefined;
      const source = on.check.source, query = jobQueryRef(on.check.params);
      if (!query) throw agentErrors.collaboration_unknown("Cannot determine background job query origin", { key: "common.error.invalid" });
      const ended = node.state === "succeeded" ? "done" as const : node.state === "failed" ? wait.state === "expired" ? "expired" as const : "failed" as const
        : OVER.includes(node.state) ? "unchecked" as const : undefined;
      // A step the wait could no longer check is held for a person, not ended: the wait's end is the job's.
      const endedAt = ended ? node.endedAtMs ?? wait.settledAtMs : undefined;
      return { action: query.action, job_id: source.id, started_at: new Date(wait.createdAtMs).toISOString(),
        ...(ended ? { ended } : {}), ...(endedAt === undefined ? {} : { ended_at: new Date(endedAt).toISOString() }) };
    },
    follow: (async input => {
      const ref = boardRef(input.taskboard_id), node_id = `${JOB}${input.key}`, board = runtime.boards.get(ref);
      if (board.nodes.some(node => node.id === node_id)) return { node_id };
      const holder = board.nodes.find(node => node.id === root)?.assignee;
      if (holder?.kind !== "session") throw agentErrors.collaboration_unknown("Work graph lacks a root for tracking jobs", { key: "common.error.invalid" });
      try {
        await runtime.boards.add({ ref, expectedVersion: board.version,
          nodes: [{ id: node_id, title: Array.from(input.title).slice(0, 120).join("") || (tryUiText("workbench.agent-host.work.background-job") ?? "Background task"), dependsOn: [], parent: root, onFailure: "block-for-human" }] });
      } catch (error) {
        // Followed meanwhile (the same job reported twice at once): that follow arms its wait.
        if (runtime.boards.get(ref).nodes.some(node => node.id === node_id)) return { node_id };
        throw error;
      }
      try {
        await runtime.boards.transition({ ref, nodeId: node_id, to: "running" });
        const step = runtime.boards.get(ref).nodes.find(node => node.id === node_id)!, at = await now();
        // As the wait keeps it: plain JSON.
        const params = JSON.parse(JSON.stringify({ tool: jobQueryTool(input.query.action), input: input.query.input,
          status: { path: input.query.path, satisfied: input.query.done, failed: input.query.failed } }));
        await runtime.waits.arm({ session: holder, reason: tryUiText("workbench.agent-host.work.wait-job", { title: input.title }) ?? `Waiting for background task "${input.title}" to finish`, by: "app", arrangement: {
          scope: { kind: "board-step", board: input.taskboard_id, node: node_id, generation: step.generation },
          on: [{ kind: "external", check: { checker: ACTION_QUERY_CHECKER, source: { kind: "job", id: input.job_id },
            params, schedule: { firstMs: input.every.first_ms, maxIntervalMs: input.every.max_ms } } }],
          mode: "all", until: "success", onFailure: "continue", onEarlyContinue: "keep",
          ...(input.deadline_ms === undefined ? {} : { deadlineMs: at + input.deadline_ms }), autoContinue: false, afterwards: "end-step" } });
      } catch (error) {
        // Not left running with nothing to end it.
        await end(input.taskboard_id, node_id, tryUiText("workbench.agent-host.work.follow-job-failed") ?? "Could not track this background task").catch(() => undefined);
        throw error;
      }
      return { node_id };
    }) satisfies AgentConversationBoardPort["follow"],
    onJobEnded: (listener => {
      const heard = (graph: string, node: string) => void isWorkGraph(graph).then(work => { if (work) listener({ taskboard_id: graph, node_id: node }); }, () => undefined);
      const off = runtime.boards.subscribe(event => {
        if (event.type !== "node-state" || !event.nodeId.startsWith(JOB) || !OVER.includes(event.to)) return;
        if (endedJob(event.board, runtime.boards.get(boardRef(event.board)).nodes.find(one => one.id === event.nodeId))) heard(event.board, event.nodeId);
      });
      for (const ref of runtime.boards.refs()) for (const node of runtime.boards.get(ref).nodes) if (endedJob(ref.id, node)) heard(ref.id, node.id);
      return off;
    }) satisfies AgentConversationBoardPort["onJobEnded"],
  };
}

const ENDED: readonly string[] = ["succeeded", "failed", "cancelled"];

const codeOf = (error: unknown) => (error as { code?: unknown } | undefined)?.code;

/**
 * A conversation waits for its parts (specs/prologue-adoption §6.0n, specs/work-line/contract-design.md §9): the step its round handed
 * them out from (a work's root, a step a plugin's round holds) waits, by the Host, on every unfinished one under it. What one round handed
 * out comes back together (AEG-04): the step goes on once all of it is back, and earlier only from one that failed or asks, or that a step
 * free to begin was waiting for (`roundsTogether`); the next round on that step then waits again for the rest. What another round handed out is
 * not waited for. The SDK owns the wait and the step's one continuation: a round running then takes
 * it at its next model boundary; otherwise the continuation stays eligible until the conversation's next round is started under its request
 * key. One step has one continuation, so the Host changes only the waits it armed (`by: "app"`), and hands nothing out while the step waits
 * on one its round armed. Nothing here keeps a copy, and nothing here starts a round: the continuation is asked for through the Home's one
 * starter, like every other. For helpers of the runtime's it registers a wait only where the runtime does not (`waitForHelpers`). `root`: a work's own step, which also waits for what no step of its own holds (`returned`, `hold`).
 */
export function createWorkWaits(runtime: Runtime, root: string, again: ContinuationStarts["again"], index: Pick<SessionIndexStore, "read">, together: RoundsTogether, unwoken?: UnwokenReport) {
  const now = async () => (await runtime.readClock()).wallTimeMs;
  const stepOf = (graph: string, id: string | undefined) => runtime.boards.get(boardRef(graph)).nodes.find(node => node.id === id);
  const open = (graph: string, node: string) => runtime.waits.list({ board: graph, node, states: ["waiting"] });
  /** The parts a wait is for: steps of the same board. A round the person queued waits for another conversation's. */
  const partsOf = (graph: string, wait: { on: readonly { kind: string; board?: string; node?: string }[] }) =>
    wait.on.flatMap(condition => condition.kind === "node" && condition.board === graph && condition.node ? [condition.node] : []);
  const forParts = (graph: string) => runtime.waits.list({ board: graph, states: ["waiting"] }).filter(isStepWait).filter(one => waiterOf(one) === "app" && partsOf(graph, one).length > 0);
  // One change of a step's wait at a time: two parts handed out at once would each cancel the wait the other armed.
  const queues = new Map<string, Promise<void>>();
  const serially = (graph: string, change: () => Promise<void>) => {
    const next = (queues.get(graph) ?? Promise.resolve()).then(change), settled = next.catch(() => undefined);
    queues.set(graph, settled);
    void settled.finally(() => { if (queues.get(graph) === settled) queues.delete(graph); });
    return next;
  };
  /** The Host's own open wait on the step ends; one that ended meanwhile is left as it ended. */
  const cancelOwn = async (graph: string, node: string, note: string) => {
    for (const wait of open(graph, node).filter(one => waiterOf(one) === "app")) {
      await runtime.waits.cancel(wait.ref.id, note).catch(error => { if (codeOf(error) !== "TASKBOARD_CONFLICT") throw error; });
    }
  };
  /**
   * The step waits, by the Host, for those of `parts` that are unfinished, in place of the Host's wait it had; for none if all
   * ended. A part is a step a session holds: a job the work follows (§6.0o) is a step no session holds, and is not waited for.
   */
  const unfinished = (graph: string) => runtime.boards.get(boardRef(graph)).nodes.filter(node => node.assignee?.kind === "session" && !ENDED.includes(node.state)).map(node => node.id);
  const waitForParts = async (graph: string, step: { node: string; session: ExactRef<"session">; generation: number }, reason: string, parts: readonly string[]) => {
    await cancelOwn(graph, step.node, tryUiText("workbench.agent-host.work.rewait-unfinished") ?? "Switched to waiting for currently unfinished subtasks");
    const on = unfinished(graph).filter(node => parts.includes(node)).map(node => ({ kind: "node" as const, board: graph, node }));
    if (!on.length) return;
    await runtime.waits.arm({ session: step.session, reason, by: "app", arrangement: {
      scope: { kind: "board-step", board: graph, node: step.node, generation: step.generation }, on, mode: "all", until: "settled", onFailure: "continue",
      onEarlyContinue: "keep", autoContinue: true } })
      .catch(error => { throw codeOf(error) === "TASKBOARD_CONTINUATION_CONFLICT" ? agentErrors.collaboration_conflict("Previous task results are still being consumed", { key: "workbench.prologue.error.results-pending" }) : error; });
  };
  const NOT_NOW: readonly unknown[] = ["TASKBOARD_CONFLICT", "TASKBOARD_CONTINUATION_CONFLICT", "WAIT_ALREADY_ARMED", "TASKBOARD_STALE_GENERATION"];
  /**
   * A part ended. The step that waits for it goes on once the wait has seen it (`goOnWithBack`); one held for the person over it is looked at here. With no wait
   * open, what the step is to go on from may have been put off for this very part, as for one the app was closed on that the person has put away now: it is
   * asked for once more.
   */
  const partEnded = (graph: string, node: string) => serially(graph, async () => {
    const step = stepOf(graph, stepOf(graph, node)?.parent);
    const waits = forParts(graph).some(one => partsOf(graph, one).includes(node));
    if (!waits && step && (step.continuation?.state === "eligible" || lookedAt(graph, step))) askAgain(graph, step);
  });
  /** The Host's wait ended on a part nobody could say anything of, and all it was for has an end now: the person looked at that one. The runtime asks for such a continuation no more. */
  const lookedAt = (graph: string, { continuation }: Node): boolean => {
    const wait = continuation?.state === "needs-reconciliation" ? runtime.waits.get(continuation.wait.ref.id) : undefined;
    return !!wait && waiterOf(wait) === "app" && partsOf(graph, wait).every(one => ENDED.includes(stepOf(graph, one)?.state ?? ""));
  };
  const askAgain = (graph: string, { id, continuation: last }: Node) => {
    if (last) again({ session_id: last.target.session.id, request_key: last.requestKey, wait_id: last.wait.ref.id, taskboard_id: graph, node_id: id });
  };
  /** No words of anybody's are left on it: that is what tells it from the person's press (`byPerson`). */
  const goOnFrom = (wait: string) => runtime.waits.continueEarly(wait, "").then(() => undefined, error => { if (!NOT_NOW.includes(codeOf(error))) throw error; });
  /** What `goOn` of the port says: the step that handed the part out goes on from the Host's wait it has; with nothing left to wait for, it is asked for again from the last. */
  const goOn = (graph: string, part: string, check: () => void, brought?: true) => serially(graph, async () => {
    check();
    const step = stepOf(graph, stepOf(graph, part)?.parent);
    if (!step || brought && step.assignee?.kind === "session" && together.waitsForOthers(graph, step.assignee.id, [part])) return;
    check();
    const waiting = open(graph, step.id), mine = waiting.find(one => waiterOf(one) === "app"), last = step.continuation;
    if (mine) await goOnFrom(mine.ref.id);
    // Cancelled: a round the person started meanwhile has the step, and waited anew for one only they can end, which is no wait.
    else if (!waiting.length && (last?.state === "started" || last?.state === "eligible" || brought && last?.state === "cancelled" || lookedAt(graph, step))) askAgain(graph, step);
  });
  /**
   * The last thing a step waited for is over (taken up, given up, or held for the person): it waits again for what has not ended. For the parts of the
   * Host's own wait as soon as a round is under way on it; for helpers of the runtime's once that round is over, where the runtime left them
   * (`waitForHelpers`). Nothing is armed over a wait or a continuation still pending.
   */
  const waitForRest = (graph: string, node: string) => serially(graph, async () => {
    const step = stepOf(graph, node), last = step?.continuation;
    if (!step || step.assignee?.kind !== "session" || step.state !== "running" || last && !["started", "cancelled", "blocked"].includes(last.state) || open(graph, node).length) return;
    const before = last && runtime.waits.get(last.wait.ref.id);
    try {
      if (before && waiterOf(before) === "app") await waitForParts(graph, { node, session: step.assignee, generation: step.generation }, before.reason, partsOf(graph, before));
      if (!open(graph, node).length) await waitForHelpers(graph, step, step.assignee);
    } catch (error) { if (!NOT_NOW.includes(codeOf(error)) && codeOf(error) !== "agent.collaboration_conflict") throw error; }
  });
  /**
   * A round ended without its last words. The runtime registers a wait for the helpers at work only as a round ends well, or as nothing but the reply of the one
   * that sent them off is stopped; after any other end nothing would tell the conversation of them. A stop ends the reply and not them (S-continuation-start), and
   * neither does a failure: the Host registers the same wait then. With all of them stopped as well, that wait brings nothing and is held for the person.
   */
  const waitForHelpers = async (graph: string, step: Node, session: ExactRef<"session">): Promise<void> => {
    const over = step.attempts.at(-1), code = over?.state === "settled" ? over.reason?.code : undefined;
    if (!over?.run || code !== "RUN_FAILED" && code !== "RUN_CANCELLED") return;
    const on = helpersOf(runtime, graph, session.id).filter(({ authority, state, queued }) => (state === "running" || queued)
      && authority!.parentNode === step.id && authority!.parentGeneration === step.generation);
    if (!on.length) return;
    const register = () => runtime.waits.arm({ session, reason: WAITS_FOR_PARTS, by: "app", arrangement: { scope: { kind: "board-step", board: graph, node: step.id, generation: step.generation },
      on: on.map(child => ({ kind: "node" as const, board: graph, node: child.authority!.node, asks: {} })), mode: "all", until: "settled", early: true, onFailure: "continue", onEarlyContinue: "keep", autoContinue: true } });
    // One that asks by now ends the wait as it is registered, with nothing left to go on from. A question ends a wait once, so the same wait registered again stands, unless another of
    // them has come to ask meanwhile. The conversation goes on from it at once where a question is its own to answer and no round was told of it; one that is the person's waits for them.
    const heard = heardOf(graph, step.id, session.id);
    let { wait, already } = await register();
    for (let left = on.length; left && already && askedIn(wait as StepWait).length; left--) ({ wait, already } = await register());
    if (!already && stepOf(graph, step.id)?.state === "running") await runtime.boards.transition({ ref: boardRef(graph), nodeId: step.id, to: "waiting" });
    if ((await nativeBack(graph, step.id, true, heard)).length) await goOnFrom(wait.ref.id);
  };
  /** The questions of its helpers that a step's conversation has gone on for already. */
  const heardOf = (graph: string, node: string, session: string): string[] => runtime.waits.list({ board: graph, node }).filter(isStepWait).flatMap(wait =>
    wait.session.id === session && ["satisfied", "failed"].includes(wait.state) ? askedIn(wait) : []);
  // A step has one wait. When the Host armed it for a part the SDK cannot also arm
  // its own background wait. Use the original child's board attempt and open Pending to wake that same step.
  const nativeBack = async (graph: string, at: string, asking = false, heardBefore?: readonly string[]) => {
    const board = runtime.boards.get(boardRef(graph)), parent = board.nodes.find(node => node.id === at);
    const last = parent?.attempts.at(-1);
    if (parent?.assignee?.kind !== "session" || !last?.run || last.session.id !== parent.assignee.id) return [];
    const settled = new Map<string, AgentSubagentReturn>();
    const pendingQuestions: Array<{ child: AgentSubagentReturn; pendings: string[] }> = [];
    for (const child of runtime.subagents.list()) {
      if (!child.authority || child.authority.board.id !== graph || child.parentSession.id !== last.session.id
        || child.queued || child.unstartedRun === child.run.id || child.state === "cancelled" || child.state === "reconcile-required") continue;
      const step = board.nodes.find(node => node.id === child.authority!.node), attempt = step?.attempts.at(-1);
      if (child.authority.parentNode !== at || attempt?.run?.id !== child.run.id || attempt.session.id !== child.session.id) continue;
      if (child.state !== "running") { if (!asking) settled.set(child.run.id, subagentReturn(child)); }
      else {
        const pendings = runtime.effects.pendings.openOf(child.session.id)
          .filter(item => item.origin?.run === child.run.id && item.kind !== "effect-approval"
            && item.purpose === "information" && item.questionParent?.session === last.session.id
            && askedForFacts({ kind: item.kind, ...(item.kind === "questionnaire" ? { questions: item.questions.map(projectQuestion) } : {}) }))
          .map(item => item.ref.id);
        if (pendings.length) pendingQuestions.push({ child: subagentReturn(child), pendings });
      }
    }
    const questions: AgentSubagentReturn[] = [];
    if (pendingQuestions.length) {
      // Match open child questions against durable delivery receipts (SessionIndex attempts and satisfied SDK waits)
      // rather than wall-clock timestamps.
      const heard = new Set<string>();
      const saved = await index.read(last.session.id).catch(() => undefined);
      for (const attempt of saved?.attempts ?? []) {
        if (!attempt.run_id || attempt.refused || attempt.stop_intent === "cancelled") continue;
        for (const id of attempt.delivered_questions ?? []) heard.add(id);
      }
      for (const id of heardBefore ?? heardOf(graph, at, last.session.id)) heard.add(id);
      for (const item of pendingQuestions) {
        const asks = item.pendings.filter(id => !heard.has(id));
        if (asks.length) questions.push({ ...item.child, asks });
      }
    }
    if (settled.size) {
      // The parent can already have received a synchronous child or a background report at a model boundary in
      // this or an earlier run. Match only original, verified Delivery attachments across the session's runs.
      const session = await runtime.sessions.open(last.session);
      if (!session) return [];
      const terminal = await session.terminalRuns();
      const runs = [last.run, ...[...terminal].reverse().filter(run => run.id !== last.run!.id)];
      for (const run of runs) {
        for (const event of await readSdkRunEvents(session, run, terminal)) {
          if (event.type !== "prompt" || event.source !== "peer") continue;
          // A letter that did not fit into the latest run waits for the next one, which reads it: nobody has heard it yet.
          if (event.unread && run.id === last.run.id) continue;
          const notice = projectPeerNotice(runtime, last.session, event);
          if (notice.type === "prompt" && typeof notice.reportedRun === "string") settled.delete(notice.reportedRun);
        }
        if (!settled.size) break;
      }
    }
    return stepOf(graph, at)?.attempts.at(-1)?.run?.id === last.run.id ? [...questions, ...settled.values()] : [];
  };
  /**
   * Whether the runtime ends a wait for helpers itself with what is there now: it does once none is at work, and as one asks. It looks at the last question of each,
   * and not again at one it went on for. What else is a reason to go on before all is back it does not know (`waitsForOthers`).
   */
  const endsItself = (graph: string, wait: StepWait): boolean => {
    const back = backIn(wait), heard = heardOf(graph, wait.scope.node, wait.session.id), out = partsOf(graph, wait).filter(id => !back.includes(id));
    const left = helpersOf(runtime, graph, wait.session.id).filter(child => out.includes(child.authority!.node) && (child.state === "running" || child.queued));
    return !left.length || left.some(child => {
      const last = runtime.effects.pendings.openOf(child.session.id).filter(one => one.kind !== "effect-approval").sort((a, b) => b.preparedAtMs - a.preparedAtMs)[0];
      return last !== undefined && !heard.includes(last.ref.id);
    });
  };
  /**
   * What was handed out is back in part: each step that waits for it goes on from its wait, the Host's or the runtime's, as soon as one that is back waits for no other
   * (`waitsForOthers`). What is back is what the wait has seen, so the round that goes on is told of that one; a helper some round was told of already is no news. One wait
   * has one end and one continuation, so whichever ends it first, one round goes on.
   */
  const goOnWithBack = (graph: string) => void serially(graph, async () => {
    for (const wait of runtime.waits.list({ board: graph, states: ["waiting"] }).filter(isStepWait).filter(onSubtasks)) {
      const mine = waiterOf(wait) === "app", returned = await nativeBack(graph, wait.scope.node), helpers = helpersOf(runtime, graph, wait.session.id);
      const unheard = returned.flatMap(({ child_run }) => helpers.filter(child => child.run.id === child_run.run_id).map(child => child.authority!.node));
      const back = mine ? [...backIn(wait), ...unheard] : backIn(wait).filter(id => unheard.includes(id));
      if (mine && returned.some(one => one.asks) || back.some(id => !together.waitsForOthers(graph, wait.session.id, [id])) && (mine || !endsItself(graph, wait))) await goOnFrom(wait.ref.id);
    }
  }).catch((error: unknown) => unwoken?.("subtask-back", graph, error));
  /** A sub-task came back, or one of those at work asks something: the step that waits goes on, and one whose wait is over but was for others too (`gathering`) is asked for once it waits for none. */
  const wakeMixed = (graph: string) => {
    goOnWithBack(graph);
    for (const node of runtime.boards.get(boardRef(graph)).nodes) {
      const next = node.continuation, wait = next?.state === "eligible" && next.auto ? runtime.waits.get(next.wait.ref.id) : undefined;
      if (next && wait && isStepWait(wait) && onSubtasks(wait) && !together.gathering(wait))
        again({ session_id: next.target.session.id, request_key: next.requestKey, wait_id: wait.ref.id, taskboard_id: graph, node_id: node.id });
    }
  };
  runtime.subagents.subscribe(event => {
    const graph = event.handle.authority?.board.id;
    if (graph && event.type === "settled") wakeMixed(graph);
  });
  runtime.waits.subscribe(({ type, wait }) => { if (type === "observed" && isStepWait(wait) && onSubtasks(wait)) goOnWithBack(wait.scope.board); });
  runtime.effects.pendings.subscribe(() => {
    const graphs = new Set<string>();
    for (const child of runtime.subagents.list()) {
      if (child.authority && child.state === "running" && runtime.effects.pendings.openOf(child.session.id).length) graphs.add(child.authority.board.id);
    }
    for (const wait of runtime.waits.list({ states: ["waiting"] })) if (waiterOf(wait) === "app" && isStepWait(wait) && partsOf(wait.scope.board, wait).some(id => {
      const who = stepOf(wait.scope.board, id)?.assignee;
      return who?.kind === "session" && runtime.effects.pendings.openOf(who.id).length > 0;
    })) graphs.add(wait.scope.board);
    for (const graph of graphs) wakeMixed(graph);
  });
  runtime.boards.subscribe(event => {
    if (!("nodeId" in event)) return;
    if (event.type === "node-state" && ENDED.includes(event.to)) void partEnded(event.board, event.nodeId).catch((error: unknown) => unwoken?.("part-ended", event.nodeId, error));
    else if (event.type === "wait" && event.state === "started" || event.type === "node-state" && event.to === "running" || event.type === "attempt") void waitForRest(event.board, event.nodeId).catch((error: unknown) => unwoken?.("step-wait", event.nodeId, error));
  });
  return {
    /**
     * Hand a step out (`part.add`) under `at` and have that step wait for it: checked first, so a refusal adds nothing. When the wait
     * cannot be armed after the step was added, the step is taken back (`part.remove`) and `at` waits again for what
     * it waited for before, so no step is left that nothing waits for and no round stands on.
     */
    handOut: (graph: string, at: string, part: { node: string; add: () => Promise<void>; remove?: () => Promise<void> }, reason: string) => serially(graph, async () => {
      const step = stepOf(graph, at);
      if (!step || step.assignee?.kind !== "session") throw agentErrors.collaboration_unknown("Work graph has no root", { key: "common.error.invalid" });
      // The SDK hands the last wait's result to the round at its next model boundary; arming another before that would drop it.
      if (step.continuation?.state === "claimed") throw agentErrors.collaboration_conflict("Previous task results are still being consumed", { key: "workbench.prologue.error.results-pending" });
      if (open(graph, at).some(wait => waiterOf(wait) !== "app")) throw agentErrors.collaboration_conflict("Work already has a pending wait", { key: "workbench.prologue.error.work-waiting" });
      if (step.state !== "running") throw agentErrors.collaboration_conflict("Cannot wait without an active round", { key: "workbench.prologue.error.work-idle" });
      const previous = open(graph, at).filter(one => waiterOf(one) === "app").flatMap(one => partsOf(graph, one));
      const inherited = step.continuation && runtime.waits.get(step.continuation.wait.ref.id);
      if (inherited && waiterOf(inherited) === "app") previous.push(...partsOf(graph, inherited));
      await part.add();
      const waiting = { node: at, session: step.assignee, generation: step.generation };
      try { await waitForParts(graph, waiting, reason, [...previous, part.node]); } catch (error) {
        await part.remove?.().catch(() => undefined);
        await waitForParts(graph, waiting, reason, previous).catch(() => undefined);
        throw error;
      }
    }),
    /**
     * A step handed out that nobody ran is taken back: the Host's wait for it is narrowed to the other parts first, so the
     * step's end brings nothing back and starts no round. One that cannot be narrowed now (the step above is going on from its last
     * wait) still ends; its next round reads it as ended.
     */
    withdraw: (graph: string, node: string, end: () => Promise<void>) => serially(graph, async () => {
      const mine = forParts(graph).find(one => partsOf(graph, one).includes(node)), step = mine && stepOf(graph, mine.scope.node);
      if (step?.assignee?.kind === "session" && step.state === "running" && mine)
        await waitForParts(graph, { node: step.id, session: step.assignee, generation: step.generation }, mine.reason, partsOf(graph, mine).filter(one => one !== node))
          .catch(error => { if (!NOT_NOW.includes(codeOf(error)) && codeOf(error) !== "agent.collaboration_conflict") throw error; });
      await end();
    }),
    goOn, lookedAt,
    /** What the sub-tasks of a work brought back or ask that its round has not heard; of any other conversation, those of each of its steps. */
    returned: async (graph: string, asking?: boolean) => stepOf(graph, root) ? nativeBack(graph, root, asking) : (await Promise.all(runtime.boards.get(boardRef(graph)).nodes.map(({ id }) => nativeBack(graph, id, asking)))).flat(),
    /** A round of the conversation is over, or its owner is back: a sub-task that came back meanwhile moves it on. */
    look: wakeMixed,
    hold: (input => serially(input.taskboard_id, async () => {
      const graph = input.taskboard_id, forItsParts = (wait: ReturnType<Runtime["waits"]["get"]>) => !!wait && waiterOf(wait) === "app" && isStepWait(wait) && partsOf(graph, wait).length > 0;
      for (const { id } of runtime.boards.get(boardRef(graph)).nodes) {
        const waited = (continuation = stepOf(graph, id)?.continuation) => continuation && runtime.waits.get(continuation.wait.ref.id);
        if (id !== root && !open(graph, id).some(forItsParts) && !forItsParts(waited())) continue;
        await cancelOwn(graph, id, input.note);
        // Over already, or being started now: taken from the conversation's next round (the SDK's board offers the Host no hold for a continuation;
        // handing the step over to its own holder cancels it), if the Host armed it. The person's next round goes on without it.
        const step = stepOf(graph, id), continuation = step?.continuation, wait = waited(continuation);
        if (step && (continuation?.state === "eligible" || continuation?.state === "claimed" && continuation.claim?.mode === "start") && wait && waiterOf(wait) === "app")
          await runtime.boards.handOver({ ref: boardRef(graph), nodeId: id, from: step.assignee, to: step.assignee, scope: { node: id, generation: step.generation },
            note: input.note, atMs: await now() });
      }
    })) satisfies AgentConversationBoardPort["hold"],
  };
}

/** The work's own step: its rounds stand on it while the work goes on. */
const ROOT = "work";

/** The Host's coordination cell owns hand-back waits and the lifetimes of
 * rounds. It is not an independent task, even during a direct answer. */
export const isWorkRoot = (node: Node, session: string) => node.id === ROOT && !node.parent && !node.addedIn?.modelCall
  && node.assignee?.kind === "session" && node.assignee.id === session;

/** A step the person added, or put in the place of one they reworded (prologue-board-changes.ts names it so). */
export const addedByPerson = (node: Node) => /^(?:plan-\d+\.)?user-/u.test(node.id) && !node.addedIn?.modelCall;

/** A part the Host handed to a session of its own: a step right under a work's root, or one named as a hand-out under a plugin's own step. A step the person added is the conversation's own. */
const isPart = (node: Node) => (node.parent === ROOT || isPartStep(node.id)) && !node.addedIn?.modelCall && !addedByPerson(node);
/** A part this session was handed. It ends as its round ends. */
export const isWorkPart = (node: Node, session: string) => isPart(node)
  && node.assignee?.kind === "session" && node.assignee.id === session;

/**
 * This session has a part out with another one, on its own board. The Host waits for it again and again, a moment without an open wait included.
 * On the board of the conversation that handed it a part itself, the other parts are not its to wait for.
 */
export const hasPartOut = (nodes: readonly Node[], session: string) => !nodes.some(node => isWorkPart(node, session))
  && nodes.some(node => isPart(node) && node.assignee?.kind === "session" && node.assignee.id !== session && !ENDED.includes(node.state));

/** Whether a step was handed over from another board. One that stands where a reworded step stood points at that one, on this same board. */
export const handedOver = (node: Node, board: string) => node.from !== undefined && node.from.board !== board;

/** Steps that are no work of the conversation's own: the Host keeps them (the root, a part, a background job's line, a queued round), or they stand for work done elsewhere. */
export const hostKept = (node: Node, session: string, board: string) => isWorkRoot(node, session) || isWorkPart(node, session) || followedOf(node) !== undefined
  || handedOver(node, board) || node.id.startsWith(JOB) || node.id.startsWith("queue-");

/** A step put in the place of another that stayed after all, because someone had taken it up: it still waits for that one, nothing was put in its own place, and nobody reads of it. */
export const neverStood = (board: Board, node: Node) => node.state === "cancelled" && node.from?.board === board.ref.id && node.dependsOn.includes(node.from.node)
  && !board.nodes.some(one => one.from?.board === board.ref.id && one.from.node === node.id);

/** Whether a step still holds others: one whose steps were all taken off is a step like any other. */
export const holdsOthers = (board: Board, id: string) => board.nodes.some(one => one.parent === id && one.state !== "cancelled");

/**
 * Whether the person may change this step (115-2A): nobody has begun it, a blocked one included, or they hold it themselves; it holds no
 * other step; and it is this conversation's to do, a role's or nobody's yet. `own`: whether a session is this conversation's.
 */
export function openToPerson(board: Board, node: Node, session: string, own: (session: string) => boolean): boolean {
  const who = node.assignee;
  return (["not-started", "ready", "blocked"].includes(node.state) || who?.kind === "human" && !ENDED.includes(node.state))
    && !node.attempts.some(attempt => attempt.state === "dispatching" || attempt.state === "running")
    && (who?.kind !== "session" || own(who.id)) && !hostKept(node, session, board.ref.id) && !holdsOthers(board, node.id);
}

/**
 * The board's steps in the order they are done: what a step waits for, and what holds it, come before it; the board's own order says the
 * rest, where a reworded step keeps the place of the one it replaced.
 */
export function boardOrder(board: Board): Node[] {
  const at = new Map(board.nodes.map((node, index) => [node.id, index])), byId = new Map(board.nodes.map(node => [node.id, node]));
  const rank = (node: Node): number => { const before = node.from?.board === board.ref.id ? byId.get(node.from.node) : undefined; return before ? rank(before) : at.get(node.id)!; };
  const left = [...board.nodes].sort((a, b) => rank(a) - rank(b) || at.get(a.id)! - at.get(b.id)!), ordered: Node[] = [];
  const pending = new Set(left.map(node => node.id));
  while (left.length) {
    const next = left.findIndex(node => ![node.parent, ...node.dependsOn].some(id => id !== undefined && pending.has(id)));
    const [node] = left.splice(Math.max(0, next), 1);
    pending.delete(node!.id);
    ordered.push(node!);
  }
  return ordered;
}

/**
 * A round of a work stands on the work's root step for as long as it runs, and a round of a part on the part's. The board lets a round
 * hold one step and report only that one and its own directly under it. So a step such a round plans without saying whose it is becomes
 * its own, right under the one it holds: it can then report it running and finished like any round that keeps a board. The step it
 * holds is the Host's to end, never by a report.
 */
export function registerWorkSteps({ runtime, conversationBoards, state }: { readonly runtime: Runtime; readonly conversationBoards: ConversationBoards; readonly state: Pick<RoundState, "activeRuns"> }): void {
  runtime.hooks.register({ id: "molis-work-steps", event: "tool-before", blocking: true, toolFilter: ["board-open", "board-read", "board-plan", "board-revise", "board-report"], handler: ({ toolName, origin, input }) => {
    const { session, run } = origin ?? {}, at = run ? runtime.boards.attemptOf({ kind: "run", id: run, revision: 1 }) : undefined;
    const owner = at && conversationBoards.owner(at.board.id);
    if (!session || !run || !at || owner?.kind !== "conversation") return { kind: "allow" };
    const { nodes } = runtime.boards.get(at.board), held = nodes.find(node => node.id === at.node);
    if (!held || !(isWorkRoot(held, session) || isPartStep(held.id) && isWorkPart(held, session) || nodes.some(node => isWorkRoot(node, owner.session)) && isWorkPart(held, session))) return { kind: "allow" };
    const refuse = (why: (typeof TOOL_PROMPTS)["workHeld"]) => ({ kind: "deny" as const, why: toolReply(why, state.activeRuns.get(run)?.selectPrompt) });
    if (toolName === "board-open") return refuse(TOOL_PROMPTS.workHeld);
    const call = input as { board?: unknown; node?: unknown; state?: unknown; change?: unknown; nodes?: unknown };
    // A part's round stands on its parent work's board (`at.board.id`). If it names its own empty conversation board
    // instead, rewrite `board` consistently across board-read/report/revise/plan; leave project or other boards untouched.
    const named = typeof call.board === "string" && call.board !== at.board.id ? conversationBoards.owner(call.board) : undefined;
    const ownBoard = named !== undefined && named.kind === "conversation" && named.session === session;
    const elsewhere = typeof call.board === "string" && call.board !== at.board.id && !ownBoard;
    if (elsewhere) return { kind: "allow" };
    if (toolName === "board-read") {
      return ownBoard ? { kind: "rewrite", why: "A delegated work reads the board where its step lives.", input: { ...call, board: at.board.id } } : { kind: "allow" };
    }
    if (toolName === "board-report") {
      if (call.node === held.id) {
        // The board the person sees leaves the root out, so progress written there would reach nobody. A part is shown.
        if (held.id === ROOT) return refuse(TOOL_PROMPTS.workNotes);
        if (call.state !== undefined && call.state !== "running") return refuse(TOOL_PROMPTS.workEnds);
      }
      return ownBoard ? { kind: "rewrite", why: "A delegated work reports steps on the board where its step lives.", input: { ...call, board: at.board.id } } : { kind: "allow" };
    }
    if (toolName === "board-revise") {
      if (call.change === "add") return refuse(TOOL_PROMPTS.workAdd);
      return ownBoard ? { kind: "rewrite", why: "A delegated work revises steps on the board where its step lives.", input: { ...call, board: at.board.id } } : { kind: "allow" };
    }
    if (!Array.isArray(call.nodes)) return { kind: "allow" };
    const planned = call.nodes as ReadonlyArray<{ parent?: unknown; assignee?: unknown; session?: unknown } | null>;
    if (planned.some(node => node?.parent !== undefined && node.parent !== held.id)) return refuse(TOOL_PROMPTS.workFlat);
    return { kind: "rewrite", why: "Steps planned in a work are its own, under the step its round holds.",
      input: { ...call, ...(ownBoard ? { board: at.board.id } : {}), nodes: planned.map(node => node && typeof node === "object" ? { ...node, parent: held.id, ...(node.assignee === undefined && node.session === undefined ? { session } : {}) } : node) } };
  } });
}

/** A step that changed hands or generation (the person ended it, a restart handed it on) is not the round's to end. */
const NOT_OURS: readonly unknown[] = ["TASKBOARD_CONFLICT", "TASKBOARD_STALE_GENERATION"];

/** Whether a round that ended so left its step waiting for something of its own: it is not done. */
const waitsOn = (type: TerminalRunState, step: Node | undefined) => type === "completed" && ["armed", "eligible", "claimed"].includes(step?.continuation?.state ?? "");

/** End a step that is not done, by hand (`AgentConversationBoardPort.end`). */
export async function endStep(runtime: Runtime, input: Parameters<AgentConversationBoardPort["end"]>[0], now: () => number = () => Date.now()): Promise<void> {
  const ref = boardRef(input.taskboard_id);
  // The runtime may be settling the round that stood on it: read again, and ended then.
  for (let tries = 0; ; tries++) {
    const board = runtime.boards.get(ref), node = board.nodes.find(one => one.id === input.node_id);
    if (!node) throw agentErrors.collaboration_unknown("Work graph step not found", { key: "workbench.prologue.error.step-missing" });
    if (ENDED.includes(node.state) || (input.if_ready && node.state !== "ready")) return;
    const holder = node.assignee?.kind === "session" ? node.assignee : undefined;
    try {
      // Its own wait goes first: whoever sees the step ended finds nothing of it that would still go on.
      for (const wait of runtime.waits.list({ board: ref.id, node: node.id, states: ["waiting"] })) await runtime.waits.cancel(wait.ref.id, input.note);
      if (input.failed) {
        // What waited, or waits for its turn, cannot be said to have failed: it is under way first.
        const free = runtime.boards.get(ref).nodes.find(one => one.id === node.id)!;
        if (free.state === "ready") await runtime.boards.transition({ ref, nodeId: node.id, to: "running", scope: { node: node.id, generation: free.generation } });
      }
      await runtime.boards.report({ ref, expectedVersion: runtime.boards.get(ref).version, nodeId: node.id, by: undefined, note: input.note, atMs: now(), to: input.failed ? "failed" : "cancelled",
        ...(input.actor_id ? { human: { kind: "human", id: input.actor_id }, override: true } : holder ? { session: holder } : {}) });
      return;
    } catch (error) { if (codeOf(error) !== "TASKBOARD_CONFLICT" || tries >= 2) throw error; }
  }
}

/**
 * A Host work on its session's conversation board (specs/prologue-adoption §6.0k, re-keyed by the user's 12-01 plan): an
 * Assistant Work, the parts it hands to other sessions, and the rounds that stand on them. The work's session holds the
 * root cell; a part's session holds the part's cell, and its rounds stand there (a cell held on another conversation's
 * board, prologue-conversation-board.ts `bindingFor`), so neither the work nor the round names a cell the board could
 * disagree with.
 */
export function createWorkGraphs(runtime: Runtime, index: SessionIndexStore, boards: ConversationBoards, again: ContinuationStarts["again"], now: () => number = () => Date.now(), unwoken?: UnwokenReport) {
  const sessionOf = async (id: string) => {
    const saved = await index.read(id);
    if (!saved) throw agentErrors.session_unknown("Cannot assign work to an unreadable session", { key: "workbench.prologue.error.session-missing" });
    return saved.ref;
  };
  // A step held by the session already there is the same step; held by another, it is someone else's.
  // The SDK settles a wait/continuation on the parent step asynchronously, so a board version conflict is read again.
  const place = async (ref: ExactRef<"task-board">, session: ExactRef<"session">, node: { id: string; title: string; parent?: string }) => {
    for (let tries = 0; ; tries++) {
      const board = runtime.boards.get(ref);
      const there = board.nodes.find(one => one.id === node.id);
      if (there && (there.assignee?.kind !== "session" || there.assignee.id !== session.id)) {
        throw agentErrors.collaboration_conflict("Step already assigned to another session", { key: "workbench.prologue.error.step-assigned" });
      }
      if (!there) {
        try {
          await runtime.boards.add({
            ref,
            expectedVersion: board.version,
            nodes: [{ id: node.id, title: node.title || (tryUiText("workbench.agent-host.work.default-title") ?? "Work"), dependsOn: [], ...(node.parent ? { parent: node.parent } : {}), onFailure: "block-for-human", assignee: session }],
          });
        } catch (error) {
          if (codeOf(error) !== "TASKBOARD_CONFLICT" || tries >= 2) {
            throw error;
          }
          continue;
        }
      }
      break;
    }
  };
  const view = (graph: string, node: Node): AgentBoardCell => {
    const last = node.reports.at(-1), job = jobs.view(graph, node);
    const attempt = node.attempts.at(-1);
    return { node_id: node.id, generation: node.generation, ...(attempt?.run ? { attempt_run: attempt.run.id } : {}),
      ...(attempt?.state === "settled" && node.generation === attempt.generation + 1 ? { settled_session: attempt.session.id } : {}), ...(node.attempts.length ? { attempted: true as const } : {}),
      ...(node.parent ? { parent: node.parent } : {}), title: node.title, state: node.state,
      ...(node.assignee?.kind === "session" ? { session_id: node.assignee.id } : {}),
      ...(ENDED.includes(node.state) && last?.human ? { ended_by_person: { at: new Date(last.atMs).toISOString(), note: last.note } } : {}),
      ...(node.endedAtMs === undefined ? {} : { ended_at: new Date(node.endedAtMs).toISOString() }),
      ...(node.continuation ? { continuation: { request_key: node.continuation.requestKey, state: node.continuation.state } } : {}),
      ...(job ? { job } : {}) };
  };
  /** A board is a work's graph when it is a conversation's board whose root cell that conversation holds. */
  const isWorkGraph = async (graph: string) => {
    const owner = boards.owner(graph);
    return owner?.kind === "conversation" && runtime.boards.get(boardRef(graph)).nodes.some(node => isWorkRoot(node, owner.session));
  };
  /**
   * End a part's step as the round on it ended, reported by the session that holds it at `generation`. The SDK settles
   * the round's attempt on the same step at the same moment, so a conflict is read again: only a step that ended or
   * moved on meanwhile is left alone.
   */
  const endAs = async (graph: string, nodeId: string, generation: number, type: TerminalRunState, note: string, assertCurrent?: () => void) => {
    const ref = boardRef(graph);
    const withdrawn = () => {
      if (!assertCurrent) return false;
      try { assertCurrent(); return false; } catch { return true; }
    };
    for (let tries = 0; ; tries++) {
      if (withdrawn()) return;
      const node = runtime.boards.get(ref).nodes.find(one => one.id === nodeId);
      if (!node || ENDED.includes(node.state) || node.generation !== generation || node.assignee?.kind !== "session") return;
      // Its round is over, so the steps under this one that it planned, or a helper handed back to it, and did not finish are nobody's: an
      // unfinished one would hold this one open.
      for (const under of runtime.boards.get(ref).nodes) if (under.parent === nodeId && !ENDED.includes(under.state) && under.assignee?.kind === "session"
        && !under.attempts.some(one => one.state === "running" || one.state === "dispatching"))
        await endAs(graph, under.id, under.generation, "cancelled", note, assertCurrent);
      try {
        // When a round finishes normally after a step under its own failed without being put down, one it planned or one a helper of its had,
        // that one is put down before this step is reported done, so the board does not refuse it (TASKBOARD_CONFLICT) and leave it open for good.
        if (type === "completed") {
          for (const under of runtime.boards.get(ref).nodes) {
            if (under.parent === nodeId && under.state === "failed" && under.abandoned === undefined && under.assignee?.kind === "session") {
              if (withdrawn()) return;
              await runtime.boards.abandon({ ref, expectedVersion: runtime.boards.get(ref).version, nodeId: under.id, session: node.assignee, scope: { node: nodeId, generation }, atMs: now(), note });
            }
          }
        }
        // A step handed back to the work's session by a restart is ready again: under way first, then ended.
        if (node.state === "ready") {
          if (withdrawn()) return;
          await runtime.boards.transition({ ref, nodeId, to: "running", scope: { node: nodeId, generation } });
        }
        if (withdrawn()) return;
        await runtime.boards.report({ ref, expectedVersion: runtime.boards.get(ref).version, nodeId, by: undefined, session: node.assignee, atMs: now(),
          note, to: type === "completed" ? "succeeded" : type === "failed" ? "failed" : "cancelled", scope: { node: nodeId, generation } });
        return;
      } catch (error) { if (!NOT_OURS.includes(codeOf(error)) || tries >= 2) throw error; }
    }
  };
  /** What could not be written, as the diagnostics page lists it: the step is ended when the Host next starts. */
  const stepFailures: Array<{ kind: string; code: string | null; detail: string | null }> = [];
  const failed = (error: unknown, graph: string, node: string) => {
    stepFailures.push({ kind: "work-graph-step-end-failed", code: typeof codeOf(error) === "string" ? codeOf(error) as string : null,
      detail: `step "${node}" of work graph ${graph}: ${(error instanceof Error ? error.message : String(error))}` });
    stepFailures.splice(0, Math.max(0, stepFailures.length - 50));
  };
  /** How a round of `session` ended, read back from its session after a restart; unknown while it has not ended. */
  const endOf = async (session: ExactRef<"session">, run: ExactRef<"run">): Promise<TerminalRunState | undefined> => {
    const opened = await runtime.sessions.open(session);
    const terminal = opened ? (await opened.terminalRuns()).find(one => one.id === run.id) : undefined;
    if (!opened || !terminal) return undefined;
    return (await opened.replay(terminal)).map(event => event.type).reverse().find(isTerminalEventType);
  };

  const nodeIn = (graph: string, id: string) => runtime.boards.get(boardRef(graph)).nodes.find(one => one.id === id);
  /** Calls `then` once the runtime has settled what an ended round had of its step, which is a moment after that round is over: at once where it has, and with false where the board went meanwhile. */
  const whenSettled = (graph: string, node: string, run: string, then: (there: boolean) => void) => {
    const live = () => nodeIn(graph, node)?.attempts.some(one => one.run?.id === run && (one.state === "running" || one.state === "dispatching"));
    if (!live()) return then(true);
    const off = runtime.boards.subscribe(event => {
      if (event.board !== graph || event.type !== "board-removed" && live()) return;
      off();
      then(event.type !== "board-removed");
    });
  };

  const waits = createWorkWaits(runtime, ROOT, again, index, roundsTogether(runtime, index.handouts), unwoken), jobs = createWorkJobs(runtime, ROOT, isWorkGraph);
  // At runtime startup only a session's own cells can be reconciled. A different session's
  // settled attempt is evidence of execution, never authority to write into its owner's board.
  async function reconcile(verify?: Parameters<NonNullable<AgentConversationBoardPort["reconcileDelegations"]>>[0]) {
    for (const ref of runtime.boards.refs()) {
      const owner = boards.owner(ref.id);
      if (owner?.kind !== "conversation") continue;
      const work = await isWorkGraph(ref.id).catch(() => false);
      for (const { id } of runtime.boards.get(ref).nodes) {
        const at = () => { const node = nodeIn(ref.id, id), last = node?.attempts.at(-1); return node && last?.run && !ENDED.includes(node.state) ? { node, last, run: last.run } : undefined; };
        const found = at();
        if (!found || id === ROOT || !work && !isPartStep(id)) continue;
        const { last, run } = found, delegated = last.session.id !== owner.session;
        if (delegated !== Boolean(verify)) continue;
        try {
          // A ready cell returned by the SDK can only follow this attempt by one generation.
          let check: (() => void) | undefined;
          if (verify) {
            const step = view(ref.id, found.node);
            if (step.parent !== ROOT && !isPartStep(step.node_id) || !(step.session_id === last.session.id && step.generation === last.generation
              || step.session_id === owner.session && step.settled_session === last.session.id)) continue;
            check = await verify(ref.id, owner.session, step, { session_id: last.session.id, run_id: run.id });
            if (!check) continue;
          }
          const type = await endOf(last.session, run);
          if (!type) continue;
          if (verify && !await new Promise<boolean>(resolve => { whenSettled(ref.id, id, run.id, resolve); })) break;
          const node = at()?.node;
          if (!node || node.attempts.some(one => one.state === "running" || one.state === "dispatching") || node.attempts.at(-1)?.state !== "settled" || waitsOn(type, node)) continue;
          if (check && type !== "completed" && type !== "failed") {
            // Its round was told to stop, and the word of that is kept: the part is stopped, whoever said so (S-subtask-stop-record). Cut off by anything else (the
            // app closed, its project went to sleep, its plugin was updated), it did not get done.
            const { stop_intent, stop_category } = (await index.read(last.session.id))?.attempts.find(attempt => attempt.run_id === run.id) ?? {};
            check();
            await endStep(runtime, { taskboard_id: ref.id, node_id: node.id, note: tryUiText("workbench.agent-host.work.turn-ended", { state: type }) ?? `This turn ended: ${type}`,
              ...(stop_intent === "stopped" && stop_category === undefined ? {} : { failed: true as const }) }, now);
            continue;
          }
          await endAs(ref.id, node.id, node.generation, type, tryUiText("workbench.agent-host.work.turn-ended-reconciled", { state: type }) ?? `This turn ended: ${type} (recorded after restart)`, check);
        } catch (error) { failed(error, ref.id, id); }
      }
    }
  }
  const port: AgentConversationBoardPort = {
    handouts: { ...index.handouts,
      session: id => { const held = index.handouts.session(id), board = held && boards.boardOf(id); return held && { ...held, ...(board ? { board } : {}) }; },
      conversationOf: boards.conversationOf,
      answersTo: id => answersTo(index, boards.conversationOf, id),
      async parents(owner) {
        const found: string[] = [];
        for (const ref of runtime.boards.refs()) {
          const of = boards.owner(ref.id);
          if (of?.kind !== "conversation" || of.project !== owner.project_id || !runtime.boards.get(ref).nodes.some(node => isPartStep(node.id))) continue;
          const saved = await index.read(of.session);
          if (!saved || !sameSessionOwner(saved.owner, owner)) continue;
          for (const { part_id } of index.handouts.of(of.session)) await index.read(part_id);
          found.push(of.session);
        }
        return found;
      },
      async taken() {
        const found = new Map<string, { giver: string; part: string; node_id: string }>();
        for (const ref of runtime.boards.refs()) {
          const giver = boards.owner(ref.id);
          if (giver?.kind !== "conversation") continue;
          for (const node of runtime.boards.get(ref).nodes) {
            if (!isPartStep(node.id) || ENDED.includes(node.state) || node.assignee?.kind !== "session") continue;
            // A restart hands an unfinished step back to its owner: who was at it says whose part it is.
            const part = node.assignee.id === giver.session ? node.attempts.at(-1)?.session.id : node.assignee.id, node_id = node.id.split(".")[0]!;
            if (part && (await index.read(part))?.handed_from?.taken_as && await index.read(giver.session)) found.set(JSON.stringify([ref.id, node_id]), { giver: giver.session, part, node_id });
          }
        }
        return [...found.values()];
      } },
    async reconcileDelegations(verify) {
      await reconcile(verify);
      for (const ref of runtime.boards.refs()) waits.look(ref.id);
    },
    async open(input) {
      const ref = await boards.open(input.session_id);
      await place(ref, await sessionOf(input.session_id), { id: ROOT, title: input.title });
      return { taskboard_id: ref.id };
    },
    async add(input) {
      const ref = boardRef(input.taskboard_id);
      const add = async () => place(ref, await sessionOf(input.session_id), { id: input.node_id, title: input.title, ...(input.under === null ? {} : { parent: input.under ?? ROOT }) });
      if (!input.wait_reason) return add();
      // A step this hand-out adds is ended again when the work cannot wait for it; one that was there already stays as it was.
      const remove = runtime.boards.get(ref).nodes.some(node => node.id === input.node_id) ? undefined
        : () => endStep(runtime, { taskboard_id: input.taskboard_id, node_id: input.node_id, note: tryUiText("workbench.agent-host.work.handout-withdrawn") ?? "Could not wait for this task, so the hand-off was withdrawn" }, now);
      await waits.handOut(input.taskboard_id, input.under ?? ROOT, { node: input.node_id, add, remove }, input.wait_reason);
    },
    standing: (graphId, session) => runtime.boards.get(boardRef(graphId)).nodes.find(node => {
      const last = node.attempts.at(-1);
      return last?.session.id === session && (last.state === "running" || last.state === "dispatching"
        || node.state === "running" && last.run?.id === index.handouts.session(session)?.rounds.at(-1)?.run_id);
    })?.id,
    stepOf: (graphId, run) => runtime.boards.get(boardRef(graphId)).nodes.find(node => node.attempts.at(-1)?.run?.id === run)?.id,
    async read(graphId) { return runtime.boards.get(boardRef(graphId)).nodes.map(node => view(graphId, node)); },
    watch(graphId, listener) { return runtime.boards.subscribe(event => { if (event.board === graphId) listener(runtime.boards.get(boardRef(graphId)).nodes.map(node => view(graphId, node))); }); },
    goOn: waits.goOn,
    returned: graph => waits.returned(graph), asking: graph => waits.returned(graph, true),
    hold: waits.hold,
    follow: jobs.follow,
    onJobEnded: jobs.onJobEnded,
    /** A step nobody ran brought nothing back: the work stops waiting for it before it ends, so its end wakes nothing. That it could not be started is an `outcome` like any other. */
    async end(input) {
      const node = runtime.boards.get(boardRef(input.taskboard_id)).nodes.find(one => one.id === input.node_id);
      if (!node) throw agentErrors.collaboration_unknown("Work graph step not found", { key: "workbench.prologue.error.step-missing" });
      if (node.attempts.length || input.outcome) return endStep(runtime, input, now);
      await waits.withdraw(input.taskboard_id, input.node_id, () => endStep(runtime, input, now));
    },
  };
  return {
    port,
    failures: () => [...stepFailures],
    /**
     * Where a round of `session` stands: where its conversation board puts it, else, for a work's own session, on the
     * work's root step, as its rounds stand there while the work goes on (hand-outs and their waits hang on it). A root
     * held for the person goes back to ready: the person starting a round is their decision, recorded as theirs.
     */
    async binding(session: string, actor: string, opens?: Parameters<ConversationBoards["bindingFor"]>[1]): Promise<{ board: string; node?: string; requestKey?: string }> {
      let at = await boards.bindingFor(session, opens);
      // The round before it ended there on something nobody knew the outcome of, or a part did. That is looked at by itself; what this step waited for is back, and it goes on.
      for (const step of runtime.boards.get(boardRef(at.board)).nodes) if (step.state === "needs-reconciliation" && (at.node ? step.id === at.node : waits.lookedAt(at.board, step))) {
        await runtime.boards.transition({ ref: boardRef(at.board), nodeId: step.id, to: "ready" });
        at = { ...at, node: step.id };
      }
      if (at.node || !(await isWorkGraph(at.board))) return at;
      const ref = boardRef(at.board), step = runtime.boards.get(ref).nodes.find(node => node.id === ROOT && !node.parent);
      if (!step) return at;
      // Ending the conversation (archive) cancelled the root; restoring it and starting a round goes on on the same board.
      if (step.state === "cancelled") await runtime.boards.retry({ ref, expectedVersion: runtime.boards.get(ref).version, nodeId: ROOT,
        human: { kind: "human", id: actor }, note: tryUiText("workbench.agent-host.work.restarted") ?? "You restarted this work", atMs: now() });
      else if (ENDED.includes(step.state)) return at;
      else if (step.state === "blocked") await runtime.boards.report({ ref, expectedVersion: runtime.boards.get(ref).version, nodeId: ROOT, by: undefined,
        human: { kind: "human", id: actor }, override: true, note: tryUiText("workbench.agent-host.work.new-turn") ?? "You started a new turn for this work", atMs: now(), to: "ready" });
      else if (step.state === "needs-reconciliation") await runtime.boards.transition({ ref, nodeId: ROOT, to: "ready" });
      return { board: at.board, node: ROOT };
    },
    /**
     * A round on a work's graph ended: a part's step ends the same way; the work's root stays open. A part whose round is over while its step
     * waits for something of its own (a command, a helper) is not done: the next round it goes on with stands on the same step. Rechecks
     * `assertCurrent` before writing (`C-09`).
     */
    ended(run: ExactRef<"run">, type: TerminalRunState, assertCurrent?: () => void): void {
      const at = runtime.boards.attemptOf(run);
      if (!at) return;
      waits.look(at.board.id);
      if (at.node === ROOT) return;
      const step = () => runtime.boards.get(boardRef(at.board.id)).nodes.find(node => node.id === at.node);
      const end = () => void isWorkGraph(at.board.id).then(work => work || isPartStep(at.node) ? endAs(at.board.id, at.node, at.generation, type, tryUiText("workbench.agent-host.work.turn-ended", { state: type }) ?? `This turn ended: ${type}`, assertCurrent) : undefined)
        .catch(error => { if (!NOT_OURS.includes(codeOf(error))) failed(error, at.board.id, at.node); });
      const decide = () => { if (!waitsOn(type, step())) end(); };
      // The runtime arms the wait for a helper the round left running right before it settles the attempt: only then is it known.
      if (type !== "completed" || !runtime.subagents.list().some(child => child.authority?.board.id === at.board.id && child.parentSession.id === step()?.assignee?.id)) return decide();
      whenSettled(at.board.id, at.node, run.id, there => { if (there) decide(); });
    },
    reconcile: () => reconcile(),
  };
}

/** What the waits need to know about a session: its project, and how the person knows it. */
interface WaitSessions {
  project(sessionId: string): Promise<string | undefined>;
  /** How the person knows a session. */
  title(sessionId: string): Promise<string>;
  projectTitle(boardId: string, sessionId: string): Promise<string | undefined>;
  lastStarted: AgentCollaborationPort["lastStarted"];
  /** The round that handed out the part a step of this session's board stands for, or last called it back. */
  handedBy(sessionId: string, node: string): Promise<string | undefined>;
  /** Something the session waits for is being given up, now. */
  givenUp(sessionId: string, at: string): Promise<void>;
  /** The part whose step this wait stands on, if it is one that was handed to its session, ends with it. Answers whether it was. */
  endParts(sessionId: string, actor_id: string | undefined, note: string, on: { readonly board: string; readonly node: string }): Promise<boolean>;
}

const iso = (ms: number) => new Date(ms).toISOString();

/** A continuation (and its step) held for the person: the wait failed or expired, or its result needs reconciling. */
const HELD: readonly string[] = ["blocked", "needs-reconciliation"];

const task = (one: BackgroundTask): AgentBackgroundTask => ({
  task_id: one.id, session_id: one.session.id, ...(one.run ? { run_id: one.run.id } : {}), summary: one.summary, state: one.state,
  ...(one.exitCode === undefined ? {} : { exit_code: one.exitCode }), started_at_ms: one.startedAtMs, ...(one.endedAtMs === undefined ? {} : { ended_at_ms: one.endedAtMs }),
});

/**
 * Work arms only step waits (its own and its runs'); a session-scoped observation is armed by an App that asks for one, and
 * Work never does. The SDK always records a step wait's failure handling, so it is read as given.
 */
type StepWait = HeldWait & { readonly scope: Extract<HeldWait["scope"], { kind: "board-step" }>; readonly onFailure: "block" | "continue" };

const isStepWait = (wait: HeldWait): wait is StepWait => wait.scope.kind === "board-step";

const boardNode = (runtime: Runtime, board: string, node: string) => { try { return runtime.boards.get(boardRef(board)).nodes.find(one => one.id === node); } catch { return undefined; } };

/** One condition as a person would say it. */
const conditionLabel = async (runtime: Runtime, sessions: WaitSessions, condition: WaitCondition): Promise<{ ref: string; label: string }> => {
  if (condition.kind === "command") {
    const task = runtime.background.get(condition.task)?.summary ?? condition.task;
    const label = condition.until === "output"
      ? condition.match
        ? tryUiText("workbench.agent-host.wait.command-match", { task, match: condition.match }) ?? `Background command ${task} outputs "${condition.match}"`
        : tryUiText("workbench.agent-host.wait.command-output", { task }) ?? `New output from background command ${task}`
      : tryUiText("workbench.agent-host.wait.command-exit", { task }) ?? `Background command ${task} finishes`;
    return { ref: condition.task, label };
  }
  if (condition.kind === "envelope") {
    let to: string | undefined;
    try { to = runtime.delivery.get(condition.envelope).to.id; } catch { to = undefined; }
    const title = to ? await sessions.title(to) : "?";
    return { ref: condition.envelope.id, label: tryUiText("workbench.agent-host.wait.session-reply", { title }) ?? `Reply from session "${title}"` };
  }
  if (condition.kind === "node") {
    const node = boardNode(runtime, condition.board, condition.node);
    const sessionTitle = node?.assignee?.kind === "session" ? await sessions.projectTitle(condition.board, node.assignee.id) : undefined;
    const title = sessionTitle ?? node?.title ?? condition.node;
    return { ref: `${condition.board}/${condition.node}`, label: tryUiText("workbench.agent-host.wait.step", { title }) ?? `Step "${title}"` };
  }
  if (condition.kind === "pending") return { ref: condition.pending.id, label: tryUiText("workbench.agent-host.wait.your-answer") ?? "Your answer" };
  return { ref: condition.check.checker.id, label: condition.check.source ? `${condition.check.source.kind} ${condition.check.source.id}` : tryUiText("workbench.agent-host.wait.external-check") ?? "External check" };
};

/** Render a local explanation from the original parameters and the SDK's facts, without sending that explanation back. */
function observationNote(condition: WaitCondition, seen: HeldWait["observations"][number]): string | undefined {
  if (condition.kind !== "external") return seen.note;
  if (seen.checkerError?.code === "CHECKER_FAILED") return tryUiText("workbench.agent-host.wait.check-unavailable") ?? "Unable to read request status right now; retrying later";
  const { checker, params } = condition.check;
  if (checker.id === FILE_PRESENT_CHECKER.id) {
    const file = params as { path: string; marker?: string; failed_marker?: string };
    if (seen.status === "failed") return tryUiText("workbench.agent-host.wait.file-failed", { marker: file.failed_marker ?? "" }) ?? `Found failure marker ${file.failed_marker}`;
    if (seen.status === "satisfied") return file.marker
      ? tryUiText("workbench.agent-host.wait.file-satisfied-marker", { path: file.path, marker: file.marker }) ?? `Found ${file.path} and completion marker ${file.marker}; this confirms only the file exists, not that its contents or generation succeeded`
      : tryUiText("workbench.agent-host.wait.file-satisfied", { path: file.path }) ?? `Found ${file.path}; this confirms only the file exists, not that its contents or generation succeeded`;
    switch (seen.note) {
      case "old": return tryUiText("workbench.agent-host.wait.file-old", { path: file.path }) ?? `${file.path} is older than the turn that registered it`;
      case "empty": return tryUiText("workbench.agent-host.wait.file-empty", { path: file.path }) ?? `${file.path} is still empty`;
      case "absent": return tryUiText("workbench.agent-host.wait.file-absent", { path: file.path }) ?? `${file.path} does not exist yet`;
      case "missing_marker": return tryUiText("workbench.agent-host.wait.file-missing-marker", { path: file.path, marker: file.marker ?? "" }) ?? `${file.path} exists, but completion marker ${file.marker} is missing`;
    }
  }
  if (checker.id === ACTION_QUERY_CHECKER.id) {
    switch (seen.note) {
      case "unavailable": return tryUiText("workbench.agent-host.wait.action-unavailable") ?? "Action temporarily unavailable";
      case "network_off": return tryUiText("workbench.agent-host.wait.action-network-off") ?? "The network is off; checking goes on once it is back on";
      case "missing_state": return tryUiText("workbench.agent-host.wait.action-missing-state") ?? "The action response does not contain this status";
      case "unlisted_state": return tryUiText("workbench.agent-host.wait.action-unlisted-state") ?? "The action response is not in the expected status list";
    }
    const { status } = params as { status: Record<string, string[]> };
    const state = status[seen.status]?.find((_, index) => matchedState(seen.status, index) === seen.note);
    if (state !== undefined) return tryUiText("workbench.agent-host.wait.action-state", { state }) ?? `Returned ${state}`;
  }
  if (seen.checkerError?.code === "CHECKER_UNKNOWN") return tryUiText("workbench.agent-host.wait.check-unavailable") ?? "Unable to read request status right now; retrying later";
  return seen.note;
}

export function subagentReturn(child: SubagentHandle): AgentSubagentReturn {
  return { parent_run: { session_id: child.parentSession.id, run_id: child.parentRun.id }, subagent_id: child.ref.id,
    child_run: { session_id: child.session.id, run_id: child.run.id } };
}

/** A wait for helpers of the runtime's, heard as soon as one asks: the runtime's own, or the Host's in its place. Nothing else is registered so. */
const forHelpers = (wait: HeldWait) => wait.on.length > 0 && wait.on.every(one => one.kind === "node" && one.asks !== undefined);

/** Whose wait it is: one for helpers is the conversation's own, whoever registered it, and is gone on from under the grants they were sent off with. */
const waiterOf = (wait: HeldWait): HeldWait["by"] => forHelpers(wait) ? "agent" : wait.by;

/** The steps a wait is for that have settled, as it was last looked at. */
const settledOf = (wait: StepWait, as: readonly string[] = ["satisfied", "failed"]) =>
  wait.on.flatMap((item, i) => item.kind === "node" && item.board === wait.scope.board && as.includes(wait.observations[i]!.status) ? [item.node] : []);

/** The same, without those that were stopped, which brought nothing. */
const backIn = (wait: StepWait) => settledOf(wait).filter(id => !wait.on.some((item, i) => item.kind === "node" && item.node === id && wait.observations[i]!.fact === "node-called-off"));

/** What the helpers a wait is for asked as it ended, by the questions' ids. */
const askedIn = (wait: StepWait): string[] => wait.on.flatMap((one, i) => {
  const seen = wait.observations[i];
  return one.kind === "node" && one.asks !== undefined && seen?.status === "satisfied" && seen.source?.ref ? [seen.source.ref] : [];
});

// Only conditions met by this wait can cause a background turn. A still running sibling
// must not lend its grant to the result of another child.
function returnedChildren(runtime: Runtime, wait: StepWait): AgentSubagentReturn[] {
  // The person may go on with none of them back: then the grants of the steps they went on from are verified.
  const back = settledOf(wait), nodes = new Set(back.length || !wait.continued ? back : wait.on.flatMap(item => item.kind === "node" && item.board === wait.scope.board ? [item.node] : []));
  if (!nodes.size) return [];
  return runtime.subagents.list().flatMap(child => {
    const scope = child.authority;
    if (!scope || scope.board.id !== wait.scope.board || !nodes.has(scope.node) || child.parentSession.id !== wait.session.id
      || child.state === "cancelled") return [];
    const node = boardNode(runtime, scope.board.id, scope.node);
    if (child.queued || child.unstartedRun === child.run.id) return wait.continued && child.queued
      && node?.generation === scope.generation && child.startedAtMs <= wait.settledAtMs! ? [subagentReturn(child)] : [];
    const attempt = node?.attempts.at(-1);
    return attempt?.session.id === child.session.id && attempt.run?.id === child.run.id
      && attempt.startedAtMs <= (wait.settledAtMs ?? wait.createdAtMs) ? [subagentReturn(child)] : [];
  });
}

/** The helpers of the runtime's own a session sent off from its steps on this board. */
const helpersOf = (runtime: Runtime, graph: string, session: string) => runtime.subagents.list().filter(child => child.authority?.board.id === graph && child.parentSession.id === session);

/** What the session holding this step handed out under it, to a helper or a role, that failed and was not put down. One a helper took over from a plan or from the person is that plan's. */
export const handedOutUnder = (runtime: Runtime, graph: string, held: Node): Node[] => {
  const helped = held.assignee?.kind === "session" ? helpersOf(runtime, graph, held.assignee.id).map(child => child.authority!.node) : [];
  return runtime.boards.get(boardRef(graph)).nodes.filter(node => node.parent === held.id && node.state === "failed" && node.abandoned === undefined
    && !planOfCell(node.id) && !addedByPerson(node) && (isPartStep(node.id) || helped.includes(node.id)));
};

/** Whether what came back to a conversation waits for the rest of what the same round handed out. */
export type RoundsTogether = ReturnType<typeof roundsTogether>;

/**
 * What one round handed out, to roles and to helpers of the runtime's alike, comes back together (AEG-04): a conversation goes on once when all of it is
 * back. It goes on earlier from one that failed or that a step free to begin was waiting for, and with nothing held back for one that itself waits for an
 * answer. One that was stopped is no reason to, and what another round handed out is another matter. Asked wherever a conversation may go on by itself, and kept nowhere: the board and the runtime say it.
 */
export function roundsTogether(runtime: Runtime, handouts: Pick<SessionIndexStore["handouts"], "of">) {
  const handedIn = (graph: string, session: string, node: string) => {
    const handout = handouts.of(session).find(({ node_id }) => node === node_id || node.startsWith(`${node_id}.`));
    return handout ? calledBy(handout)?.run_id : helpersOf(runtime, graph, session).filter(child => child.authority!.node === node).at(-1)?.parentRun.id;
  };
  const waitsForOthers = (graph: string, session: string, back: readonly string[]): boolean => {
    const { nodes } = runtime.boards.get(boardRef(graph)), helpers = new Map(helpersOf(runtime, graph, session).map(child => [child.authority!.node, child]));
    const failed = (id: string) => { const helper = helpers.get(id); return helper ? ["failed", "reconcile-required"].includes(helper.state) : nodes.find(node => node.id === id)?.state === "failed"; };
    if (!back.length || back.some(failed)) return false;
    // A step this conversation may begin now was waiting for one of these.
    if (nodes.some(node => node.state === "ready" && node.dependsOn.some(one => back.includes(one)) && (!node.assignee || node.assignee.kind === "session" && node.assignee.id === session))) return false;
    // One that waits for an answer, whoever is to give it, may wait for long. What the person asks of a part themselves was not handed out.
    const atWork = ({ id, state, assignee }: Node) => !personsOwn({ node_id: id }) && assignee?.kind === "session" && assignee.id !== session && !["blocked", ...OVER].includes(state)
      && (!helpers.has(id) || helpers.get(id)!.state === "running" || !!helpers.get(id)!.queued) && !runtime.effects.pendings.openOf(assignee.id).length;
    const rounds = new Set(back.map(id => handedIn(graph, session, id)));
    return nodes.some(node => !back.includes(node.id) && atWork(node) && rounds.has(handedIn(graph, session, node.id) ?? ""));
  };
  return {
    waitsForOthers,
    /** A wait is over with the helpers of one step, or with the roles alone, while others of that round are at work: it still waits, whoever looks at it, unless one of them asks. */
    gathering(wait: StepWait): boolean {
      if (!onSubtasks(wait) || !["satisfied", "failed"].includes(wait.state) || askedIn(wait).length) return false;
      const helpers = helpersOf(runtime, wait.scope.board, wait.session.id).filter(child => child.state === "running" || child.queued).map(child => child.authority!.node);
      return waitsForOthers(wait.scope.board, wait.session.id, wait.on.flatMap(one => one.kind === "node" && !helpers.includes(one.node) ? [one.node] : []));
    },
  };
}

/** All the wait's own children, or all the parts it is for, were stopped before any brought something back. A changed grant is not this: its child still ran. */
function onlyStopped(runtime: Runtime, wait: StepWait): boolean {
  const nodes = new Set(wait.on.flatMap(item => item.kind === "node" && item.board === wait.scope.board ? [item.node] : []));
  if (onParts(wait)) return [...nodes].every(id => boardNode(runtime, wait.scope.board, id)?.state === "cancelled");
  const children = runtime.subagents.list().filter(child => child.authority?.board.id === wait.scope.board && nodes.has(child.authority.node)
    && child.parentSession.id === wait.session.id);
  return children.length > 0 && children.every(child => child.state === "cancelled");
}

/**
 * The round a wait goes on from. The runtime names none on the wait for sub-tasks a stopped reply left running (its recovery must not
 * retire that wait with the reply), nor on the Host's for what a round handed out; the step's own record of who was working on it says
 * which round that was. A round the person queued waits on a step no round worked on: it goes on from none.
 */
function waitingRound(runtime: Runtime, wait: StepWait): string | undefined {
  if (wait.run) return wait.run.id;
  return boardNode(runtime, wait.scope.board, wait.scope.node)?.attempts
    .filter(attempt => attempt.session.id === wait.session.id && attempt.run && attempt.startedAtMs <= wait.createdAtMs).at(-1)?.run?.id;
}

/** The Host's own wait for what a round handed to roles: steps of the same board, where a round the person queued waits for another conversation's. */
const onParts = (wait: StepWait) => waiterOf(wait) === "app" && wait.on.length > 0 && wait.on.every(one => one.kind === "node" && one.board === wait.scope.board);

/** A round the person queued behind another conversation: any other wait the Host arms. */
const personQueued = (runtime: Runtime, { wait_id }: DueContinuation) => { const wait = runtime.waits.get(wait_id); return !!wait && waiterOf(wait) === "app" && !(isStepWait(wait) && onParts(wait)); };

/**
 * What the Host is having this very session go on from now: a round queued behind another conversation, or the round that waited. Undefined
 * when it is not having it go on, or that round cannot be told.
 */
export function goesOnFrom(runtime: Runtime, sessionId: string): { readonly queued: true } | { readonly run: string } | undefined {
  const next = goingOnFrom(runtime, sessionId), wait = next && runtime.waits.get(next.wait_id);
  if (!wait || !isStepWait(wait)) return undefined;
  if (personQueued(runtime, next)) return { queued: true };
  const run = waitingRound(runtime, wait);
  return run === undefined ? undefined : { run };
}

/** A wait for what a reply left at work: the runtime's own for its sub-tasks, which listens for their questions as well as their results, or the Host's for its parts. A model's explicit board-wait has no question condition, and keeps its reason verbatim. */
const onSubtasks = (wait: StepWait) => onParts(wait) || forHelpers(wait);

/** Whether the person had it go on before it was over: their press leaves its words on the wait, and the Host going on by itself leaves none (`goOnFrom`). */
const byPerson = (wait: StepWait) => wait.continued === true && !!wait.note;

/** How a wait stands. One for what was handed out that went on with some of it back is over with that, as if it had been for no more. */
const standsAt = (wait: StepWait): AgentCollaborationWait["state"] => {
  if (!wait.continued || !onSubtasks(wait)) return wait.state;
  return settledOf(wait, ["satisfied"]).length ? "satisfied" : backIn(wait).length ? "failed" : wait.state;
};

const waitView = async (runtime: Runtime, sessions: WaitSessions, together: RoundsTogether, wait: StepWait): Promise<AgentCollaborationWait> => {
  const conditions: AgentCollaborationCondition[] = [];
  for (const [index, condition] of wait.on.entries()) {
    const seen = wait.observations[index]!, named = await conditionLabel(runtime, sessions, condition);
    const note = observationNote(condition, seen);
    conditions.push({ kind: condition.kind, ...named, last: { status: seen.status, at: iso(seen.atMs), ...(note ? { note } : {}), ...(seen.checkerError ? { checker_error: seen.checkerError.code } : {}) } });
  }
  // The Host arms its wait for parts anew as they come back: who was on the step then may be a round that handed out none of them.
  const handed = onParts(wait) ? [...new Set(await Promise.all(wait.on.flatMap(one => one.kind === "node" ? [sessions.handedBy(wait.session.id, one.node)] : [])))].filter(run => run !== undefined) : [];
  const waited = waitingRound(runtime, wait), round = waited === undefined || handed.length && !handed.includes(waited) ? handed[0] : waited, background = onSubtasks(wait);
  return { wait_id: wait.ref.id, session_id: wait.session.id, ...(background ? { background_subtasks: returnedChildren(runtime, wait), ...(onlyStopped(runtime, wait) ? { background_stopped: true as const } : {}) } : {}), ...(round ? { run_id: round } : {}), for_rounds: handed.length ? handed : round ? [round] : [], taskboard_id: wait.scope.board, node_id: wait.scope.node,
    by: waiterOf(wait), reason: wait.reason, mode: wait.mode, until: wait.until, on_failure: wait.onFailure, ...(wait.deadlineMs === undefined ? {} : { deadline_at: iso(wait.deadlineMs) }), conditions, state: together.gathering(wait) ? "waiting" : standsAt(wait),
    ...(byPerson(wait) ? { continued: true as const } : {}), created_at: iso(wait.createdAtMs), ...(wait.settledAtMs === undefined || together.gathering(wait) ? {} : { settled_at: iso(wait.settledAtMs) }),
    ...(wait.note ? { note: wait.note } : {}) };
};

/**
 * The project's waits and continuations as Molis reads them, and its background commands (specs/prologue-adoption
 * §4.6.10). The SDK's task graph owns every wait (it hangs on a step) and the step's one continuation; nothing here
 * keeps a copy: each view is read from the graph when asked. A wait over while its session runs a round is handed to
 * that round by the SDK; otherwise the continuation stays eligible until the session's next round is started under its
 * request key.
 */
export function createPrologueWaits(runtime: Runtime, sessions: WaitSessions, starts: Pick<ContinuationStarts, "starting" | "wordsOf" | "oneAtATime" | "underWay">, together: RoundsTogether) {
  const now = async () => (await runtime.readClock()).wallTimeMs;
  const inProject = async (project: string, sessionId: string) => (await sessions.project(sessionId)) === project;
  const nodeOf = (board: string, node: string) => boardNode(runtime, board, node);
  const continuationOf = (wait: StepWait): AgentContinuationView | undefined => {
    const continuation = nodeOf(wait.scope.board, wait.scope.node)?.continuation;
    if (!continuation || continuation.wait.ref.id !== wait.ref.id) return undefined;
    const { reason } = continuation, note = reason && (starts.wordsOf(continuation.requestKey) ?? reason.note);
    return { taskboard_id: wait.scope.board, node_id: wait.scope.node, session_id: continuation.target.session.id, request_key: continuation.requestKey, state: continuation.state,
      auto: continuation.auto, ...(continuation.run ? { run_id: continuation.run.id } : {}), ...(reason ? { reason: { code: reason.code, ...(note ? { note } : {}) } } : {}),
      ...((continuation.state === "claimed" || continuation.state === "eligible") && starts.starting.has(continuation.requestKey) ? { starting: true as const } : {}) };
  };
  /** What may go on by itself now, of one session or of all (`createContinuationStarts`). */
  const due = (sessionId?: string): DueContinuation[] => runtime.waits.list(sessionId ? { session: sessionId } : undefined).filter(isStepWait).flatMap(wait => {
    const next = wait.afterwards === "end-step" || together.gathering(wait) ? undefined : continuationOf(wait);
    return next?.state === "eligible" && next.auto ? [{ session_id: next.session_id, request_key: next.request_key, wait_id: wait.ref.id, taskboard_id: next.taskboard_id, node_id: next.node_id }] : [];
  });
  const kinds: ContinuationKinds = {
    queued: next => personQueued(runtime, next),
    subtasks: next => { const wait = runtime.waits.get(next.wait_id); return !!wait && isStepWait(wait) && onSubtasks(wait) && !onlyStopped(runtime, wait); },
    gathering: next => { const wait = runtime.waits.get(next.wait_id); return !!wait && isStepWait(wait) && together.gathering(wait); },
    state: next => { const at = nodeOf(next.taskboard_id, next.node_id)?.continuation; return at?.requestKey === next.request_key ? at.state : undefined; },
  };
  /**
   * A continuation held for the person stays held while its step does: once the person starts a round or gives the wait
   * up, the step is given back and the continuation is left as it was (the SDK has no way out of it but a new wait).
   */
  const stillHeld = (wait: StepWait, continuation: AgentContinuationView) => HELD.includes(continuation.state) && HELD.includes(nodeOf(wait.scope.board, wait.scope.node)?.state ?? "");
  /**
   * A session's wait that still matters: the open one, or the latest whose continuation was not taken up or given up. Two rounds
   * may each have left one: one that is over and goes on by itself comes first, the oldest of them, so what came back never waits
   * for the other. `waitId` asks for that one alone. A wait that ends its step (a job a work follows, §6.0o) is not one: nothing goes on in the session from it.
   */
  const sessionView = async (sessionId: string, waitId?: string): Promise<AgentCollaborationSessionView> => {
    const held = [...runtime.waits.list({ session: sessionId })].filter(isStepWait).filter(wait => wait.afterwards !== "end-step" && (waitId === undefined || wait.ref.id === waitId)).sort((a, b) => b.createdAtMs - a.createdAtMs);
    const open = held.flatMap(wait => {
      const over = continuationOf(wait), continuation = over && together.gathering(wait) ? { ...over, state: "armed" as const } : over;
      // Asked for by its id, one that a round took up without being told all of it is still there to go on from.
      if (waitId !== undefined && continuation && stillThere(runtime, { ...continuation, wait_id: waitId })) return [{ wait, continuation }];
      return wait.state === "waiting" || continuation && !["started", "cancelled"].includes(continuation.state) && (!HELD.includes(continuation.state) || stillHeld(wait, continuation))
        ? [{ wait, continuation }] : [];
    });
    const due = open.filter(({ continuation }) => continuation?.state === "claimed" || continuation?.state === "eligible" && continuation.auto);
    const next = due.at(-1) ?? open[0];
    if (!next) return { session_id: sessionId };
    const waits = open.length > 1
      ? await Promise.all(open.map(async item => ({ wait: await waitView(runtime, sessions, together, item.wait), ...(item.continuation ? { continuation: item.continuation } : {}) })))
      : undefined;
    const primary = waits?.find(item => item.wait.wait_id === next.wait.ref.id);
    return {
      session_id: sessionId,
      wait: primary ? primary.wait : await waitView(runtime, sessions, together, next.wait),
      ...(next.continuation ? { continuation: next.continuation } : {}),
      ...(waits ? { waits } : {}),
    };
  };
  const read = async (project: string, sessionId?: string, waitId?: string): Promise<AgentCollaborationSessionView[]> => {
    const ids = sessionId ? [sessionId] : [...new Set(runtime.waits.list().map(wait => wait.session.id))];
    const out: AgentCollaborationSessionView[] = [];
    for (const id of ids) if (await inProject(project, id)) out.push(await sessionView(id, waitId));
    return out;
  };
  /** `waitingRounds`; of the one wait of that id, where one is named. */
  const waitedFor = async (sessionId: string, waitId?: string): Promise<string[]> => waitingRounds(await sessionView(sessionId, waitId));
  const owned = async (project: string, waitId: string) => {
    const wait = runtime.waits.get(waitId);
    if (!wait || !isStepWait(wait) || !(await inProject(project, wait.session.id))) throw agentErrors.collaboration_unknown("Wait belongs to another project", { key: "common.error.invalid" });
    return wait;
  };
  /** By session, what ends the wait the person has it go on from while it is held for them, until the round they pressed for begins. */
  const pressed = new Map<string, () => Promise<unknown>>();
  // A person's plan change (`revise`) is the step boards' own; the adapter adds it.
  const collaboration: Omit<AgentCollaborationPort, "revise" | "serveStarts" | "ownerRuns"> = {
    read,
    lastStarted: (sessionId, upTo) => sessions.lastStarted(sessionId, upTo),
    async control(project, control: AgentCollaborationControl, actorId, start) {
      const wait = await owned(project, control.wait_id), at = await now();
      if (start) {
        const session = wait.session.id, next = continuationOf(wait), under = starts.underWay(session), end = () => collaboration.control(project, control, actorId);
        // The press may hold the project's line: it does not wait for a start under way there. That one, or the one the runtime has claimed to follow it, is what they ask for; any other comes first.
        if (under && (under === wait.ref.id || next?.state === "claimed")) return sessionView(session);
        if (under) throw agentErrors.session_busy("Another round of the session is being started", { key: "workbench.prologue.error.session-busy" });
        await starts.oneAtATime({ session_id: session, wait_id: wait.ref.id }, async () => {
          // Held for them, its step is given back by the round itself (`giveBack`): one that cannot begin leaves it held, to be pressed again. Over, with nothing holding its step, it is taken up as it is.
          if (next && stillHeld(wait, next)) pressed.set(session, end); else if (next?.state !== "eligible" && next?.state !== "claimed") await end();
          // The runtime may claim it for the platform's start while theirs is on its way: that one waits its turn, so theirs begins under the claim.
          await start().catch(error => { if (codeOf(error) !== "TASKBOARD_CONTINUATION_CONFLICT" || continuationOf(wait)?.state !== "claimed") throw error; return start(); }).finally(() => pressed.delete(session));
        });
        return sessionView(session);
      }
      // Written first: whoever hears that the wait is gone finds why.
      if (control.kind === "cancel-wait") await sessions.givenUp(wait.session.id, iso(at));
      const continuation = continuationOf(wait);
      if (control.kind === "cancel-wait" && continuation?.starting) throw agentErrors.collaboration_conflict("The next round is being started", { key: "workbench.prologue.error.wait-starting" });
      // A part that waited there has nothing left to go on from: its step ends, and the wait with it, so whoever handed it out hears of it.
      if (control.kind === "cancel-wait" && await sessions.endParts(wait.session.id, actorId, control.note ?? tryUiText("workbench.agent-host.wait.cancelled") ?? "User cancelled the wait", wait.scope)) return sessionView(wait.session.id);
      if (wait.state !== "waiting") {
        if (control.kind === "cancel-wait" && continuation?.state === "eligible") {
          const step = nodeOf(wait.scope.board, wait.scope.node)!;
          await runtime.boards.handOver({ ref: boardRef(wait.scope.board), nodeId: step.id, from: step.assignee, to: step.assignee,
            scope: wait.scope, note: control.note ?? tryUiText("workbench.agent-host.wait.cancelled-continuation") ?? "User cancelled the follow-up wait", atMs: at, human: { kind: "human", id: actorId ?? "user" } });
          return sessionView(wait.session.id);
        }
        // Over with some of what the round handed out, and waiting for the rest: the round started now takes it up.
        if (together.gathering(wait)) return sessionView(wait.session.id);
        if (!continuation || !stillHeld(wait, continuation)) throw agentErrors.collaboration_conflict("Wait already ended", { key: "workbench.prologue.error.wait-ended" });
        // The step the wait held for the person goes back to ready, whether they give the wait up or go on now: their decision, on its record. Held still, the
        // wait would keep them from saying anything more, and no round could take the step up or end it.
        const held = nodeOf(wait.scope.board, wait.scope.node), ref = boardRef(wait.scope.board);
        const said = control.kind === "cancel-wait" ? tryUiText("workbench.agent-host.wait.cancelled") ?? "User cancelled the wait" : tryUiText("workbench.agent-host.wait.continued-early") ?? "User chose to continue without waiting";
        if (held?.state === "blocked") await runtime.boards.report({ ref, expectedVersion: runtime.boards.get(ref).version, nodeId: held.id, by: undefined,
          human: { kind: "human", id: actorId ?? "user" }, override: true, note: control.note ?? said, atMs: at, to: "ready" });
        else if (held?.state === "needs-reconciliation") await runtime.boards.transition({ ref, nodeId: held.id, to: "ready" });
        return sessionView(wait.session.id);
      }
      if (control.kind === "cancel-wait") await runtime.waits.cancel(wait.ref.id, control.note ?? tryUiText("workbench.agent-host.wait.cancelled") ?? "User cancelled the wait");
      else await runtime.waits.continueEarly(wait.ref.id, control.note || (tryUiText("workbench.agent-host.wait.continued-early") ?? "User chose to continue without waiting"));
      return sessionView(wait.session.id);
    },
  };
  return {
    collaboration,
    due, kinds, waitedFor,
    /** The round begins: nothing it was given keeps it from that, and the step that was held for the person is its own to take up. */
    async giveBack(session: string): Promise<void> { await pressed.get(session)?.(); },
    background: {
      async read(project: string, sessionId?: string, allowSession?: (sessionId: string) => Promise<boolean> | boolean): Promise<AgentBackgroundTask[]> {
        if (sessionId && allowSession && !(await allowSession(sessionId))) return [];
        const out: AgentBackgroundTask[] = [];
        for (const one of runtime.background.list(sessionId ? { session: sessionId } : undefined)) {
          if (!(await inProject(project, one.session.id))) continue;
          if (allowSession && !(await allowSession(one.session.id))) continue;
          out.push(task(one));
        }
        return out;
      },
      async stop(project: string, taskId: string, allowSession?: (sessionId: string) => Promise<boolean> | boolean): Promise<boolean> {
        const one = runtime.background.get(taskId);
        if (!one || !(await inProject(project, one.session.id))) throw agentErrors.session_unknown("Background command belongs to another project", { key: "common.error.invalid" });
        if (allowSession && !(await allowSession(one.session.id))) throw agentErrors.session_unknown("Background command owner mismatch", { key: "common.error.invalid" });
        return runtime.background.stop(taskId);
      },
    },
    /**
     * The person queued a round behind another piece of the project's work: the session's step waits, by "app", for that
     * work's step; once it succeeds the step may go on, and the queued round is started under the continuation's key.
     * Work that does not succeed holds the step for the person.
     */
    async queueBehind(session: ExactRef<"session">, at: { board: string; node: string }, work: { board: string; node: string }, reason: string): Promise<{ waitId: string; already: boolean }> {
      let step = nodeOf(at.board, at.node);
      if (!step) throw agentErrors.collaboration_unknown("Cannot queue on an unreadable conversation board", { key: "workbench.prologue.error.board-unavailable" });
      // A wait hangs on a step under way: a session that never ran is put under way, and waits once the wait is armed.
      if (step.state === "ready") { await runtime.boards.transition({ ref: boardRef(at.board), nodeId: at.node, to: "running" }); step = nodeOf(at.board, at.node)!; }
      const armed = await runtime.waits.arm({ session, reason, by: "app", arrangement: {
        scope: { kind: "board-step", board: at.board, node: at.node, generation: step.generation }, on: [{ kind: "node", board: work.board, node: work.node }],
        mode: "all", until: "success", onFailure: "block", onEarlyContinue: "keep", autoContinue: true,
      } });
      // No round of this session runs now: the step waits (a running round would hand it over when it ends).
      if (!armed.already && nodeOf(at.board, at.node)?.state === "running") await runtime.boards.transition({ ref: boardRef(at.board), nodeId: at.node, to: "waiting" });
      return { waitId: armed.wait.ref.id, already: armed.already };
    },
  };
}
