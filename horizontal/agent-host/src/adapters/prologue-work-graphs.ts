import { isTerminalEventType, type TerminalRunState, type ExactRef, type Runtime } from "@prologue/sdk";
import type { AgentConversationBoardPort, AgentBoardCell } from "@molis-ai/molis-work-contracts/services/agent-collaboration";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { agentErrors } from "../errors.js";
import type { ConversationBoards } from "./prologue-conversation-board.js";
import type { SessionIndexStore } from "./prologue-session-index.js";
import { createWorkJobs } from "./prologue-work-jobs.js";
import { createWorkWaits } from "./prologue-work-waits.js";

type Node = ReturnType<Runtime["boards"]["get"]>["nodes"][number];

/** The work's own step: its rounds stand on it while the work goes on. */
const ROOT = "work";

/** The Host's coordination cell owns hand-back waits and the lifetimes of
 * rounds. It is not an independent task, even during a direct answer. */
export const isWorkRoot = (node: Node, session: string) => node.id === ROOT && !node.parent && !node.addedIn?.modelCall
  && node.assignee?.kind === "session" && node.assignee.id === session;
const ENDED: readonly Node["state"][] = ["succeeded", "failed", "cancelled"];
/** A step that changed hands or generation (the person ended it, a restart handed it on) is not the round's to end. */
const NOT_OURS: readonly unknown[] = ["TASKBOARD_CONFLICT", "TASKBOARD_STALE_GENERATION"];
const boardRef = (id: string) => ({ kind: "task-board", id, revision: 1 }) as ExactRef<"task-board">;
const codeOf = (error: unknown) => (error as { code?: unknown } | undefined)?.code;

/**
 * A Host work on its session's conversation board (specs/prologue-adoption §6.0k, re-keyed by the user's 12-01 plan): an
 * Assistant Work, the parts it hands to other sessions, and the rounds that stand on them. The work's session holds the
 * root cell; a part's session holds the part's cell, and its rounds stand there (a cell held on another conversation's
 * board, prologue-conversation-board.ts `bindingFor`), so neither the work nor the round names a cell the board could
 * disagree with.
 */
export function createWorkGraphs(runtime: Runtime, index: SessionIndexStore, boards: ConversationBoards, now: () => number = () => Date.now()) {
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
      // A step handed back to the work's session by a restart is ready again: under way first, then ended.
      if (node.state === "ready") {
        if (withdrawn()) return;
        await runtime.boards.transition({ ref, nodeId, to: "running", scope: { node: nodeId, generation } });
      }
      if (withdrawn()) return;
      try {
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

  const waits = createWorkWaits(runtime, ROOT, isWorkGraph), jobs = createWorkJobs(runtime, ROOT, isWorkGraph);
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
    reconcileDelegations: verify => reconcile(verify),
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
    question: waits.question,
    hold: waits.hold,
    onReady: waits.onReady,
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
    async binding(session: string, actor: string): Promise<{ board: string; node?: string; requestKey?: string }> {
      const at = await boards.bindingFor(session);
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
      if (!at || at.node === ROOT) return;
      void isWorkGraph(at.board.id).then(work => work ? endAs(at.board.id, at.node, at.generation, type, tryUiText("workbench.agent-host.work.turn-ended", { state: type }) ?? `This turn ended: ${type}`, assertCurrent) : undefined)
        .catch(error => { if (!NOT_OURS.includes(codeOf(error))) failed(error, at.board.id, at.node); });
    },
    reconcile: () => reconcile(),
  };
}
