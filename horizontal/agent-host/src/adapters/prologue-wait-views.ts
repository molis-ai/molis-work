import { type BackgroundTask, type ExactRef, type HeldWait, type Runtime, type SubagentHandle, type WaitCondition } from "@prologue/sdk";
import type { ExactActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import { waitingRounds, type AgentBoardCell, type AgentCollaborationCondition, type AgentCollaborationPort, type AgentCollaborationSessionView, type AgentCollaborationWait, type AgentContinuationView, type AgentConversationBoardPort, type AgentSubagentReturn } from "@molis-ai/molis-work-contracts/services/agent-collaboration";
import type { AgentBackgroundTask } from "@molis-ai/molis-work-contracts/services/agent-host";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { EXTERNAL_SESSION_SURFACE } from "@molis-ai/molis-work-contracts/services/sessions";
import { agentErrors } from "../errors.js";
import { ACTION_QUERY_CHECKER, CHANGE_ARRIVED_CHECKER, EXTERNAL_SESSION_CHECKER, FILE_PRESENT_CHECKER, jobQueryRef, jobQueryTool, matchedState } from "./prologue-checkers.js";
import { goingOnFrom, stillThere, type ContinuationKinds, type ContinuationStarts, type DueContinuation } from "./prologue-collaboration.js";
import { JOB, type Node } from "./prologue-board-nodes.js";
import type { SessionIndex } from "./prologue-session-index.js";
import { keptStart } from "./whole-keys.js";
import { backIn, boardNode, boardRef, codeOf, forChange, helpersOf, isStepWait, onParts, onSubtasks, OVER, personQueued, settledOf, subagentReturn, waiterOf, type RoundsTogether, type StepWait } from "./prologue-work-waits.js";

/** The Host's wait that ends a followed job's step: the latest one the step was followed by. */
const jobWait = (runtime: Runtime, graph: string, node: string) => runtime.waits.list({ board: graph, node }).filter(one => one.by === "app" && one.afterwards === "end-step").at(-1);

/** The job a step follows, as its wait asks about it: the owner's status query and its input. None for a step that is not a followed job. */
export function followedJobOf(runtime: Runtime, graph: string, node: Node): { readonly action: ExactActionReference; readonly input: unknown } | undefined {
  if (!node.id.startsWith(JOB) || node.assignee !== undefined) return undefined;
  const on = jobWait(runtime, graph, node.id)?.on.find(one => one.kind === "external");
  const params = on?.kind === "external" ? on.check.params as { readonly input?: unknown } : undefined, query = params && jobQueryRef(params);
  return query && { action: query.action, input: params.input };
}

/** The session of another tool a step waits for, by its key; none once the wait is over. */
export function awaitedSessionOf(runtime: Runtime, graph: string, node: Node): string | undefined {
  for (const wait of runtime.waits.list({ board: graph, node: node.id })) {
    const on = wait.state === "waiting" && wait.on.find(one => one.kind === "external" && one.check.checker.id === EXTERNAL_SESSION_CHECKER.id);
    const key = on && on.kind === "external" && (on.check.params as { readonly session_key?: unknown }).session_key;
    if (typeof key === "string") return key;
  }
  return undefined;
}

/**
 * The jobs a conversation follows (specs/prologue-adoption §6.0o): background work one of its actions started, each a step
 * `job.<key>` that no session holds and no round runs, under a work's root or, in a plugin's conversation, which has none, by itself. The Host's wait on the step (SDK
 * `afterwards: "end-step"`) asks the owner's read-only status query on the SDK's bounded schedule and ends the step the
 * way the job ended; nothing goes on from it. The graph and the SDK's wait are the only record: which job, how it was
 * asked about, when it was followed and how it ended are all read back from them; what the owner said is not kept.
 */
export function createWorkJobs(runtime: Runtime, root: string, isWorkGraph: (graph: string) => Promise<boolean>, conversationOf: (graph: string) => Promise<ExactRef<"session"> | undefined>) {
  const now = async () => (await runtime.readClock()).wallTimeMs;
  const isJob = (node: Node) => node.id.startsWith(JOB) && (node.parent === root || node.parent === undefined && !node.addedIn?.modelCall) && node.assignee === undefined;
  const waitOf = (graph: string, node: string) => jobWait(runtime, graph, node);
  /** A step that ended as a followed job: one a Host wait followed (a step whose wait could not be armed was never one). */
  const endedJob = (graph: string, node: Node | undefined) => node !== undefined && isJob(node) && OVER.includes(node.state) && waitOf(graph, node.id) !== undefined;
  const end = async (graph: string, node: string, note: string) => {
    const ref = boardRef(graph), step = runtime.boards.get(ref).nodes.find(one => one.id === node);
    if (!step || OVER.includes(step.state)) return;
    await runtime.boards.report({ ref, expectedVersion: runtime.boards.get(ref).version, nodeId: node, by: undefined, note, atMs: await now(), to: "cancelled" });
  };
  return {
    /**
     * What a job's step says about it, for the work graph's view. None for a step that is not a followed job: one no
     * Host wait follows (its wait could not be armed) has no job and no time it was followed from.
     */
    view(graph: string, node: Node): AgentBoardCell["job"] {
      const wait = isJob(node) ? waitOf(graph, node.id) : undefined;
      const on = wait?.on.find(one => one.kind === "external");
      if (!wait || on?.kind !== "external" || !on.check.source) return undefined;
      const source = on.check.source, query = jobQueryRef(on.check.params);
      if (!query) throw agentErrors.collaboration_unknown("Cannot determine background job query origin", { key: "common.error.invalid" });
      const ended = node.state === "succeeded" ? "done" as const : node.state === "failed" ? wait.state === "expired" ? "expired" as const : "failed" as const
        : OVER.includes(node.state) ? "unchecked" as const : undefined;
      // A step the wait could no longer check is held for a person, not ended: the wait's end is the job's.
      const endedAt = ended ? node.endedAtMs ?? wait.settledAtMs : undefined;
      return { action: query.action, job_id: source.id, started_at: new Date(wait.createdAtMs).toISOString(),
        ...(ended ? { ended } : {}), ...(endedAt === undefined ? {} : { ended_at: new Date(endedAt).toISOString() }) };
    },
    follow: (async input => {
      const ref = boardRef(input.taskboard_id), node_id = `${JOB}${input.key}`, board = runtime.boards.get(ref);
      if (board.nodes.some(node => node.id === node_id)) return { node_id };
      const work = board.nodes.find(node => node.id === root && !node.parent && !node.addedIn?.modelCall), holder = work ? work.assignee : await conversationOf(input.taskboard_id);
      if (holder?.kind !== "session") throw agentErrors.collaboration_unknown("Work graph lacks a root for tracking jobs", { key: "common.error.invalid" });
      try {
        await runtime.boards.add({ ref, expectedVersion: board.version,
          nodes: [{ id: node_id, title: keptStart(input.title, 120) || (tryUiText("workbench.agent-host.work.background-job") ?? "Background task"), dependsOn: [], ...(work ? { parent: root } : {}), onFailure: "block-for-human" }] });
      } catch (error) {
        // Followed meanwhile (the same job reported twice at once): that follow arms its wait.
        if (runtime.boards.get(ref).nodes.some(node => node.id === node_id)) return { node_id };
        throw error;
      }
      try {
        await runtime.boards.transition({ ref, nodeId: node_id, to: "running" });
        const step = runtime.boards.get(ref).nodes.find(node => node.id === node_id)!, at = await now();
        // As the wait keeps it: plain JSON.
        const params = JSON.parse(JSON.stringify({ tool: jobQueryTool(input.query.action), input: input.query.input,
          status: { path: input.query.path, satisfied: input.query.done, failed: input.query.failed } }));
        await runtime.waits.arm({ session: holder, reason: tryUiText("workbench.agent-host.work.wait-job", { title: input.title }) ?? `Waiting for background task "${input.title}" to finish`, by: "app", arrangement: {
          scope: { kind: "board-step", board: input.taskboard_id, node: node_id, generation: step.generation },
          on: [{ kind: "external", check: { checker: ACTION_QUERY_CHECKER, source: { kind: "job", id: input.job_id },
            params, schedule: { firstMs: input.every.first_ms, maxIntervalMs: input.every.max_ms } } }],
          mode: "all", until: "success", onFailure: "continue", onEarlyContinue: "keep",
          ...(input.deadline_ms === undefined ? {} : { deadlineMs: at + input.deadline_ms }), autoContinue: false, afterwards: "end-step" } });
      } catch (error) {
        // Not left running with nothing to end it.
        await end(input.taskboard_id, node_id, tryUiText("workbench.agent-host.work.follow-job-failed") ?? "Could not track this background task").catch(() => undefined);
        throw error;
      }
      return { node_id };
    }) satisfies AgentConversationBoardPort["follow"],
    onJobEnded: (listener => {
      const heard = (graph: string, node: string) => void isWorkGraph(graph).then(work => { if (work) listener({ taskboard_id: graph, node_id: node }); }, () => undefined);
      const off = runtime.boards.subscribe(event => {
        if (event.type !== "node-state" || !event.nodeId.startsWith(JOB) || !OVER.includes(event.to)) return;
        if (endedJob(event.board, runtime.boards.get(boardRef(event.board)).nodes.find(one => one.id === event.nodeId))) heard(event.board, event.nodeId);
      });
      for (const ref of runtime.boards.refs()) for (const node of runtime.boards.get(ref).nodes) if (endedJob(ref.id, node)) heard(ref.id, node.id);
      return off;
    }) satisfies AgentConversationBoardPort["onJobEnded"],
  };
}

/** What the waits need to know about a session: its project, and how the person knows it. */
export interface WaitSessions {
  project(sessionId: string): Promise<string | undefined>;
  /** How the person knows a session. */
  title(sessionId: string): Promise<string>;
  /** The tool a session of another tool is in, as far as this runtime was told of it. */
  toolOf(sessionKey: string): string | undefined;
  projectTitle(boardId: string, sessionId: string): Promise<string | undefined>;
  lastStarted: AgentCollaborationPort["lastStarted"];
  /** The round that handed out the part a step of this session's board stands for, or last called it back. */
  handedBy(sessionId: string, node: string): Promise<string | undefined>;
  /** Something the session waits for is being given up, now; `let_go`: by the round that was to take it up, which is stopped. What it answers takes that back, where it could not be. */
  givenUp(sessionId: string, at: string, let_go?: SessionIndex["attempts"][number]["let_go"]): Promise<() => Promise<void>>;
  /** The part whose step this wait stands on, if it is one that was handed to its session, ends with it. `before`: told right before it does. Answers whether it was. */
  endParts(sessionId: string, actor_id: string | undefined, note: string, on: { readonly board: string; readonly node: string }, before: () => Promise<void>): Promise<boolean>;
}

const iso = (ms: number) => new Date(ms).toISOString();

/** A continuation (and its step) held for the person: the wait failed or expired, or its result needs reconciling. */
const HELD: readonly string[] = ["blocked", "needs-reconciliation"];

const task = (one: BackgroundTask): AgentBackgroundTask => ({
  task_id: one.id, session_id: one.session.id, ...(one.run ? { run_id: one.run.id } : {}), summary: one.summary, state: one.state,
  ...(one.exitCode === undefined ? {} : { exit_code: one.exitCode }), started_at_ms: one.startedAtMs, ...(one.endedAtMs === undefined ? {} : { ended_at_ms: one.endedAtMs }),
});

/** One condition as a person would say it. */
const conditionLabel = async (runtime: Runtime, sessions: WaitSessions, condition: WaitCondition): Promise<Pick<AgentCollaborationCondition, "ref" | "label" | "session" | "change_id">> => {
  if (condition.kind === "command") {
    const task = runtime.background.get(condition.task)?.summary ?? condition.task;
    const label = condition.until === "output"
      ? condition.match
        ? tryUiText("workbench.agent-host.wait.command-match", { task, match: condition.match }) ?? `Background command ${task} outputs "${condition.match}"`
        : tryUiText("workbench.agent-host.wait.command-output", { task }) ?? `New output from background command ${task}`
      : tryUiText("workbench.agent-host.wait.command-exit", { task }) ?? `Background command ${task} finishes`;
    return { ref: condition.task, label };
  }
  if (condition.kind === "envelope") {
    let to: string | undefined;
    try { to = runtime.delivery.get(condition.envelope).to.id; } catch { to = undefined; }
    const title = to ? await sessions.title(to) : "?";
    return { ref: condition.envelope.id, label: tryUiText("workbench.agent-host.wait.session-reply", { title }) ?? `Reply from session "${title}"` };
  }
  if (condition.kind === "node") {
    const node = boardNode(runtime, condition.board, condition.node);
    const sessionTitle = node?.assignee?.kind === "session" ? await sessions.projectTitle(condition.board, node.assignee.id) : undefined;
    const title = sessionTitle ?? node?.title ?? condition.node;
    return { ref: `${condition.board}/${condition.node}`, label: tryUiText("workbench.agent-host.wait.step", { title }) ?? `Step "${title}"` };
  }
  if (condition.kind === "pending") return { ref: condition.pending.id, label: tryUiText("workbench.agent-host.wait.your-answer") ?? "Your answer" };
  if (condition.check.checker.id === EXTERNAL_SESSION_CHECKER.id) {
    const { session_key } = condition.check.params as { readonly session_key: string };
    return { ref: condition.check.checker.id, label: sessions.toolOf(session_key) ?? tryUiText("workbench.agent-host.wait.external-session") ?? "Another tool's session", session: { surface: EXTERNAL_SESSION_SURFACE, id: session_key } };
  }
  if (condition.check.checker.id === CHANGE_ARRIVED_CHECKER.id) return { ref: condition.check.checker.id, label: tryUiText("workbench.agent-host.wait.change") ?? "Something to appear or change",
    change_id: (condition.check.params as { readonly change_id: string }).change_id };
  return { ref: condition.check.checker.id, label: condition.check.source ? `${condition.check.source.kind} ${condition.check.source.id}` : tryUiText("workbench.agent-host.wait.external-check") ?? "External check" };
};

/** Render a local explanation from the original parameters and the SDK's facts, without sending that explanation back. */
function observationNote(condition: WaitCondition, seen: HeldWait["observations"][number]): string | undefined {
  if (condition.kind !== "external") return seen.note;
  if (seen.checkerError?.code === "CHECKER_FAILED") return tryUiText("workbench.agent-host.wait.check-unavailable") ?? "Unable to read request status right now; retrying later";
  const { checker, params } = condition.check;
  if (checker.id === FILE_PRESENT_CHECKER.id) {
    const file = params as { path: string; marker?: string; failed_marker?: string };
    if (seen.status === "failed") return tryUiText("workbench.agent-host.wait.file-failed", { marker: file.failed_marker ?? "" }) ?? `Found failure marker ${file.failed_marker}`;
    if (seen.status === "satisfied") return file.marker
      ? tryUiText("workbench.agent-host.wait.file-satisfied-marker", { path: file.path, marker: file.marker }) ?? `Found ${file.path} and completion marker ${file.marker}; this confirms only the file exists, not that its contents or generation succeeded`
      : tryUiText("workbench.agent-host.wait.file-satisfied", { path: file.path }) ?? `Found ${file.path}; this confirms only the file exists, not that its contents or generation succeeded`;
    switch (seen.note) {
      case "old": return tryUiText("workbench.agent-host.wait.file-old", { path: file.path }) ?? `${file.path} is older than the turn that registered it`;
      case "empty": return tryUiText("workbench.agent-host.wait.file-empty", { path: file.path }) ?? `${file.path} is still empty`;
      case "absent": return tryUiText("workbench.agent-host.wait.file-absent", { path: file.path }) ?? `${file.path} does not exist yet`;
      case "missing_marker": return tryUiText("workbench.agent-host.wait.file-missing-marker", { path: file.path, marker: file.marker ?? "" }) ?? `${file.path} exists, but completion marker ${file.marker} is missing`;
    }
  }
  if (checker.id === ACTION_QUERY_CHECKER.id) {
    switch (seen.note) {
      case "unavailable": return tryUiText("workbench.agent-host.wait.action-unavailable") ?? "Action temporarily unavailable";
      case "network_off": return tryUiText("workbench.agent-host.wait.action-network-off") ?? "The network is off; checking goes on once it is back on";
      case "missing_state": return tryUiText("workbench.agent-host.wait.action-missing-state") ?? "The action response does not contain this status";
      case "unlisted_state": return tryUiText("workbench.agent-host.wait.action-unlisted-state") ?? "The action response is not in the expected status list";
    }
    const { status } = params as { status: Record<string, string[]> };
    const state = status[seen.status]?.find((_, index) => matchedState(seen.status, index) === seen.note);
    if (state !== undefined) return tryUiText("workbench.agent-host.wait.action-state", { state }) ?? `Returned ${state}`;
  }
  if (seen.checkerError?.code === "CHECKER_UNKNOWN") return tryUiText("workbench.agent-host.wait.check-unavailable") ?? "Unable to read request status right now; retrying later";
  return seen.note;
}

/** Someone stopped it. One the app closed on ended the same way, but its step says that it did not get done (`endCutOffHelpers`). */
const stopped = (runtime: Runtime, child: SubagentHandle): boolean =>
  child.state === "cancelled" && !(child.authority && boardNode(runtime, child.authority.board.id, child.authority.node)?.state === "failed");

// Only conditions met by this wait can cause a background turn. A still running sibling
// must not lend its grant to the result of another child.
function returnedChildren(runtime: Runtime, wait: StepWait): AgentSubagentReturn[] {
  // The person may go on with none of them back: then the grants of the steps they went on from are verified.
  const back = settledOf(wait), nodes = new Set(back.length || !wait.continued ? back : wait.on.flatMap(item => item.kind === "node" && item.board === wait.scope.board ? [item.node] : []));
  if (!nodes.size) return [];
  return runtime.subagents.list().flatMap(child => {
    const scope = child.authority;
    if (!scope || scope.board.id !== wait.scope.board || !nodes.has(scope.node) || child.parentSession.id !== wait.session.id
      || stopped(runtime, child)) return [];
    const node = boardNode(runtime, scope.board.id, scope.node);
    if (child.queued || child.unstartedRun === child.run.id) return wait.continued && child.queued
      && node?.generation === scope.generation && child.startedAtMs <= wait.settledAtMs! ? [subagentReturn(child)] : [];
    const attempt = node?.attempts.at(-1);
    return attempt?.session.id === child.session.id && attempt.run?.id === child.run.id
      && attempt.startedAtMs <= (wait.settledAtMs ?? wait.createdAtMs) ? [subagentReturn(child)] : [];
  });
}

/** All the wait's own children, or all the parts it is for, were stopped before any brought something back. A changed grant is not this: its child still ran. */
function onlyStopped(runtime: Runtime, wait: StepWait): boolean {
  const nodes = new Set(wait.on.flatMap(item => item.kind === "node" && item.board === wait.scope.board ? [item.node] : []));
  if (onParts(wait)) return [...nodes].every(id => boardNode(runtime, wait.scope.board, id)?.state === "cancelled");
  const children = runtime.subagents.list().filter(child => child.authority?.board.id === wait.scope.board && nodes.has(child.authority.node)
    && child.parentSession.id === wait.session.id);
  return children.length > 0 && children.every(child => stopped(runtime, child));
}

/**
 * The round a wait goes on from. The runtime names none on the wait for sub-tasks a stopped reply left running (its recovery must not
 * retire that wait with the reply), nor on the Host's for what a round handed out; the step's own record of who was working on it says
 * which round that was. A round the person queued waits on a step no round worked on: it goes on from none.
 */
function waitingRound(runtime: Runtime, wait: StepWait): string | undefined {
  if (wait.run) return wait.run.id;
  return boardNode(runtime, wait.scope.board, wait.scope.node)?.attempts
    .filter(attempt => attempt.session.id === wait.session.id && attempt.run && attempt.startedAtMs <= wait.createdAtMs).at(-1)?.run?.id;
}

/**
 * What the Host is having this very session go on from now: a round queued behind another conversation, or the round that waited. Undefined
 * when it is not having it go on, or that round cannot be told.
 */
export function goesOnFrom(runtime: Runtime, sessionId: string): { readonly queued: true } | { readonly run: string } | undefined {
  const next = goingOnFrom(runtime, sessionId), wait = next && runtime.waits.get(next.wait_id);
  if (!wait || !isStepWait(wait)) return undefined;
  if (personQueued(runtime, next)) return { queued: true };
  const run = waitingRound(runtime, wait);
  return run === undefined ? undefined : { run };
}

/** Whether the person had it go on before it was over: their press leaves its words on the wait, and the Host going on by itself leaves none (`goOnFrom`). */
const byPerson = (wait: StepWait) => wait.continued === true && !!wait.note;

/** How a wait stands. One for what was handed out that went on with some of it back is over with that, as if it had been for no more. */
const standsAt = (wait: StepWait): AgentCollaborationWait["state"] => {
  if (!wait.continued || !onSubtasks(wait)) return wait.state;
  return settledOf(wait, ["satisfied"]).length ? "satisfied" : backIn(wait).length ? "failed" : wait.state;
};

const waitView = async (runtime: Runtime, sessions: WaitSessions, together: RoundsTogether, wait: StepWait): Promise<AgentCollaborationWait> => {
  const conditions: AgentCollaborationCondition[] = [];
  for (const [index, condition] of wait.on.entries()) {
    const seen = wait.observations[index]!, named = await conditionLabel(runtime, sessions, condition);
    const note = observationNote(condition, seen);
    conditions.push({ kind: condition.kind, ...named, last: { status: seen.status, at: iso(named.session && seen.factAtMs || seen.atMs), ...(note ? { note } : {}), ...(seen.checkerError ? { checker_error: seen.checkerError.code } : {}) } });
  }
  // The Host arms its wait for parts anew as they come back: who was on the step then may be a round that handed out none of them.
  const handed = onParts(wait) ? [...new Set(await Promise.all(wait.on.flatMap(one => one.kind === "node" ? [sessions.handedBy(wait.session.id, one.node)] : [])))].filter(run => run !== undefined) : [];
  const waited = waitingRound(runtime, wait), round = waited === undefined || handed.length && !handed.includes(waited) ? handed[0] : waited, background = onSubtasks(wait);
  return { wait_id: wait.ref.id, session_id: wait.session.id, ...(background ? { background_subtasks: returnedChildren(runtime, wait), ...(onlyStopped(runtime, wait) ? { background_stopped: true as const } : {}) } : {}), ...(round ? { run_id: round } : {}), for_rounds: handed.length ? handed : round ? [round] : [], taskboard_id: wait.scope.board, node_id: wait.scope.node,
    by: waiterOf(wait), reason: wait.reason, mode: wait.mode, until: wait.until, on_failure: wait.onFailure, ...(wait.deadlineMs === undefined ? {} : { deadline_at: iso(wait.deadlineMs) }), conditions, state: together.gathering(wait) ? "waiting" : standsAt(wait),
    ...(byPerson(wait) ? { continued: true as const } : {}), created_at: iso(wait.createdAtMs), ...(wait.settledAtMs === undefined || together.gathering(wait) ? {} : { settled_at: iso(wait.settledAtMs) }),
    ...(wait.note ? { note: wait.note } : {}) };
};

type WaitStarts = Pick<ContinuationStarts, "starting" | "wordsOf" | "oneAtATime" | "underWay">;

interface WaitsViewContext {
  readonly runtime: Runtime;
  readonly sessions: WaitSessions;
  readonly starts: WaitStarts;
  readonly together: RoundsTogether;
  readonly pressed: Map<string, () => Promise<unknown>>;
}

function continuationViewOf(runtime: Runtime, starts: WaitStarts, wait: StepWait): AgentContinuationView | undefined {
  const continuation = boardNode(runtime, wait.scope.board, wait.scope.node)?.continuation;
  if (!continuation || continuation.wait.ref.id !== wait.ref.id) return undefined;
  const { reason } = continuation, note = reason && (starts.wordsOf(continuation.requestKey) ?? reason.note);
  return { taskboard_id: wait.scope.board, node_id: wait.scope.node, session_id: continuation.target.session.id, request_key: continuation.requestKey, state: continuation.state,
    auto: continuation.auto, ...(continuation.run ? { run_id: continuation.run.id } : {}), ...(reason ? { reason: { code: reason.code, ...(note ? { note } : {}) } } : {}),
    ...((continuation.state === "claimed" || continuation.state === "eligible") && starts.starting.has(continuation.requestKey) ? { starting: true as const } : {}) };
}

/**
 * A continuation held for the person stays held while its step does: once the person starts a round or gives the wait
 * up, the step is given back and the continuation is left as it was (the SDK has no way out of it but a new wait).
 */
const stillHeld = (runtime: Runtime, wait: StepWait, continuation: AgentContinuationView) =>
  HELD.includes(continuation.state) && HELD.includes(boardNode(runtime, wait.scope.board, wait.scope.node)?.state ?? "");

/**
 * A session's wait that still matters: the open one, or the latest whose continuation was not taken up or given up. Two rounds
 * may each have left one: one that is over and goes on by itself comes first, the oldest of them, so what came back never waits
 * for the other. `waitId` asks for that one alone. A wait that ends its step (a job a work follows, §6.0o) is not one: nothing goes on in the session from it.
 */
async function readSessionWaitView({ runtime, sessions, starts, together }: WaitsViewContext, sessionId: string, waitId?: string): Promise<AgentCollaborationSessionView> {
  const held = [...runtime.waits.list({ session: sessionId })].filter(isStepWait).filter(wait => wait.afterwards !== "end-step" && (waitId === undefined || wait.ref.id === waitId)).sort((a, b) => b.createdAtMs - a.createdAtMs);
  const open = held.flatMap(wait => {
    const over = continuationViewOf(runtime, starts, wait), continuation = over && together.gathering(wait) ? { ...over, state: "armed" as const } : over;
    // Asked for by its id, one that a round took up without being told all of it is still there to go on from.
    if (waitId !== undefined && continuation && stillThere(runtime, { ...continuation, wait_id: waitId })) return [{ wait, continuation }];
    return wait.state === "waiting" || continuation && !["started", "cancelled"].includes(continuation.state) && (!HELD.includes(continuation.state) || stillHeld(runtime, wait, continuation))
      ? [{ wait, continuation }] : [];
  });
  const due = open.filter(({ continuation }) => continuation?.state === "claimed" || continuation?.state === "eligible" && continuation.auto);
  const next = due.at(-1) ?? open[0];
  if (!next) return { session_id: sessionId };
  const waits = open.length > 1
    ? await Promise.all(open.map(async item => ({ wait: await waitView(runtime, sessions, together, item.wait), ...(item.continuation ? { continuation: item.continuation } : {}) })))
    : undefined;
  const primary = waits?.find(item => item.wait.wait_id === next.wait.ref.id);
  return {
    session_id: sessionId,
    wait: primary ? primary.wait : await waitView(runtime, sessions, together, next.wait),
    ...(next.continuation ? { continuation: next.continuation } : {}),
    ...(waits ? { waits } : {}),
  };
}

type Stopping = NonNullable<Parameters<AgentCollaborationPort["control"]>[4]>;

async function controlPrologueWait(
  ctx: WaitsViewContext,
  project: string,
  control: Parameters<AgentCollaborationPort["control"]>[1],
  actorId?: string,
  start?: () => Promise<unknown>,
  stopping?: Stopping,
): Promise<AgentCollaborationSessionView> {
  const { runtime, sessions, starts, together, pressed } = ctx;
  const wait = runtime.waits.get(control.wait_id);
  if (!wait || !isStepWait(wait) || (await sessions.project(wait.session.id)) !== project) throw agentErrors.collaboration_unknown("Wait belongs to another project", { key: "common.error.invalid" });
  const at = (await runtime.readClock()).wallTimeMs;
  if (start) {
    const session = wait.session.id, next = continuationViewOf(runtime, starts, wait), under = starts.underWay(session), end = () => controlPrologueWait(ctx, project, control, actorId);
    // The press may hold the project's line: it does not wait for a start under way there. That one, or the one the runtime has claimed to follow it, is what they ask for; any other comes first.
    if (under && (under === wait.ref.id || next?.state === "claimed")) return readSessionWaitView(ctx, session);
    if (under) throw agentErrors.session_busy("Another round of the session is being started", { key: "workbench.prologue.error.session-busy" });
    await starts.oneAtATime({ session_id: session, wait_id: wait.ref.id }, async () => {
      // Held for them, its step is given back by the round itself (`giveBack`): one that cannot begin leaves it held, to be pressed again. Over, with nothing holding its step, it is taken up as it is.
      if (next && stillHeld(runtime, wait, next)) pressed.set(session, end); else if (next?.state !== "eligible" && next?.state !== "claimed") await end();
      // The runtime may claim it for the platform's start while theirs is on its way: that one waits its turn, so theirs begins under the claim.
      await start().catch(error => { if (codeOf(error) !== "TASKBOARD_CONTINUATION_CONFLICT" || continuationViewOf(runtime, starts, wait)?.state !== "claimed") throw error; return start(); }).finally(() => pressed.delete(session));
    });
    return readSessionWaitView(ctx, session);
  }
  if (control.kind === "wait-again") await waitAgain(ctx, wait, at, actorId, control.note);
  else if (control.kind === "cancel-wait") await giveUp(ctx, wait, at, actorId, control.note, stopping, control.by_round);
  // Over with some of what the round handed out, and waiting for the rest: the round started now takes it up.
  else if (wait.state !== "waiting") { if (!together.gathering(wait)) await giveStepBack(ctx, wait, at, actorId, control.note ?? tryUiText("workbench.agent-host.wait.continued-early") ?? "User chose to continue without waiting"); }
  else await runtime.waits.continueEarly(wait.ref.id, control.note || (tryUiText("workbench.agent-host.wait.continued-early") ?? "User chose to continue without waiting"));
  return readSessionWaitView(ctx, wait.session.id);
}

/** The person has it wait for the same once more: that very wait, for the same step and round, with no end this time. Not while a round of the session is under way, or another wait stands in its place. */
async function waitAgain(ctx: WaitsViewContext, wait: StepWait, at: number, actorId: string | undefined, note: string | undefined): Promise<void> {
  const { runtime, starts } = ctx, { board, node } = wait.scope, over = ["cancelled", "expired"].includes(wait.state) && !wait.continued, next = continuationViewOf(runtime, starts, wait);
  if (!over || !forChange(wait) || next?.starting || starts.underWay(wait.session.id)) throw alreadyEnded();
  if (next && stillHeld(runtime, wait, next)) await giveStepBack(ctx, wait, at, actorId, note ?? tryUiText("workbench.agent-host.wait.again") ?? "User chose to keep waiting");
  const ref = boardRef(board);
  if (boardNode(runtime, board, node)?.state !== "ready") throw alreadyEnded();
  // A wait hangs on a step under way.
  await runtime.boards.transition({ ref, nodeId: node, to: "running" });
  const { generation } = boardNode(runtime, board, node)!;
  try {
    // The round that waited is over, and the runtime takes a wait only for one that runs: `waitingRound` finds it by the step.
    const armed = await runtime.waits.arm({ session: wait.session, reason: wait.reason, by: "app", arrangement: { scope: { kind: "board-step", board, node, generation },
      on: wait.on, mode: wait.mode, until: wait.until, onFailure: wait.onFailure, onEarlyContinue: "keep", autoContinue: true } });
    if (!armed.already && boardNode(runtime, board, node)?.state === "running") await runtime.boards.transition({ ref, nodeId: node, to: "waiting" });
  } catch (error) {
    if (boardNode(runtime, board, node)?.state === "running") await runtime.boards.transition({ ref, nodeId: node, to: "ready" }).catch(() => undefined);
    throw error;
  }
}

const alreadyEnded = () => agentErrors.collaboration_conflict("Wait already ended", { key: "workbench.prologue.error.wait-ended" });

/**
 * The step a wait holds for the person goes back to ready, whether they give the wait up or go on now: their decision, on its record. Held still, the
 * wait would keep them from saying anything more, and no round could take the step up or end it.
 */
async function giveStepBack({ runtime, starts }: WaitsViewContext, wait: StepWait, at: number, actorId: string | undefined, note: string): Promise<void> {
  const continuation = continuationViewOf(runtime, starts, wait);
  if (!continuation || !stillHeld(runtime, wait, continuation)) throw alreadyEnded();
  const held = boardNode(runtime, wait.scope.board, wait.scope.node), ref = boardRef(wait.scope.board);
  if (held?.state === "blocked") await runtime.boards.report({ ref, expectedVersion: runtime.boards.get(ref).version, nodeId: held.id, by: undefined,
    human: { kind: "human", id: actorId ?? "user" }, override: true, note, atMs: at, to: "ready" });
  else if (held?.state === "needs-reconciliation") await runtime.boards.transition({ ref, nodeId: held.id, to: "ready" });
}

/** What the helpers sent off from this wait's step ask now. */
const openQuestions = (runtime: Runtime, { scope, session }: StepWait) => helpersOf(runtime, scope.board, session.id).filter(child => child.authority!.parentNode === scope.node)
  .flatMap(child => runtime.effects.pendings.openOf(child.session.id).map(({ ref }) => ref.id));

/** The round that has this wait's end to take up at its next model call, or took it up. */
const takenBy = (runtime: Runtime, wait: StepWait): string | undefined => {
  const next = boardNode(runtime, wait.scope.board, wait.scope.node)?.continuation;
  return next?.wait.ref.id !== wait.ref.id ? undefined : next.state === "started" ? next.run?.id : next.claim?.mode === "deliver" ? next.claim.run.id : undefined;
};

/**
 * The person gives the wait up. `stopping`: with this round, which may be the one that has it to take up. `by_round`: a round of the conversation does it as
 * they asked. It is at work and says what comes of that: nothing counts as given up, and a part ends with that round and brings back what it answers.
 */
async function giveUp(ctx: WaitsViewContext, wait: StepWait, at: number, actorId: string | undefined, note: string | undefined, stopping: Stopping | undefined, by_round?: true): Promise<void> {
  const { runtime, sessions, starts, together } = ctx, session = wait.session.id, said = note ?? tryUiText("workbench.agent-host.wait.cancelled") ?? "User cancelled the wait";
  const next = () => {
    const now = continuationViewOf(runtime, starts, wait);
    if (now?.starting) throw agentErrors.collaboration_conflict("The next round is being started", { key: "workbench.prologue.error.wait-starting" });
    return now;
  };
  // Written before anything ends: whoever hears that the wait is gone finds why. One that cannot be given up leaves nothing said of it.
  let takeBack: (() => Promise<void>) | undefined;
  const write = async (let_go?: Parameters<WaitSessions["givenUp"]>[2]) => { if (!by_round) takeBack = await sessions.givenUp(session, iso(at), let_go); };
  next();
  try {
    // A part that waited there has nothing left to go on from: its step ends, and the wait with it, so whoever handed it out hears of it.
    if (!by_round && await sessions.endParts(session, actorId, said, wait.scope, () => write())) return;
    if (wait.state === "waiting") { await write(); await runtime.waits.cancel(wait.ref.id, said); return; }
    const continuation = next();
    if (continuation?.state === "eligible") {
      await write(); next();
      const step = boardNode(runtime, wait.scope.board, wait.scope.node)!;
      await runtime.boards.handOver({ ref: boardRef(wait.scope.board), nodeId: step.id, from: step.assignee, to: step.assignee,
        scope: wait.scope, note: note ?? tryUiText("workbench.agent-host.wait.cancelled-continuation") ?? "User cancelled the follow-up wait", atMs: at, human: { kind: "human", id: actorId ?? "user" } });
      return;
    }
    if (together.gathering(wait)) { await write(); return; }
    if (stopping && takenBy(runtime, wait) === stopping.run_id) {
      // It took it up just now: nothing is left to give up.
      if (continuation!.state === "started") { await stopping.stop(); return; }
      // It stays that round's until it lets go of it, and nothing goes on from it then (`waitAnew`): taken from under it now, its step would take the helpers at work along, and a round that could not be stopped would have none.
      await write({ wait_id: wait.ref.id, asked: openQuestions(runtime, wait) });
      await stopping.stop();
      return;
    }
    if (!continuation || !stillHeld(runtime, wait, continuation)) throw alreadyEnded();
    await write();
    await giveStepBack(ctx, wait, at, actorId, said);
  } catch (error) { await takeBack?.(); throw error; }
}

/**
 * The person queued a round behind another piece of the project's work: the session's step waits, by "app", for that
 * work's step; once it succeeds the step may go on, and the queued round is started under the continuation's key.
 * Work that does not succeed holds the step for the person.
 */
async function queueBehindStep(runtime: Runtime, session: ExactRef<"session">, at: { board: string; node: string }, work: { board: string; node: string }, reason: string): Promise<{ waitId: string; already: boolean }> {
  let step = boardNode(runtime, at.board, at.node);
  if (!step) throw agentErrors.collaboration_unknown("Cannot queue on an unreadable conversation board", { key: "workbench.prologue.error.board-unavailable" });
  // A wait hangs on a step under way: a session that never ran is put under way, and waits once the wait is armed.
  if (step.state === "ready") { await runtime.boards.transition({ ref: boardRef(at.board), nodeId: at.node, to: "running" }); step = boardNode(runtime, at.board, at.node)!; }
  const armed = await runtime.waits.arm({ session, reason, by: "app", arrangement: {
    scope: { kind: "board-step", board: at.board, node: at.node, generation: step.generation }, on: [{ kind: "node", board: work.board, node: work.node }],
    mode: "all", until: "success", onFailure: "block", onEarlyContinue: "keep", autoContinue: true,
  } });
  // No round of this session runs now: the step waits (a running round would hand it over when it ends).
  if (!armed.already && boardNode(runtime, at.board, at.node)?.state === "running") await runtime.boards.transition({ ref: boardRef(at.board), nodeId: at.node, to: "waiting" });
  return { waitId: armed.wait.ref.id, already: armed.already };
}

/**
 * The project's waits and continuations as Molis reads them, and its background commands (specs/prologue-adoption
 * §4.6.10). The SDK's task graph owns every wait (it hangs on a step) and the step's one continuation; nothing here
 * keeps a copy: each view is read from the graph when asked. A wait over while its session runs a round is handed to
 * that round by the SDK; otherwise the continuation stays eligible until the session's next round is started under its
 * request key.
 */
export function createPrologueWaits(runtime: Runtime, sessions: WaitSessions, starts: WaitStarts, together: RoundsTogether) {
  const inProject = async (project: string, sessionId: string) => (await sessions.project(sessionId)) === project;
  /** By session, what ends the wait the person has it go on from while it is held for them, until the round they pressed for begins. */
  const pressed = new Map<string, () => Promise<unknown>>();
  const ctx: WaitsViewContext = { runtime, sessions, starts, together, pressed };
  /** What may go on by itself now, of one session or of all (`createContinuationStarts`). */
  const due = (sessionId?: string): DueContinuation[] => runtime.waits.list(sessionId ? { session: sessionId } : undefined).filter(isStepWait).flatMap(wait => {
    const next = wait.afterwards === "end-step" || together.gathering(wait) ? undefined : continuationViewOf(runtime, starts, wait);
    return next?.state === "eligible" && next.auto ? [{ session_id: next.session_id, request_key: next.request_key, wait_id: wait.ref.id, taskboard_id: next.taskboard_id, node_id: next.node_id }] : [];
  });
  const kinds: ContinuationKinds = {
    queued: next => personQueued(runtime, next),
    subtasks: next => { const wait = runtime.waits.get(next.wait_id); return !!wait && isStepWait(wait) && onSubtasks(wait) && !onlyStopped(runtime, wait); },
    gathering: next => { const wait = runtime.waits.get(next.wait_id); return !!wait && isStepWait(wait) && together.gathering(wait); },
    state: next => { const at = boardNode(runtime, next.taskboard_id, next.node_id)?.continuation; return at?.requestKey === next.request_key ? at.state : undefined; },
  };
  const read = async (project: string, sessionId?: string, waitId?: string): Promise<AgentCollaborationSessionView[]> => {
    const ids = sessionId ? [sessionId] : [...new Set(runtime.waits.list().map(wait => wait.session.id))];
    const out: AgentCollaborationSessionView[] = [];
    for (const id of ids) if (await inProject(project, id)) out.push(await readSessionWaitView(ctx, id, waitId));
    return out;
  };
  /** `waitingRounds`; of the one wait of that id, where one is named. */
  const waitedFor = async (sessionId: string, waitId?: string): Promise<string[]> => waitingRounds(await readSessionWaitView(ctx, sessionId, waitId));
  // A person's plan change (`revise`) is the step boards' own; the adapter adds it.
  const collaboration: Omit<AgentCollaborationPort, "revise" | "serveStarts" | "ownerRuns"> = {
    read,
    lastStarted: (sessionId, upTo) => sessions.lastStarted(sessionId, upTo),
    control: (project, control, actorId, start, stopping) => controlPrologueWait(ctx, project, control, actorId, start, stopping),
  };
  return {
    collaboration,
    due, kinds, waitedFor,
    /** The round begins: nothing it was given keeps it from that, and the step that was held for the person is its own to take up. */
    async giveBack(session: string): Promise<void> { await pressed.get(session)?.(); },
    background: {
      async read(project: string, sessionId?: string, allowSession?: (sessionId: string) => Promise<boolean> | boolean): Promise<AgentBackgroundTask[]> {
        if (sessionId && allowSession && !(await allowSession(sessionId))) return [];
        const out: AgentBackgroundTask[] = [];
        for (const one of runtime.background.list(sessionId ? { session: sessionId } : undefined)) {
          if (!(await inProject(project, one.session.id))) continue;
          if (allowSession && !(await allowSession(one.session.id))) continue;
          out.push(task(one));
        }
        return out;
      },
      async stop(project: string, taskId: string, allowSession?: (sessionId: string) => Promise<boolean> | boolean): Promise<boolean> {
        const one = runtime.background.get(taskId);
        if (!one || !(await inProject(project, one.session.id))) throw agentErrors.session_unknown("Background command belongs to another project", { key: "common.error.invalid" });
        if (allowSession && !(await allowSession(one.session.id))) throw agentErrors.session_unknown("Background command owner mismatch", { key: "common.error.invalid" });
        return runtime.background.stop(taskId);
      },
    },
    queueBehind: (session: ExactRef<"session">, at: { board: string; node: string }, work: { board: string; node: string }, reason: string) =>
      queueBehindStep(runtime, session, at, work, reason),
  };
}
