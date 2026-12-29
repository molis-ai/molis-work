import type { UnwokenReport } from "./prologue-wakes.js";
import { type ExactRef, type Runtime, isTerminalEventType, type TerminalRunState } from "@prologue/sdk";
import type { AgentBoardCell, AgentConversationBoardPort } from "@molis-ai/molis-work-contracts/services/agent-collaboration";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { isPartStep } from "../dispatch/parts.js";
import { agentErrors } from "../errors.js";
import { TOOL_PROMPTS, toolReply } from "../gateway-prompts.js";
import type { ContinuationStarts } from "./prologue-collaboration.js";
import type { ConversationBoards } from "./prologue-conversation-board.js";
import { followedOf } from "./prologue-followed-cell.js";
import { answersTo } from "./prologue-network.js";
import type { RoundState } from "./prologue-node-kit.js";
import { planOfCell, sameSessionOwner, type SessionIndexStore } from "./prologue-session-index.js";
import {
  boardNode,
  boardRef,
  codeOf,
  createWorkWaits,
  ENDED,
  helpersOf,
  JOB,
  ROOT,
  roundsTogether,
  subagentReturn,
  type Board,
  type Node,
  type RoundsTogether,
} from "./prologue-work-waits.js";
import { createPrologueWaits, createWorkJobs, followedJobOf, goesOnFrom } from "./prologue-wait-views.js";

export { createPrologueWaits, createWorkWaits, followedJobOf, goesOnFrom, roundsTogether, subagentReturn, type RoundsTogether };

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

/** What the session holding this step handed out under it, to a helper or a role, that failed and was not put down. One a helper took over from a plan or from the person is that plan's. */
export const handedOutUnder = (runtime: Runtime, graph: string, held: Node): Node[] => {
  const helped = held.assignee?.kind === "session" ? helpersOf(runtime, graph, held.assignee.id).map(child => child.authority!.node) : [];
  return runtime.boards.get(boardRef(graph)).nodes.filter(node => node.parent === held.id && node.state === "failed" && node.abandoned === undefined
    && !planOfCell(node.id) && !addedByPerson(node) && (isPartStep(node.id) || helped.includes(node.id)));
};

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
        await letGoOfNext(runtime, ref.id, node.id, input.note, now);
        // What waited, or waits for its turn, cannot be said to have failed: it is under way first.
        const free = runtime.boards.get(ref).nodes.find(one => one.id === node.id)!;
        if (free.state === "ready" || free.state === "waiting") await runtime.boards.transition({ ref, nodeId: node.id, to: "running", scope: { node: node.id, generation: free.generation } });
      }
      await runtime.boards.report({ ref, expectedVersion: runtime.boards.get(ref).version, nodeId: node.id, by: undefined, note: input.note, atMs: now(), to: input.failed ? "failed" : "cancelled",
        ...(input.actor_id ? { human: { kind: "human", id: input.actor_id }, override: true } : holder ? { session: holder } : {}) });
      return;
    } catch (error) { if (!NOT_OURS.includes(codeOf(error)) || tries >= 2) throw error; }
  }
}

// A step held by the session already there is the same step; held by another, it is someone else's.
// The SDK settles a wait/continuation on the parent step asynchronously, so a board version conflict is read again.
async function placeWorkStep(runtime: Runtime, ref: ExactRef<"task-board">, session: ExactRef<"session">, node: { id: string; title: string; parent?: string }): Promise<void> {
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
        if (codeOf(error) !== "TASKBOARD_CONFLICT" || tries >= 2) throw error;
        continue;
      }
    }
    break;
  }
}

/**
 * A part that did not get done goes on from nothing: what its step waits for, and what it could go on from by now, goes before the step ends. The runtime
 * leaves both as a round fails, for the helpers it sent off, and gives back a moment later what that round had taken up. Left there, the next round of a step
 * that has ended would be asked for and held for the person. Only for a step no round stands on. Cut off before the step's end is written, it is `letGo`,
 * and is ended as the Host next starts.
 */
async function letGoOfWaits(runtime: Runtime, graph: string, nodeId: string, note: string, now: () => number, withdrawn: () => boolean): Promise<void> {
  for (const wait of runtime.waits.list({ board: graph, node: nodeId, states: ["waiting"] })) {
    if (withdrawn()) return;
    await runtime.waits.cancel(wait.ref.id, note);
  }
  if (!withdrawn()) await letGoOfNext(runtime, graph, nodeId, note, now);
}

/** What a step could go on from by now goes: handed to its own holder, it is a generation on. A step that is called off lets go of that itself, one that fails does not. */
async function letGoOfNext(runtime: Runtime, graph: string, nodeId: string, note: string, now: () => number): Promise<void> {
  const step = nodeIn(runtime, graph, nodeId), next = step?.continuation;
  if (step && next && ["armed", "eligible", "claimed"].includes(next.state))
    await runtime.boards.handOver({ ref: boardRef(graph), nodeId, from: step.assignee, to: step.assignee, scope: { node: nodeId, generation: step.generation }, note, atMs: now() });
}

/** A step its own holder has let go of (`letGoOfNext`): one generation on from its last round. One the person has begun again is `ready` until its round stands on it. */
const letGo = (step: Node, last: Node["attempts"][number]) => step.assignee?.kind === "session" && step.assignee.id === last.session.id
  && step.generation === last.generation + 1 && (step.state === "waiting" || step.state === "running");

/**
 * End a part's step as the round on it ended, reported by the session that holds it at `generation`. The SDK settles
 * the round's attempt on the same step at the same moment, so a conflict is read again: only a step that ended or
 * moved on meanwhile is left alone.
 */
async function endStepAs(runtime: Runtime, graph: string, nodeId: string, generation: number, type: TerminalRunState, note: string, now: () => number, assertCurrent?: () => void): Promise<void> {
  const ref = boardRef(graph);
  const withdrawn = () => {
    if (!assertCurrent) return false;
    try { assertCurrent(); return false; } catch { return true; }
  };
  for (let tries = 0; ; tries++) {
    if (withdrawn()) return;
    let node = runtime.boards.get(ref).nodes.find(one => one.id === nodeId);
    if (!node || ENDED.includes(node.state) || node.generation !== generation || node.assignee?.kind !== "session") return;
    // Its round is over, so the steps under this one that it planned, or a helper handed back to it, and did not finish are nobody's: an
    // unfinished one would hold this one open.
    for (const under of runtime.boards.get(ref).nodes) if (under.parent === nodeId && !ENDED.includes(under.state) && under.assignee?.kind === "session"
      && !stoodOn(under))
      await endStepAs(runtime, graph, under.id, under.generation, "cancelled", note, now, assertCurrent);
    try {
      if (type !== "completed" && !stoodOn(node)) {
        await letGoOfWaits(runtime, graph, nodeId, note, now, withdrawn);
        if (withdrawn()) return;
        node = nodeIn(runtime, graph, nodeId);
        // Handed to its own holder, it is the same step a generation on. A round that has begun on it meanwhile ends it itself.
        if (!node || ENDED.includes(node.state) || node.assignee?.kind !== "session" || stoodOn(node)) return;
        generation = node.generation;
      }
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
      // A step handed back to the work's session by a restart is ready again, and one that waited is left waiting: under way first, then ended.
      if (node.state === "ready" || type !== "completed" && node.state === "waiting") {
        if (withdrawn()) return;
        await runtime.boards.transition({ ref, nodeId, to: "running", scope: { node: nodeId, generation } });
      }
      if (withdrawn()) return;
      await runtime.boards.report({ ref, expectedVersion: runtime.boards.get(ref).version, nodeId, by: undefined, session: node.assignee, atMs: now(),
        note, to: type === "completed" ? "succeeded" : type === "failed" ? "failed" : "cancelled", scope: { node: nodeId, generation } });
      return;
    } catch (error) { if (!NOT_OURS.includes(codeOf(error)) || tries >= 2) throw error; }
  }
}

/** How a round of `session` ended, read back from its session after a restart; unknown while it has not ended. */
async function terminalStateOfRun(runtime: Runtime, session: ExactRef<"session">, run: ExactRef<"run">): Promise<TerminalRunState | undefined> {
  const opened = await runtime.sessions.open(session);
  const terminal = opened ? (await opened.terminalRuns()).find(one => one.id === run.id) : undefined;
  if (!opened || !terminal) return undefined;
  return (await opened.replay(terminal)).map(event => event.type).reverse().find(isTerminalEventType);
}

const stoodOn = (step: Node) => step.attempts.some(one => one.state === "running" || one.state === "dispatching");

const nodeIn = (runtime: Runtime, graph: string, id: string) => runtime.boards.get(boardRef(graph)).nodes.find(one => one.id === id);

/** Calls `then` once the runtime has settled what an ended round had of its step, which is a moment after that round is over: at once where it has, and with false where the board went meanwhile. */
function whenStepSettled(runtime: Runtime, graph: string, node: string, run: string, then: (there: boolean) => void): void {
  const live = () => nodeIn(runtime, graph, node)?.attempts.some(one => one.run?.id === run && (one.state === "running" || one.state === "dispatching"));
  if (!live()) return then(true);
  const off = runtime.boards.subscribe(event => {
    if (event.board !== graph || event.type !== "board-removed" && live()) return;
    off();
    then(event.type !== "board-removed");
  });
}

interface ReconcileContext {
  readonly runtime: Runtime;
  readonly index: SessionIndexStore;
  readonly boards: ConversationBoards;
  readonly now: () => number;
  readonly isWorkGraph: (graph: string) => Promise<boolean>;
  readonly view: (graph: string, node: Node) => AgentBoardCell;
  readonly failed: (error: unknown, graph: string, node: string) => void;
}

// At runtime startup only a session's own cells can be reconciled. A different session's
// settled attempt is evidence of execution, never authority to write into its owner's board.
async function reconcileWorkSteps({ runtime, index, boards, now, isWorkGraph, view, failed }: ReconcileContext, verify?: Parameters<NonNullable<AgentConversationBoardPort["reconcileDelegations"]>>[0]): Promise<void> {
  for (const ref of runtime.boards.refs()) {
    const owner = boards.owner(ref.id);
    if (owner?.kind !== "conversation") continue;
    const work = await isWorkGraph(ref.id).catch(() => false);
    for (const { id } of runtime.boards.get(ref).nodes) {
      const at = () => { const node = nodeIn(runtime, ref.id, id), last = node?.attempts.at(-1); return node && last?.run && !ENDED.includes(node.state) ? { node, last, run: last.run } : undefined; };
      const found = at();
      if (!found || id === ROOT || !work && !isPartStep(id)) continue;
      const { last, run } = found, delegated = last.session.id !== owner.session;
      if (delegated !== Boolean(verify)) continue;
      try {
        // A ready cell returned by the SDK can only follow this attempt by one generation.
        let check: (() => void) | undefined;
        if (verify) {
          const step = view(ref.id, found.node);
          if (step.parent !== ROOT && !isPartStep(step.node_id) || !(step.session_id === last.session.id && step.generation === last.generation || letGo(found.node, last)
            || step.session_id === owner.session && step.settled_session === last.session.id)) continue;
          check = await verify(ref.id, owner.session, step, { session_id: last.session.id, run_id: run.id });
          if (!check) continue;
        }
        const type = await terminalStateOfRun(runtime, last.session, run);
        if (!type) continue;
        if (verify && !await new Promise<boolean>(resolve => { whenStepSettled(runtime, ref.id, id, run.id, resolve); })) break;
        const node = at()?.node;
        if (!node || node.attempts.some(one => one.state === "running" || one.state === "dispatching") || node.attempts.at(-1)?.state !== "settled" || waitsOn(type, node)) continue;
        // Let go of after a round that ended well, it is being ended for another reason (`endStep`): that round does not say how.
        if (verify && type === "completed" && letGo(node, last)) continue;
        if (check && type !== "completed" && type !== "failed") {
          // Its round was told to stop, and the word of that is kept: the part is stopped, whoever said so (S-subtask-stop-record). Cut off by anything else (the
          // app closed, its project went to sleep, its plugin was updated), it did not get done.
          const { stop_intent, stop_category } = (await index.read(last.session.id))?.attempts.find(attempt => attempt.run_id === run.id) ?? {};
          check();
          await endStep(runtime, { taskboard_id: ref.id, node_id: node.id, note: tryUiText("workbench.agent-host.work.turn-ended", { state: type }) ?? `This turn ended: ${type}`,
            ...(stop_intent === "stopped" && stop_category === undefined ? {} : { failed: true as const }) }, now);
          continue;
        }
        await endStepAs(runtime, ref.id, node.id, node.generation, type, tryUiText("workbench.agent-host.work.turn-ended-reconciled", { state: type }) ?? `This turn ended: ${type} (recorded after restart)`, now, check);
      } catch (error) { failed(error, ref.id, id); }
    }
  }
}

/** The runtime's own closing ended this run; any other cancellation was somebody's (S-subtask-stop-record). */
async function cutOffByClosing(runtime: Runtime, session: ExactRef<"session">, run: ExactRef<"run">): Promise<boolean> {
  const opened = await runtime.sessions.open(session), terminal = opened ? (await opened.terminalRuns()).find(one => one.id === run.id) : undefined;
  return !!opened && !!terminal && (await opened.replay(terminal)).some(event => event.type === "cancelled" && event.reason === "shutdown");
}

/**
 * What a helper of the runtime's was at when the app closed. The runtime stops its round as it closes and hands its step back to the conversation that sent it off,
 * where it would read as under way with nobody at it. As with a part, being cut off is not being stopped: it did not get done. The deepest first, since a step
 * under one that ends has to have ended. A step a killed app left is the runtime's own to give back, and a helper that had not begun starts once there is room.
 */
async function endCutOffHelpers({ runtime, now, failed }: Pick<ReconcileContext, "runtime" | "now" | "failed">): Promise<void> {
  for (const child of [...runtime.subagents.list()].reverse()) {
    const { authority } = child;
    if (!authority || child.state !== "cancelled" || child.queued || child.unstartedRun === child.run.id) continue;
    const node = boardNode(runtime, authority.board.id, authority.node), last = node?.attempts.at(-1);
    if (!node || ENDED.includes(node.state) || node.assignee?.kind !== "session" || node.assignee.id !== child.parentSession.id
      || last?.run?.id !== child.run.id || last.state !== "settled" || node.generation !== last.generation + 1) continue;
    try {
      if (!await cutOffByClosing(runtime, child.runSession ?? child.session, child.run)) continue;
      await endStep(runtime, { taskboard_id: authority.board.id, node_id: node.id, failed: true,
        note: tryUiText("workbench.agent-host.work.turn-ended-reconciled", { state: "cancelled" }) ?? "This turn ended: cancelled (recorded after restart)" }, now);
    } catch (error) { failed(error, authority.board.id, node.id); }
  }
}

function buildWorkHandoutsPort(runtime: Runtime, index: SessionIndexStore, boards: ConversationBoards): AgentConversationBoardPort["handouts"] {
  return {
    ...index.handouts,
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
    },
  };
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
  /** A board is a work's graph when it is a conversation's board whose root cell that conversation holds. */
  const isWorkGraph = async (graph: string) => {
    const owner = boards.owner(graph);
    return owner?.kind === "conversation" && runtime.boards.get(boardRef(graph)).nodes.some(node => isWorkRoot(node, owner.session));
  };
  /** What could not be written, as the diagnostics page lists it: the step is ended when the Host next starts. */
  const stepFailures: Array<{ kind: string; code: string | null; detail: string | null }> = [];
  const failed = (error: unknown, graph: string, node: string) => {
    stepFailures.push({ kind: "work-graph-step-end-failed", code: typeof codeOf(error) === "string" ? codeOf(error) as string : null,
      detail: `step "${node}" of work graph ${graph}: ${(error instanceof Error ? error.message : String(error))}` });
    stepFailures.splice(0, Math.max(0, stepFailures.length - 50));
  };
  const waits = createWorkWaits(runtime, ROOT, again, index, roundsTogether(runtime, index.handouts), unwoken), jobs = createWorkJobs(runtime, ROOT, isWorkGraph);
  const view = (graph: string, node: Node): AgentBoardCell => {
    const last = node.reports.at(-1), job = jobs.view(graph, node), attempt = node.attempts.at(-1);
    return { node_id: node.id, generation: node.generation, ...(attempt?.run ? { attempt_run: attempt.run.id } : {}),
      ...(attempt?.state === "settled" && node.generation === attempt.generation + 1 ? { settled_session: attempt.session.id } : {}), ...(node.attempts.length ? { attempted: true as const } : {}),
      ...(node.parent ? { parent: node.parent } : {}), title: node.title, state: node.state,
      ...(node.assignee?.kind === "session" ? { session_id: node.assignee.id } : {}),
      ...(ENDED.includes(node.state) && last?.human ? { ended_by_person: { at: new Date(last.atMs).toISOString(), note: last.note } } : {}),
      ...(node.endedAtMs === undefined ? {} : { ended_at: new Date(node.endedAtMs).toISOString() }),
      ...(node.continuation ? { continuation: { request_key: node.continuation.requestKey, state: node.continuation.state } } : {}),
      ...(job ? { job } : {}) };
  };
  const reconcileCtx: ReconcileContext = { runtime, index, boards, now, isWorkGraph, view, failed };
  const port: AgentConversationBoardPort = {
    handouts: buildWorkHandoutsPort(runtime, index, boards),
    async reconcileDelegations(verify) {
      await reconcileWorkSteps(reconcileCtx, verify);
      for (const ref of runtime.boards.refs()) waits.look(ref.id);
    },
    async open(input) {
      const ref = await boards.open(input.session_id);
      await placeWorkStep(runtime, ref, await sessionOf(input.session_id), { id: ROOT, title: input.title });
      return { taskboard_id: ref.id };
    },
    async add(input) {
      const ref = boardRef(input.taskboard_id);
      const add = async () => placeWorkStep(runtime, ref, await sessionOf(input.session_id), { id: input.node_id, title: input.title, ...(input.under === null ? {} : { parent: input.under ?? ROOT }) });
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
      const end = () => void isWorkGraph(at.board.id).then(work => work || isPartStep(at.node) ? endStepAs(runtime, at.board.id, at.node, at.generation, type, tryUiText("workbench.agent-host.work.turn-ended", { state: type }) ?? `This turn ended: ${type}`, now, assertCurrent) : undefined)
        .catch(error => { if (!NOT_OURS.includes(codeOf(error))) failed(error, at.board.id, at.node); });
      const decide = () => { if (!waitsOn(type, step())) end(); };
      // The runtime arms the wait for what the round's helpers bring right before it settles the attempt, after a round that failed too: only then is it known.
      if (!runtime.subagents.list().some(child => child.authority?.board.id === at.board.id && child.parentSession.id === step()?.assignee?.id)) return decide();
      whenStepSettled(runtime, at.board.id, at.node, run.id, there => { if (there) decide(); });
    },
    async reconcile() { await endCutOffHelpers(reconcileCtx); await reconcileWorkSteps(reconcileCtx); },
  };
}
