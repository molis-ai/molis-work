import type { Runtime } from "@prologue/sdk";
import type { AgentDoneCheck } from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import type { AgentGoal, AgentGoalInput, AgentGoalRules } from "@molis-ai/molis-work-contracts/services/agent-conversations";
import { fillPrompt } from "@molis-ai/molis-work-service-prompts";
import { GOAL_ANY_FILE, GOAL_CHECK, GOAL_COMMANDS, GOAL_FILES, OWN_STEPS, OWN_STEPS_CHECK } from "../run-prompts.js";

/*
 * A conversation's goal as the runtime keeps it: what it is set as and read back from. Whether it is reached is judged against the board
 * (`prologue-board-view.ts`); a session opened again needs only what is here.
 */

type Board = ReturnType<Runtime["boards"]["get"]>;

type Session = NonNullable<Awaited<ReturnType<Runtime["sessions"]["open"]>>>;

type Objective = NonNullable<Awaited<ReturnType<Session["objective"]>>>;

/** The one check every conversation goal closes on; the runtime finds it by this id again after a restart. */
export const GOAL_VERIFIER = "molis.conversation-goal";

/**
 * Kept with the runtime's objective: the task that measures the goal, or the tasks already on the board when it was set, which do not, and
 * when it was set, and what else the plugin holds its goals to: `files` written since (an empty list: any), `checks` run in the round that reaches it.
 * `own`: nobody set a goal, and the objective only keeps the AI at the steps it listed itself; `plan` names the plan this round executes.
 */
export interface GoalScope { readonly task?: string; readonly before?: readonly string[]; readonly set_at?: string; readonly files?: readonly string[]; readonly checks?: readonly AgentDoneCheck[];
  readonly own?: true; readonly plan?: string }

const scopeOf = (objective: Objective): GoalScope => {
  const condition = objective.conditions.find(one => one.kind === "verifier" && one.verifierId === GOAL_VERIFIER);
  return (condition?.kind === "verifier" && condition.params as GoalScope | undefined) || {};
};

/** The goal as it stands; one the person closed is none, and neither is the AI being kept at its own steps. */
export function goalOf(objective: Objective | undefined): AgentGoal | undefined {
  if (!objective || objective.state === "closed") return undefined;
  const { task, own } = scopeOf(objective);
  if (own) return undefined;
  return { description: objective.description, ...(task ? { task_id: task } : {}), state: objective.state };
}

const commandLine = ({ command, args = [] }: AgentDoneCheck) => [command, ...args].join(" ");

/** Set again in the same words, the goal is taken up where it stands: the tasks already opened and the files already written for it still count. */
export function goalObjective(goal: AgentGoalInput, board: Board, held: Objective | undefined, { changed_files, checks_passed: checks, stuck_after }: AgentGoalRules = {}): Parameters<Session["setObjective"]>[0] {
  const { before, set_at = new Date().toISOString() } = held?.description === goal.description && goalOf(held) ? scopeOf(held) : {};
  const files = changed_files && (changed_files.paths ?? []);
  // What the runtime tells the round is still missing names everything it is held to.
  const label = [GOAL_CHECK.body, ...(files ? [files.length ? fillPrompt(GOAL_FILES.body, { paths: files.join(", ") }) : GOAL_ANY_FILE.body] : []),
    ...(checks ? [fillPrompt(GOAL_COMMANDS.body, { commands: checks.map(commandLine).join(", ") })] : [])].join("; ");
  return { description: goal.description, ...(stuck_after === undefined ? {} : { maxStalledTurns: stuck_after }), conditions: [{ kind: "verifier", verifierId: GOAL_VERIFIER, label,
    params: { ...(goal.task_id ? { task: goal.task_id } : { before: [...before ?? board.nodes.map(node => node.id)] }), set_at, ...(files ? { files: [...files] } : {}),
      ...(checks ? { checks: checks.map(({ command, args }) => ({ command, args: [...args ?? []] })) } : {}) } }] };
}

/**
 * What a round is kept to as it starts (115-2A): the person's goal while it has one to reach, taken up again if it had stalled, else the
 * steps the AI lists itself. `undefined`: the session holds that already, with nothing counted against it. A round that cannot report on
 * a step now (`reports`) could never finish one, so it is kept to none, and what an earlier round left held is closed.
 */
export function roundObjective(held: Objective | undefined, plan: string | undefined, reports: boolean, stuckAfter?: number): Parameters<Session["setObjective"]>[0] | "close" | undefined {
  const { own, plan: at } = held ? scopeOf(held) : {};
  if (held && !own && held.state === "open") return undefined;
  if (held && !own && held.state === "stalled") return { description: held.description, conditions: held.conditions, maxStalledTurns: held.maxStalledTurns };
  if (!reports) return held?.state === "open" ? "close" : undefined;
  if (held?.state === "open" && at === plan && held.stalledTurns === 0) return undefined;
  return { description: OWN_STEPS.body, ...(stuckAfter === undefined ? {} : { maxStalledTurns: stuckAfter }), conditions: [{ kind: "verifier", verifierId: GOAL_VERIFIER, label: OWN_STEPS_CHECK.body,
    params: { own: true, ...(plan ? { plan } : {}) } }] };
}

/** Keeps a round to what `roundObjective` says, once, as it starts. While something it waits for is open the runtime presses it to nothing. */
export async function keepToSteps(session: Session, plan: string | undefined, reports: boolean, stuckAfter?: number): Promise<void> {
  const objective = roundObjective(await session.objective(), plan, reports, stuckAfter);
  if (objective === "close") await session.closeObjective();
  else if (objective) await session.setObjective(objective);
}
