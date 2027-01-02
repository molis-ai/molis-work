import { createKeyedQueue } from "@molis-ai/molis-work-plugin-sdk";
import type { UnwokenReport } from "./prologue-wakes.js";
import { type ExactRef, type Runtime, type HeldWait, type SubagentHandle } from "@prologue/sdk";
import type { AgentConversationBoardPort, AgentSubagentReturn } from "@molis-ai/molis-work-contracts/services/agent-collaboration";
import { askedForFacts } from "@molis-ai/molis-work-contracts/services/agent-interaction";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { calledBy, personsOwn, WAITS_FOR_PARTS } from "../dispatch/parts.js";
import { agentErrors } from "../errors.js";
import { ENDED, type Node } from "./prologue-board-nodes.js";
import { CHANGE_ARRIVED_CHECKER } from "./prologue-checkers.js";
import type { ContinuationStarts, DueContinuation } from "./prologue-collaboration.js";
import { projectQuestion } from "./prologue-questions.js";
import { projectPeerNotice } from "./prologue-recovery.js";
import { readSdkRunEvents } from "./prologue-refusals.js";
import type { SessionIndexStore } from "./prologue-session-index.js";

export const OVER: readonly Node["state"][] = ["succeeded", "failed", "cancelled", "needs-reconciliation"];

const NOT_NOW: readonly unknown[] = ["TASKBOARD_CONFLICT", "TASKBOARD_CONTINUATION_CONFLICT", "WAIT_ALREADY_ARMED", "TASKBOARD_STALE_GENERATION"];

export const boardRef = (id: string) => ({ kind: "task-board", id, revision: 1 }) as ExactRef<"task-board">;

export const codeOf = (error: unknown) => (error as { code?: unknown } | undefined)?.code;

export const boardNode = (runtime: Runtime, board: string, node: string) => {
  try { return runtime.boards.get(boardRef(board)).nodes.find(one => one.id === node); } catch { return undefined; }
};

/**
 * Work arms only step waits (its own and its runs'); a session-scoped observation is armed by an App that asks for one, and
 * Work never does. The SDK always records a step wait's failure handling, so it is read as given.
 */
export type StepWait = HeldWait & { readonly scope: Extract<HeldWait["scope"], { kind: "board-step" }>; readonly onFailure: "block" | "continue" };

export const isStepWait = (wait: HeldWait): wait is StepWait => wait.scope.kind === "board-step";

export function subagentReturn(child: SubagentHandle): AgentSubagentReturn {
  return { parent_run: { session_id: child.parentSession.id, run_id: child.parentRun.id }, subagent_id: child.ref.id,
    child_run: { session_id: child.session.id, run_id: child.run.id } };
}

/** A wait for helpers of the runtime's, heard as soon as one asks: the runtime's own, or the Host's in its place. Nothing else is registered so. */
export const forHelpers = (wait: HeldWait) => wait.on.length > 0 && wait.on.every(one => one.kind === "node" && one.asks !== undefined);

/** A wait for what is to appear or change, and for nothing else. */
export const forChange = (wait: HeldWait) => wait.on.length > 0 && wait.on.every(one => one.kind === "external" && one.check.checker.id === CHANGE_ARRIVED_CHECKER.id);

/**
 * Whose wait it is. One for helpers is the conversation's own, whoever registered it, and is gone on from under the grants they were sent off with; so is one for what is to appear
 * or change, which the Host registers only to have the conversation's own stand again (`waitAgain`).
 */
export const waiterOf = (wait: HeldWait): HeldWait["by"] => forHelpers(wait) || forChange(wait) ? "agent" : wait.by;

/** The steps a wait is for that have settled, as it was last looked at. */
export const settledOf = (wait: StepWait, as: readonly string[] = ["satisfied", "failed"]) =>
  wait.on.flatMap((item, i) => item.kind === "node" && item.board === wait.scope.board && as.includes(wait.observations[i]!.status) ? [item.node] : []);

/** The same, without those that were stopped, which brought nothing. */
export const backIn = (wait: StepWait) => settledOf(wait).filter(id => !wait.on.some((item, i) => item.kind === "node" && item.node === id && wait.observations[i]!.fact === "node-called-off"));

/** What the helpers a wait is for asked as it ended, by the questions' ids. */
export const askedIn = (wait: StepWait): string[] => wait.on.flatMap((one, i) => {
  const seen = wait.observations[i];
  return one.kind === "node" && one.asks !== undefined && seen?.status === "satisfied" && seen.source?.ref ? [seen.source.ref] : [];
});

/** The helpers of the runtime's own a session sent off from its steps on this board. */
export const helpersOf = (runtime: Runtime, graph: string, session: string) =>
  runtime.subagents.list().filter(child => child.authority?.board.id === graph && child.parentSession.id === session);

/** The Host's own wait for what a round handed to roles: steps of the same board, where a round the person queued waits for another conversation's. */
export const onParts = (wait: StepWait) => waiterOf(wait) === "app" && wait.on.length > 0 && wait.on.every(one => one.kind === "node" && one.board === wait.scope.board);

/** A round the person queued behind another conversation: any other wait the Host arms. */
export const personQueued = (runtime: Runtime, { wait_id }: DueContinuation) => {
  const wait = runtime.waits.get(wait_id);
  return !!wait && waiterOf(wait) === "app" && !(isStepWait(wait) && onParts(wait));
};

/** A wait for what a reply left at work: the runtime's own for its sub-tasks, which listens for their questions as well as their results, or the Host's for its parts. A model's explicit board-wait has no question condition, and keeps its reason verbatim. */
export const onSubtasks = (wait: StepWait) => onParts(wait) || forHelpers(wait);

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

const stepOf = (runtime: Runtime, graph: string, id: string | undefined) => runtime.boards.get(boardRef(graph)).nodes.find(node => node.id === id);

const openWaitsOf = (runtime: Runtime, graph: string, node: string) => runtime.waits.list({ board: graph, node, states: ["waiting"] });

/** The parts a wait is for: steps of the same board. A round the person queued waits for another conversation's. */
const partsOf = (graph: string, wait: { on: readonly { kind: string; board?: string; node?: string }[] }) =>
  wait.on.flatMap(condition => condition.kind === "node" && condition.board === graph && condition.node ? [condition.node] : []);

const forParts = (runtime: Runtime, graph: string) =>
  runtime.waits.list({ board: graph, states: ["waiting"] }).filter(isStepWait).filter(one => waiterOf(one) === "app" && partsOf(graph, one).length > 0);

/** The Host's own open wait on the step ends; one that ended meanwhile is left as it ended. */
async function cancelOwnWaits(runtime: Runtime, graph: string, node: string, note: string): Promise<void> {
  for (const wait of openWaitsOf(runtime, graph, node).filter(one => waiterOf(one) === "app")) {
    await runtime.waits.cancel(wait.ref.id, note).catch(error => { if (codeOf(error) !== "TASKBOARD_CONFLICT") throw error; });
  }
}

/**
 * The step waits, by the Host, for those of `parts` that are unfinished, in place of the Host's wait it had; for none if all
 * ended. A part is a step a session holds: a job the work follows (§6.0o) is a step no session holds, and is not waited for.
 */
async function waitForStepParts(runtime: Runtime, graph: string, step: { node: string; session: ExactRef<"session">; generation: number }, reason: string, parts: readonly string[]): Promise<void> {
  await cancelOwnWaits(runtime, graph, step.node, tryUiText("workbench.agent-host.work.rewait-unfinished") ?? "Switched to waiting for currently unfinished subtasks");
  const unfinished = runtime.boards.get(boardRef(graph)).nodes.filter(node => node.assignee?.kind === "session" && !ENDED.includes(node.state)).map(node => node.id);
  const on = unfinished.filter(node => parts.includes(node)).map(node => ({ kind: "node" as const, board: graph, node }));
  if (!on.length) return;
  await runtime.waits.arm({ session: step.session, reason, by: "app", arrangement: {
    scope: { kind: "board-step", board: graph, node: step.node, generation: step.generation }, on, mode: "all", until: "settled", onFailure: "continue",
    onEarlyContinue: "keep", autoContinue: true } })
    .catch(error => { throw codeOf(error) === "TASKBOARD_CONTINUATION_CONFLICT" ? agentErrors.collaboration_conflict("Previous task results are still being consumed", { key: "workbench.prologue.error.results-pending" }) : error; });
}

/** The questions of its helpers that a step's conversation has gone on for already. */
const heardOf = (runtime: Runtime, graph: string, node: string, session: string): string[] =>
  runtime.waits.list({ board: graph, node }).filter(isStepWait).flatMap(wait =>
    wait.session.id === session && ["satisfied", "failed"].includes(wait.state) ? askedIn(wait) : []);

/** No words of anybody's are left on it: that is what tells it from the person's press (`byPerson`). */
const goOnFromWait = (runtime: Runtime, wait: string) =>
  runtime.waits.continueEarly(wait, "").then(() => undefined, error => { if (!NOT_NOW.includes(codeOf(error))) throw error; });

// A step has one wait. When the Host armed it for a part the SDK cannot also arm
// its own background wait. Use the original child's board attempt and open Pending to wake that same step.
async function nativeSubagentsBack(runtime: Runtime, index: Pick<SessionIndexStore, "read">, graph: string, at: string, asking = false, heardBefore?: readonly string[]): Promise<AgentSubagentReturn[]> {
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
      // One that was given up is not gone on for either: the next round is told of it.
      for (const id of [...attempt.delivered_questions ?? [], ...attempt.let_go?.asked ?? []]) heard.add(id);
    }
    for (const id of heardBefore ?? heardOf(runtime, graph, at, last.session.id)) heard.add(id);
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
  return stepOf(runtime, graph, at)?.attempts.at(-1)?.run?.id === last.run.id ? [...questions, ...settled.values()] : [];
}

/**
 * A round ended without its last words. The runtime registers a wait for the helpers at work as a round ends well or fails, or as nothing but its reply is
 * stopped; after any other end nothing would tell the conversation of them. A stop ends the reply and not them (S-continuation-start): the Host registers
 * the same wait then, and after a failure where the runtime could not. With all of them stopped as well, that wait brings nothing and is held for the person.
 */
async function armHelpersWait(runtime: Runtime, index: Pick<SessionIndexStore, "read">, graph: string, step: Node, session: ExactRef<"session">): Promise<void> {
  const over = step.attempts.at(-1), code = over?.state === "settled" ? over.reason?.code : undefined;
  if (!over?.run || code !== "RUN_FAILED" && code !== "RUN_CANCELLED") return;
  const on = helpersOf(runtime, graph, session.id).filter(({ authority, state, queued }) => (state === "running" || queued)
    && authority!.parentNode === step.id && authority!.parentGeneration === step.generation);
  if (!on.length) return;
  const register = () => runtime.waits.arm({ session, reason: WAITS_FOR_PARTS, by: "app", arrangement: { scope: { kind: "board-step", board: graph, node: step.id, generation: step.generation },
    on: on.map(child => ({ kind: "node" as const, board: graph, node: child.authority!.node, asks: {} })), mode: "all", until: "settled", early: true, onFailure: "continue", onEarlyContinue: "keep", autoContinue: true } });
  // One that asks by now ends the wait as it is registered, with nothing left to go on from. A question ends a wait once, so the same wait registered again stands, unless another of
  // them has come to ask meanwhile. The conversation goes on from it at once where a question is its own to answer and no round was told of it; one that is the person's waits for them.
  const heard = heardOf(runtime, graph, step.id, session.id);
  let { wait, already } = await register();
  for (let left = on.length; left && already && askedIn(wait as StepWait).length; left--) ({ wait, already } = await register());
  if (!already && stepOf(runtime, graph, step.id)?.state === "running") await runtime.boards.transition({ ref: boardRef(graph), nodeId: step.id, to: "waiting" });
  if ((await nativeSubagentsBack(runtime, index, graph, step.id, true, heard)).length) await goOnFromWait(runtime, wait.ref.id);
}

/**
 * Whether the runtime ends a wait for helpers itself with what is there now: it does once none is at work, and as one asks. It looks at the last question of each,
 * and not again at one it went on for, nor at one it has left for the person, which the wait names while that helper is still out. What else is a reason to go on before all is back it does not know (`waitsForOthers`).
 */
function stepWaitEndsItself(runtime: Runtime, graph: string, wait: StepWait): boolean {
  const back = backIn(wait), heard = heardOf(runtime, graph, wait.scope.node, wait.session.id), out = partsOf(graph, wait).filter(id => !back.includes(id));
  const forPerson = wait.observations.flatMap(seen => seen.status === "pending" && seen.source?.ref ? [seen.source.ref] : []);
  const left = helpersOf(runtime, graph, wait.session.id).filter(child => out.includes(child.authority!.node) && (child.state === "running" || child.queued));
  return !left.length || left.some(child => {
    const last = runtime.effects.pendings.openOf(child.session.id).filter(one => one.kind !== "effect-approval").sort((a, b) => b.preparedAtMs - a.preparedAtMs)[0];
    return last !== undefined && !forPerson.includes(last.ref.id) && !heard.includes(last.ref.id);
  });
}

async function handOutStepPart(runtime: Runtime, graph: string, at: string, part: { node: string; add: () => Promise<void>; remove?: () => Promise<void> }, reason: string): Promise<void> {
  const step = stepOf(runtime, graph, at);
  if (!step || step.assignee?.kind !== "session") throw agentErrors.collaboration_unknown("Work graph has no root", { key: "common.error.invalid" });
  // The SDK hands the last wait's result to the round at its next model boundary; arming another before that would drop it.
  if (step.continuation?.state === "claimed") throw agentErrors.collaboration_conflict("Previous task results are still being consumed", { key: "workbench.prologue.error.results-pending" });
  if (openWaitsOf(runtime, graph, at).some(wait => waiterOf(wait) !== "app")) throw agentErrors.collaboration_conflict("Work already has a pending wait", { key: "workbench.prologue.error.work-waiting" });
  if (step.state !== "running") throw agentErrors.collaboration_conflict("Cannot wait without an active round", { key: "workbench.prologue.error.work-idle" });
  const previous = openWaitsOf(runtime, graph, at).filter(one => waiterOf(one) === "app").flatMap(one => partsOf(graph, one));
  const inherited = step.continuation && runtime.waits.get(step.continuation.wait.ref.id);
  if (inherited && waiterOf(inherited) === "app") previous.push(...partsOf(graph, inherited));
  await part.add();
  const waiting = { node: at, session: step.assignee, generation: step.generation };
  try { await waitForStepParts(runtime, graph, waiting, reason, [...previous, part.node]); } catch (error) {
    await part.remove?.().catch(() => undefined);
    await waitForStepParts(runtime, graph, waiting, reason, previous).catch(() => undefined);
    throw error;
  }
}

async function holdWorkGraphWaits(runtime: Runtime, root: string, input: Parameters<AgentConversationBoardPort["hold"]>[0]): Promise<void> {
  const graph = input.taskboard_id, forItsParts = (wait: ReturnType<Runtime["waits"]["get"]>) => !!wait && waiterOf(wait) === "app" && isStepWait(wait) && partsOf(graph, wait).length > 0;
  for (const { id } of runtime.boards.get(boardRef(graph)).nodes) {
    const waited = (continuation = stepOf(runtime, graph, id)?.continuation) => continuation && runtime.waits.get(continuation.wait.ref.id);
    if (id !== root && !openWaitsOf(runtime, graph, id).some(forItsParts) && !forItsParts(waited())) continue;
    await cancelOwnWaits(runtime, graph, id, input.note);
    // Over already, or being started now: taken from the conversation's next round (the SDK's board offers the Host no hold for a continuation;
    // handing the step over to its own holder cancels it), if the Host armed it. The person's next round goes on without it.
    const step = stepOf(runtime, graph, id), continuation = step?.continuation, wait = waited(continuation);
    if (step && (continuation?.state === "eligible" || continuation?.state === "claimed" && continuation.claim?.mode === "start") && wait && waiterOf(wait) === "app")
      await runtime.boards.handOver({ ref: boardRef(graph), nodeId: id, from: step.assignee, to: step.assignee, scope: { node: id, generation: step.generation },
        note: input.note, atMs: (await runtime.readClock()).wallTimeMs });
  }
}

/**
 * A conversation waits for its parts (specs/prologue-adoption §6.0n, specs/work-line/contract-design.md §9): the step its round handed
 * them out from (a work's root, a step a plugin's round holds) waits, by the Host, on every unfinished one under it. What one round handed
 * out comes back together (AEG-04): the step goes on once all of it is back, and earlier only from one that failed or asks, or that a step
 * free to begin was waiting for (`roundsTogether`); the next round on that step then waits again for the rest. What another round handed out is
 * not waited for. The SDK owns the wait and the step's one continuation: a round running then takes
 * it at its next model boundary; otherwise the continuation stays eligible until the conversation's next round is started under its request
 * key. One step has one continuation, so the Host changes only the waits it armed (`by: "app"`), and hands nothing out while the step waits
 * on one its round armed. Nothing here keeps a copy, and nothing here starts a round: the continuation is asked for through the Home's one
 * starter, like every other. For helpers of the runtime's it registers a wait only where the runtime does not (`armHelpersWait`). `root`: a work's own step, which also waits for what no step of its own holds (`returned`, `hold`).
 */
export function createWorkWaits(runtime: Runtime, root: string, again: ContinuationStarts["again"], index: Pick<SessionIndexStore, "read">, together: RoundsTogether, unwoken?: UnwokenReport) {
  // One change of a step's wait at a time: two parts handed out at once would each cancel the wait the other armed.
  const { run: serially } = createKeyedQueue();
  /** The Host's wait ended on a part nobody could say anything of, and all it was for has an end now: the person looked at that one. The runtime asks for such a continuation no more. */
  const lookedAt = (graph: string, { continuation }: Node): boolean => {
    const wait = continuation?.state === "needs-reconciliation" ? runtime.waits.get(continuation.wait.ref.id) : undefined;
    return !!wait && waiterOf(wait) === "app" && partsOf(graph, wait).every(one => ENDED.includes(stepOf(runtime, graph, one)?.state ?? ""));
  };
  const askAgain = (graph: string, { id, continuation: last }: Node) => {
    if (last) again({ session_id: last.target.session.id, request_key: last.requestKey, wait_id: last.wait.ref.id, taskboard_id: graph, node_id: id });
  };
  /**
   * A part ended. The step that waits for it goes on once the wait has seen it (`goOnWithBack`); one held for the person over it is looked at here. With no wait
   * open, what the step is to go on from may have been put off for this very part, as for one the app was closed on that the person has put away now: it is
   * asked for once more.
   */
  const partEnded = (graph: string, node: string) => serially(graph, async () => {
    const step = stepOf(runtime, graph, stepOf(runtime, graph, node)?.parent);
    const waits = forParts(runtime, graph).some(one => partsOf(graph, one).includes(node));
    if (!waits && step && (step.continuation?.state === "eligible" || lookedAt(graph, step))) askAgain(graph, step);
  });
  /** What `goOn` of the port says: the step that handed the part out goes on from the Host's wait it has; with nothing left to wait for, it is asked for again from the last. */
  const goOn = (graph: string, part: string, check: () => void, brought?: true) => serially(graph, async () => {
    check();
    const step = stepOf(runtime, graph, stepOf(runtime, graph, part)?.parent);
    if (!step || brought && step.assignee?.kind === "session" && together.waitsForOthers(graph, step.assignee.id, [part])) return;
    check();
    const waiting = openWaitsOf(runtime, graph, step.id), mine = waiting.find(one => waiterOf(one) === "app"), last = step.continuation;
    if (mine) await goOnFromWait(runtime, mine.ref.id);
    // Cancelled: a round the person started meanwhile has the step, and waited anew for one only they can end, which is no wait.
    else if (!waiting.length && (last?.state === "started" || last?.state === "eligible" || brought && last?.state === "cancelled" || lookedAt(graph, step))) askAgain(graph, step);
  });
  /**
   * The last thing a step waited for is over (taken up, given up, or held for the person): it waits again for what has not ended. For the parts of the
   * Host's own wait as soon as a round is under way on it; for helpers of the runtime's once that round is over, where the runtime left them
   * (`armHelpersWait`). Nothing is armed over a wait or a continuation still pending.
   */
  const waitForRest = (graph: string, node: string) => serially(graph, async () => {
    const step = stepOf(runtime, graph, node), last = step?.continuation;
    if (!step || step.assignee?.kind !== "session" || step.state !== "running" || last && !["started", "cancelled", "blocked"].includes(last.state) || openWaitsOf(runtime, graph, node).length) return;
    const before = last && runtime.waits.get(last.wait.ref.id);
    try {
      if (before && waiterOf(before) === "app") await waitForStepParts(runtime, graph, { node, session: step.assignee, generation: step.generation }, before.reason, partsOf(graph, before));
      if (!openWaitsOf(runtime, graph, node).length) await armHelpersWait(runtime, index, graph, step, step.assignee);
    } catch (error) { if (!NOT_NOW.includes(codeOf(error)) && codeOf(error) !== "agent.collaboration_conflict") throw error; }
  });
  /**
   * What the step was to go on from was given up as the round that had it to take up was stopped, and that round has let go of it: the step waits anew in its place, as after any
   * stop, for what is still out. A step keeps its generation so, and the helpers at work with it. With nothing out, it is only taken off the step. The runtime
   * may be asking the Host about it this moment (`ask`): it lets go of it again then, and this is looked at once more.
   */
  const waitAnew = (graph: string, node: string) => serially(graph, async () => {
    const { assignee, continuation: last } = stepOf(runtime, graph, node) ?? {}, before = last?.state === "eligible" ? runtime.waits.get(last.wait.ref.id) : undefined;
    if (!before || assignee?.kind !== "session" || !(await index.read(assignee.id))?.attempts.some(one => one.let_go?.wait_id === before.ref.id)) return;
    const move = async (from: Node["state"], to: Node["state"]) => { if (stepOf(runtime, graph, node)?.state === from) await runtime.boards.transition({ ref: boardRef(graph), nodeId: node, to }); };
    try {
      await move("waiting", "running");
      const step = stepOf(runtime, graph, node)!;
      if (waiterOf(before) === "app") await waitForStepParts(runtime, graph, { node, session: assignee, generation: step.generation }, before.reason, partsOf(graph, before));
      if (!openWaitsOf(runtime, graph, node).length) await armHelpersWait(runtime, index, graph, step, assignee);
      if (openWaitsOf(runtime, graph, node).length) await move("running", "waiting");
      else await runtime.boards.handOver({ ref: boardRef(graph), nodeId: node, from: assignee, to: assignee, scope: { node, generation: step.generation },
        note: tryUiText("workbench.agent-host.wait.cancelled-continuation") ?? "User cancelled the follow-up wait", atMs: (await runtime.readClock()).wallTimeMs });
    } catch (error) { if (!NOT_NOW.includes(codeOf(error)) && codeOf(error) !== "agent.collaboration_conflict") throw error; }
  });
  /**
   * What was handed out is back in part: each step that waits for it goes on from its wait, the Host's or the runtime's, as soon as one that is back waits for no other
   * (`waitsForOthers`). What is back is what the wait has seen, so the round that goes on is told of that one; a helper some round was told of already is no news. One wait
   * has one end and one continuation, so whichever ends it first, one round goes on.
   */
  const goOnWithBack = (graph: string) => void serially(graph, async () => {
    for (const wait of runtime.waits.list({ board: graph, states: ["waiting"] }).filter(isStepWait).filter(onSubtasks)) {
      const mine = waiterOf(wait) === "app", returned = await nativeSubagentsBack(runtime, index, graph, wait.scope.node), helpers = helpersOf(runtime, graph, wait.session.id);
      const unheard = returned.flatMap(({ child_run }) => helpers.filter(child => child.run.id === child_run.run_id).map(child => child.authority!.node));
      const back = mine ? [...backIn(wait), ...unheard] : backIn(wait).filter(id => unheard.includes(id));
      if (mine && returned.some(one => one.asks) || back.some(id => !together.waitsForOthers(graph, wait.session.id, [id])) && (mine || !stepWaitEndsItself(runtime, graph, wait))) await goOnFromWait(runtime, wait.ref.id);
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
  runtime.subagents.subscribe(event => { const graph = event.handle.authority?.board.id; if (graph && event.type === "settled") wakeMixed(graph); });
  runtime.waits.subscribe(({ type, wait }) => { if (type === "observed" && isStepWait(wait) && onSubtasks(wait)) goOnWithBack(wait.scope.board); });
  runtime.effects.pendings.subscribe(() => {
    const graphs = new Set<string>();
    for (const child of runtime.subagents.list()) {
      if (child.authority && child.state === "running" && runtime.effects.pendings.openOf(child.session.id).length) graphs.add(child.authority.board.id);
    }
    for (const wait of runtime.waits.list({ states: ["waiting"] })) if (waiterOf(wait) === "app" && isStepWait(wait) && partsOf(wait.scope.board, wait).some(id => {
      const who = stepOf(runtime, wait.scope.board, id)?.assignee;
      return who?.kind === "session" && runtime.effects.pendings.openOf(who.id).length > 0;
    })) graphs.add(wait.scope.board);
    for (const graph of graphs) wakeMixed(graph);
  });
  runtime.boards.subscribe(event => {
    if (!("nodeId" in event)) return;
    if (event.type === "node-state" && ENDED.includes(event.to)) void partEnded(event.board, event.nodeId).catch((error: unknown) => unwoken?.("part-ended", event.nodeId, error));
    else if (event.type === "wait" && event.state === "eligible") void waitAnew(event.board, event.nodeId).catch((error: unknown) => unwoken?.("step-wait", event.nodeId, error));
    else if (event.type === "wait" && event.state === "started" || event.type === "node-state" && event.to === "running" || event.type === "attempt") void waitForRest(event.board, event.nodeId).catch((error: unknown) => unwoken?.("step-wait", event.nodeId, error));
  });
  return {
    /**
     * Hand a step out (`part.add`) under `at` and have that step wait for it: checked first, so a refusal adds nothing. When the wait
     * cannot be armed after the step was added, the step is taken back (`part.remove`) and `at` waits again for what
     * it waited for before, so no step is left that nothing waits for and no round stands on.
     */
    handOut: (graph: string, at: string, part: { node: string; add: () => Promise<void>; remove?: () => Promise<void> }, reason: string) =>
      serially(graph, () => handOutStepPart(runtime, graph, at, part, reason)),
    /**
     * A step handed out that nobody ran is taken back: the Host's wait for it is narrowed to the other parts first, so the
     * step's end brings nothing back and starts no round. One that cannot be narrowed now (the step above is going on from its last
     * wait) still ends; its next round reads it as ended.
     */
    withdraw: (graph: string, node: string, end: () => Promise<void>) => serially(graph, async () => {
      const mine = forParts(runtime, graph).find(one => partsOf(graph, one).includes(node)), step = mine && stepOf(runtime, graph, mine.scope.node);
      if (step?.assignee?.kind === "session" && step.state === "running" && mine)
        await waitForStepParts(runtime, graph, { node: step.id, session: step.assignee, generation: step.generation }, mine.reason, partsOf(graph, mine).filter(one => one !== node))
          .catch(error => { if (!NOT_NOW.includes(codeOf(error)) && codeOf(error) !== "agent.collaboration_conflict") throw error; });
      await end();
    }),
    goOn, lookedAt,
    /** Whether an earlier round had this step wait for something in its own words, and not for parts or helpers: no other round ends that wait. */
    heldByOwn: (graph: string, { id }: Node): boolean => openWaitsOf(runtime, graph, id).some(wait => waiterOf(wait) === "agent" && !forHelpers(wait)),
    /** What the sub-tasks of a conversation brought back or ask that its round has not heard: those of each of its steps. A work's parts hold steps of its board too, and what theirs bring is theirs. */
    returned: async (graph: string, asking?: boolean) => {
      const { nodes } = runtime.boards.get(boardRef(graph)), own = nodes.find(({ id }) => id === root)?.assignee;
      return (await Promise.all(nodes.filter(({ assignee }) => !own || assignee?.id === own.id).map(({ id }) => nativeSubagentsBack(runtime, index, graph, id, asking)))).flat();
    },
    /** A round of the conversation is over, or its owner is back: a sub-task that came back meanwhile moves it on. */
    look: wakeMixed,
    hold: (input => serially(input.taskboard_id, () => holdWorkGraphWaits(runtime, root, input))) satisfies AgentConversationBoardPort["hold"],
  };
}
