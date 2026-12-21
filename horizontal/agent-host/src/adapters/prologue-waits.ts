import { ACTION_QUERY_CHECKER, FILE_PRESENT_CHECKER, matchedState } from "./prologue-checkers.js";
import type { BackgroundTask, ExactRef, HeldWait, Runtime, SubagentHandle, WaitCondition } from "@prologue/sdk";
import type { AgentBackgroundTask } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { AgentCollaborationCondition, AgentCollaborationControl, AgentCollaborationPort, AgentCollaborationSessionView, AgentCollaborationWait, AgentContinuationView, AgentSubagentReturn } from "@molis-ai/molis-work-contracts/services/agent-collaboration";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { agentErrors } from "../errors.js";

/** What the waits need to know about a session: its project, and how the person knows it. */
interface WaitSessions {
  project(sessionId: string): Promise<string | undefined>;
  /** How the person knows a session. */
  title(sessionId: string): Promise<string>;
  projectTitle(boardId: string, sessionId: string): Promise<string | undefined>;
}

const iso = (ms: number) => new Date(ms).toISOString();
/** A continuation (and its step) held for the person: the wait failed or expired, or its result needs reconciling. */
const HELD: readonly string[] = ["blocked", "needs-reconciliation"];
const boardRef = (id: string) => ({ kind: "task-board", id, revision: 1 }) as ExactRef<"task-board">;
const task = (one: BackgroundTask): AgentBackgroundTask => ({
  task_id: one.id, session_id: one.session.id, ...(one.run ? { run_id: one.run.id } : {}), summary: one.summary, state: one.state,
  ...(one.exitCode === undefined ? {} : { exit_code: one.exitCode }), started_at_ms: one.startedAtMs, ...(one.endedAtMs === undefined ? {} : { ended_at_ms: one.endedAtMs }),
});

/**
 * Work arms only step waits (its own and its runs'); a session-scoped observation is armed by an App that asks for one, and
 * Work never does. The SDK always records a step wait's failure handling, so it is read as given.
 */
type StepWait = HeldWait & { readonly scope: Extract<HeldWait["scope"], { kind: "board-step" }>; readonly onFailure: "block" | "continue" };
const isStepWait = (wait: HeldWait): wait is StepWait => wait.scope.kind === "board-step";

const boardNode = (runtime: Runtime, board: string, node: string) => { try { return runtime.boards.get(boardRef(board)).nodes.find(one => one.id === node); } catch { return undefined; } };

/** One condition as a person would say it. */
const conditionLabel = async (runtime: Runtime, sessions: WaitSessions, condition: WaitCondition): Promise<{ ref: string; label: string }> => {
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

export function subagentReturn(child: SubagentHandle): AgentSubagentReturn {
  return { parent_run: { session_id: child.parentSession.id, run_id: child.parentRun.id }, subagent_id: child.ref.id,
    child_run: { session_id: child.session.id, run_id: child.run.id } };
}

// Only conditions met by this wait can cause a background turn. A still running sibling
// must not lend its grant to the result of another child.
function returnedChildren(runtime: Runtime, wait: StepWait): AgentSubagentReturn[] {
  // On an early continuation no child has to be done. Verify the grants of the steps the person continued from.
  const nodes = new Set(wait.on.flatMap((item, i) => item.kind === "node" && item.board === wait.scope.board
    && (wait.continued || ["satisfied", "failed"].includes(wait.observations[i]!.status)) ? [item.node] : []));
  if (!nodes.size) return [];
  return runtime.subagents.list().flatMap(child => {
    const scope = child.authority;
    if (!scope || scope.board.id !== wait.scope.board || !nodes.has(scope.node) || child.parentSession.id !== wait.session.id
      || child.state === "cancelled") return [];
    const node = boardNode(runtime, scope.board.id, scope.node);
    if (child.queued || child.unstartedRun === child.run.id) return wait.continued && child.queued
      && node?.generation === scope.generation && child.startedAtMs <= wait.settledAtMs! ? [subagentReturn(child)] : [];
    const attempt = node?.attempts.at(-1);
    return attempt?.session.id === child.session.id && attempt.run?.id === child.run.id
      && attempt.startedAtMs <= (wait.settledAtMs ?? wait.createdAtMs) ? [subagentReturn(child)] : [];
  });
}

const waitView = async (runtime: Runtime, sessions: WaitSessions, wait: StepWait): Promise<AgentCollaborationWait> => {
  const conditions: AgentCollaborationCondition[] = [];
  for (const [index, condition] of wait.on.entries()) {
    const seen = wait.observations[index]!, named = await conditionLabel(runtime, sessions, condition);
    const note = observationNote(condition, seen);
    conditions.push({ kind: condition.kind, ...named, last: { status: seen.status, at: iso(seen.atMs), ...(note ? { note } : {}), ...(seen.checkerError ? { checker_error: seen.checkerError.code } : {}) } });
  }
  // Automatic child waits listen for both questions and results. A model's
  // explicit board-wait has no question condition. Keep its reason verbatim.
  const background = wait.by === "agent" && wait.on.length > 0 && wait.on.every(one => one.kind === "node" && one.asks !== undefined);
  return { wait_id: wait.ref.id, session_id: wait.session.id, ...(background ? { background_subtasks: returnedChildren(runtime, wait) } : {}), ...(wait.run ? { run_id: wait.run.id } : {}), taskboard_id: wait.scope.board, node_id: wait.scope.node,
    by: wait.by, reason: wait.reason, mode: wait.mode, until: wait.until, on_failure: wait.onFailure, ...(wait.deadlineMs === undefined ? {} : { deadline_at: iso(wait.deadlineMs) }), conditions, state: wait.state,
    ...(wait.continued ? { continued: true as const } : {}), created_at: iso(wait.createdAtMs), ...(wait.settledAtMs === undefined ? {} : { settled_at: iso(wait.settledAtMs) }),
    ...(wait.note === undefined ? {} : { note: wait.note }) };
};

/**
 * The project's waits and continuations as Molis reads them, and its background commands (specs/prologue-adoption
 * §4.6.10). The SDK's task graph owns every wait (it hangs on a step) and the step's one continuation; nothing here
 * keeps a copy: each view is read from the graph when asked. A wait over while its session runs a round is handed to
 * that round by the SDK; otherwise the continuation stays eligible until the session's next round is started under its
 * request key.
 */
export function createPrologueWaits(runtime: Runtime, sessions: WaitSessions) {
  const now = async () => (await runtime.readClock()).wallTimeMs;
  const inProject = async (project: string, sessionId: string) => (await sessions.project(sessionId)) === project;
  const nodeOf = (board: string, node: string) => boardNode(runtime, board, node);
  const continuationOf = (wait: StepWait): AgentContinuationView | undefined => {
    const continuation = nodeOf(wait.scope.board, wait.scope.node)?.continuation;
    if (!continuation || continuation.wait.ref.id !== wait.ref.id) return undefined;
    return { taskboard_id: wait.scope.board, node_id: wait.scope.node, session_id: continuation.target.session.id, request_key: continuation.requestKey, state: continuation.state,
      auto: continuation.auto, ...(continuation.run ? { run_id: continuation.run.id } : {}), ...(continuation.reason ? { reason: { code: continuation.reason.code, ...(continuation.reason.note ? { note: continuation.reason.note } : {}) } } : {}) };
  };
  /**
   * A continuation held for the person stays held while its step does: once the person starts a round or gives the wait
   * up, the step is given back and the continuation is left as it was (the SDK has no way out of it but a new wait).
   */
  const stillHeld = (wait: StepWait, continuation: AgentContinuationView) => HELD.includes(continuation.state) && HELD.includes(nodeOf(wait.scope.board, wait.scope.node)?.state ?? "");
  /**
   * A session's wait that still matters: the open one, or the latest whose continuation was not taken up or given up. A
   * wait that ends its step (a job a work follows, §6.0o) is not one: nothing goes on in the session from it.
   */
  const sessionView = async (sessionId: string): Promise<AgentCollaborationSessionView> => {
    const held = [...runtime.waits.list({ session: sessionId })].filter(isStepWait).filter(wait => wait.afterwards !== "end-step").sort((a, b) => b.createdAtMs - a.createdAtMs);
    for (const wait of held) {
      const continuation = continuationOf(wait);
      if (wait.state === "waiting" || continuation && !["started", "cancelled"].includes(continuation.state) && (!HELD.includes(continuation.state) || stillHeld(wait, continuation))) {
        return { session_id: sessionId, wait: await waitView(runtime, sessions, wait), ...(continuation ? { continuation } : {}) };
      }
    }
    return { session_id: sessionId };
  };
  const read = async (project: string, sessionId?: string): Promise<AgentCollaborationSessionView[]> => {
    const ids = sessionId ? [sessionId] : [...new Set(runtime.waits.list().map(wait => wait.session.id))];
    const out: AgentCollaborationSessionView[] = [];
    for (const id of ids) if (await inProject(project, id)) out.push(await sessionView(id));
    return out;
  };
  const owned = async (project: string, waitId: string) => {
    const wait = runtime.waits.get(waitId);
    if (!wait || !isStepWait(wait) || !(await inProject(project, wait.session.id))) throw agentErrors.collaboration_unknown("Wait belongs to another project", { key: "common.error.invalid" });
    return wait;
  };
  // A person's plan change (`revise`) is the step boards' own; the adapter adds it.
  const collaboration: Omit<AgentCollaborationPort, "revise" | "serveStarts"> = {
    read,
    async control(project, control: AgentCollaborationControl, actorId) {
      const wait = await owned(project, control.wait_id), at = await now();
      if (wait.state !== "waiting") {
        // Over already, its step held for the person: giving it up gives the step back (the person's decision, on the
        // step's record); going on is the round the person starts now, which gives it back the same way.
        const continuation = continuationOf(wait);
        if (control.kind === "cancel-wait" && continuation?.state === "eligible") {
          const step = nodeOf(wait.scope.board, wait.scope.node)!;
          await runtime.boards.handOver({ ref: boardRef(wait.scope.board), nodeId: step.id, from: step.assignee, to: step.assignee,
            scope: wait.scope, note: control.note ?? tryUiText("workbench.agent-host.wait.cancelled-continuation") ?? "User cancelled the follow-up wait", atMs: at, human: { kind: "human", id: actorId } });
          return sessionView(wait.session.id);
        }
        if (!continuation || !stillHeld(wait, continuation)) throw agentErrors.collaboration_conflict("Wait already ended", { key: "workbench.prologue.error.wait-ended" });
        // The step the wait held for the person goes back to ready: the person giving the wait up is their decision, on its record.
        const held = control.kind === "cancel-wait" ? nodeOf(wait.scope.board, wait.scope.node) : undefined, ref = boardRef(wait.scope.board);
        if (held?.state === "blocked") await runtime.boards.report({ ref, expectedVersion: runtime.boards.get(ref).version, nodeId: held.id, by: undefined,
          human: { kind: "human", id: actorId }, override: true, note: control.note ?? tryUiText("workbench.agent-host.wait.cancelled") ?? "User cancelled the wait", atMs: at, to: "ready" });
        else if (held?.state === "needs-reconciliation") await runtime.boards.transition({ ref, nodeId: held.id, to: "ready" });
        return sessionView(wait.session.id);
      }
      if (control.kind === "cancel-wait") await runtime.waits.cancel(wait.ref.id, control.note ?? tryUiText("workbench.agent-host.wait.cancelled") ?? "User cancelled the wait");
      else await runtime.waits.continueEarly(wait.ref.id, control.note ?? tryUiText("workbench.agent-host.wait.continued-early") ?? "User chose to continue without waiting");
      return sessionView(wait.session.id);
    },
  };
  return {
    collaboration,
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
    /**
     * The person queued a round behind another piece of the project's work: the session's step waits, by "app", for that
     * work's step; once it succeeds the step may go on, and the queued round is started under the continuation's key.
     * Work that does not succeed holds the step for the person.
     */
    async queueBehind(session: ExactRef<"session">, at: { board: string; node: string }, work: { board: string; node: string }, reason: string): Promise<{ waitId: string; already: boolean }> {
      let step = nodeOf(at.board, at.node);
      if (!step) throw agentErrors.collaboration_unknown("Cannot queue on an unreadable conversation board", { key: "workbench.prologue.error.board-unavailable" });
      // A wait hangs on a step under way: a session that never ran is put under way, and waits once the wait is armed.
      if (step.state === "ready") { await runtime.boards.transition({ ref: boardRef(at.board), nodeId: at.node, to: "running" }); step = nodeOf(at.board, at.node)!; }
      const armed = await runtime.waits.arm({ session, reason, by: "app", arrangement: {
        scope: { kind: "board-step", board: at.board, node: at.node, generation: step.generation }, on: [{ kind: "node", board: work.board, node: work.node }],
        mode: "all", until: "success", onFailure: "block", onEarlyContinue: "keep", autoContinue: true,
      } });
      // No round of this session runs now: the step waits (a running round would hand it over when it ends).
      if (!armed.already && nodeOf(at.board, at.node)?.state === "running") await runtime.boards.transition({ ref: boardRef(at.board), nodeId: at.node, to: "waiting" });
      return { waitId: armed.wait.ref.id, already: armed.already };
    },
  };
}
