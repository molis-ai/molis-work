import type { Runtime } from "@prologue/sdk";
import type { AgentConversationState, AgentGoal, AgentGoalCheckInput, AgentGoalCheckResult, AgentGoalInput } from "@molis-ai/molis-work-contracts/services/agent-conversations";
import { GOAL_CHECK } from "../coordination-prompts.js";
import { ENDED_CELL } from "./prologue-conversation-board.js";

type Board = ReturnType<Runtime["boards"]["get"]>;
type Node = Board["nodes"][number];
type Session = NonNullable<Awaited<ReturnType<Runtime["sessions"]["open"]>>>;
type Objective = NonNullable<Awaited<ReturnType<Session["objective"]>>>;
type Verifier = NonNullable<NonNullable<Parameters<typeof import("@prologue/sdk").createRuntime>[0]["objectiveVerifiers"]>[string]>;

/** The one check every conversation goal closes on; the runtime finds it by this id again after a restart. */
export const GOAL_VERIFIER = "molis.conversation-goal";

/** A round's own check of its goal: the plugin's `goal_verifier_action`, called with the round's grant. */
export type GoalCheck = (input: AgentGoalCheckInput, signal: AbortSignal) => Promise<AgentGoalCheckResult>;

/** Kept with the runtime's objective: the task that measures the goal, or the tasks already on the board when it was set, which do not. */
interface GoalScope { readonly task?: string; readonly before?: readonly string[] }
const scopeOf = (objective: Objective): GoalScope => {
  const condition = objective.conditions.find(one => one.kind === "verifier" && one.verifierId === GOAL_VERIFIER);
  return (condition?.kind === "verifier" && condition.params as GoalScope | undefined) || {};
};

/** The goal as it stands; one the person closed is none. */
export function goalOf(objective: Objective | undefined): AgentGoal | undefined {
  if (!objective || objective.state === "closed") return undefined;
  const { task } = scopeOf(objective);
  return { description: objective.description, ...(task ? { task_id: task } : {}), state: objective.state };
}

/** Set again in the same words, the goal is taken up where it stands: the tasks already opened for it still count. */
export function goalObjective(goal: AgentGoalInput, board: Board, held: Objective | undefined): Parameters<Session["setObjective"]>[0] {
  const before = held?.description === goal.description && goalOf(held) ? scopeOf(held).before : undefined;
  return { description: goal.description, conditions: [{ kind: "verifier", verifierId: GOAL_VERIFIER, label: GOAL_CHECK.body,
    params: goal.task_id ? { task: goal.task_id } : { before: before ?? board.nodes.map(node => node.id) } }] };
}

/**
 * Where the goal's tasks stand. A task holding others is judged by them, as progress is counted everywhere else; a task another
 * conversation handed over is that conversation's. `undefined`: no task was opened for the goal.
 */
export function goalStanding(board: Board, scope: GoalScope, session: string): AgentGoalCheckResult["status"] | undefined {
  const byId = new Map(board.nodes.map(node => [node.id, node]));
  const within = (node: Node) => {
    if (!scope.task) return !node.from && !scope.before?.includes(node.id);
    for (let at: Node | undefined = node; at; at = at.parent ? byId.get(at.parent) : undefined) if (at.id === scope.task) return true;
    return false;
  };
  const parents = new Set(board.nodes.map(node => node.parent));
  const tasks = board.nodes.filter(node => within(node) && !parents.has(node.id));
  const open = tasks.filter(node => !ENDED_CELL.includes(node.state) || node.state === "failed" && !node.abandoned);
  if (!open.length) return tasks.some(node => node.state === "succeeded") ? "met" : undefined;
  const mine = ({ assignee }: Node) => !assignee || assignee.kind === "character" || assignee.kind === "session" && assignee.id === session;
  // What is left waits for the person, a sub-task, another conversation or a condition outside: the round may end, the goal stays open.
  return open.some(node => node.state === "failed" || mine(node) && (node.state === "ready" || node.state === "running")) ? "continue" : "park";
}

export function goalVerifier(deps: {
  readBoard(session: string): Promise<Board>;
  readView(session: string): Promise<AgentGoalCheckInput["board"]>;
  readGoal(session: string): Promise<AgentConversationState["goal"]>;
  check(run: string): GoalCheck | undefined;
  /** The person did not let this round start its next step. */
  held(run: string): boolean;
  runtimeId: string;
}): Verifier {
  return async ({ session, run, params, signal, board }) => {
    if (deps.held(run.id)) return { status: "park" };
    const check = deps.check(run.id);
    // A round off the board opens no task for the goal: only the plugin's own check can say more, and without one the goal waits.
    if (!board && !check) return { status: "park" };
    const standing = board ? goalStanding(await deps.readBoard(session.id), (params ?? {}) as GoalScope, session.id) : undefined;
    // The plugin is asked last: only once nothing of the goal is left to do on the board.
    if (!check || standing === "continue" || standing === "park") return { status: standing ?? "continue" };
    const goal = await deps.readGoal(session.id);
    if (!goal) return { status: "park" };
    const { state: _state, ...input } = goal;
    const answer = await check({ session: { runtime_id: deps.runtimeId, session_id: session.id }, run_id: run.id, goal: input, board: await deps.readView(session.id) }, signal);
    return { status: answer.status };
  };
}
