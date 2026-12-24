import { type ExactRef, type Runtime, isTerminalEventType, type TerminalRunState, type BackgroundTask, type HeldWait, type SubagentHandle, type WaitCondition } from "@prologue/sdk";
import type { AgentConversationBoardPort, AgentBoardCell, AgentCollaborationCondition, AgentCollaborationControl, AgentCollaborationPort, AgentCollaborationSessionView, AgentCollaborationWait, AgentContinuationView, AgentSubagentReturn } from "@molis-ai/molis-work-contracts/services/agent-collaboration";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { agentErrors } from "../errors.js";
import { projectPeerNotice } from "./prologue-recovery.js";
import { followedOf } from "./prologue-followed-cell.js";
import { readSdkRunEvents } from "./prologue-refusals.js";
import type { ExactActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import { ACTION_QUERY_CHECKER, jobQueryRef, jobQueryTool, FILE_PRESENT_CHECKER, matchedState } from "./prologue-checkers.js";
import type { ConversationBoards } from "./prologue-conversation-board.js";
import { goingOnFrom, type ContinuationKinds, type ContinuationStarts, type DueContinuation } from "./prologue-collaboration.js";
import type { RoundState } from "./prologue-node-kit.js";
import { TOOL_PROMPTS, toolReply } from "../gateway-prompts.js";
import type { SessionIndexStore } from "./prologue-session-index.js";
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

const partBackNote = () => tryUiText("workbench.agent-host.work.part-back") ?? "One subtask returned while the others are still running";

/**
 * A work waits for its parts (specs/prologue-adoption §6.0n, specs/work-line/contract-design.md §9): its root waits, by the
 * Host, on every unfinished step under it, and goes on each time one of them ends, whichever way: the Host goes on early
 * from its own wait when a part ends while others are still under way, and the next round of the work waits again for
 * the rest. The SDK owns the wait and the root's one continuation: a round
 * of the work running then takes it at its next model boundary; otherwise the continuation stays eligible until the
 * work's next round is started under its request key. One step has one continuation, so the Host changes only the waits
 * it armed (`by: "app"`), and hands nothing out while the root waits on one its round armed. Nothing here keeps a copy,
 * and nothing here starts a round: the continuation is asked for through the Home's one starter, like every other.
 */
export function createWorkWaits(runtime: Runtime, root: string, isWorkGraph: (graph: string) => Promise<boolean>, again: ContinuationStarts["again"], index?: Pick<SessionIndexStore, "read">) {
  const now = async () => (await runtime.readClock()).wallTimeMs;
  const rootOf = (graph: string) => runtime.boards.get(boardRef(graph)).nodes.find(node => node.id === root);
  const open = (graph: string) => runtime.waits.list({ board: graph, node: root, states: ["waiting"] });
  // One change of a root's wait at a time: two parts handed out at once would each cancel the wait the other armed.
  const queues = new Map<string, Promise<void>>();
  const serially = (graph: string, change: () => Promise<void>) => {
    const next = (queues.get(graph) ?? Promise.resolve()).then(change), settled = next.catch(() => undefined);
    queues.set(graph, settled);
    void settled.finally(() => { if (queues.get(graph) === settled) queues.delete(graph); });
    return next;
  };
  /** The Host's own open wait on the root ends; one that ended meanwhile is left as it ended. */
  const cancelOwn = async (graph: string, note: string) => {
    for (const wait of open(graph).filter(one => one.by === "app")) {
      await runtime.waits.cancel(wait.ref.id, note).catch(error => { if (codeOf(error) !== "TASKBOARD_CONFLICT") throw error; });
    }
  };
  /**
   * The root waits, by the Host, for every unfinished part under it, in place of the Host's wait it had; for none if all
   * ended. A part is a step a session holds: a job the work follows (§6.0o) is a step no session holds, and is not waited for.
   */
  const unfinished = (graph: string) => runtime.boards.get(boardRef(graph)).nodes.filter(node => node.id !== root && node.assignee?.kind === "session" && !ENDED.includes(node.state)).map(node => node.id);
  const waitForParts = async (graph: string, step: { session: ExactRef<"session">; generation: number }, reason: string, only?: readonly string[]) => {
    await cancelOwn(graph, tryUiText("workbench.agent-host.work.rewait-unfinished") ?? "Switched to waiting for currently unfinished subtasks");
    const on = unfinished(graph).filter(node => !only || only.includes(node)).map(node => ({ kind: "node" as const, board: graph, node }));
    if (!on.length) return;
    await runtime.waits.arm({ session: step.session, reason, by: "app", arrangement: {
      scope: { kind: "board-step", board: graph, node: root, generation: step.generation }, on, mode: "all", until: "settled", onFailure: "continue",
      onEarlyContinue: "keep", autoContinue: true } })
      .catch(error => { throw codeOf(error) === "TASKBOARD_CONTINUATION_CONFLICT" ? agentErrors.collaboration_conflict("Previous task results are still being consumed", { key: "workbench.prologue.error.results-pending" }) : error; });
  };
  const partsOf = (wait: { on: readonly { kind: string; node?: string }[] }) => wait.on.flatMap(condition => condition.kind === "node" && condition.node ? [condition.node] : []);
  const NOT_NOW: readonly unknown[] = ["TASKBOARD_CONFLICT", "TASKBOARD_CONTINUATION_CONFLICT", "WAIT_ALREADY_ARMED", "TASKBOARD_STALE_GENERATION"];
  /**
   * A part the work waits for ended while others it waits for are still under way: the work goes on now, from the Host's
   * own wait, with what that part brought. The last one to end is left to the wait itself (the SDK settles it). A part
   * the open wait does not name (it ended before that wait was armed) changes nothing.
   */
  const partEnded = (graph: string, node: string) => serially(graph, async () => {
    const still = unfinished(graph);
    const wait = open(graph).find(one => one.by === "app" && partsOf(one).includes(node));
    if (wait && partsOf(wait).some(one => still.includes(one))) await goOnFrom(wait.ref.id);
  });
  const goOnFrom = (wait: string) => runtime.waits.continueEarly(wait, partBackNote()).then(() => undefined, error => { if (!NOT_NOW.includes(codeOf(error))) throw error; });
  /** What `goOn` of the port says: the work goes on from the Host's wait it has; with nothing left to wait for, it is asked for again from the last. */
  const goOn = (graph: string, check: () => void) => serially(graph, async () => {
    check();
    const waiting = open(graph), mine = waiting.find(one => one.by === "app"), last = rootOf(graph)?.continuation;
    if (mine) await goOnFrom(mine.ref.id);
    else if (!waiting.length && last?.state === "started")
      again({ session_id: last.target.session.id, request_key: last.requestKey, wait_id: last.wait.ref.id, taskboard_id: graph, node_id: root });
  });
  /**
   * A round of the work is under way and the last thing its root waited for, by the Host, is over (taken up, given up, or
   * held for the person): the root waits again for the parts of that wait that have not ended. Nothing is armed over a
   * wait or a continuation still pending, and nothing for a work whose last wait was its round's own.
   */
  const waitForRest = (graph: string) => serially(graph, async () => {
    const step = rootOf(graph), last = step?.continuation;
    if (!step || step.assignee?.kind !== "session" || step.state !== "running" || !last || !["started", "cancelled", "blocked"].includes(last.state) || open(graph).length) return;
    const before = runtime.waits.get(last.wait.ref.id);
    if (before?.by !== "app") return;
    await waitForParts(graph, { session: step.assignee, generation: step.generation }, before.reason, partsOf(before)).catch(error => { if (!NOT_NOW.includes(codeOf(error)) && codeOf(error) !== "agent.collaboration_conflict") throw error; });
  });
  // The root has one wait. When the Host armed it for a Work assignment the SDK cannot also arm
  // its own background wait. Use the original child's board attempt and open Pending to wake that same root.
  const nativeBack = async (graph: string) => {
    const board = runtime.boards.get(boardRef(graph)), parent = board.nodes.find(node => node.id === root);
    const last = parent?.attempts.at(-1);
    if (parent?.assignee?.kind !== "session" || !last?.run || last.session.id !== parent.assignee.id) return [];
    const settled = new Map<string, AgentSubagentReturn>();
    const pendingQuestions: Array<{ child: AgentSubagentReturn; pendings: string[] }> = [];
    for (const child of runtime.subagents.list()) {
      if (!child.authority || child.authority.board.id !== graph || child.parentSession.id !== last.session.id
        || child.queued || child.unstartedRun === child.run.id || child.state === "cancelled" || child.state === "reconcile-required") continue;
      const attempt = board.nodes.find(node => node.id === child.authority!.node)?.attempts.at(-1);
      if (attempt?.run?.id !== child.run.id || attempt.session.id !== child.session.id) continue;
      if (child.state !== "running") settled.set(child.run.id, subagentReturn(child));
      else {
        const pendings = runtime.effects.pendings.openOf(child.session.id)
          .filter(item => item.origin?.run === child.run.id && item.kind !== "effect-approval"
            && item.purpose === "information" && item.questionParent?.session === last.session.id)
          .map(item => item.ref.id);
        if (pendings.length) pendingQuestions.push({ child: subagentReturn(child), pendings });
      }
    }
    const questions: AgentSubagentReturn[] = [];
    if (pendingQuestions.length) {
      // Match open child questions against durable delivery receipts (SessionIndex attempts and satisfied SDK waits)
      // rather than wall-clock timestamps.
      const heard = new Set<string>();
      const saved = await index?.read(last.session.id).catch(() => undefined);
      for (const attempt of saved?.attempts ?? []) {
        if (!attempt.run_id || attempt.refused || attempt.stop_intent === "cancelled") continue;
        for (const id of attempt.delivered_questions ?? []) heard.add(id);
      }
      for (const wait of runtime.waits.list({ board: graph, node: root })) {
        if (wait.by !== "agent" || wait.state !== "satisfied" || wait.session.id !== last.session.id) continue;
        wait.on.forEach((condition, i) => {
          const one = wait.observations[i];
          if (condition.kind === "node" && condition.asks !== undefined && one?.status === "satisfied" && one.source?.ref) heard.add(one.source.ref);
        });
      }
      for (const item of pendingQuestions) {
        if (item.pendings.some(id => !heard.has(id))) questions.push(item.child);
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
          const notice = projectPeerNotice(runtime, last.session, event);
          if (notice.type === "prompt" && typeof notice.reportedRun === "string") settled.delete(notice.reportedRun);
        }
        if (!settled.size) break;
      }
    }
    return rootOf(graph)?.attempts.at(-1)?.run?.id === last.run.id ? [...questions, ...settled.values()] : [];
  };
  const wakeMixed = (graph: string) => serially(graph, async () => {
    const wait = open(graph).find(one => one.by === "app");
    if (wait && (await nativeBack(graph)).length) await goOnFrom(wait.ref.id);
  });
  const onWorkGraph = (graph: string, then: () => Promise<void>) => void isWorkGraph(graph).then(work => work ? then() : undefined).catch(() => undefined);
  runtime.subagents.subscribe(event => {
    const graph = event.handle.authority?.board.id;
    if (graph && event.type === "settled") onWorkGraph(graph, () => wakeMixed(graph));
  });
  runtime.effects.pendings.subscribe(() => {
    const graphs = new Set<string>();
    for (const child of runtime.subagents.list()) {
      if (child.authority && child.state === "running" && runtime.effects.pendings.openOf(child.session.id).length) graphs.add(child.authority.board.id);
    }
    for (const graph of graphs) onWorkGraph(graph, () => wakeMixed(graph));
  });
  runtime.boards.subscribe(event => {
    if (!("nodeId" in event)) return;
    if (event.nodeId === root) {
      if (event.type === "wait" && event.state === "started" || event.type === "node-state" && event.to === "running" || event.type === "attempt") onWorkGraph(event.board, () => waitForRest(event.board));
    } else if (event.type === "node-state" && ENDED.includes(event.to)) onWorkGraph(event.board, () => partEnded(event.board, event.nodeId));
  });
  return {
    /**
     * Hand a step out (`part.add`) and have the work wait for it: checked first, so a refusal adds nothing. When the wait
     * cannot be armed after the step was added, the step is taken back (`part.remove`) and the work waits again for what
     * it waited for before, so no step is left that nothing waits for and no round stands on.
     */
    handOut: (graph: string, part: { node: string; add: () => Promise<void>; remove?: () => Promise<void> }, reason: string) => serially(graph, async () => {
      const step = rootOf(graph);
      if (!step || step.assignee?.kind !== "session") throw agentErrors.collaboration_unknown("Work graph has no root", { key: "common.error.invalid" });
      // The SDK hands the last wait's result to the round at its next model boundary; arming another before that would drop it.
      if (step.continuation?.state === "claimed") throw agentErrors.collaboration_conflict("Previous task results are still being consumed", { key: "workbench.prologue.error.results-pending" });
      if (open(graph).some(wait => wait.by !== "app")) throw agentErrors.collaboration_conflict("Work already has a pending wait", { key: "workbench.prologue.error.work-waiting" });
      if (step.state !== "running") throw agentErrors.collaboration_conflict("Cannot wait without an active round", { key: "workbench.prologue.error.work-idle" });
      const previous = open(graph).filter(one => one.by === "app").flatMap(partsOf);
      const inherited = step.continuation && runtime.waits.get(step.continuation.wait.ref.id);
      if (inherited?.by === "app") previous.push(...partsOf(inherited));
      await part.add();
      const at = { session: step.assignee, generation: step.generation };
      try { await waitForParts(graph, at, reason, [...previous, part.node]); } catch (error) {
        await part.remove?.().catch(() => undefined);
        await waitForParts(graph, at, reason, previous).catch(() => undefined);
        throw error;
      }
    }),
    /**
     * A step handed out that nobody ran is taken back: the Host's wait on the root is narrowed to the other parts first, so the
     * step's end brings nothing back and starts no round. One that cannot be narrowed now (the root is going on from its last
     * wait) still ends; its next round reads it as ended.
     */
    withdraw: (graph: string, node: string, end: () => Promise<void>) => serially(graph, async () => {
      const step = rootOf(graph), mine = open(graph).find(one => one.by === "app" && partsOf(one).includes(node));
      if (step?.assignee?.kind === "session" && step.state === "running" && mine)
        await waitForParts(graph, { session: step.assignee, generation: step.generation }, mine.reason, partsOf(mine).filter(one => one !== node))
          .catch(error => { if (!NOT_NOW.includes(codeOf(error)) && codeOf(error) !== "agent.collaboration_conflict") throw error; });
      await end();
    }),
    goOn,
    returned: nativeBack,
    /** A round of the work is over, or the work's owner is back: a sub-task that came back meanwhile moves the work on. */
    look: (graph: string) => onWorkGraph(graph, () => wakeMixed(graph)),
    hold: (input => serially(input.taskboard_id, async () => {
      await cancelOwn(input.taskboard_id, input.note);
      // Over already, or being started now: taken from the work's next round (the SDK's board offers the Host no hold for a continuation;
      // handing the root over to its own holder cancels it), if the Host armed it. The person's next round goes on without it.
      const step = rootOf(input.taskboard_id), continuation = step?.continuation;
      if (step && (continuation?.state === "eligible" || continuation?.state === "claimed" && continuation.claim?.mode === "start") && runtime.waits.get(continuation.wait.ref.id)?.by === "app")
        await runtime.boards.handOver({ ref: boardRef(input.taskboard_id), nodeId: root, from: step.assignee, to: step.assignee, scope: { node: root, generation: step.generation },
          note: input.note, atMs: await now() });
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

/** A part of the work the Host handed to another session: a step right under the root that ends as its round ends. A step the person added there is the work's own. */
export const isWorkPart = (node: Node, session: string) => node.parent === ROOT && !node.addedIn?.modelCall && !addedByPerson(node)
  && node.assignee?.kind === "session" && node.assignee.id === session;

/** This session's work has a part out with another session. The Host waits for it again and again, a moment without an open wait included. */
export const hasPartOut = (nodes: readonly Node[], session: string) => nodes.some(node => isWorkRoot(node, session))
  && nodes.some(node => node.parent === ROOT && !node.addedIn?.modelCall && node.assignee?.kind === "session" && node.assignee.id !== session && !ENDED.includes(node.state));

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
    if (!held || !nodes.some(node => isWorkRoot(node, owner.session)) || !(isWorkRoot(held, session) || isWorkPart(held, session))) return { kind: "allow" };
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

/**
 * A Host work on its session's conversation board (specs/prologue-adoption §6.0k, re-keyed by the user's 12-01 plan): an
 * Assistant Work, the parts it hands to other sessions, and the rounds that stand on them. The work's session holds the
 * root cell; a part's session holds the part's cell, and its rounds stand there (a cell held on another conversation's
 * board, prologue-conversation-board.ts `bindingFor`), so neither the work nor the round names a cell the board could
 * disagree with.
 */
export function createWorkGraphs(runtime: Runtime, index: SessionIndexStore, boards: ConversationBoards, again: ContinuationStarts["again"], now: () => number = () => Date.now()) {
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
      // Its round is over, so the steps it planned under this one and did not finish are nobody's: an unfinished one would hold this one open.
      for (const under of runtime.boards.get(ref).nodes) if (under.parent === nodeId && !ENDED.includes(under.state) && !under.attempts.length && under.assignee?.kind === "session")
        await endAs(graph, under.id, under.generation, "cancelled", note, assertCurrent);
      try {
        // When a round finishes normally after one of its own AI-planned child steps failed without being put down,
        // abandon that child before reporting this step succeeded so the board does not refuse with TASKBOARD_CONFLICT.
        if (type === "completed") {
          for (const under of runtime.boards.get(ref).nodes) {
            if (under.parent === nodeId && under.state === "failed" && under.abandoned === undefined && !under.attempts.length && under.assignee?.kind === "session") {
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

  const waits = createWorkWaits(runtime, ROOT, isWorkGraph, again, index), jobs = createWorkJobs(runtime, ROOT, isWorkGraph);
  // At runtime startup only a session's own cells can be reconciled. A different session's
  // settled attempt is evidence of execution, never authority to write into its owner's board.
  async function reconcile(verify?: Parameters<NonNullable<AgentConversationBoardPort["reconcileDelegations"]>>[0]) {
    for (const ref of runtime.boards.refs()) {
      const owner = boards.owner(ref.id);
      if (owner?.kind !== "conversation" || !(await isWorkGraph(ref.id).catch(() => false))) continue;
      for (const node of runtime.boards.get(ref).nodes) {
        const last = node.attempts.at(-1);
        if (node.id === ROOT || ENDED.includes(node.state) || last?.state !== "settled" || !last.run || node.attempts.some(one => one.state === "running" || one.state === "dispatching")) continue;
        const delegated = last.session.id !== owner.session;
        if (delegated !== Boolean(verify)) continue;
        try {
          const type = await endOf(last.session, last.run);
          if (!type) continue;
          // No live, registered caller remains to attest to a personal stop (S-subtask-stop-record).
          // A ready cell returned by the SDK can only follow this attempt by one generation.
          let check: (() => void) | undefined;
          if (verify) {
            if (type !== "completed" && type !== "failed") continue;
            const step = view(ref.id, node);
            if (step.parent !== ROOT || !(step.session_id === last.session.id && step.generation === last.generation
              || step.session_id === owner.session && step.settled_session === last.session.id)) continue;
            check = await verify(ref.id, owner.session, step, { session_id: last.session.id, run_id: last.run.id });
            if (!check) continue;
          }
          await endAs(ref.id, node.id, node.generation, type, tryUiText("workbench.agent-host.work.turn-ended-reconciled", { state: type }) ?? `This turn ended: ${type} (recorded after restart)`, check);
        } catch (error) { failed(error, ref.id, node.id); }
      }
    }
  }
  const port: AgentConversationBoardPort = {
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
      const add = async () => place(ref, await sessionOf(input.session_id), { id: input.node_id, title: input.title, parent: ROOT });
      if (!input.wait_reason) return add();
      // A step this hand-out adds is ended again when the work cannot wait for it; one that was there already stays as it was.
      const remove = runtime.boards.get(ref).nodes.some(node => node.id === input.node_id) ? undefined
        : () => endStep({ taskboard_id: input.taskboard_id, node_id: input.node_id, note: tryUiText("workbench.agent-host.work.handout-withdrawn") ?? "Could not wait for this task, so the hand-off was withdrawn" });
      await waits.handOut(input.taskboard_id, { node: input.node_id, add, remove }, input.wait_reason);
    },
    async read(graphId) { return runtime.boards.get(boardRef(graphId)).nodes.map(node => view(graphId, node)); },
    watch(graphId, listener) { return runtime.boards.subscribe(event => { if (event.board === graphId) listener(runtime.boards.get(boardRef(graphId)).nodes.map(node => view(graphId, node))); }); },
    goOn: waits.goOn,
    returned: waits.returned,
    hold: waits.hold,
    follow: jobs.follow,
    onJobEnded: jobs.onJobEnded,
    /** A step nobody ran brought nothing back: the work stops waiting for it before it ends, so its end wakes nothing. */
    async end(input) {
      const node = runtime.boards.get(boardRef(input.taskboard_id)).nodes.find(one => one.id === input.node_id);
      if (!node) throw agentErrors.collaboration_unknown("Work graph step not found", { key: "workbench.prologue.error.step-missing" });
      if (node.attempts.length) return endStep(input);
      await waits.withdraw(input.taskboard_id, input.node_id, () => endStep(input));
    },
  };
  async function endStep(input: Parameters<AgentConversationBoardPort["end"]>[0]): Promise<void> {
    const ref = boardRef(input.taskboard_id), board = runtime.boards.get(ref), node = board.nodes.find(one => one.id === input.node_id);
    if (!node) throw agentErrors.collaboration_unknown("Work graph step not found", { key: "workbench.prologue.error.step-missing" });
    if (ENDED.includes(node.state) || (input.if_ready && node.state !== "ready")) return;
    const holder = node.assignee?.kind === "session" ? node.assignee : undefined;
    await runtime.boards.report({ ref, expectedVersion: board.version, nodeId: node.id, by: undefined, note: input.note, atMs: now(), to: "cancelled",
      ...(input.actor_id ? { human: { kind: "human", id: input.actor_id }, override: true } : holder ? { session: holder } : {}) });
  }

  return {
    port,
    failures: () => [...stepFailures],
    /**
     * Where a round of `session` stands: where its conversation board puts it, else, for a work's own session, on the
     * work's root step, as its rounds stand there while the work goes on (hand-outs and their waits hang on it). A root
     * held for the person goes back to ready: the person starting a round is their decision, recorded as theirs.
     */
    async binding(session: string, actor: string, wait?: string): Promise<{ board: string; node?: string; requestKey?: string }> {
      const at = await boards.bindingFor(session, wait);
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
    /** A round on a work's graph ended: a part's step ends the same way; the work's root stays open. Rechecks `assertCurrent` before writing (`C-09`). */
    ended(run: ExactRef<"run">, type: TerminalRunState, assertCurrent?: () => void): void {
      const at = runtime.boards.attemptOf(run);
      if (!at) return;
      if (at.node === ROOT) return waits.look(at.board.id);
      void isWorkGraph(at.board.id).then(work => work ? endAs(at.board.id, at.node, at.generation, type, tryUiText("workbench.agent-host.work.turn-ended", { state: type }) ?? `This turn ended: ${type}`, assertCurrent) : undefined)
        .catch(error => { if (!NOT_OURS.includes(codeOf(error))) failed(error, at.board.id, at.node); });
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

// Only conditions met by this wait can cause a background turn. A still running sibling
// must not lend its grant to the result of another child.
function returnedChildren(runtime: Runtime, wait: StepWait): AgentSubagentReturn[] {
  // On an early continuation no child has to be done. Verify the grants of the steps the person continued from.
  const nodes = new Set(wait.on.flatMap((item, i) => item.kind === "node" && item.board === wait.scope.board
    && (wait.continued || ["satisfied", "failed"].includes(wait.observations[i]!.status)) ? [item.node] : []));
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

/** All the wait's own children were stopped before any brought something back. A changed grant is not this: its child still ran. */
function onlyStopped(runtime: Runtime, wait: StepWait): boolean {
  const nodes = new Set(wait.on.flatMap(item => item.kind === "node" && item.board === wait.scope.board ? [item.node] : []));
  const children = runtime.subagents.list().filter(child => child.authority?.board.id === wait.scope.board && nodes.has(child.authority.node)
    && child.parentSession.id === wait.session.id);
  return children.length > 0 && children.every(child => child.state === "cancelled");
}

/**
 * The round a wait goes on from. The runtime names none on the wait for sub-tasks a stopped reply left running (its recovery must not
 * retire that wait with the reply); the step's own record of who was working on it says which round that was.
 */
function waitingRound(runtime: Runtime, wait: StepWait): string | undefined {
  if (wait.run || wait.by !== "agent") return wait.run?.id;
  return boardNode(runtime, wait.scope.board, wait.scope.node)?.attempts
    .filter(attempt => attempt.session.id === wait.session.id && attempt.run && attempt.startedAtMs <= wait.createdAtMs).at(-1)?.run?.id;
}

/** A round the person queued behind another conversation: the wait the Host armed on that queue's own cell, never on a work's root. */
const personQueued = (runtime: Runtime, { wait_id, node_id }: DueContinuation) => node_id !== ROOT && runtime.waits.get(wait_id)?.by === "app";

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

/** The runtime's own wait for the sub-tasks a reply left at work: it listens for their questions as well as their results. A model's explicit board-wait has no question condition, and keeps its reason verbatim. */
const onSubtasks = (wait: StepWait) => wait.by === "agent" && wait.on.length > 0 && wait.on.every(one => one.kind === "node" && one.asks !== undefined);

const waitView = async (runtime: Runtime, sessions: WaitSessions, wait: StepWait): Promise<AgentCollaborationWait> => {
  const conditions: AgentCollaborationCondition[] = [];
  for (const [index, condition] of wait.on.entries()) {
    const seen = wait.observations[index]!, named = await conditionLabel(runtime, sessions, condition);
    const note = observationNote(condition, seen);
    conditions.push({ kind: condition.kind, ...named, last: { status: seen.status, at: iso(seen.atMs), ...(note ? { note } : {}), ...(seen.checkerError ? { checker_error: seen.checkerError.code } : {}) } });
  }
  const round = waitingRound(runtime, wait), background = onSubtasks(wait);
  return { wait_id: wait.ref.id, session_id: wait.session.id, ...(background ? { background_subtasks: returnedChildren(runtime, wait), ...(onlyStopped(runtime, wait) ? { background_stopped: true as const } : {}) } : {}), ...(round ? { run_id: round } : {}), taskboard_id: wait.scope.board, node_id: wait.scope.node,
    by: wait.by, reason: wait.reason, mode: wait.mode, until: wait.until, on_failure: wait.onFailure, ...(wait.deadlineMs === undefined ? {} : { deadline_at: iso(wait.deadlineMs) }), conditions, state: wait.state,
    ...(wait.continued ? { continued: true as const } : {}), created_at: iso(wait.createdAtMs), ...(wait.settledAtMs === undefined ? {} : { settled_at: iso(wait.settledAtMs) }),
    ...(wait.note === undefined ? {} : { note: wait.note }) };
};

/**
 * The project's waits and continuations as Molis reads them, and its background commands (specs/prologue-adoption
 * §4.6.10). The SDK's task graph owns every wait (it hangs on a step) and the step's one continuation; nothing here
 * keeps a copy: each view is read from the graph when asked. A wait over while its session runs a round is handed to
 * that round by the SDK; otherwise the continuation stays eligible until the session's next round is started under its
 * request key.
 */
export function createPrologueWaits(runtime: Runtime, sessions: WaitSessions, starts: Pick<ContinuationStarts, "starting" | "refusal">) {
  const now = async () => (await runtime.readClock()).wallTimeMs;
  const inProject = async (project: string, sessionId: string) => (await sessions.project(sessionId)) === project;
  const nodeOf = (board: string, node: string) => boardNode(runtime, board, node);
  const continuationOf = (wait: StepWait): AgentContinuationView | undefined => {
    const continuation = nodeOf(wait.scope.board, wait.scope.node)?.continuation;
    if (!continuation || continuation.wait.ref.id !== wait.ref.id) return undefined;
    const reason = continuation.reason ?? (continuation.state === "eligible" ? starts.refusal(continuation.requestKey) : undefined);
    return { taskboard_id: wait.scope.board, node_id: wait.scope.node, session_id: continuation.target.session.id, request_key: continuation.requestKey, state: continuation.state,
      auto: continuation.auto, ...(continuation.run ? { run_id: continuation.run.id } : {}), ...(reason ? { reason: { code: reason.code, ...("note" in reason && reason.note ? { note: reason.note } : {}) } } : {}),
      ...((continuation.state === "claimed" || continuation.state === "eligible") && starts.starting.has(continuation.requestKey) ? { starting: true as const } : {}) };
  };
  /** What may go on by itself now, of one session or of all (`createContinuationStarts`). */
  const due = (sessionId?: string): DueContinuation[] => runtime.waits.list(sessionId ? { session: sessionId } : undefined).filter(isStepWait).flatMap(wait => {
    const next = wait.afterwards === "end-step" ? undefined : continuationOf(wait);
    return next?.state === "eligible" && next.auto ? [{ session_id: next.session_id, request_key: next.request_key, wait_id: wait.ref.id, taskboard_id: next.taskboard_id, node_id: next.node_id }] : [];
  });
  const kinds: ContinuationKinds = {
    queued: next => personQueued(runtime, next),
    subtasks: next => { const wait = runtime.waits.get(next.wait_id); return !!wait && isStepWait(wait) && onSubtasks(wait) && !onlyStopped(runtime, wait); },
    claimed: next => { const at = nodeOf(next.taskboard_id, next.node_id)?.continuation; return at?.requestKey === next.request_key && at.state === "claimed"; },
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
      const continuation = continuationOf(wait);
      return wait.state === "waiting" || continuation && !["started", "cancelled"].includes(continuation.state) && (!HELD.includes(continuation.state) || stillHeld(wait, continuation))
        ? [{ wait, continuation }] : [];
    });
    const due = open.filter(({ continuation }) => continuation?.state === "claimed" || continuation?.state === "eligible" && continuation.auto);
    const next = due.at(-1) ?? open[0];
    if (!next) return { session_id: sessionId };
    const waits = open.length > 1
      ? await Promise.all(open.map(async item => ({ wait: await waitView(runtime, sessions, item.wait), ...(item.continuation ? { continuation: item.continuation } : {}) })))
      : undefined;
    const primary = waits?.find(item => item.wait.wait_id === next.wait.ref.id);
    return {
      session_id: sessionId,
      wait: primary ? primary.wait : await waitView(runtime, sessions, next.wait),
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
  const owned = async (project: string, waitId: string) => {
    const wait = runtime.waits.get(waitId);
    if (!wait || !isStepWait(wait) || !(await inProject(project, wait.session.id))) throw agentErrors.collaboration_unknown("Wait belongs to another project", { key: "common.error.invalid" });
    return wait;
  };
  // A person's plan change (`revise`) is the step boards' own; the adapter adds it.
  const collaboration: Omit<AgentCollaborationPort, "revise" | "serveStarts" | "ownerRuns"> = {
    read,
    lastStarted: sessionId => sessions.lastStarted(sessionId),
    async control(project, control: AgentCollaborationControl, actorId) {
      const wait = await owned(project, control.wait_id), at = await now();
      if (wait.state !== "waiting") {
        // Over already, its step held for the person: giving it up gives the step back (the person's decision, on the
        // step's record); going on is the round the person starts now, which gives it back the same way.
        const continuation = continuationOf(wait);
        if (control.kind === "cancel-wait" && continuation?.starting) throw agentErrors.collaboration_conflict("The next round is being started", { key: "workbench.prologue.error.wait-starting" });
        if (control.kind === "cancel-wait" && continuation?.state === "eligible") {
          const step = nodeOf(wait.scope.board, wait.scope.node)!;
          await runtime.boards.handOver({ ref: boardRef(wait.scope.board), nodeId: step.id, from: step.assignee, to: step.assignee,
            scope: wait.scope, note: control.note ?? tryUiText("workbench.agent-host.wait.cancelled-continuation") ?? "User cancelled the follow-up wait", atMs: at, human: { kind: "human", id: actorId } });
          return sessionView(wait.session.id);
        }
        if (!continuation || !stillHeld(wait, continuation)) throw agentErrors.collaboration_conflict("Wait already ended", { key: "workbench.prologue.error.wait-ended" });
        // The step the wait held for the person goes back to ready: the person giving the wait up is their decision, on its record.
        const held = control.kind === "cancel-wait" ? nodeOf(wait.scope.board, wait.scope.node) : undefined, ref = boardRef(wait.scope.board);
        if (held?.state === "blocked") await runtime.boards.report({ ref, expectedVersion: runtime.boards.get(ref).version, nodeId: held.id, by: undefined,
          human: { kind: "human", id: actorId }, override: true, note: control.note ?? tryUiText("workbench.agent-host.wait.cancelled") ?? "User cancelled the wait", atMs: at, to: "ready" });
        else if (held?.state === "needs-reconciliation") await runtime.boards.transition({ ref, nodeId: held.id, to: "ready" });
        return sessionView(wait.session.id);
      }
      if (control.kind === "cancel-wait") await runtime.waits.cancel(wait.ref.id, control.note ?? tryUiText("workbench.agent-host.wait.cancelled") ?? "User cancelled the wait");
      else await runtime.waits.continueEarly(wait.ref.id, control.note ?? tryUiText("workbench.agent-host.wait.continued-early") ?? "User chose to continue without waiting");
      return sessionView(wait.session.id);
    },
  };
  return {
    collaboration,
    due, kinds,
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
