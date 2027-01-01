import type { Runtime } from "@prologue/sdk";
import { isPartStep } from "../dispatch/parts.js";
import { followedOf } from "./prologue-followed-cell.js";
import { WORK_STEP } from "@molis-ai/molis-work-contracts/services/agent-collaboration";

/*
 * What a step of a conversation's board is, read off the board alone: whose it is, what it stands for, and where it comes.
 */

export type Board = ReturnType<Runtime["boards"]["get"]>;

export type Node = Board["nodes"][number];

export const JOB = "job.";

/** A step the Host keeps for work an action started that goes on by itself: its owner ends it, and no round has anything to do on it. */
export const isJobStep = (node: Pick<Node, "id">) => node.id.startsWith(JOB);

/** The work's own step: its rounds stand on it while the work goes on. */
export const ROOT = WORK_STEP;

export const ENDED: readonly string[] = ["succeeded", "failed", "cancelled"];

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
  || handedOver(node, board) || isJobStep(node) || node.id.startsWith("queue-");

/** A step put in the place of another that stayed after all, because someone had taken it up: it still waits for that one, nothing was put in its own place, and nobody reads of it. */
export const neverStood = (board: Board, node: Node) => node.state === "cancelled" && node.from?.board === board.ref.id && node.dependsOn.includes(node.from.node)
  && !board.nodes.some(one => one.from?.board === board.ref.id && one.from.node === node.id);

/** Whether a round was told to stop, by the word kept with it: a stop of the Host's own says why it was. */
export const toldToStop = ({ stop_intent, stop_category }: { readonly stop_intent?: string; readonly stop_category?: string }) => stop_intent === "stopped" && stop_category === undefined;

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
