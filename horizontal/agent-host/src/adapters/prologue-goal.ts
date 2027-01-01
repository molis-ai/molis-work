import type { Runtime } from "@prologue/sdk";
import type { AgentDoneCheck } from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import type { AgentGoal, AgentGoalInput, AgentGoalRules } from "@molis-ai/molis-work-contracts/services/agent-conversations";
import type { AgentBoardDoneWhen } from "@molis-ai/molis-work-contracts/services/agent-host";
import { fillPrompt } from "@molis-ai/molis-work-service-prompts";
import { GOAL_ANY_FILE, GOAL_CHECK, GOAL_COMMANDS, GOAL_FILES, OWN_STEPS, OWN_STEPS_CHECK, WHOLE_GOAL, WHOLE_GOAL_CHECK, hostNote } from "../run-prompts.js";
import { isPartStep, partOfStep, personsOwn } from "../dispatch/parts.js";
import { followedOf } from "./prologue-followed-cell.js";
import { boardOrder, ENDED, handedOver, isWorkRoot, toldToStop, type Board, type Node } from "./prologue-board-nodes.js";
import type { SessionIndexStore } from "./prologue-session-index.js";

/*
 * A conversation's goal as the runtime keeps it: what it is set as and read back from. Whether it is reached is judged against the board
 * (`prologue-board-view.ts`); a session opened again needs only what is here.
 */

type Session = NonNullable<Awaited<ReturnType<Runtime["sessions"]["open"]>>>;

type Objective = NonNullable<Awaited<ReturnType<Session["objective"]>>>;

/** The one check every conversation goal closes on; the runtime finds it by this id again after a restart. */
export const GOAL_VERIFIER = "molis.conversation-goal";

/**
 * Kept with the runtime's objective: the task that measures the goal, or the tasks already on the board when it was set, which do not, and
 * when it was set, and what else the plugin holds its goals to: `files` written since (an empty list: any), `checks` run in the round that reaches it.
 * `with_open_steps`: the whole board measures it but for what had ended by `set_at`, so no list of what was there is kept.
 * `own`: nobody set a goal, and the objective only keeps the AI at the steps it listed itself; `plan` names the plan this round executes.
 * `no_steps`: this round cannot report on a step, so it is pressed to none; what it changed is looked at before it ends all the same.
 */
export interface GoalScope { readonly task?: string; readonly before?: readonly string[]; readonly with_open_steps?: true; readonly set_at?: string; readonly files?: readonly string[]; readonly checks?: readonly AgentDoneCheck[];
  readonly own?: true; readonly plan?: string; readonly no_steps?: true }

const scopeOf = (objective: Objective): GoalScope => {
  const condition = objective.conditions.find(one => one.kind === "verifier" && one.verifierId === GOAL_VERIFIER);
  return (condition?.kind === "verifier" && condition.params as GoalScope | undefined) || {};
};

/** What the goal is held to as the runtime says it, and since when; `undefined`: nobody set one, or it is over. */
export function goalNeeds(objective: Objective | undefined): { readonly needs: string; readonly set_at: string } | undefined {
  const condition = objective?.conditions.find(one => one.kind === "verifier" && one.verifierId === GOAL_VERIFIER);
  if (goalOf(objective)?.state !== "open" || condition?.kind !== "verifier") return undefined;
  return { needs: condition.label ?? GOAL_CHECK.body, set_at: scopeOf(objective!).set_at ?? "" };
}

/** The goal as it stands; one the person closed is none, and neither is the AI being kept at its own steps. */
export function goalOf(objective: Objective | undefined): AgentGoal | undefined {
  if (!objective || objective.state === "closed") return undefined;
  const { task, own, with_open_steps } = scopeOf(objective);
  if (own) return undefined;
  return { description: objective.description, ...(task ? { task_id: task } : {}), ...(with_open_steps ? { with_open_steps } : {}), state: objective.state };
}

/** Where the tasks a goal of the whole board is measured by stand. */
export interface WholeGoal {
  readonly done: number; readonly total: number; readonly open: Node[]; readonly cancelled: Node[];
  /**
   * With every task over, whether somebody stands for the result: the person, who ended the last one themselves, or the conversation, in a round that
   * ended by itself (`run`: that is still on, and ends now). What others brought counts once the conversation took up a task of its own after the last
   * of it was there, and finished that: that a part ended says only that whoever did it stopped.
   */
  checked(run?: string): boolean;
}

/**
 * The tasks a goal of the whole board (`with_open_steps`) is measured by, and how far they are: the board's own, each as one thing. What
 * stands under one is how it is done, and says nothing of whether it was. A round the person had with a part themselves is theirs. One that
 * failed is still wanted until it is put down, or the conversation sent the same part on and that began.
 */
export function wholeGoal(board: Board, { set_at = "" }: GoalScope, session: string): WholeGoal {
  const since = Date.parse(set_at), byId = new Map(board.nodes.map(node => [node.id, node])), over = (node: Node) => ENDED.includes(node.state);
  // One that failed only because what it waits for did carries no time of its own.
  const endedAt = (node: Node): number => node.endedAtMs ?? Math.max(0, ...node.dependsOn.map(id => { const before = byId.get(id); return before?.state === "failed" ? endedAt(before) : 0; }));
  const top = (node: Node) => { const above = node.parent ? byId.get(node.parent) : undefined; return !above || isWorkRoot(above, session); };
  const within = boardOrder(board).filter(node => top(node) && !followedOf(node) && !isWorkRoot(node, session) && !handedOver(node, board.ref.id) && !personsOwn({ node_id: node.id })
    && !(over(node) && endedAt(node) <= since));
  const sentOn = (node: Node) => { const part = partOfStep(node.id); return part !== undefined
    && board.nodes.slice(board.nodes.indexOf(node) + 1).some(one => partOfStep(one.id) === part && !personsOwn({ node_id: one.id }) && (!over(one) || one.attempts.length > 0)); };
  const done = within.filter(node => node.state === "succeeded"), open = within.filter(node => !over(node) || node.state === "failed" && !node.abandoned && !sentOn(node));
  const replaced = new Set(board.nodes.flatMap(node => node.from?.board === board.ref.id ? [node.from.node] : []));
  const word = (node: Node) => node.reports.at(-1), latest = (nodes: readonly Node[]) => nodes.reduce<Node | undefined>((before, node) => before && endedAt(before) > endedAt(node) ? before : node, undefined);
  const theirs = done.filter(node => isPartStep(node.id) || (word(node)?.session ?? node.attempts.at(-1)?.session ?? { id: session }).id !== session), brought = Math.max(0, ...theirs.map(endedAt));
  // A task is taken up by the report before the one that ends it.
  const own = done.filter(node => !theirs.includes(node)), takenUp = (node: Node) => (node.reports.at(-2) ?? word(node))?.atMs ?? node.attempts.at(-1)?.startedAtMs ?? 0;
  const finishedIn = (node: Node) => word(node)?.madeIn?.run ?? node.attempts.at(-1)?.run?.id;
  // Finished in a round that is still on, was stopped or was cut off, the last task may not have been meant as the last.
  const left = (run: string) => board.nodes.some(node => node.attempts.some(attempt => attempt.run?.id === run && (attempt.state !== "settled" || attempt.reason !== undefined)));
  return { done: done.length, total: done.length + open.length, open, cancelled: within.filter(node => node.state === "cancelled" && (node.attempts.length || isPartStep(node.id)) && !replaced.has(node.id)),
    checked(run) {
      const last = latest(done), mine = latest(own);
      const settled = (node: Node) => { const by = finishedIn(node); return by === undefined || by === run || !left(by); };
      return last !== undefined && word(last)?.human !== undefined
        || mine !== undefined && settled(mine) && own.some(node => takenUp(node) >= brought && settled(node));
    } };
}

/**
 * The steps the person stopped. What they said on the board is there. The step of a part whose round they stopped says only that it was stopped
 * (`S-subtask-stop-record`): it is theirs by the word kept with that round, unless the conversation stopped the part itself.
 */
export async function stoppedByThem(board: Board, session: string, index: Pick<SessionIndexStore, "read" | "handouts">): Promise<ReadonlySet<string>> {
  await index.handouts.load(session);
  const own = new Set(index.handouts.of(session).flatMap(one => one.stopped ?? [])), stopped = new Set<string>();
  for (const node of board.nodes) if (node.state === "cancelled") {
    const last = node.reports.at(-1), at = node.attempts.at(-1);
    if (last?.human || isPartStep(node.id) && !own.has(node.id) && !last?.madeIn && at?.run
      && toldToStop((await index.read(at.session.id))?.attempts.find(attempt => attempt.run_id === at.run!.id) ?? {})) stopped.add(node.id);
  }
  return stopped;
}

const standsAt = (goal: AgentGoal, { done, open, checked }: WholeGoal): AgentBoardDoneWhen["state"] =>
  open.length ? goal.state === "stalled" ? "stalled" : "open" : !done ? goal.state : checked() ? "met" : "unchecked";

/** Where a goal of the whole board stands now, whatever the last round made of it. `undefined`: this conversation has none. */
export async function boardGoal(objective: Objective | undefined, board: Board, session: string, index: Pick<SessionIndexStore, "read" | "handouts">): Promise<AgentBoardDoneWhen | undefined> {
  const goal = goalOf(objective);
  if (!goal?.with_open_steps) return undefined;
  const at = wholeGoal(board, scopeOf(objective!), session), stopped = at.cancelled.length ? await stoppedByThem(board, session, index) : undefined;
  return { description: goal.description, state: standsAt(goal, at), done: at.done, total: at.total, open: at.open.map(node => node.id), stopped: at.cancelled.filter(node => stopped!.has(node.id)).length };
}

/**
 * A conversation ends with steps its goal still needs: they are cancelled with it, by nobody's word on the work. What is left on the board
 * would read as reached, so the goal is measured from here on, and the next round first compares the work with the person's words.
 */
export const measuredFromHere = (held: Objective): Parameters<Session["setObjective"]>[0] => ({ description: held.description, maxStalledTurns: held.maxStalledTurns,
  conditions: held.conditions.map(one => one.kind === "verifier" && one.verifierId === GOAL_VERIFIER ? { ...one, params: { ...one.params as object, set_at: new Date().toISOString() } } : one) });

const commandLine = ({ command, args = [] }: AgentDoneCheck) => [command, ...args].join(" ");

/** What a round is told of a goal the whole board measures; `null`: the person took it away. */
export const wholeGoalNote = (goal: AgentBoardDoneWhen | null) => hostNote(WHOLE_GOAL, { source: "goal", ...(goal
  ? { goal: goal.description, state: goal.state === "met" || goal.state === "unchecked" ? goal.state : "open", done: goal.done, total: goal.total, stopped: goal.stopped } : { goal: null }) });

/**
 * Set again in the same words, the goal is taken up where it stands: the tasks already opened and the files already written for it still
 * count. A goal of the whole board is taken up so in other words too, until it is reached.
 */
export function goalObjective(goal: AgentGoalInput, board: Board, session: string, held: Objective | undefined, { changed_files, checks_passed: checks, stuck_after, wants }: AgentGoalRules = {}): Parameters<Session["setObjective"]>[0] {
  const whole = goal.with_open_steps, before_it = goalOf(held);
  const goesOn = whole ? before_it?.with_open_steps && standsAt(before_it, wholeGoal(board, scopeOf(held!), session)) !== "met" : held?.description === goal.description && goalOf(held);
  const { before, set_at = new Date().toISOString() } = goesOn ? scopeOf(held!) : {};
  const files = changed_files && (changed_files.paths ?? []);
  // What the runtime tells the round is still missing names everything it is held to.
  const label = [whole ? WHOLE_GOAL_CHECK.body : GOAL_CHECK.body, ...(files ? [files.length ? fillPrompt(GOAL_FILES.body, { paths: files.join(", ") }) : GOAL_ANY_FILE.body] : []),
    ...(checks ? [fillPrompt(GOAL_COMMANDS.body, { commands: checks.map(commandLine).join(", ") })] : []), ...(wants ? [wants] : [])].join("; ");
  return { description: goal.description, ...(stuck_after === undefined ? {} : { maxStalledTurns: stuck_after }), conditions: [{ kind: "verifier", verifierId: GOAL_VERIFIER, label,
    params: { ...(whole ? { with_open_steps: true } : goal.task_id ? { task: goal.task_id } : { before: [...before ?? board.nodes.map(node => node.id)] }), set_at, ...(files ? { files: [...files] } : {}),
      ...(checks ? { checks: checks.map(({ command, args }) => ({ command, args: [...args ?? []] })) } : {}) } }] };
}

/**
 * What a round is kept to as it starts (115-2A): the person's goal while it has one to reach, taken up again if it had stalled, else the
 * steps the AI lists itself. A goal of the whole board stays once reached: what the round adds opens it again. `undefined`: the session holds that already, with nothing counted against it. A round that cannot report on
 * a step now (`reports`) could never finish one, so it is kept to none (`no_steps`).
 */
export function roundObjective(held: Objective | undefined, plan: string | undefined, reports: boolean, stuckAfter?: number): Parameters<Session["setObjective"]>[0] | undefined {
  const { own, plan: at, with_open_steps, no_steps } = held ? scopeOf(held) : {};
  if (held && !own && held.state === "open") return undefined;
  if (held && !own && (held.state === "stalled" || with_open_steps && held.state === "met")) return { description: held.description, conditions: held.conditions, maxStalledTurns: held.maxStalledTurns };
  if (held?.state === "open" && at === plan && !no_steps === reports && held.stalledTurns === 0) return undefined;
  return { description: OWN_STEPS.body, ...(stuckAfter === undefined ? {} : { maxStalledTurns: stuckAfter }), conditions: [{ kind: "verifier", verifierId: GOAL_VERIFIER, label: OWN_STEPS_CHECK.body,
    params: { own: true, ...(plan ? { plan } : {}), ...(reports ? {} : { no_steps: true }) } }] };
}

/** Keeps a round to what `roundObjective` says, once, as it starts. While something it waits for is open the runtime presses it to nothing. */
export async function keepToSteps(session: Session, plan: string | undefined, reports: boolean, stuckAfter?: number): Promise<void> {
  const objective = roundObjective(await session.objective(), plan, reports, stuckAfter);
  if (objective) await session.setObjective(objective);
}
