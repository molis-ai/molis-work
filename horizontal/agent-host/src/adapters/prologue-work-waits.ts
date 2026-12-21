import type { ExactRef, Runtime } from "@prologue/sdk";
import { subagentReturn } from "./prologue-waits.js";
import type { AgentConversationBoardPort, AgentSubagentReturn } from "@molis-ai/molis-work-contracts/services/agent-collaboration";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { projectPeerNotice } from "./prologue-peer-notices.js";
import { readSdkRunEvents } from "./prologue-run-events.js";
import { agentErrors } from "../errors.js";

const ENDED: readonly string[] = ["succeeded", "failed", "cancelled"];
const boardRef = (id: string) => ({ kind: "task-board", id, revision: 1 }) as ExactRef<"task-board">;
const codeOf = (error: unknown) => (error as { code?: unknown } | undefined)?.code;
const partBackNote = () => tryUiText("workbench.agent-host.work.part-back") ?? "One subtask returned while the others are still running";

/**
 * A work waits for its parts (specs/prologue-adoption §6.0n, specs/work-line/contract-design.md §9): its root waits, by the
 * Host, on every unfinished step under it, and goes on each time one of them ends, whichever way: the Host goes on early
 * from its own wait when a part ends while others are still under way, and the next round of the work waits again for
 * the rest. The SDK owns the wait and the root's one continuation: a round
 * of the work running then takes it at its next model boundary; otherwise the continuation stays eligible until the
 * work's next round is started under its request key. One step has one continuation, so the Host changes only the waits
 * it armed (`by: "app"`), and hands nothing out while the root waits on one its round armed. Nothing here keeps a copy;
 * a work that may go on is heard from the graph's own event, and, after a restart, from the continuations the SDK kept.
 */
export function createWorkWaits(runtime: Runtime, root: string, isWorkGraph: (graph: string) => Promise<boolean>) {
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
  const partEnded = (graph: string, node: string, check?: () => void) => serially(graph, async () => {
    check?.();
    const still = unfinished(graph);
    const wait = open(graph).find(one => one.by === "app" && partsOf(one).includes(node));
    if (!wait || !partsOf(wait).some(one => still.includes(one))) return;
    await runtime.waits.continueEarly(wait.ref.id, partBackNote()).catch(error => { if (!NOT_NOW.includes(codeOf(error))) throw error; });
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
    const settled = new Map<string, AgentSubagentReturn>(), questions: AgentSubagentReturn[] = [];
    for (const child of runtime.subagents.list()) {
      if (!child.authority || child.authority.board.id !== graph || child.parentSession.id !== last.session.id
        || child.queued || child.unstartedRun === child.run.id || child.state === "cancelled" || child.state === "reconcile-required") continue;
      const attempt = board.nodes.find(node => node.id === child.authority!.node)?.attempts.at(-1);
      if (attempt?.run?.id !== child.run.id || attempt.session.id !== child.session.id) continue;
      if (child.state !== "running") {
        if ((attempt.settledAtMs ?? 0) > last.startedAtMs) settled.set(child.run.id, subagentReturn(child));
      } else if (runtime.effects.pendings.openOf(child.session.id).some(item => item.origin?.run === child.run.id
        && item.kind !== "effect-approval" && item.preparedAtMs > last.startedAtMs)) questions.push(subagentReturn(child));
    }
    if (!settled.size) return questions;
    // The parent can already have received a synchronous child or a background report at a
    // model boundary. Match only the original, verified Delivery attachment for this exact Run.
    const session = await runtime.sessions.open(last.session);
    if (!session) return [];
    for (const event of await readSdkRunEvents(session, last.run)) {
      if (event.type !== "prompt" || event.source !== "peer") continue;
      const notice = projectPeerNotice(runtime, last.session, event);
      if (notice.type === "prompt" && typeof notice.reportedRun === "string") settled.delete(notice.reportedRun);
    }
    return rootOf(graph)?.attempts.at(-1)?.run?.id === last.run.id ? [...questions, ...settled.values()] : [];
  };
  const wakeMixed = (graph: string) => serially(graph, async () => {
    const wait = open(graph).find(one => one.by === "app");
    if (!wait || !(await nativeBack(graph)).length) return;
    await runtime.waits.continueEarly(wait.ref.id, partBackNote()).catch(error => { if (!NOT_NOW.includes(codeOf(error))) throw error; });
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
    question: partEnded,
    hold: (input => serially(input.taskboard_id, async () => {
      await cancelOwn(input.taskboard_id, input.note);
      // Over already: taken from the work's next round (the SDK's board offers the Host no hold for a continuation; handing the
      // root over to its own holder cancels it), if the Host armed it. The person's next round goes on without it.
      const step = rootOf(input.taskboard_id), continuation = step?.continuation;
      if (step && continuation?.state === "eligible" && runtime.waits.get(continuation.wait.ref.id)?.by === "app")
        await runtime.boards.handOver({ ref: boardRef(input.taskboard_id), nodeId: root, from: step.assignee, to: step.assignee, scope: { node: root, generation: step.generation },
          note: input.note, atMs: await now() });
    })) satisfies AgentConversationBoardPort["hold"],
    onReady: ((listener, taskboard_id) => {
      const look = (graph: string) => void isWorkGraph(graph).then(async work => {
        const continuation = work ? rootOf(graph)?.continuation : undefined;
        if ((continuation?.state === "eligible" || continuation?.state === "started") && runtime.waits.get(continuation.wait.ref.id)?.by === "app") {
          const native = await nativeBack(graph);
          if (rootOf(graph)?.continuation?.requestKey === continuation.requestKey)
            listener({ taskboard_id: graph, request_key: continuation.requestKey, ...(native.length && { native }) });
        } else if (work && open(graph).some(wait => wait.by === "app")) {
          onWorkGraph(graph, () => wakeMixed(graph));
        }
      }).catch(() => undefined);
      const off = runtime.boards.subscribe(event => {
        if (event.type === "wait" && event.nodeId === root && event.state === "eligible" && (!taskboard_id || taskboard_id === event.board)) look(event.board);
      });
      if (taskboard_id) look(taskboard_id);
      else for (const ref of runtime.boards.refs()) look(ref.id);
      return off;
    }) satisfies AgentConversationBoardPort["onReady"],
  };
}
