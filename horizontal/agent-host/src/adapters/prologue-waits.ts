import { ACTION_QUERY_CHECKER, FILE_PRESENT_CHECKER, matchedState } from "./prologue-checkers.js";
import type { BackgroundTask, ExactRef, HeldWait, Runtime, WaitCondition } from "@prologue/sdk";
import type { AgentBackgroundTask } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { AgentCollaborationCondition, AgentCollaborationControl, AgentCollaborationPort, AgentCollaborationSessionView, AgentCollaborationWait, AgentContinuationView } from "@molis-ai/molis-work-contracts/services/agent-collaboration";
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
  if (condition.kind === "command") return { ref: condition.task, label: `后台命令 ${runtime.background.get(condition.task)?.summary ?? condition.task}${condition.until === "output" ? (condition.match ? `输出「${condition.match}」` : "的新输出") : "结束"}` };
  if (condition.kind === "envelope") {
    let to: string | undefined;
    try { to = runtime.delivery.get(condition.envelope).to.id; } catch { to = undefined; }
    return { ref: condition.envelope.id, label: `会话「${to ? await sessions.title(to) : "?"}」的答复` };
  }
  if (condition.kind === "node") {
    const node = boardNode(runtime, condition.board, condition.node);
    const sessionTitle = node?.assignee?.kind === "session" ? await sessions.projectTitle(condition.board, node.assignee.id) : undefined;
    const title = sessionTitle ?? node?.title ?? condition.node;
    return { ref: `${condition.board}/${condition.node}`, label: `${title}那一步` };
  }
  if (condition.kind === "pending") return { ref: condition.pending.id, label: "你的回答" };
  return { ref: condition.check.checker.id, label: condition.check.source ? `${condition.check.source.kind} ${condition.check.source.id}` : "外部检查" };
};

/** Render a local explanation from the original parameters and the SDK's facts, without sending that explanation back. */
function observationNote(condition: WaitCondition, seen: HeldWait["observations"][number]): string | undefined {
  if (condition.kind !== "external") return seen.note;
  if (seen.checkerError?.code === "CHECKER_FAILED") return "暂时无法读取请求状态，稍后重试";
  const { checker, params } = condition.check;
  if (checker.id === FILE_PRESENT_CHECKER.id) {
    const file = params as { path: string; marker?: string; failed_marker?: string };
    if (seen.status === "failed") return `出现了失败标记 ${file.failed_marker}`;
    if (seen.status === "satisfied") return `看到了 ${file.path}${file.marker ? ` 和完成标记 ${file.marker}` : ""}；只说明文件在，不证明内容对，也不证明生成成功`;
    switch (seen.note) {
      case "old": return `${file.path} 比登记它的那一轮还旧，不算`;
      case "empty": return `${file.path} 还是空的`;
      case "absent": return `还没有 ${file.path}`;
      case "missing_marker": return `有 ${file.path}，还没有完成标记 ${file.marker}`;
    }
  }
  if (checker.id === ACTION_QUERY_CHECKER.id) {
    switch (seen.note) {
      case "unavailable": return "动作暂不可用";
      case "missing_state": return "动作的回答里没有这个状态";
      case "unlisted_state": return "动作的回答不在给定的状态里";
    }
    const { status } = params as { status: Record<string, string[]> };
    const state = status[seen.status]?.find((_, index) => matchedState(seen.status, index) === seen.note);
    if (state !== undefined) return `回答 ${state}`;
  }
  if (seen.checkerError?.code === "CHECKER_UNKNOWN") return "暂时无法读取请求状态，稍后重试";
  return seen.note;
}

const waitView = async (runtime: Runtime, sessions: WaitSessions, wait: StepWait): Promise<AgentCollaborationWait> => {
  const conditions: AgentCollaborationCondition[] = [];
  for (const [index, condition] of wait.on.entries()) {
    const seen = wait.observations[index]!, named = await conditionLabel(runtime, sessions, condition);
    const note = observationNote(condition, seen);
    conditions.push({ kind: condition.kind, ...named, last: { status: seen.status, at: iso(seen.atMs), ...(note ? { note } : {}), ...(seen.checkerError ? { checker_error: seen.checkerError.code } : {}) } });
  }
  // The SDK arms its background-child wait with an "asks since" cursor on each step.
  // A model's own board-wait has no such cursor. Keep its reason verbatim.
  const background = wait.by === "agent" && wait.on.length > 0 && wait.on.every(one => one.kind === "node" && one.asks !== undefined);
  return { wait_id: wait.ref.id, session_id: wait.session.id, ...(background ? { background_subtasks: true as const } : {}), ...(wait.run ? { run_id: wait.run.id } : {}), taskboard_id: wait.scope.board, node_id: wait.scope.node,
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
            scope: wait.scope, note: control.note ?? "用户取消了等待后的接续", atMs: at, human: { kind: "human", id: actorId } });
          return sessionView(wait.session.id);
        }
        if (!continuation || !stillHeld(wait, continuation)) throw agentErrors.collaboration_conflict("Wait already ended", { key: "workbench.prologue.error.wait-ended" });
        // The step the wait held for the person goes back to ready: the person giving the wait up is their decision, on its record.
        const held = control.kind === "cancel-wait" ? nodeOf(wait.scope.board, wait.scope.node) : undefined, ref = boardRef(wait.scope.board);
        if (held?.state === "blocked") await runtime.boards.report({ ref, expectedVersion: runtime.boards.get(ref).version, nodeId: held.id, by: undefined,
          human: { kind: "human", id: actorId }, override: true, note: control.note ?? "用户取消了等待", atMs: at, to: "ready" });
        else if (held?.state === "needs-reconciliation") await runtime.boards.transition({ ref, nodeId: held.id, to: "ready" });
        return sessionView(wait.session.id);
      }
      if (control.kind === "cancel-wait") await runtime.waits.cancel(wait.ref.id, control.note ?? "用户取消了等待");
      else await runtime.waits.continueEarly(wait.ref.id, control.note ?? "用户选择不再等，直接接着做");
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
