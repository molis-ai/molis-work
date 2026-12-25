import { isDeepStrictEqual } from "node:util";
import type { ExactRef, Runtime } from "@prologue/sdk";
import type { AgentRoleExecution } from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import { AGENT_TOOLS } from "../tool-catalog.js";
import type { AgentBoardHolder, AgentBoardTask, AgentBoardTaskState, AgentConversationBoardView } from "@molis-ai/molis-work-contracts/services/agent-host";
import { EXTERNAL_SESSION_SURFACE } from "@molis-ai/molis-work-contracts/services/sessions";
import { ENDED_CELL, type ConversationBoards } from "./prologue-conversation-board.js";
import { followedOf, followedState } from "./prologue-followed-cell.js";
import { followedSessionsPort } from "./prologue-followed-sessions.js";
import { addedByPerson, boardOrder, followedJobOf, handedOver, hasPartOut, isWorkPart, isWorkRoot, neverStood, openToPerson } from "./prologue-work-graphs.js";
import { stepWorkReader } from "./prologue-step-work.js";
import { isPartStep } from "../dispatch/parts.js";
import { planOfCell, type SessionIndexStore } from "./prologue-session-index.js";
import { fillPrompt } from "@molis-ai/molis-work-service-prompts";
import type { AgentDoneCheck } from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import type { AgentConversationState, AgentGoal, AgentGoalCheckInput, AgentGoalCheckResult, AgentGoalInput, AgentGoalRules } from "@molis-ai/molis-work-contracts/services/agent-conversations";
import { GOAL_ANY_FILE, GOAL_CHECK, GOAL_COMMANDS, GOAL_FILES, OWN_STEPS, OWN_STEPS_CHECK } from "../run-prompts.js";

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

/**
 * The reply that added a step to a list its round already had. The first list a round writes answers what opened the round, not whatever
 * it happened to read then. A step the person reworded is still the one the AI added.
 */
function addedIn(board: Board, node: Node): AgentBoardTask["added_in"] {
  const reworded = addedByPerson(node) && node.from?.board === board.ref.id ? board.nodes.find(one => one.id === node.from!.node) : undefined;
  if (reworded) return addedIn(board, reworded);
  const { run, modelCall } = node.addedIn ?? {};
  if (!run || !modelCall) return undefined;
  const before = board.nodes.slice(0, board.nodes.indexOf(node));
  const listed = before.some(one => one.addedIn?.modelCall ? one.addedIn.run === run && one.addedIn.modelCall !== modelCall
    : planOfCell(one.id) !== undefined && one.attempts.some(attempt => attempt.run?.id === run));
  return listed ? { run_id: run, model_call_id: modelCall } : undefined;
}

/** A subtask's title: its key is its parent's name, a dot, then the title it was opened with. */
export const subtaskTitle = (child: { readonly key: string }) => child.key.slice(child.key.indexOf(".") + 1);

/** The board as a person reads it: only what the board says, with each holder placed relative to this conversation. */
export function conversationBoardView(runtime: Runtime, board: Board, session: string, others: ReadonlyMap<string, { readonly plugin?: string; readonly own: boolean; readonly part?: boolean }>,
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
    // What a plugin's Agent handed to a role is opened and answered from here like any sub-task (dispatch/part-view.ts).
    if (other?.part) return { kind: "session", relation: "subtask", session_id: who.id, subagent_id: who.id, title: node.title };
    return { kind: "session", relation: "conversation", session_id: who.id, ...(other?.plugin ? { plugin_id: other.plugin } : {}) };
  };
  const root = board.nodes.find(node => isWorkRoot(node, session));
  const idle = root !== undefined && root.state !== "waiting" && !root.attempts.some(attempt => attempt.state === "running" || attempt.state === "dispatching");
  // A step the person reworded is shown as the one that stands in its place, never beside it, unless it was taken up again.
  const replaced = new Set(board.nodes.flatMap(node => node.from?.board === board.ref.id ? [node.from.node] : []));
  const shown = boardOrder(board).filter(node => node !== root && !(node.state === "cancelled" && replaced.has(node.id)) && !neverStood(board, node) && (!followedOf(node) || followedState(node)));
  const tasks = shown.map((node): AgentBoardTask => {
    const tries = node.attempts.filter(attempt => attempt.generation === node.generation), latest = tries.at(-1), holder = holderOf(node);
    const from = handedOver(node, board.ref.id) && sessionOf(node.from!.board);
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
    // A part whose round was cut off (the Host closed) is still open, and nobody is doing it until the person goes on with it.
    const stopped = node.state === "running" && (!latest ? returned && returned.state === "cancelled"
      || idle && node.parent === root!.id && holder?.kind === "session" && holder.relation === "self"
      : isPartStep(node.id) && latest.state === "settled" && latest.reason?.code === "RUN_CANCELLED");
    const added = addedIn(board, node);
    return {
      id: node.id, generation: node.generation, title: node.title, title_from: node.addedIn?.modelCall ? "ai" : addedByPerson(node) ? "person" : "host",
      state: followedOf(node) ? followedState(node)! : queued ? (unconfirmed?.has(queued) ? "checking" : "queued") : stopped ? "held" : stateOf(node),
      ...(node.parent && node.parent !== root?.id ? { parent: node.parent } : {}),
      ...(node.dependsOn.length ? { after: [...node.dependsOn] } : {}),
      ...(job ? { job, holder: { kind: "job" as const, plugin_id: job.action.provider_id } } : holder ? { holder } : {}),
      ...(returned ? { returned_by: { subagent_id: returned.ref.id, session_id: returned.session.id } } : {}),
      ...(openToPerson(board, node, session, id => id === session || others.get(id)?.own === true) ? { changeable: true as const } : {}),
      ...(from ? { handed_from: { session_id: from, task_id: node.from!.node } } : {}),
      ...(latest ? { attempt: { session_id: latest.session.id, ...(latest.run ? { run_id: latest.run.id } : {}) } } : {}),
      ...(tries[0] ? { started_at_ms: tries[0].startedAtMs } : {}),
      ...(node.endedAtMs !== undefined ? { ended_at_ms: node.endedAtMs } : {}),
      ...(added ? { added_in: added } : {}),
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
  const known = new Map<string, { plugin?: string; conversation: string; handed_on?: string }>();
  const read = async (session: string): Promise<AgentConversationBoardView> => {
    const board = await boards.read(session), conversation = (await index.read(session))?.conversation ?? session;
    const others = new Map<string, { plugin?: string; own: boolean; part: boolean }>();
    for (const node of board.nodes) {
      const who = node.assignee;
      if (who?.kind !== "session" || who.id === session || others.has(who.id) || followedOf(node)) continue;
      if (!known.has(who.id)) {
        const entry = await index.read(who.id).catch(() => null);
        if (entry === null) continue;
        known.set(who.id, { ...(entry ? { plugin: entry.owner.plugin_id } : {}), conversation: entry?.conversation ?? who.id, ...(entry?.handed_from ? { handed_on: entry.handed_from.board } : {}) });
      }
      const { plugin, conversation: theirs, handed_on } = known.get(who.id)!;
      others.set(who.id, { ...(plugin ? { plugin } : {}), own: theirs === conversation, part: handed_on === board.ref.id });
    }
    return conversationBoardView(runtime, board, session, others, id => { const owner = boards.owner(id); return owner?.kind === "conversation" ? owner.session : undefined; }, state?.unconfirmedQueues);
  };
  return {
    read,
    work: stepWorkReader({ runtime, index, boards }),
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

/** A round's own check of its goal: the plugin's `done_action`, called with the round's grant. */
export type GoalCheck = (input: AgentGoalCheckInput, signal: AbortSignal) => Promise<AgentGoalCheckResult>;

/**
 * Kept with the runtime's objective: the task that measures the goal, or the tasks already on the board when it was set, which do not, and
 * when it was set, and what else the plugin holds its goals to: `files` written since (an empty list: any), `checks` run in the round that reaches it.
 * `own`: nobody set a goal, and the objective only keeps the AI at the steps it listed itself; `plan` names the plan this round executes.
 */
interface GoalScope { readonly task?: string; readonly before?: readonly string[]; readonly set_at?: string; readonly files?: readonly string[]; readonly checks?: readonly AgentDoneCheck[];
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

/** This conversation's to do: nobody's yet, a role's it hands work to, or its own; not the person's, a sub-task's or another conversation's. */
const isMine = ({ assignee }: Node, session: string) => !assignee || assignee.kind === "character" || assignee.kind === "session" && assignee.id === session;

/** This run took the step up and reported it blocked. The board lets it take up no other one meanwhile, so it has nothing left to go on with. */
const holdsBlocked = (board: Board, run: string) => board.nodes.some(node => node.state === "blocked"
  && node.attempts.some(attempt => attempt.run?.id === run && attempt.generation === node.generation));

/**
 * Whether the AI may stop on its own steps. It goes on while a step it can work on now is unfinished: every step it listed in this
 * round, those of the plan the round executes, its earlier list once it has taken one of those up again, and what hangs under any of
 * these. What the person put on the list counts with it. A round that only answers a question, or lists something new after the person stopped the work, leaves the earlier list alone. A step that failed is reported,
 * not pressed. One whose wait is still open, or is over and starts a round of its own, is left to that round, and so is what a sub-task
 * handed back under it. With a part out with another session it may stop: the Host waits for that part again and again, and between one
 * wait and the next the runtime sees none open.
 */
function ownStanding(board: Board, scope: GoalScope, session: string, run: string): "continue" | "met" {
  if (holdsBlocked(board, run) || hasPartOut(board.nodes, session)) return "met";
  const parents = new Set(board.nodes.map(node => node.parent)), byId = new Map(board.nodes.map(node => [node.id, node]));
  // The step a work or a part of it stands on is the Host's: what that waits for is not what a step under it waits for.
  const goesOnLater = (node: Node) => {
    for (let at: Node | undefined = node; at && !isWorkRoot(at, session) && !isWorkPart(at, session); at = at.parent ? byId.get(at.parent) : undefined)
      if (at.state === "waiting" || at.continuation?.state === "armed" || at.continuation?.state === "eligible") return true;
    return false;
  };
  const own = board.nodes.filter(node => !followedOf(node) && !handedOver(node, board.ref.id) && isMine(node, session) && !isWorkRoot(node, session) && !isWorkPart(node, session));
  // A step opened straight away carries no mark of who added it; its first attempt is by the round that did.
  const listed = (node: Node) => (node.addedIn ? node.addedIn.run : node.attempts[0]?.run?.id) === run, planned = (node: Node) => planOfCell(node.id);
  const earlier = own.some(node => !listed(node) && !planned(node)
    && (node.attempts.some(attempt => attempt.run?.id === run) || node.reports.some(report => report.madeIn?.run === run)));
  const worked = earlier || own.some(listed);
  const counts = (node: Node) => {
    for (let at: Node | undefined = node; at; at = at.parent ? byId.get(at.parent) : undefined) if (planned(at) ? planned(at) === scope.plan : own.includes(at) && (listed(at) || earlier || worked && addedByPerson(at))) return true;
    return false;
  };
  return own.some(node => counts(node) && !parents.has(node.id) && (node.state === "ready" || node.state === "running") && !goesOnLater(node)) ? "continue" : "met";
}

/**
 * Where the goal's tasks stand. A task holding others is judged by them, as progress is counted everywhere else; a task another
 * conversation handed over is that conversation's. `undefined`: no task was opened for the goal.
 */
function goalStanding(board: Board, scope: GoalScope, session: string, run: string): AgentGoalCheckResult["status"] | undefined {
  const byId = new Map(board.nodes.map(node => [node.id, node]));
  const within = (node: Node) => {
    // Another tool's session is followed for its news; the goal neither waits for it nor is met by it. The work's own root ends with the work.
    if (followedOf(node) || isWorkRoot(node, session)) return false;
    if (!scope.task) return !handedOver(node, board.ref.id) && !scope.before?.includes(node.id);
    for (let at: Node | undefined = node; at; at = at.parent ? byId.get(at.parent) : undefined) if (at.id === scope.task) return true;
    return false;
  };
  const parents = new Set(board.nodes.map(node => node.parent));
  const tasks = board.nodes.filter(node => within(node) && !parents.has(node.id));
  const open = tasks.filter(node => !ENDED_CELL.includes(node.state) || node.state === "failed" && !node.abandoned);
  if (!open.length) return tasks.some(node => node.state === "succeeded") ? "met" : undefined;
  if (holdsBlocked(board, run)) return "park";
  // What is left waits for the person, a sub-task, another conversation or a condition outside: the round may end, the goal stays open.
  return open.some(node => node.state === "failed" || isMine(node, session) && (node.state === "ready" || node.state === "running")) ? "continue" : "park";
}

type Evidence = Parameters<Verifier>[0]["evidence"];
type Subject = NonNullable<ReturnType<Runtime["effects"]["get"]>>["proposal"]["subject"];

/** What a plugin may hold its goals to besides their tasks: files written, commands passed. */
export type GoalAsk = "files" | "commands";
const WRITING = new Set(AGENT_TOOLS.filter(tool => tool.needs === "text-edit").map(tool => tool.name));
/** Which of the two a round can do itself, by how far its role may act and the tools it holds. One that only hands them out does neither: what a sub-task does is not its own receipt. */
export const goalAbles = (execution: AgentRoleExecution, tools: readonly string[]): GoalAsk[] => [
  ...(execution !== "read-only" && tools.some(tool => WRITING.has(tool)) ? ["files" as const] : []),
  ...(execution === "operate" && tools.includes("run-command") ? ["commands" as const] : [])];

/** What of it is not shown yet: by this round's receipts, and for files by those of the goal's earlier rounds too. `done`: what this round changed or ran, in order. */
async function unshown({ files, checks, set_at }: GoalScope, evidence: Evidence, done: readonly (Subject | undefined)[], writtenBefore: (since: string) => Promise<readonly string[]>): Promise<GoalAsk[]> {
  // The last time it ran decides, and it says nothing of a file written after it. The checks the runtime runs by itself after a write are not the round's.
  const passed = ({ command, args = [] }: AgentDoneCheck) => {
    const last = evidence.checks.filter(one => one.executable === command && args.every((arg, at) => one.argv[at] === arg)).at(-1);
    if (last?.exitCode !== 0 || last.timedOut || last.cancelled) return false;
    const ran = done.map(one => one?.what === "command" && !one.afterWrite && one.executable === last.executable && isDeepStrictEqual([...one.argv], [...last.argv])).lastIndexOf(true);
    return ran >= 0 && !done.slice(ran).some(one => one?.what === "path");
  };
  const written = files && new Set([...evidence.changes.map(change => change.path), ...await writtenBefore(set_at ?? "")]);
  return [...(written && !(files.length ? files.every(path => written.has(path)) : written.size) ? ["files" as const] : []), ...(checks && !checks.every(passed) ? ["commands" as const] : [])];
}

export function goalVerifier(deps: {
  readBoard(session: string): Promise<Board>;
  readView(session: string): Promise<AgentGoalCheckInput["board"]>;
  readGoal(session: string): Promise<AgentConversationState["goal"]>;
  check(run: string): GoalCheck | undefined;
  /** The files the conversation's rounds before this one wrote at that time or later, as their round's folder names them. */
  writtenBefore(session: string, run: string, since: string): Promise<readonly string[]>;
  /** What the runtime recorded a change of a round to be of. */
  subjectOf(effect: ExactRef<"effect">): Subject | undefined;
  /** What this round can do itself of what a goal may ask for (`goalAbles`). */
  ables(run: string): readonly GoalAsk[];
  /** The person did not let this round start its next step. */
  held(run: string): boolean;
  runtimeId: string;
}): Verifier {
  return async ({ session, run, params, signal, board, evidence }) => {
    if (deps.held(run.id)) return { status: "park" };
    const scope = (params ?? {}) as GoalScope;
    // With nothing left to go on with it is met, not parked: the round ends the ordinary way, and the next one is kept to its steps anew.
    if (scope.own) return { status: board ? ownStanding(board, scope, session.id, run.id) : "met" };
    const check = deps.check(run.id), asks = Boolean(scope.files || scope.checks);
    // A round off the board opens no task for the goal: only what the plugin declares can say more, and without any of it the goal waits.
    if (!board && !check && !asks) return { status: "park" };
    const standing = board ? goalStanding(await deps.readBoard(session.id), scope, session.id, run.id) : undefined;
    // What the plugin declares comes last: only once nothing of the goal is left to do on the board. With no task to go by and nothing
    // declared, the round ends and the goal waits.
    if (standing === "continue" || standing === "park") return { status: standing };
    const left = asks ? await unshown(scope, evidence, evidence.writes.map(({ ref }) => deps.subjectOf(ref)), since => deps.writtenBefore(session.id, run.id, since)) : [];
    // A round that cannot do what is left is not pressed for it: it ends with its reply, and the goal waits for one that can.
    if (left.length) return { status: left.some(ask => deps.ables(run.id).includes(ask)) ? "continue" : "park" };
    if (!check) return { status: standing ?? (asks ? "met" : "park") };
    const goal = await deps.readGoal(session.id);
    if (!goal) return { status: "park" };
    const { state: _state, ...input } = goal;
    const answer = await check({ session: { runtime_id: deps.runtimeId, session_id: session.id }, run_id: run.id, goal: { ...input, set_at: scope.set_at! }, board: await deps.readView(session.id) }, signal);
    return { status: answer.status };
  };
}
