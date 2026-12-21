import { refusalWords, savedRefusal, savedRefusalWords, type SavedRefusal } from "./prologue-refusals.js";
import { answerProblems } from "./prologue-questions.js";
import { originalRunEvents } from "./prologue-original-inputs.js";
import { canonicalCallerOpening } from "./prologue-session-opening.js";
import { projectPeerNotice } from "./prologue-peer-notices.js";
import { createHash } from "node:crypto";
import { projectInputReceipts, type ModelEvent, type Runtime, type Session, type SubagentHandle } from "@prologue/sdk";
import type { AgentRunRef, AgentSubagentConversation, AgentSubagentRequestResult, AgentSubagentsCapability } from "@molis-ai/molis-work-contracts/services/agent-host";
import { agentErrors } from "../errors.js";
import { applyRunEvent, emptyPrologueStreamState } from "./prologue-stream.js";
import type { PrologueSubagentHooks, PrologueSubagentProjection } from "./prologue-subagents.js";

/** Whether a step is still at the generation a scope names (it has not changed hands, been cancelled or retried since). */
function assertInScope(runtime: Runtime, board: Parameters<Runtime["boards"]["get"]>[0], scope: { readonly node: string; readonly generation: number }): void {
  if (runtime.boards.get(board).nodes.find(one => one.id === scope.node)?.generation !== scope.generation) throw new Error("scope changed");
}

/** A read-only projection of retained SDK scope; the SDK rechecks authority itself on send/continue. */
export const SUBTASK_AUTHORITY_KEYS = {
  unverified: "workbench.prologue.error.subtask-authority",
  reassigned: "workbench.prologue.error.subtask-reassigned",
} as const;

export function subagentAuthorityProblem(runtime: Runtime, child: SubagentHandle): keyof typeof SUBTASK_AUTHORITY_KEYS | undefined {
  try {
    const seen = new Set<string>();
    for (;;) {
      if (seen.has(child.ref.id) || !child.authority) return "unverified";
      seen.add(child.ref.id);
      assertInScope(runtime, child.authority.board, child.authority);
      const owner = runtime.boards.get(child.authority.board).nodes.find(one => one.id === child.authority!.node)?.assignee;
      if (owner?.kind !== "session" || ![child.session.id, child.parentSession.id].includes(owner.id)) return "reassigned";
      const parent = runtime.subagents.list().find(one => one.session.id === child.parentSession.id && (one.attempts ?? [one.run]).some(run => run.id === child.parentRun.id));
      if (parent) { child = parent; continue; }
      // Dispatched by a round bound to its board and holding no step: the board itself is the root of the authority.
      if (child.authority.fromBoard) return undefined;
      const scope = runtime.boards.attemptOf(child.parentRun);
      if (!scope) return "unverified";
      assertInScope(runtime, scope.board, scope);
      return undefined;
    }
  } catch { return "unverified"; }
}

/** The original Session queue proves which answered question is waiting; text equality never proves an answer request. */
type ChildPendings = Awaited<ReturnType<Runtime["effects"]["pendings"]["readByOrigin"]>>;
const childPendings = (runtime: Runtime, child: SubagentHandle) => runtime.effects.pendings.readByOrigin({ session: child.session.id, run: child.run.id });

async function queuedAnswer(session: Session | undefined, child: SubagentHandle, pendings: ChildPendings) {
  if (!pendings.some(settledQuestionKey)) return undefined;
  const queued = (await session?.inputQueue())?.queued ?? [];
  for (const pending of pendings) {
    const key = settledQuestionKey(pending);
    if (!key) continue;
    const input = queued.find(input => input.key === key && input.from?.run === child.run.id && !input.from.applied);
    if (input) return { pending_id: pending.ref.id, pending_revision: pending.ref.revision, input_id: input.inputId };
  }
  return undefined;
}

function settledQuestionKey(pending: { state: string; kind: string; ref: { id: string } }): string | undefined {
  return pending.state === "settled" && ["text", "questionnaire"].includes(pending.kind) ? `answer.${pending.ref.id}` : undefined;
}

function recoveredAnswerOrigin(event: ModelEvent) {
  if (event.type === "prompt" && event.role === "user" && event.key?.startsWith("answer.") && event.key === event.steerId && event.carried?.from) {
    return { key: event.key, run: event.carried.from };
  }
}

async function readConversationAttempt(runtime: Runtime, session: Session, { ref: attempt, events }: PrologueSubagentProjection["attempts"][number], person: string | undefined, task: string | undefined, display?: string) {
  const latest = emptyPrologueStreamState();
  const messages: AgentSubagentConversation["messages"] = [];
  const canonical = canonicalCallerOpening(events);
  const personal = person !== undefined && canonical === person;
  const opening = personal || task !== undefined && canonical === task
    ? events.find(event => event.type === "prompt" && event.role === "user" && event.source === undefined && event.steerId === undefined && event.carried === undefined) : undefined;
  let openingTurn: string | undefined;
  for (const event of events) {
    // A recovered answer's model handoff is question data. The original Pending retains the answer.
    const answer = recoveredAnswerOrigin(event);
    if (answer && (await runtime.effects.pendings.readByOrigin({ session: session.ref.id, run: answer.run })).some(pending => settledQuestionKey(pending) === answer.key)) continue;
    applyRunEvent(latest, projectPeerNotice(runtime, session.ref, event), null);
    if (event === opening) openingTurn = latest.turns.at(-1)?.turn_id;
  }
  const ref = { session_id: session.ref.id, run_id: attempt.id };
  for (const turn of latest.turns) {
    if (turn.kind === "system") continue;
    // A caller role does not attest authorship: only the protected continue or an original input receipt does.
    const isOpening = turn.kind === "user" && !turn.steer;
    const original = turn.steer?.original;
    const shown = original ? { kind: "user" as const, text: original.text }
      : !isOpening ? {} : turn.turn_id !== openingTurn ? { kind: "notice" as const, text: "", notice: "task-unavailable" as const }
      : personal ? { kind: "user" as const }
      : { kind: "notice" as const, text: display ?? turn.text };
    messages.push({ ...turn, ...shown, turn_id: `${attempt.id}:${turn.turn_id}`, run: ref });
  }
  if (latest.streaming) messages.push({ turn_id: `${attempt.id}:assistant-${latest.turns.length + 1}`, kind: "assistant", text: latest.streaming, at: latest.streaming_at, run: ref });
  return { latest, messages };
}

const commandName = "molis.subagent.command";
/** The command ledger is read again by checkRequest, possibly in a different language. */
type StoredCommandResult = Exclude<AgentSubagentRequestResult, { state: "not-applied" }>
  | (Omit<Extract<AgentSubagentRequestResult, { state: "not-applied" }>, "reason"> & { failure: SavedRefusal });

function commandResult(result: StoredCommandResult): AgentSubagentRequestResult {
  if (result.state !== "not-applied") return result;
  const { failure, ...receipt } = result;
  return { ...receipt, reason: savedRefusalWords(failure) };
}

const requestKey = (run: AgentRunRef, id: string, request: string, actor: string) => `molis-child-${createHash("sha256").update(JSON.stringify([run.session_id, run.run_id, id, actor, request])).digest("hex")}`;

/** SAI-03/04/05/08/09: no Host message ledger, no speculative retry and no selection-dependent late writes. */
export function subagentConversation(
  runtime: Runtime,
  owned: (run: AgentRunRef, id: string) => SubagentHandle,
  project: (run: AgentRunRef, child: SubagentHandle) => Promise<PrologueSubagentProjection>,
  hooks: PrologueSubagentHooks,
): Pick<AgentSubagentsCapability, "conversation" | "command" | "checkRequest" | "assertCurrent"> {
  const conversation: NonNullable<AgentSubagentsCapability["conversation"]> = async (run, id) => {
    let child = owned(run, id);
    if (child.state === "reconcile-required") { await runtime.sessions.inspectRecovery(child.session); child = owned(run, id); }
    const { session, view, attempts, personOpenings, retryOpenings } = await project(run, child);
    const messages: AgentSubagentConversation["messages"] = [];
    let latest = emptyPrologueStreamState();
    for (const attempt of attempts) {
      const person = attempt === attempts[0] ? undefined : personOpenings?.[attempt.ref.id];
      const base = view.continuation_task?.status === "available" ? view.continuation_task.text : undefined;
      const retry = attempt !== attempts[0] && base !== undefined ? retryOpenings?.[attempt.ref.id] : undefined;
      const task = attempt === attempts[0] ? base : retry?.text;
      // Show the proven delegation and feedback only after matching the exact SDK opening. Keep the
      // Host's retry protocol and evidence frame out of the person's chat, even after reopening.
      const display = retry?.kind === "retry" ? [base, retry.reason].filter(Boolean).join("\n\n") : undefined;
      const projected = await readConversationAttempt(runtime, session, attempt, person, task, display);
      latest = projected.latest;
      for (const turn of projected.messages) messages.push(turn);
    }
    const problem = subagentAuthorityProblem(runtime, child);
    const unavailable = problem ? SUBTASK_AUTHORITY_KEYS[problem] : view.state === "reconcile-required" ? "workbench.subtask-conversation.reconcile" : undefined;
    const capped = !unavailable && view.state !== "running" && view.budget && view.budget.attempt >= view.budget.max_attempts;
    const reason = unavailable ?? (capped ? "workbench.prologue.error.attempt-limit" : undefined);
    const pendings = await childPendings(runtime, child);
    const open = pendings.filter(one => one.state === "open");
    const pending = new Map(open.map(one => [one.ref.id, one.ref.revision]));
    const questions = hooks.readQuestion ? (await Promise.all(open.filter(one => ["text", "questionnaire"].includes(one.kind))
      .map(one => hooks.readQuestion!(run, child, one.ref.id, one.ref.revision)))).filter(one => one !== null) : [];
    const queued = await queuedAnswer(session, child, pendings);
    return { child: view, messages, phase: view.queue_unconfirmed ? "reconcile-required" : latest.phase, questions,
      ...(queued ? { queued_answer: { pending_id: queued.pending_id, pending_revision: queued.pending_revision } } : {}),
      approvals: latest.awaiting_approval.filter(one => pending.has(one.pending_id)).map(({ pending_id }) => ({ pending_id, pending_revision: pending.get(pending_id)! })),
      ...(reason ? { input_unavailable: refusalWords(reason) } : {}),
      ...(capped && hooks.extendBudget ? { extend_budget_available: true } : {}) };
  };
  return {
    conversation,
    assertCurrent(run, id, childRun, answered) {
      const child = owned(run, id);
      // A parked answer starts a new attempt. Only a receipt for this parent's answer to the immediately
      // preceding attempt keeps the question material valid. Control operations always require the exact Run.
      const receipt = answered && runtime.effects.pendings.get({ kind: "pending", id: answered.pending_id, revision: answered.revision });
      const resumed = receipt?.state === "settled" && receipt.origin?.session === childRun.session_id
        && receipt.origin.run === childRun.run_id && receipt.answeredBy?.session === run.session_id
        && receipt.answeredBy.run === answered?.by && child.attempts?.at(-2)?.id === childRun.run_id
        && child.attempts.at(-1)?.id === child.run.id;
      if (child.session.id !== childRun.session_id || (child.run.id !== childRun.run_id && !resumed))
        throw agentErrors.collaboration_unknown("Original subtask run changed", { key: "workbench.prologue.error.subtask-changed" });
      const reason = subagentAuthorityProblem(runtime, child);
      if (reason) throw agentErrors.capability_unavailable("Cannot verify subtask authority", { key: SUBTASK_AUTHORITY_KEYS[reason] });
    },
    async checkRequest(run, id, request, actor) {
      const child = owned(run, id), key = requestKey(run, id, request, actor);
      const result = await runtime.inspectIdempotent<StoredCommandResult>({ command: commandName, key });
      if (result.state === "completed") return commandResult(result.value);
      // The input may have been durably accepted before its notice or the outer command receipt failed. Read its
      // original Run ledger; a retained InputRef proves acceptance even when the command owner still says pending.
      const session = await runtime.sessions.open(child.session);
      if (session) for (const attempt of child.attempts ?? [child.run]) {
        const receipt = projectInputReceipts(await originalRunEvents(session, attempt)).find(one => one.key === key);
        if (receipt) return { state: "applied", run: { session_id: child.session.id, run_id: attempt.id }, input_id: receipt.steerId };
      }
      // An absent SDK claim cannot prove that the original transport is no longer preparing it.
      return { state: "unknown" };
    },
    async command(run, id, submitted, control) {
      const input = structuredClone(submitted), child = owned(run, id);
      const key = requestKey(run, id, input.request_id, control.actor_id);
      if ((input.kind === "send" || input.kind === "continue") && (!input.text.trim() || input.text !== control.original_text)) {
        throw agentErrors.capability_unavailable("Missing proof of original subtask input", { key: "common.error.invalid" });
      }
      // A parent answers one Pending under one stable request. Refuse an invalid
      // candidate before claiming that request so the same question can still be
      // corrected. The owner validates again at acceptance, including on recovery.
      if (input.kind === "answer" && control.fromParent && input.answers) {
        const pending = runtime.effects.pendings.get({ kind: "pending", id: input.pending_id, revision: input.pending_revision });
        if (pending?.kind === "questionnaire" && pending.state === "open" && pending.purpose === "information"
          && pending.origin?.run === child.run.id && pending.origin.session === child.session.id
          && pending.questionParent?.session === run.session_id && !subagentAuthorityProblem(runtime, child)) {
          const problems = answerProblems(pending.questions, input.answers);
          if (problems.length) return { state: "not-applied", problems,
            reason: refusalWords("workbench.prologue.error.answers-invalid", { count: problems.length }) };
        }
      }
      const result = await runtime.idempotent<StoredCommandResult>({ command: commandName, key,
        fingerprint: createHash("sha256").update(JSON.stringify([input.kind, input.child_run.session_id, input.child_run.run_id,
          "text" in input ? input.text : null, "pending_id" in input ? input.pending_id : null, "pending_revision" in input ? input.pending_revision : null, input.kind === "answer" ? input.answers : null, ...(control.fromParent ? [control.fromParent] : []), "attempts" in input ? input.attempts : null,
          input.kind === "retry" ? input.source ?? "user-requested" : null, input.kind === "retry" ? input.reason ?? null : null])).digest("hex") }, async () => {
        let current = owned(run, id);
        if (current.session.id !== input.child_run.session_id || current.run.id !== input.child_run.run_id) return { state: "not-applied", failure: { code: "agent.collaboration_conflict", text_key: "workbench.prologue.error.subtask-changed" } };
        const reason = subagentAuthorityProblem(runtime, current);
        if (reason) return { state: "not-applied", failure: { code: "agent.capability_unavailable", text_key: SUBTASK_AUTHORITY_KEYS[reason] } };
        await control.execution.beforeStart?.(); control.execution.assertBeforeStart?.();
        if (owned(run, id).run.id !== current.run.id) return { state: "not-applied", failure: { code: "agent.collaboration_conflict", text_key: "workbench.prologue.error.subtask-changed" } };
        if (input.kind === "answer") {
          if (!hooks.answerQuestion) return { state: "not-applied", failure: { code: "agent.capability_unavailable", text_key: "workbench.agent-question-card.this-question-cannot-be-answered-right-now" } };
          try {
            const delivery = await hooks.answerQuestion(run, current, input, control.fromParent);
            return { state: "applied", run: input.child_run, answer_delivery: delivery };
          } catch (error) {
            // Only owner validation refusals prove non-acceptance. Storage/transport loss remains unknown.
            if (error && typeof error === "object" && "code" in error && ["agent.answer_invalid", "agent.pending_not_open", "PENDING_ALREADY_SETTLED", "PENDING_EXPIRED"].includes(String(error.code))) {
              const failure = savedRefusal(error);
              const closed = !failure.text_key && failure.code !== "agent.answer_invalid";
              return { state: "not-applied", failure: closed ? { ...failure, text_key: "common.agent.question.closed" } : failure,
                ...("problems" in error ? { problems: error.problems as never } : {}) };
            }
            throw error;
          }
        }
        if (input.kind === "stop") {
          await runtime.subagents.cancel(current.ref);
          return { state: "applied", run: input.child_run };
        }
        if (input.kind === "extend-budget") {
          if (!hooks.extendBudget || !Number.isSafeInteger(input.attempts) || input.attempts < 1 || input.attempts > 10) return { state: "not-applied", failure: { code: "agent.collaboration_conflict", text_key: "workbench.prologue.error.budget-unavailable" } };
          await hooks.extendBudget(run, id, input.attempts);
          return { state: "applied", run: input.child_run };
        }
        if (input.kind === "send") {
          if (current.state !== "running") return { state: "not-applied", failure: { code: "agent.message_closed", text_key: "workbench.prologue.error.subtask-ended" } };
          const receipt = await runtime.subagents.send({ child: child.ref, parent: { session: child.parentSession, run: child.parentRun }, expectedRun: current.run,
            key, text: input.text, original: { text: input.text, source: "person" } });
          return { state: "applied", run: input.child_run, input_id: receipt.inputId };
        }
        if (input.kind === "resume-answer" && current.state === "reconcile-required") { await runtime.sessions.inspectRecovery(current.session); current = owned(run, id); }
        const queued = input.kind === "resume-answer" ? await queuedAnswer(await runtime.sessions.open(current.session), current, await childPendings(runtime, current)) : undefined;
        if (input.kind === "resume-answer" && (!queued || queued.pending_id !== input.pending_id || queued.pending_revision !== input.pending_revision)) return { state: "not-applied", failure: { code: "agent.input_not_queued", text_key: "workbench.prologue.error.answer-unqueued" } };
        if (current.state === "running" || current.state === "reconcile-required") return { state: "not-applied", failure: { code: "agent.collaboration_conflict", text_key: "workbench.prologue.error.subtask-busy" } };
        const { view } = await project(run, current);
        if (!hooks.continueChild || view.continuation_task?.status !== "available") return { state: "not-applied", failure: { code: "agent.capability_unavailable", text_key: "workbench.subtask-conversation.notice.task-unavailable" } };
        if (view.budget && view.budget.attempt >= view.budget.max_attempts) return { state: "not-applied", failure: { code: "agent.collaboration_conflict", text_key: "workbench.prologue.error.attempt-limit" } };
        let next: AgentRunRef;
        try {
          next = await hooks.continueChild({ parentRun: run, child: current, baseTask: view.continuation_task.text,
            source: input.kind === "retry" ? input.source ?? "user-requested" : "user-requested", actorId: control.actor_id,
            ...(input.kind === "retry" ? { reason: input.reason } : input.kind === "resume-answer" ? { queued: [queued!.input_id] } : { text: input.text }),
            attemptNumber: (view.budget?.attempt ?? 1) + 1, requestKey: key, execution: control.execution });
        } catch (error) {
          // This Host refusal is raised before continuing; the original queued answer has not been consumed.
          if (error instanceof Error && "code" in error && error.code === "agent.directory_unauthorized") return { state: "not-applied", failure: savedRefusal(error) };
          throw error;
        }
        if (!next) throw agentErrors.control_failed("Missing receipt for the resumed run", { key: "common.error.internal" });
        return { state: "applied", run: next };
      });
      return commandResult(result.value);
    },
  };
}
