import type { ExactRef, Runtime } from "@prologue/sdk";
import { externalTool } from "@molis-ai/molis-work-contracts/platform/external-tools";
import type { AgentRoleExecution } from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import { fillPrompt } from "@molis-ai/molis-work-service-prompts";
import { TOOL_PROMPTS, toolReply } from "../gateway-prompts.js";
import type { RoundState } from "./prologue-node-kit.js";
import { AGENT_TOOLS } from "../tool-catalog.js";
import { newestRun, type AgentBoardHolder, type AgentBoardTask, type AgentBoardTaskState, type AgentConversationBoardView, type AgentFollowedNews, type AgentFollowedSession, type TrailStep } from "@molis-ai/molis-work-contracts/services/agent-host";
import { EXTERNAL_SESSION_SURFACE } from "@molis-ai/molis-work-contracts/services/sessions";
import { ENDED_CELL, type ConversationBoards } from "./prologue-conversation-board.js";
import { followedOf, followedState } from "./prologue-followed-cell.js";
import { followedSessionsPort, type ToldSessions } from "./prologue-followed-sessions.js";
import { boardGoal, goalNeeds, wholeGoal, type GoalScope } from "./prologue-goal.js";
import { addedByPerson, boardOrder, handedOver, hasPartOut, isJobStep, isWorkPart, isWorkRoot, neverStood, openToPerson } from "./prologue-board-nodes.js";
import { awaitedSessionOf, followedJobOf } from "./prologue-work-graphs.js";
import { stepWorkReader } from "./prologue-step-work.js";
import type { WorkPorts } from "../checks/work-rounds.js";
import type { WorkStandings } from "../checks/work-standing.js";
import { isPartStep } from "../dispatch/parts.js";
import { planOfCell, readAsItStands, type SessionIndexStore } from "./prologue-session-index.js";
import { isUnknownWrite, saidOfRuns } from "./prologue-unknown-writes.js";
import type { AgentDoneCheck } from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import type { AgentConversationState, AgentGoalCheckInput, AgentGoalCheckResult } from "@molis-ai/molis-work-contracts/services/agent-conversations";

type Board = ReturnType<Runtime["boards"]["get"]>;

type Node = Board["nodes"][number];

/**
 * Where a task stands for the person, from the board alone (91-2T). A step that waits on something (its subtasks, a command, a
 * wait it armed) is still under way. Only a step the board stopped for a person, or one a person holds, is the person's; a step
 * whose round a person stopped is held. A question or approval inside a running round makes it the person's too, which the
 * adapter adds from the round's own record.
 */
function stateOf(node: Node): AgentBoardTaskState {
  // It is their turn once what comes first is done, not before.
  if (node.assignee?.kind === "human" && !ENDED_CELL.includes(node.state)) return node.state === "not-started" ? "queued" : "waiting";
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

/** A task that stands for a session the person follows, and not for a part handed to a tool, which is under way and over like any part. */
const pinned = (node: Node) => followedOf(node) !== undefined && !isPartStep(node.id);

/** A subtask's title: its key is its parent's name, a dot, then the title it was opened with. */
export const subtaskTitle = (child: { readonly key: string }) => child.key.slice(child.key.indexOf(".") + 1);

/** The board as a person reads it: only what the board says, with each holder placed relative to this conversation. */
export function conversationBoardView(runtime: Runtime, board: Board, session: string, others: ReadonlyMap<string, { readonly plugin?: string; readonly own: boolean; readonly part?: boolean }>,
  sessionOf: (board: string) => string | undefined, unconfirmed?: WeakSet<import("@prologue/sdk").SubagentHandle>, writes: ReadonlyMap<string, "unknown" | "said"> = new Map(), told: ToldSessions = new Map()): AgentConversationBoardView {
  const subtasks = runtime.subagents.list();
  const holderOf = (node: Node): AgentBoardHolder | undefined => {
    const who = node.assignee;
    if (!who) return undefined;
    // A step that waits for one is that session's to go on with, as far as the person sees.
    const awaited = awaitedSessionOf(runtime, board.ref.id, node), followed = followedOf(node) ?? (awaited === undefined ? undefined : told.get(awaited));
    if (followed) {
      const { entry_id, session_key } = followed, name = externalTool(entry_id)?.display_name, news = told.get(session_key);
      return { kind: "external", ...(news ?? { entry_id, session_key, ...(name ? { tool: name } : {}) }), ...("waiting" in followed && followed.waiting ? {} : { open: { surface: EXTERNAL_SESSION_SURFACE, id: session_key } }) };
    }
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
  const cells = new Map(board.nodes.map(node => [node.id, node])), latestOf = (node: Node) => node.attempts.filter(attempt => attempt.generation === node.generation).at(-1);
  const mine = (id: string) => id === session || others.get(id)?.own === true;
  /**
   * A step still open that nobody is doing, because the round on it is over. A round leaves an attempt on the step it takes up, settled when
   * it ends; one that goes on with the step leaves its own. A work's rounds, and a part's, stand on the root or the part instead and leave
   * none on what they planned under it, so what a step is under counts too. While anything there waits, the round goes on by itself.
   */
  const left = (node: Node): boolean => {
    const who = node.assignee;
    if (node.state !== "running" || who?.kind !== "session" || subtasks.some(child => child.session.id === who.id)) return false;
    const over: Node[] = [];
    for (let at: Node | undefined = node; at; at = at.parent ? cells.get(at.parent) : undefined) over.push(at);
    const on = over.filter(at => at.assignee?.kind === "session" && (at.assignee.id === who.id || mine(at.assignee.id) && mine(who.id)));
    if (on.some(at => at.state === "waiting" || at.attempts.some(attempt => attempt.state === "running" || attempt.state === "dispatching"))) return false;
    const last = on.map(latestOf).find(Boolean);
    // A part is open between its rounds: only one whose round was stopped or cut off is left until the person goes on with it.
    return on.some(at => isPartStep(at.id)) ? last?.state === "settled" && last.reason?.code === "RUN_CANCELLED" : last?.state === "settled" || root !== undefined && on.includes(root);
  };
  // A step the person reworded is shown as the one that stands in its place, never beside it, unless it was taken up again.
  const replaced = new Set(board.nodes.flatMap(node => node.from?.board === board.ref.id ? [node.from.node] : []));
  const shown = boardOrder(board).filter(node => node !== root && !(node.state === "cancelled" && replaced.has(node.id)) && !neverStood(board, node) && (!pinned(node) || followedState(node)));
  const tasks = shown.map((node): AgentBoardTask => {
    const tries = node.attempts.filter(attempt => attempt.generation === node.generation), latest = latestOf(node), holder = holderOf(node);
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
    // A stopped sub-task gives its step back as "running" to the conversation; until that takes it up, nobody is doing it either.
    const over = left(node), stopped = over || node.state === "running" && !latest && returned && returned.state === "cancelled";
    // Its round ended at a write nobody knew the outcome of. The runtime calls that failed; it is not known until the person says, and then it can go on.
    const write = (node.state === "failed" || over) && latest?.run && writes.get(latest.run.id);
    const added = addedIn(board, node);
    return {
      id: node.id, generation: node.generation, title: node.title, title_from: node.addedIn?.modelCall ? "ai" : addedByPerson(node) ? "person" : "host",
      state: pinned(node) ? followedState(node)! : queued ? (unconfirmed?.has(queued) ? "checking" : "queued") : write === "unknown" ? "checking" : stopped || write ? "held" : stateOf(node),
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
  state: Pick<import("./prologue-node-kit.js").RoundState, "unconfirmedQueues" | "viewChanges" | "settledRuns" | "toldSessions"> | undefined, rounds: WorkPorts, standings: WorkStandings) {
  // Whose another session holding a task is: kept once read from the index, it never changes. A failed read is tried again.
  const told = state?.toldSessions ?? new Map<string, AgentFollowedSession & AgentFollowedNews>(), watchers = new Set<() => void>();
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
    const done_when = await boardGoal(await objectiveOf(session), board, session, index);
    const view = conversationBoardView(runtime, board, session, others, id => { const owner = boards.owner(id); return owner?.kind === "conversation" ? owner.session : undefined; }, state?.unconfirmedQueues, await writesOf(board), told);
    return done_when ? { ...view, done_when } : view;
  };
  const objectiveOf = async (id: string) => { const saved = await index.read(id); return saved && readAsItStands(async () => (await runtime.sessions.open(saved.ref).catch(() => undefined))?.objective()); };
  /** Of the runs that left a step open or failed, those that ended at a write nobody knew the outcome of, and whether the person has said since. */
  const writesOf = async (board: Board) => {
    const held = new Map(board.nodes.flatMap(node => { const run = node.state === "failed" || node.state === "running" ? node.attempts.at(-1) : undefined; return run?.run && run.state === "settled" ? [[run.run.id, run.session.id]] : []; }));
    const writes = new Map<string, "unknown" | "said">();
    for (const session of new Set(held.values())) for (const run of (await saidOfRuns(runtime, index, session).catch(() => new Map<string, unknown>())).keys()) writes.set(run, "said");
    if (held.size) for (const effect of runtime.effects.openEffects()) if (isUnknownWrite(effect) && effect.proposal.origin?.run) writes.set(effect.proposal.origin.run, "unknown");
    return writes;
  };
  return {
    read,
    work: stepWorkReader({ runtime, index, boards, rounds, standings }),
    followed: followedSessionsPort(runtime, boards, index, told, () => { for (const next of [...watchers]) next(); }),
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
        const key = JSON.stringify([view.version, view.tasks.map(task => [task.state, !!task.job, task.holder?.kind === "external" && [task.holder.session_key, task.holder.tool, task.holder.new_count]]), view.done_when]);
        if (!stopped && key !== sent) { sent = key; listener(view); }
      }).catch(error => { sent = undefined; if (!stopped) failed(error); }); };
      const stop = boards.watch(target => { if (target.kind === "conversation" && target.id === session) next(); });
      const changed = (parent: string) => { if (parent === session) next(); };
      const off = runtime.subagents.subscribe(event => {
        if (event.type === "admission") changed(event.handle.parentSession.id);
      });
      // A line is known to follow a background job once its wait is armed, which comes after the line itself and changes nothing on the board.
      watchers.add(next);
      const offWaits = runtime.waits.subscribe(event => {
        if (event.type !== "armed" || event.wait.scope.kind !== "board-step") return;
        const owner = boards.owner(event.wait.scope.board);
        if (owner?.kind === "conversation" && owner.session === session) next();
      });
      state?.viewChanges.add(changed);
      // What the person says of a write changes nothing on the board.
      state?.settledRuns.any.add(next);
      next();
      return () => { stopped = true; watchers.delete(next); state?.viewChanges.delete(changed); state?.settledRuns.any.delete(next); offWaits(); off(); stop(); };
    },
  };
}

export type ConversationBoardPort = ReturnType<typeof conversationBoardPort>;

type Verifier = NonNullable<NonNullable<Parameters<typeof import("@prologue/sdk").createRuntime>[0]["objectiveVerifiers"]>[string]>;

/** A round's own check of its goal: the plugin's `done_action`, called with the round's grant. */
export type GoalCheck = (input: AgentGoalCheckInput, signal: AbortSignal) => Promise<AgentGoalCheckResult>;

/** This conversation's to do: nobody's yet, a role's it hands work to, or its own; not the person's, a sub-task's, another conversation's or a background job's. */
const isMine = ({ id, assignee }: Node, session: string) => !isJobStep({ id }) && (!assignee || assignee.kind === "character" || assignee.kind === "session" && assignee.id === session);

/** This run took the step up and reported it blocked. The board lets it take up no other one meanwhile, so it has nothing left to go on with. */
const holdsBlocked = (board: Board, run: string) => board.nodes.some(node => node.state === "blocked"
  && node.attempts.some(attempt => attempt.run?.id === run && attempt.generation === node.generation));

/** It stops for somebody else: a step of its own is blocked, or a part is out with another session. */
const waitsForOthers = (board: Board, session: string, run: string) => holdsBlocked(board, run) || hasPartOut(board.nodes, session);

/** What it waits for is still open, or is over and starts a round of its own. */
const goesOnByItself = ({ state, continuation }: Node) => state === "waiting" || continuation?.state === "armed" || continuation?.state === "eligible";

/** The round ends and the work does not: a later round goes on with it, and what it changed is looked at then. */
const workGoesOn = (board: Board, session: string, run: string) => waitsForOthers(board, session, run) || board.nodes.some(node => isMine(node, session) && goesOnByItself(node));

/**
 * Whether the AI may stop on its own steps. It goes on while a step it can work on now is unfinished: every step it listed in this
 * round, those of the plan the round executes, its earlier list once it has taken one of those up again, and what hangs under any of
 * these. What the person put on the list counts with it. A round that only answers a question, or lists something new after the person stopped the work, leaves the earlier list alone. A step that failed is reported,
 * not pressed. One whose wait is still open, or is over and starts a round of its own, is left to that round, and so is what a sub-task
 * handed back under it. With a part out with another session it may stop: the Host waits for that part again and again, and between one
 * wait and the next the runtime sees none open.
 */
function ownStanding(board: Board, scope: GoalScope, session: string, run: string): "continue" | "met" {
  if (waitsForOthers(board, session, run)) return "met";
  const parents = new Set(board.nodes.map(node => node.parent)), byId = new Map(board.nodes.map(node => [node.id, node]));
  // The step a work or a part of it stands on is the Host's: what that waits for is not what a step under it waits for.
  const goesOnLater = (node: Node) => {
    for (let at: Node | undefined = node; at && !isWorkRoot(at, session) && !isWorkPart(at, session); at = at.parent ? byId.get(at.parent) : undefined)
      if (goesOnByItself(at)) return true;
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
 * conversation handed over is that conversation's. `waits`: all that is left waits for somebody or something else. `undefined`: no task was opened for the goal.
 */
async function goalStanding(board: Board, scope: GoalScope, session: string, run: string, asked: () => boolean, theirs: () => Promise<ReadonlySet<string>>): Promise<AgentGoalCheckResult["status"] | "waits" | undefined> {
  const byId = new Map(board.nodes.map(node => [node.id, node]));
  const standing = (open: readonly Node[]) => holdsBlocked(board, run) ? "waits"
    // What is left waits for the person, a sub-task, another conversation or a condition outside: the round may end, the goal stays open.
    : open.some(node => node.state === "failed" || isMine(node, session) && (node.state === "ready" || node.state === "running")) ? "continue" : "waits";
  if (scope.with_open_steps) {
    const { done, open, checked } = wholeGoal(board, scope, session);
    if (!open.length && (!done || checked(run))) return done ? "met" : undefined;
    // They asked something beside the work, after they stopped it say: answered, the round is not sent back to steps it left alone.
    const atWork = board.nodes.some(node => !isWorkRoot(node, session) && (node.addedIn?.run === run
      || node.attempts.some(attempt => attempt.run?.id === run) || node.reports.some(report => report.madeIn?.run === run)));
    if (!atWork && asked()) return "park";
    // All of it is over, and nobody held the result against the person's words yet.
    if (!open.length) return "continue";
    // The AI put down what it waits for, or took that off: it can go on once the AI says what it waits for now. What the person stopped is theirs to say.
    const stopped = await theirs(), givenUp = (before?: Node) => Boolean(before?.abandoned) || before?.state === "cancelled" && !stopped.has(before.id);
    const cutLoose = (node: Node) => isMine(node, session) && ["blocked", "not-started"].includes(node.state) && node.dependsOn.some(id => givenUp(byId.get(id)))
      && node.dependsOn.every(id => givenUp(byId.get(id)) || (byId.get(id)?.state ?? "succeeded") === "succeeded");
    return !holdsBlocked(board, run) && open.some(cutLoose) ? "continue" : standing(open);
  }
  const within = (node: Node) => {
    // Another tool's session and a background job are followed for their news; the goal neither waits for them nor is met by them. The work's own root ends with the work.
    if (followedOf(node) || isJobStep(node) || isWorkRoot(node, session)) return false;
    if (!scope.task) return !handedOver(node, board.ref.id) && !scope.before?.includes(node.id);
    for (let at: Node | undefined = node; at; at = at.parent ? byId.get(at.parent) : undefined) if (at.id === scope.task) return true;
    return false;
  };
  const parents = new Set(board.nodes.map(node => node.parent));
  const tasks = board.nodes.filter(node => within(node) && !parents.has(node.id));
  const open = tasks.filter(node => !ENDED_CELL.includes(node.state) || node.state === "failed" && !node.abandoned);
  if (!open.length) return tasks.some(node => node.state === "succeeded") ? "met" : undefined;
  return standing(open);
}

type Evidence = Parameters<Verifier>[0]["evidence"];
type Subject = NonNullable<ReturnType<Runtime["effects"]["get"]>>["proposal"]["subject"];

/** What a plugin may hold its goals to besides their tasks: files written, commands passed. */
export type GoalAsk = "files" | "commands";
const WRITING: ReadonlySet<string> = new Set(AGENT_TOOLS.filter(tool => tool.needs === "text-edit").map(tool => tool.name));
/** Which of the two a round can do itself, by how far its role may act and the tools it holds. One that only hands them out does neither: what a sub-task does is not its own receipt. */
export const goalAbles = (execution: AgentRoleExecution, tools: readonly string[]): GoalAsk[] => [
  ...(execution !== "read-only" && tools.some(tool => WRITING.has(tool)) ? ["files" as const] : []),
  ...(execution === "operate" && tools.includes("run-command") ? ["commands" as const] : [])];

/** What of it is not shown yet: by this round's receipts, and for files by those of the goal's earlier rounds too. `done`: what this round changed or ran, in order. */
async function unshown({ files, checks, set_at }: GoalScope, evidence: Evidence, done: readonly (Subject | undefined)[], writtenBefore: (since: string) => Promise<readonly string[]>): Promise<GoalAsk[]> {
  // The last time it ran decides, and it says nothing of a file written after it. The checks the runtime runs by itself after a write are not the round's.
  const receipts = evidence.checks, line = (one: { readonly executable: string; readonly argv: readonly string[] }) => JSON.stringify([one.executable, one.argv]);
  const trail = done.flatMap((one): TrailStep[] => {
    if (one?.what === "path") return [{ kind: "change", key: "", path: "" }];
    const receipt = one?.what === "command" && !one.afterWrite ? receipts.filter(check => line(check) === line(one)).at(-1) : undefined;
    return receipt ? [{ kind: "command", key: line(receipt), command: "", end: receipt.timedOut ? "timed-out" : receipt.cancelled ? "cancelled" : receipt.exitCode ?? "unknown" }] : [];
  });
  const passed = ({ command, args = [] }: AgentDoneCheck) => {
    const last = receipts.filter(one => one.executable === command && args.every((arg, at) => one.argv[at] === arg)).at(-1), run = last && newestRun(trail, ({ key }) => key === line(last));
    return run?.end === 0 && !run.stale;
  };
  const written = files && new Set([...evidence.changes.map(change => change.path), ...await writtenBefore(set_at ?? "")]);
  return [...(written && !(files.length ? files.every(path => written.has(path)) : written.size) ? ["files" as const] : []), ...(checks && !checks.every(passed) ? ["commands" as const] : [])];
}

/**
 * A step reported blocked ends the round: the board lets it take up no other one, and the goal waits. Where the plugin's own check says there is
 * more to do, the first such report of a round is held back and told what that is, while the round still holds the step. Said again it stands:
 * the person may have told it to stop, or it waits for something nobody here can bring.
 */
export function registerBlockedReports({ runtime, index, state, readView, readBoard, runtimeId }: { readonly runtime: Runtime; readonly index: Pick<SessionIndexStore, "read">; readonly state: Pick<RoundState, "activeRuns">; readonly runtimeId: string;
  readBoard(session: string): Promise<Board>; readView(session: string): Promise<AgentGoalCheckInput["board"]> }): void {
  const told = new WeakSet<object>();
  runtime.hooks.register({ id: "molis-goal-blocked", event: "tool-before", blocking: true, toolFilter: ["board-report"], handler: async ({ origin, input }) => {
    const { session: session_id, run } = origin ?? {}, active = run ? state.activeRuns.get(run) : undefined;
    if (!session_id || !run || !active?.checkGoal || told.has(active) || (input as { state?: unknown }).state !== "blocked") return { kind: "allow" };
    const saved = await index.read(session_id), objective = saved && await (await runtime.sessions.open(saved.ref))?.objective(), held = goalNeeds(objective);
    // What is out with somebody else comes back by itself, and then there is a round that can go on.
    if (!held || hasPartOut((await readBoard(session_id)).nodes, session_id)) return { kind: "allow" };
    told.add(active);
    const { status } = await active.checkGoal({ session: { runtime_id: runtimeId, session_id }, run_id: run, goal: { description: objective!.description, set_at: held.set_at }, board: await readView(session_id) }, active.signal ?? new AbortController().signal);
    return status === "continue" ? { kind: "deny", why: fillPrompt(toolReply(TOOL_PROMPTS.goalOpen, active.selectPrompt), { needs: held.needs }) } : { kind: "allow" };
  } });
}

export function goalVerifier(deps: {
  readBoard(session: string): Promise<Board>;
  /** The steps the person stopped (`stoppedByThem`). */
  stopped(board: Board, session: string): Promise<ReadonlySet<string>>;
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
  /** The person's own words opened this round. */
  asked(run: string): boolean;
  /** Tells the round what the records still show of its changes (`unsettledNow`), each thing once. Whether there was anything to tell. */
  tellUnsettled(session: string, run: string, signal: AbortSignal): Promise<boolean>;
  runtimeId: string;
}): Verifier {
  const standing = standingOf(deps);
  return async input => {
    const { status, waits } = await standing(input), { session, run, board } = input;
    const ends = status === "met" || status === "park" && !waits;
    // Parked, the round takes up what it was told if it has a turn left for it, and otherwise ends as it would have.
    return ends && !(board && workGoesOn(board, session.id, run.id)) && await deps.tellUnsettled(session.id, run.id, input.signal) ? { status: "park" } : { status };
  };
}

/** Where the goal, or the AI's own list of steps, stands as the round wants to end. `waits`: it is parked for somebody else's part in it, not for want of anything to go by. */
function standingOf(deps: Omit<Parameters<typeof goalVerifier>[0], "tellUnsettled">): (...input: Parameters<Verifier>) => Promise<{ readonly status: AgentGoalCheckResult["status"]; readonly waits?: true }> {
  return async ({ session, run, params, signal, board, evidence }) => {
    if (deps.held(run.id)) return { status: "park", waits: true };
    const scope = (params ?? {}) as GoalScope;
    // With nothing left to go on with it is met, not parked: the round ends the ordinary way, and the next one is kept to its steps anew.
    if (scope.own) return { status: board && !scope.no_steps ? ownStanding(board, scope, session.id, run.id) : "met" };
    const check = deps.check(run.id), asks = Boolean(scope.files || scope.checks);
    // A round off the board opens no task for the goal: only what the plugin declares can say more, and without any of it the goal waits.
    if (!board && !check && !asks) return { status: "park" };
    const now = board && await deps.readBoard(session.id), standing = now && await goalStanding(now, scope, session.id, run.id, () => deps.asked(run.id), () => deps.stopped(now, session.id));
    // What the plugin declares comes last: only once nothing of the goal is left to do on the board. With no task to go by and nothing
    // declared, the round ends and the goal waits.
    if (standing === "waits") return { status: "park", waits: true };
    if (standing === "continue" || standing === "park") return { status: standing };
    const left = asks ? await unshown(scope, evidence, evidence.writes.map(({ ref }) => deps.subjectOf(ref)), since => deps.writtenBefore(session.id, run.id, since)) : [];
    // A round that cannot do what is left is not pressed for it: it ends with its reply, and the goal waits for one that can.
    if (left.length) return { status: left.some(ask => deps.ables(run.id).includes(ask)) ? "continue" : "park" };
    if (!check) return { status: standing ?? (asks ? "met" : "park") };
    const goal = await deps.readGoal(session.id);
    if (!goal) return { status: "park" };
    const { state: _state, ...input } = goal;
    const answer = await check({ session: { runtime_id: deps.runtimeId, session_id: session.id }, run_id: run.id, goal: { ...input, set_at: scope.set_at! }, board: await deps.readView(session.id) }, signal);
    return { status: answer.status, ...(answer.status === "park" ? { waits: true as const } : {}) };
  };
}
