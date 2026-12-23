import type { Runtime } from "@prologue/sdk";
import type { AgentBoardHolder, AgentBoardTask, AgentBoardTaskState, AgentConversationBoardView } from "@molis-ai/molis-work-contracts/services/agent-host";
import { EXTERNAL_SESSION_SURFACE } from "@molis-ai/molis-work-contracts/services/sessions";
import { ENDED_CELL, type ConversationBoards } from "./prologue-conversation-board.js";
import { followedOf, followedState } from "./prologue-followed-cell.js";
import { followedSessionsPort } from "./prologue-followed-sessions.js";
import { followedJobOf, isWorkRoot } from "./prologue-work-graphs.js";
import type { SessionIndexStore } from "./prologue-session-index.js";
import type { AgentConversationState, AgentGoal, AgentGoalCheckInput, AgentGoalCheckResult, AgentGoalInput } from "@molis-ai/molis-work-contracts/services/agent-conversations";
import { GOAL_CHECK } from "../run-prompts.js";

type Board = ReturnType<Runtime["boards"]["get"]>;

type Node = Board["nodes"][number];

/**
 * Where a task stands for the person, from the board alone (91-2T). A step that waits on something (its subtasks, a command, a
 * wait it armed) is still under way. Only a step the board stopped for a person, or one a person holds, is the person's; a step
 * whose round a person stopped is held. A question or approval inside a running round makes it the person's too, which the
 * adapter adds from the round's own record.
 */
function stateOf(node: Node): AgentBoardTaskState {
  if (node.assignee?.kind === "human" && !ENDED_CELL.includes(node.state)) return "waiting";
  if (node.continuation?.state === "blocked") return "held";
  switch (node.state) {
    case "not-started": case "ready": return "queued";
    case "running": case "waiting": return "running";
    case "blocked": return "waiting";
    case "needs-reconciliation": return "checking";
    case "succeeded": return "done";
    case "failed": return "failed";
    default: return "skipped";
  }
}

/** A subtask's title: its key is its parent's name, a dot, then the title it was opened with. */
export const subtaskTitle = (child: { readonly key: string }) => child.key.slice(child.key.indexOf(".") + 1);

/** The board as a person reads it: only what the board says, with each holder placed relative to this conversation. */
export function conversationBoardView(runtime: Runtime, board: Board, session: string, others: ReadonlyMap<string, { readonly plugin?: string; readonly own: boolean }>,
  sessionOf: (board: string) => string | undefined, unconfirmed?: WeakSet<import("@prologue/sdk").SubagentHandle>): AgentConversationBoardView {
  const subtasks = runtime.subagents.list();
  const holderOf = (node: Node): AgentBoardHolder | undefined => {
    const who = node.assignee;
    if (!who) return undefined;
    const followed = followedOf(node);
    if (followed) return { kind: "external", ...followed, open: { surface: EXTERNAL_SESSION_SURFACE, id: followed.session_key } };
    if (who.kind === "human") return { kind: "person", actor_id: who.id };
    if (who.kind === "character") return { kind: "role", character_id: who.id };
    const other = others.get(who.id);
    if (who.id === session || other?.own) return { kind: "session", relation: "self", session_id: who.id };
    const child = subtasks.find(one => one.session.id === who.id);
    if (child) return { kind: "session", relation: "subtask", session_id: who.id, subagent_id: child.ref.id, title: subtaskTitle(child) };
    return { kind: "session", relation: "conversation", session_id: who.id, ...(other?.plugin ? { plugin_id: other.plugin } : {}) };
  };
  const root = board.nodes.find(node => isWorkRoot(node, session));
  const idle = root !== undefined && root.state !== "waiting" && !root.attempts.some(attempt => attempt.state === "running" || attempt.state === "dispatching");
  const shown = board.nodes.filter(node => node !== root && (!followedOf(node) || followedState(node)));
  const tasks = shown.map((node): AgentBoardTask => {
    const tries = node.attempts.filter(attempt => attempt.generation === node.generation), latest = tries.at(-1), holder = holderOf(node);
    const receipts = latest?.receipts ?? [];
    const commands = receipts.flatMap(receipt => receipt.kind === "command" ? [receipt.commandId] : []);
    const checkpoints = receipts.flatMap(receipt => receipt.kind === "file" ? [receipt.checkpointId] : []);
    const from = node.from && sessionOf(node.from.board);
    // The SDK increments generation on handback. A child that finished its
    // run without reporting the step no longer owns it. Only its exact retained
    // authority can link back to that conversation, never its task name/key.
    const bound = holder?.kind === "session" && subtasks.find(child =>
      child.parentSession.id === session && child.authority?.board.id === board.ref.id
      && child.authority.node === node.id && child.authority.generation === node.generation
      && (holder.relation === "subtask" ? child.session.id === holder.session_id : !latest && holder.relation === "self"));
    const returned = bound && holder?.kind === "session" && holder.relation === "self" && bound;
    const queued = bound && bound.queued && bound;
    const job = followedJobOf(runtime, board.ref.id, node);
    // A stopped sub-task gives its step back as "running" to the conversation; until that takes it up, nobody is doing it. Neither is
    // anybody doing a step of the work's own, planned or given back, that is still running once the work's round is over.
    const stopped = node.state === "running" && !latest && (returned && returned.state === "cancelled"
      || idle && node.parent === root!.id && holder?.kind === "session" && holder.relation === "self");
    return {
      id: node.id, generation: node.generation, title: node.title, title_from: node.addedIn?.modelCall ? "ai" : "host",
      state: followedOf(node) ? followedState(node)! : queued ? (unconfirmed?.has(queued) ? "checking" : "queued") : stopped ? "held" : stateOf(node),
      ...(node.parent && node.parent !== root?.id ? { parent: node.parent } : {}),
      ...(node.dependsOn.length ? { after: [...node.dependsOn] } : {}),
      ...(job ? { job, holder: { kind: "job" as const, plugin_id: job.action.provider_id } } : holder ? { holder } : {}),
      ...(returned ? { returned_by: { subagent_id: returned.ref.id, session_id: returned.session.id } } : {}),
      ...(from ? { handed_from: { session_id: from, task_id: node.from!.node } } : {}),
      ...(latest ? { attempt: { session_id: latest.session.id, ...(latest.run ? { run_id: latest.run.id } : {}), commands, checkpoints } } : {}),
      ...(tries[0] ? { started_at_ms: tries[0].startedAtMs } : {}),
      ...(node.endedAtMs !== undefined ? { ended_at_ms: node.endedAtMs } : {}),
    };
  });
  return { session_id: session, version: board.version, tasks };
}

/**
 * Each conversation's board, read by its session: the conversation board the AI works on, never another copy. `watch` calls back
 * with the board as it is now and then on every change to it; a board that cannot be read is reported to `failed`, not shown empty.
 */
export function conversationBoardPort(runtime: Runtime, boards: ConversationBoards, index: SessionIndexStore,
  state?: Pick<import("./prologue-node-kit.js").RoundState, "unconfirmedQueues" | "queueChanges">) {
  // Whose another session holding a task is: kept once read from the index, it never changes. A failed read is tried again.
  const known = new Map<string, { plugin?: string; conversation: string }>();
  const read = async (session: string): Promise<AgentConversationBoardView> => {
    const board = await boards.read(session), conversation = (await index.read(session))?.conversation ?? session;
    const others = new Map<string, { plugin?: string; own: boolean }>();
    for (const node of board.nodes) {
      const who = node.assignee;
      if (who?.kind !== "session" || who.id === session || others.has(who.id) || followedOf(node)) continue;
      if (!known.has(who.id)) {
        const entry = await index.read(who.id).catch(() => null);
        if (entry === null) continue;
        known.set(who.id, { ...(entry ? { plugin: entry.owner.plugin_id } : {}), conversation: entry?.conversation ?? who.id });
      }
      const { plugin, conversation: theirs } = known.get(who.id)!;
      others.set(who.id, { ...(plugin ? { plugin } : {}), own: theirs === conversation });
    }
    return conversationBoardView(runtime, board, session, others, id => { const owner = boards.owner(id); return owner?.kind === "conversation" ? owner.session : undefined; }, state?.unconfirmedQueues);
  };
  return {
    read,
    followed: followedSessionsPort(runtime, boards, index),
    // A spawned run belongs to the SDK. Its open questions and approvals survive
    // normal shutdown in the pending ledger, outside the Host's own run store.
    subtaskAsking(session: string, run: string) {
      return runtime.effects.pendings.openOf(session).some(one => one.origin?.run === run);
    },
    watchQuestions(changed: () => void) { return runtime.effects.pendings.subscribe(changed); },
    watch(session: string, listener: (view: AgentConversationBoardView) => void, failed: (error: unknown) => void): () => void {
      let stopped = false, reading: Promise<void> = Promise.resolve(), sent: string | undefined;
      // Admission changes the child record independently of the board version. Read in order and
      // coalesce events that already produced the same projection, including during recovery.
      const next = () => { reading = reading.then(async () => {
        if (stopped) return;
        const view = await read(session);
        const key = JSON.stringify([view.version, view.tasks.map(task => [task.state, !!task.job])]);
        if (!stopped && key !== sent) { sent = key; listener(view); }
      }).catch(error => { sent = undefined; if (!stopped) failed(error); }); };
      const stop = boards.watch(target => { if (target.kind === "conversation" && target.id === session) next(); });
      const changed = (parent: string) => { if (parent === session) next(); };
      const off = runtime.subagents.subscribe(event => {
        if (event.type === "admission") changed(event.handle.parentSession.id);
      });
      // A line is known to follow a background job once its wait is armed, which comes after the line itself and changes nothing on the board.
      const offWaits = runtime.waits.subscribe(event => {
        if (event.type !== "armed" || event.wait.scope.kind !== "board-step") return;
        const owner = boards.owner(event.wait.scope.board);
        if (owner?.kind === "conversation" && owner.session === session) next();
      });
      state?.queueChanges.add(changed);
      next();
      return () => { stopped = true; state?.queueChanges.delete(changed); offWaits(); off(); stop(); };
    },
  };
}

export type ConversationBoardPort = ReturnType<typeof conversationBoardPort>;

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
function goalStanding(board: Board, scope: GoalScope, session: string): AgentGoalCheckResult["status"] | undefined {
  const byId = new Map(board.nodes.map(node => [node.id, node]));
  const within = (node: Node) => {
    // Another tool's session is followed for its news; the goal neither waits for it nor is met by it.
    if (followedOf(node)) return false;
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
