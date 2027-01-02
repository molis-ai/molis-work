import { refusalWords, savedRefusal, savedRefusalWords, type SavedRefusal } from "./prologue-refusals.js";
import { commandEndOf, stopSdkRun } from "./prologue-common.js";
import { originalRunEvents } from "./prologue-model-switch.js";
import { canonicalCallerOpening, childGeneration, type ChildAttemptOpening, type ChildOpeningFact, type SessionIndexStore } from "./prologue-session-index.js";
import { projectPeerNotice } from "./prologue-recovery.js";
import { projectHostInput } from "./prologue-inputs.js";
import { answerProblems } from "./prologue-questions.js";
import { sha256Json, errorCode } from "@molis-ai/molis-work-plugin-sdk";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { HELPER_ROLE_ID } from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import { projectInputReceipts, WORKSPACE_COMMAND_RECEIPT_KIND, type WorkspaceCommandRecord, type ModelEvent, type Runtime, type Session, type SubagentHandle, isTerminalEventType, type SubagentStartedObserver, type ExactRef } from "@prologue/sdk";
import { agentUsageFieldCoverage, isTerminalAgentPhase, type AgentRunPhase, type AgentRunRef, type AgentSubagentConversation, type AgentSubagentRequestResult, type AgentSubagentsCapability, type AgentFrozenSubagentRole, type AgentSubagentAttemptSummary, type AgentSubagentRetrySource, type AgentSubagentView, type AgentStartExecution, type AgentUsageCoverage, type AgentActionClient } from "@molis-ai/molis-work-contracts/services/agent-host";
import { agentErrors } from "../errors.js";
import { applyRunEvent, emptyPrologueStreamState, type PrologueEvent, type PrologueStreamState } from "./prologue-stream.js";
import { DEFAULT_ASSISTANT_BUDGETS } from "@molis-ai/molis-work-contracts/services/assistant-budgets";
import type { AgentAnswerControl, AgentPendingQuestion } from "@molis-ai/molis-work-contracts/services/agent-interaction";
import { readResource, type PrologueRuntimePort } from "./prologue-node-kit.js";
import { planPrefix } from "./prologue-session-index.js";
import { isDeepStrictEqual } from "node:util";
import { MATERIALS_NOTICE, type OwnedPrompt } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { hostSupplement, supplementContext, supplementIdentity, type NoteFacts, type SupplementContext } from "../material-instructions.js";
import type { MaterialDispatch, SelectPrompt } from "../model-dispatch.js";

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

async function readConversationAttempt(session: Session, visible: (event: ModelEvent) => PrologueEvent, { ref: attempt, events }: PrologueSubagentProjection["attempts"][number], person: string | undefined, task: string | undefined, display?: string) {
  const latest = emptyPrologueStreamState();
  const messages: AgentSubagentConversation["messages"] = [];
  const canonical = canonicalCallerOpening(events);
  const personal = person !== undefined && canonical === person;
  const opening = personal || task !== undefined && canonical === task
    ? events.find(event => event.type === "prompt" && event.role === "user" && event.source === undefined && event.steerId === undefined && event.carried === undefined) : undefined;
  let openingTurn: string | undefined;
  for (const event of events) {
    applyRunEvent(latest, visible(event), null);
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

const requestKey = (run: AgentRunRef, id: string, request: string, actor: string) => `molis-child-${sha256Json([run.session_id, run.run_id, id, actor, request])}`;

/**
 * Only the original pendings tell us whether the person answered. Preserve a parked question or review.
 * A terminal receipt alone cannot say whether a write still needs to be checked.
 */
function childPhase(view: AgentSubagentView, replayed: AgentRunPhase, open: ChildPendings): AgentRunPhase {
  if (view.queue_unconfirmed || view.state === "reconcile-required" && isTerminalAgentPhase(replayed)) return "reconcile-required";
  if (view.state !== "running" || replayed !== "awaiting-review" && replayed !== "awaiting-input") return replayed;
  return open.some(one => one.kind === "effect-approval") ? "awaiting-review" : open.length ? "awaiting-input" : "running";
}

/** SAI-03/04/05/08/09: no Host message ledger, no speculative retry and no selection-dependent late writes. */
function subagentConversation(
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
    // The notes a subtask is given are kept with its parent's session (`steerNotice`).
    const visible = (event: ModelEvent) => projectHostInput(hooks.inputs, run.session_id, projectPeerNotice(runtime, session.ref, event));
    let latest = emptyPrologueStreamState();
    for (const attempt of attempts) {
      const person = attempt === attempts[0] ? undefined : personOpenings?.[attempt.ref.id];
      const base = view.continuation_task?.status === "available" ? view.continuation_task.text : undefined;
      const retry = attempt !== attempts[0] && base !== undefined ? retryOpenings?.[attempt.ref.id] : undefined;
      const task = attempt === attempts[0] ? base : retry?.text;
      // Show the proven delegation and feedback only after matching the exact SDK opening. Keep the
      // Host's retry protocol and evidence frame out of the person's chat, even after reopening.
      const display = retry?.kind === "retry" ? [base, retry.reason].filter(Boolean).join("\n\n") : undefined;
      const projected = await readConversationAttempt(session, visible, attempt, person, task, display);
      latest = projected.latest;
      for (const turn of projected.messages) messages.push(turn);
    }
    const problem = subagentAuthorityProblem(runtime, child);
    const unavailable = problem ? SUBTASK_AUTHORITY_KEYS[problem] : view.state === "reconcile-required" ? "common.conversation.reconcile" : undefined;
    const capped = !unavailable && view.state !== "running" && view.budget && view.budget.attempt >= view.budget.max_attempts;
    const reason = unavailable ?? (capped ? "workbench.prologue.error.attempt-limit" : undefined);
    const pendings = await childPendings(runtime, child);
    const open = pendings.filter(one => one.state === "open");
    const pending = new Map(open.map(one => [one.ref.id, one.ref.revision]));
    const questions = hooks.readQuestion ? (await Promise.all(open.filter(one => ["text", "questionnaire"].includes(one.kind))
      .map(one => hooks.readQuestion!(run, child, one.ref.id, one.ref.revision)))).filter(one => one !== null) : [];
    const queued = await queuedAnswer(session, child, pendings);
    return { child: view, messages, phase: childPhase(view, latest.phase, open), questions,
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
        fingerprint: sha256Json([input.kind, input.child_run.session_id, input.child_run.run_id,
          "text" in input ? input.text : null, "pending_id" in input ? input.pending_id : null, "pending_revision" in input ? input.pending_revision : null, input.kind === "answer" ? input.answers : null, ...(control.fromParent ? [control.fromParent] : []), "attempts" in input ? input.attempts : null,
          input.kind === "retry" ? input.source ?? "user-requested" : null, input.kind === "retry" ? input.reason ?? null : null]) }, async () => {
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
          hooks.stopping?.(current.run.id);
          // Told ahead of the end, so the round that sent it reads both together.
          if (control.by_person && current.state === "running") await hooks.stoppedByPerson?.(current);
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
        if (!hooks.continueChild || view.continuation_task?.status !== "available") return { state: "not-applied", failure: { code: "agent.capability_unavailable", text_key: "common.conversation.notice.task-unavailable" } };
        if (view.budget && view.budget.attempt >= view.budget.max_attempts) return { state: "not-applied", failure: { code: "agent.collaboration_conflict", text_key: "workbench.prologue.error.attempt-limit" } };
        let next: AgentRunRef;
        try {
          next = await hooks.continueChild({ parentRun: run, child: current, baseTask: view.continuation_task.text,
            source: input.kind === "retry" ? input.source ?? "user-requested" : "user-requested", actorId: control.actor_id,
            ...(input.kind === "retry" ? { reason: input.reason } : input.kind === "resume-answer" ? { queued: [queued!.input_id] } : { text: input.text }),
            attemptNumber: (view.budget?.attempt ?? 1) + 1, requestKey: key, execution: control.execution });
        } catch (error) {
          // This Host refusal is raised before continuing; the original queued answer has not been consumed.
          if (errorCode(error) === "agent.directory_unauthorized") return { state: "not-applied", failure: savedRefusal(error) };
          throw error;
        }
        if (!next) throw agentErrors.control_failed("Missing receipt for the resumed run", { key: "common.error.internal" });
        return { state: "applied", run: next };
      });
      return commandResult(result.value);
    },
  };
}

export const SUBAGENT_DEFAULT_MAX_ATTEMPTS = 2;

interface PrologueSubagentProvenance {
  path: string | null;
  roles: Array<[string, AgentFrozenSubagentRole]>;
  errors?: Record<string, string>;
  child_openings?: ChildOpeningFact[];
  /** The parent round's plan revision: a child's cell id is shown as the plan's own step id. */
  plan_revision?: number;
  budgets?: Record<string, { max_attempts: number }>;
  person_openings?: Record<string, string>;
  retry_openings?: Record<string, ChildAttemptOpening>;
  nodes?: Record<string, string>;
}

type AttemptFacts = Pick<AgentSubagentView, "checks" | "started_at" | "ended_at">;

export interface PrologueSubagentHooks {
  /** The Host's record of what it told each session's rounds and their subtasks. */
  inputs: Pick<SessionIndexStore, "supplement">;
  unconfirmedQueues?: WeakSet<SubagentHandle>;
  /** Said right before the runtime is asked to stop this attempt. */
  stopping?(run: string): void;
  /** When this attempt of a child began and ended, and what the person's checks came to in it. */
  attemptOf?(run: AgentRunRef): Promise<AttemptFacts | undefined>;
  /** The person themselves stops this child, which has not ended yet. */
  stoppedByPerson?(child: SubagentHandle): Promise<void>;
  waitingForSlot?(session: string): boolean;
  defaultMaxTurns?: number;
  readQuestion?(parent: AgentRunRef, child: SubagentHandle, id: string, revision: number): Promise<AgentPendingQuestion | null>;
  answerQuestion?(parent: AgentRunRef, child: SubagentHandle, answer: AgentAnswerControl, fromParent?: import("@molis-ai/molis-work-contracts/services/agent-host").AgentParentAnswer): Promise<"delivered" | "queued">;
  extendBudget?(run: AgentRunRef, subagentId: string, addAttempts: number): Promise<void>;
  continueChild?(input: {
    parentRun: AgentRunRef;
    child: SubagentHandle;
    baseTask: string;
    reason?: string;
    source?: AgentSubagentRetrySource;
    reservation?: string;
    actorId: string;
    attemptNumber: number;
    requestKey: string;
    text?: string;
    queued?: string[];
    execution?: AgentStartExecution;
  }): Promise<AgentRunRef>;
}


interface PrologueSubagentProjection {
  session: Session;
  attempts: { ref: ExactRef<"run">; events: readonly ModelEvent[] }[];
  view: AgentSubagentView;
  personOpenings?: Record<string, string>;
  retryOpenings?: Record<string, ChildAttemptOpening>;
}

/** What a child's own ledger says, before the parent's provenance is laid over it. */
interface ChildLedgerFacts {
  /** `sealed`: the attempt's ledger has the SDK's terminal event, so it takes no more events. */
  attempts: { ref: ExactRef<"run">; sealed: boolean; terminal?: "completed" | "failed" | "cancelled"; usage?: AgentSubagentView["usage"]; stop_reason?: string }[];
  latest: Pick<PrologueStreamState, "activity" | "usage" | "stop_reason" | "error_code" | "stop_category" | "model_failure"> & { result: string | null };
  /** The attempts before it that changed or ran something. All their steps: a check of the person's stands at whichever of them it followed. */
  earlier: { run: string; activity: PrologueStreamState["activity"] }[];
  /** The first attempt's one caller opening; shown as the task only once the parent's provenance proves that generation. */
  opening: string | undefined;
}

async function readChildLedger(runtime: Runtime, child: SubagentHandle) {
  const session = await runtime.sessions.open(child.session);
  if (!session) throw agentErrors.session_unknown("Cannot read original subtask session", { key: "workbench.prologue.error.session-missing" });
  const attempts: PrologueSubagentProjection["attempts"] = [];
  for (const ref of child.attempts?.length ? child.attempts : [child.run]) attempts.push({ ref, events: await originalRunEvents(session, ref) });
  return { session, attempts };
}

function childLedgerFacts(attempts: PrologueSubagentProjection["attempts"]): ChildLedgerFacts {
  let latest = emptyPrologueStreamState();
  const earlier: ChildLedgerFacts["earlier"] = [];
  const summaries = attempts.map(({ ref, events }, at) => {
    const stream = emptyPrologueStreamState();
    for (const event of events) applyRunEvent(stream, event, null);
    latest = stream;
    if (at < attempts.length - 1 && stream.activity.some(bearsOnWork)) earlier.push({ run: ref.id, activity: stream.activity.map(item => { if (bearsOnWork(item)) return item; const { output: _output, ...step } = item; return step; }) });
    const terminal = [...events].reverse().find(event => event.type === "completed" || event.type === "failed" || event.type === "cancelled")?.type as ChildLedgerFacts["attempts"][number]["terminal"];
    return { ref, sealed: events.some(event => isTerminalEventType(event.type)), ...(terminal ? { terminal } : {}),
      ...(stream.usage ? { usage: stream.usage } : {}), ...(stream.stop_reason ? { stop_reason: stream.stop_reason } : {}) };
  });
  return {
    attempts: summaries, earlier,
    latest: { activity: latest.activity, usage: latest.usage, stop_reason: latest.stop_reason, error_code: latest.error_code, stop_category: latest.stop_category,
      model_failure: latest.model_failure,
      result: latest.turns.filter(turn => turn.kind === "assistant").map(turn => turn.text).join("\n\n") || null },
    opening: canonicalCallerOpening(attempts[0]!.events),
  };
}

const bearsOnWork = (item: PrologueStreamState["activity"][number]) => item.activity_kind === "file-change" || item.activity_kind === "command";

/** How the commands of an attempt that is over ended, by their own receipts: its steps do not say. One whose receipt cannot be read goes without. */
async function readEnds(runtime: Runtime, activity: PrologueStreamState["activity"], events: readonly ModelEvent[]): Promise<void> {
  const open = new Map(activity.filter(item => item.activity_kind === "command" && item.state === "completed" && item.command_end === undefined).map(item => [item.call_id, item]));
  for (const event of events) {
    const item = event.type === "command-receipt" ? open.get(event.callId) : undefined;
    if (!item || event.type !== "command-receipt") continue;
    const { kind, receipt } = await readResource(runtime, event.receiptRef).catch(() => ({})) as Partial<WorkspaceCommandRecord>;
    if (kind === WORKSPACE_COMMAND_RECEIPT_KIND && receipt?.commandId === event.commandId) item.command_end = commandEndOf({ exit_code: receipt.exitCode ?? null, timed_out: receipt.timedOut, cancelled: receipt.cancelled, ...(receipt.stopReason ? { stop_reason: receipt.stopReason } : {}) });
  }
}

function childView(
  run: AgentRunRef,
  child: SubagentHandle,
  provenance: PrologueSubagentProvenance,
  roles: ReadonlyMap<string, AgentFrozenSubagentRole>,
  defaultMaxTurns: number,
  { attempts, latest, earlier, opening }: ChildLedgerFacts,
  hooks: PrologueSubagentHooks,
  /** The Host's own record of each attempt that changed or ran something. */
  kept: ReadonlyMap<string, AttemptFacts | undefined>,
): AgentSubagentView {
  const attemptSummaries: AgentSubagentAttemptSummary[] = attempts.filter(({ ref }) => ref.id !== child.unstartedRun).map(({ ref, terminal, usage, stop_reason }, idx, admitted) => {
    // An earlier attempt that left no terminal event did not finish: a retry replaced it.
    const state: AgentSubagentView["state"] = terminal ?? (idx === admitted.length - 1 ? child.state : "failed");
    const retry = idx === 0 ? undefined : provenance.retry_openings?.[ref.id];
    const error = provenance.errors?.[ref.id] ?? stop_reason;
    return { attempt: idx + 1, run_id: ref.id, state, ...(retry?.source ? { source: retry.source } : {}), ...(retry?.reason ? { reason: retry.reason } : {}),
      ...(usage ? { usage: structuredClone(usage) } : {}), ...(error ? { error } : {}) };
  });

  const keptOf = (id: string): AttemptFacts => { const { checks, started_at, ended_at } = kept.get(id) ?? {}; return { ...(checks ? { checks: structuredClone(checks) } : {}), ...(started_at ? { started_at } : {}), ...(ended_at ? { ended_at } : {}) }; };
  const role = childGrant(roles, child.character);
  if (!role) throw agentErrors.role_not_declared("Original subtask role provenance unavailable", { key: "common.error.invalid" });
  // The Host gives no child a directory of its own: it works in its parent's, and one bound to another is not the Host's.
  if (child.workspace) throw agentErrors.directory_unauthorized("Original subtask directory provenance unavailable", { key: "workbench.prologue.error.subtask-folder" });
  const task = childGeneration(provenance.child_openings ?? [], run.run_id, child.session, attempts[0]!.ref) ? opening : undefined;
  const maxAttempts = Math.max(1, provenance.budgets?.[child.ref.id]?.max_attempts ?? SUBAGENT_DEFAULT_MAX_ATTEMPTS);
  const usedAttempts = attemptSummaries.length;
  const latestRunId = attempts[attempts.length - 1]!.ref.id;
  const latestRetrySource = usedAttempts > 1 ? provenance.retry_openings?.[latestRunId]?.source : undefined;
  const latestRetryReason = usedAttempts > 1 ? provenance.retry_openings?.[latestRunId]?.reason : undefined;
  // A number only when the receipts report input and output in full: an unknown or partial count is never shown as one (PROLOGUE-AI §6).
  const whole = (coverage: AgentUsageCoverage) => coverage === "reported" || coverage === "estimated";
  const usedTokens = latest.usage && whole(agentUsageFieldCoverage(latest.usage, "input")) && whole(agentUsageFieldCoverage(latest.usage, "output"))
    ? latest.usage.tokens.input + latest.usage.tokens.output
    : undefined;
  const blocked = !!child.queued && hooks.unconfirmedQueues?.has(child);
  // A failed receipt remains in the history even while the current handle requires a decision.
  const queued = !blocked && child.state !== "reconcile-required" && (!!child.queued || (child.state === "running" && hooks.waitingForSlot?.(child.session.id)));
  const effectiveState = blocked ? "reconcile-required" : queued ? "running" : child.state;
  const exhausted = usedAttempts >= maxAttempts && effectiveState !== "running" && effectiveState !== "completed";
  const rawNode = provenance.nodes?.[child.session.id];
  const prefix = provenance.plan_revision === undefined ? undefined : `${planPrefix(provenance.plan_revision)}.`;
  const nodeId = rawNode && prefix && rawNode.startsWith(prefix) ? rawNode.slice(prefix.length) : rawNode;
  return {
    continuation_task: task === undefined ? { status: "unavailable" } : { status: "available", text: task },
    subagent_id: child.ref.id,
    parent_run: { ...run },
    child_run: { session_id: child.session.id, run_id: child.run.id },
    ...(nodeId ? { node_id: nodeId } : {}),
    role_id: role.role_id,
    execution: role.execution,
    role_name: role.role_id === HELPER_ROLE_ID ? tryUiText("workbench.agent-host.helper") ?? role.name : role.name,
    task: task ?? "",
    state: effectiveState,
    ...(queued && { queued: true as const }),
    ...(blocked && { queue_unconfirmed: true as const }),
    result: latest.result,
    workspace_path: provenance.path,
    // Each view gets its own copies: the facts behind it may be shared by every later list.
    activity: structuredClone(latest.activity),
    ...keptOf(child.run.id),
    ...(earlier.length ? { earlier: earlier.map(({ run: id, activity }) => ({ run_id: id, activity: structuredClone(activity), ...keptOf(id) })) } : {}),
    usage: latest.usage && structuredClone(latest.usage),
    host_tools: [...role.host_tools],
    budget: {
      attempt: usedAttempts,
      max_attempts: maxAttempts,
      max_turns: defaultMaxTurns,
      ...(usedTokens !== undefined ? { used_tokens: usedTokens } : {}),
      ...(exhausted ? { exhausted: true as const } : {}),
      ...(latestRetrySource ? { retry_source: latestRetrySource } : {}),
      ...(latestRetryReason ? { retry_reason: latestRetryReason } : {}),
      ...(attemptSummaries.length > 1 ? { prior_attempts: attemptSummaries.slice(0, -1) } : {}),
    },
    ...(provenance.errors?.[child.run.id] || latest.stop_reason ? { error: provenance.errors?.[child.run.id] ?? latest.stop_reason } : {}),
    ...(latest.error_code ? { error_code: latest.error_code } : {}),
    // A subtask the Host stopped because it could not review or record what it did ended with an outcome nobody has checked.
    ...(provenance.errors?.[child.run.id] ? { stop_category: "outcome-unknown" as const } : latest.stop_category ? { stop_category: latest.stop_category } : {}),
    ...(latest.model_failure ? { model_failure: latest.model_failure } : {}),
  };
}

/** SDK owns parent/child identity and the event ledger. This projects and governs subagent attempts and budgets (BL-051). */
export function createPrologueSubagents(
  runtime: Runtime,
  provenanceOf: (run: AgentRunRef) => Promise<PrologueSubagentProvenance>,
  hooks: PrologueSubagentHooks,
): NonNullable<PrologueRuntimePort["subagents"]> {
  const owned = (run: AgentRunRef) => runtime.subagents.list().filter(child => child.parentSession.id === run.session_id && child.parentRun.id === run.run_id);
  const defaultMaxTurns = hooks.defaultMaxTurns ?? DEFAULT_ASSISTANT_BUDGETS.childTurns;

  const childOf = (run: AgentRunRef, id: string) => {
    const child = owned(run).find(one => one.ref.id === id);
    if (!child) throw agentErrors.collaboration_unknown("Subtask does not belong to this run", { key: "common.error.invalid" });
    return child;
  };
  // A child whose every attempt has its terminal event has a final ledger. The SDK hands out a new frozen handle whenever a child
  // changes (a retry, a continuation, a state), so its facts are read once per handle instead of on every list (105-2 ①). The facts
  // stay the SDK's: they live as long as its register keeps the handle and are read again after a restart.
  const settled = new WeakMap<SubagentHandle, ChildLedgerFacts>();
  /** What attempts that were gone on from changed and ran, by attempt: nothing of it changes any more, and while the next one runs it is asked for again and again. */
  const over = new Map<string, PrologueStreamState["activity"]>();
  const remember = async (child: SubagentHandle, attempts: PrologueSubagentProjection["attempts"]) => {
    const facts = childLedgerFacts(attempts);
    for (const one of facts.earlier) {
      const known = over.get(one.run);
      if (known) { one.activity = known; continue; }
      await readEnds(runtime, one.activity, attempts.find(({ ref }) => ref.id === one.run)!.events);
      if (over.size > 200) over.clear();
      over.set(one.run, one.activity);
    }
    if (facts.attempts.every(attempt => attempt.sealed)) { await readEnds(runtime, facts.latest.activity, attempts.at(-1)!.events); settled.set(child, facts); }
    return facts;
  };
  // Only an attempt that changed something can have had them look at it. They may run on once it is over, so they are no part of what is kept of it.
  const own = async (child: SubagentHandle, { latest, earlier }: ChildLedgerFacts) => new Map(await Promise.all([...earlier.map(one => one.run), ...(latest.activity.some(bearsOnWork) ? [child.run.id] : [])]
    .map(async id => [id, await hooks.attemptOf?.({ session_id: child.session.id, run_id: id })] as const)));
  // Reading the parent and the ledger can span either side of reconciliation. Refresh the same attempt only.
  const currentAttempt = (child: SubagentHandle, current: SubagentHandle | undefined) =>
    current?.run.id === child.run.id && current.session.id === child.session.id ? current : child;
  const project = async (run: AgentRunRef, child: SubagentHandle): Promise<PrologueSubagentProjection> => {
    const provenance = await provenanceOf(run), { session, attempts } = await readChildLedger(runtime, child);
    const current = currentAttempt(child, childOf(run, child.ref.id));
    const facts = await remember(child, attempts), view = childView(run, current, provenance, new Map(provenance.roles), defaultMaxTurns, facts, hooks, await own(child, facts));
    return { session, attempts, view, personOpenings: provenance.person_openings, retryOpenings: provenance.retry_openings };
  };
  const projectChildren = async (groups: Iterable<{ parent: AgentRunRef; children: readonly SubagentHandle[] }>) => {
    const rows = [];
    for (const { parent, children } of groups) {
      // A read-only round with no children may not even have a folder.
      if (!children.length) continue;
      const provenance = await provenanceOf(parent), roles = new Map(provenance.roles);
      for (const child of children) {
        const facts = settled.get(child) ?? await remember(child, (await readChildLedger(runtime, child)).attempts);
        rows.push({ parent, child, provenance, roles, facts, own: await own(child, facts) });
      }
    }
    if (!rows.length) return [];
    // The SDK computes holds across the whole tree. Refresh once for all parents after the final ledger read.
    const current = new Map(runtime.subagents.list().map(child => [child.ref.id, child]));
    return rows.map(({ parent, child, provenance, roles, facts, own }) =>
      childView(parent, currentAttempt(child, current.get(child.ref.id)), provenance, roles, defaultMaxTurns, facts, hooks, own));
  };

  return {
    list: run => projectChildren([{ parent: run, children: owned(run) }]),
    async listForRuns(parents, readParent) {
      const key = (sessionId: string, runId: string) => JSON.stringify([sessionId, runId]);
      const groups = new Map(parents.map(parent => [key(parent.session_id, parent.run_id), { parent, children: [] as SubagentHandle[] }]));
      for (const child of runtime.subagents.list()) {
        groups.get(key(child.parentSession.id, child.parentRun.id))?.children.push(child);
      }
      for (const { parent, children } of groups.values()) if (children.length) await readParent(parent);
      return projectChildren(groups.values());
    },
    sessionOf: (run, id) => childOf(run, id).session.id,
    parentSession: child => runtime.subagents.list().find(one => one.session.id === child)?.parentSession.id,
    resultCandidates: parentSessionIds => runtime.subagents.list().flatMap(child => {
      if (child.queued || !parentSessionIds.has(child.parentSession.id)) return [];
      const parent_run = { session_id: child.parentSession.id, run_id: child.parentRun.id };
      const settled = ["completed", "failed", "cancelled"].includes(child.state);
      return (child.attempts ?? [child.run]).filter(attempt => settled || attempt.id !== child.run.id)
        .filter(attempt => attempt.id !== child.unstartedRun)
        .map(attempt => ({ parent_run, subagent_id: child.ref.id, attempt_run_id: attempt.id }));
    }),
    ...subagentConversation(runtime, childOf, project, hooks),
  };
}

/** Install the observer before dispatch, so unknown role references never reach a provider. */
export function verifySubagentStart(runtime: Runtime, roles: ReadonlyMap<string, AgentFrozenSubagentRole>): (observed: Parameters<SubagentStartedObserver>[0]) => void {
  return ({ parentSession, parentRun, childSession, run, workspace }) => {
    const child = runtime.subagents.list().find(child => child.parentSession.id === parentSession.id && child.parentRun.id === parentRun.id
      && child.session.id === childSession.ref.id && child.run.id === run.ref.id);
    const role = child && childGrant(roles, child.character);
    if (!role) throw agentErrors.role_not_declared("Run does not authorize this subagent role", { key: "common.error.invalid" });
    if (workspace) throw agentErrors.directory_unauthorized("Run does not authorize this subdirectory", { key: "workbench.prologue.error.subtask-folder" });
  };
}

/** Only leaving the Character out gives the platform's helper. A named but unknown one never does. */
export function childGrant(roles: ReadonlyMap<string, AgentFrozenSubagentRole>, ref?: ExactRef<"character">) {
  return ref ? roles.get(ref.id) : [...roles.values()].find(role => role.role_id === HELPER_ROLE_ID);
}

/**
 * The runs above a subagent's run, nearest first, as the runtime's one register of dispatched children has them; empty for a run
 * nobody dispatched. A child is registered before its first model request (`verifySubagentStart` reads it there), so a request
 * always finds its parents. Bounded, so a malformed register cannot loop.
 */
export function runLineage(runtime: Runtime, runId: string, depth = 8): string[] {
  const lineage: string[] = [], children = runtime.subagents.list();
  for (let at = runId; lineage.length < depth;) {
    const child = children.find(one => one.run.id === at || one.attempts?.some(attempt => attempt.id === at));
    if (!child) break;
    lineage.push(at = child.parentRun.id);
  }
  return lineage;
}

/** A key can reach this run now, or a later run after a restart. Keep its Host facts before the SDK takes it.
 * Nothing here activates them: the SDK's own applied receipt does. Failed sends, queue entries and withdrawals do not. */
export async function stageSupplement(store: SessionIndexStore, session: string, identity: string, facts: SupplementContext, check?: () => void) {
  await store.update(session, current => {
    check?.();
    const prior = current.supplements?.[identity];
    if (prior && !isDeepStrictEqual(facts, prior)) throw agentErrors.control_failed("Supplement materials changed", { key: "workbench.prologue.error.supplement-changed" });
    (current.supplements ??= {})[identity] = facts;
  });
}

export const runControls = (started: Pick<Awaited<ReturnType<Runtime["startAgentRun"]>>, "run" | "policy">, selectPrompt: SelectPrompt | undefined) => ({
  selectPrompt, live: () => ["prepared", "running"].includes(started.run.state), policy: started.policy, stop: () => stopSdkRun(started.run),
});

type NoticeControl = { steer(input: { source: "app"; text: string; key: string }): Promise<{ steerId: string }> };

/**
 * An internal notification is an app input, subject to the same acceptance and dispatch rules as a supplement. Which note it is and its
 * facts stay with the Host's record of the input, for the run view. Answers the id the round took it under.
 */
export function steerNotice(store: SessionIndexStore, session: string, control: NoticeControl, check: () => void) {
  return async (text: string, prompt: OwnedPrompt, facts: NoteFacts) => {
    const input = hostSupplement({ text }, [prompt, MATERIALS_NOTICE]);
    const key = input.key!;
    await stageSupplement(store, session, supplementIdentity(key, text), { ...supplementContext(input)!, ...structuredClone(facts) }, check);
    check();
    return (await control.steer({ source: "app", text, key })).steerId;
  };
}

type SupplementEvent = { type: string; role?: string; source?: string; key?: string; steerId?: string; text?: string };

/** The SDK replays a carried input with its original key and steer id. Bind by those facts and the exact content digest.
 * A prompt event alone means accepted, not included. A withdrawn input can therefore never alter the receiving round. */
export function appliedSupplements(store: SessionIndexStore, session: string, select: SelectPrompt | undefined, reject: () => void,
  clients: readonly (AgentActionClient | undefined)[] = [], replay?: MaterialDispatch["replay"]) {
  const pending = new Map<string, SupplementContext>();
  return (event: SupplementEvent) => {
    if (!event.steerId) return;
    if (event.type === "prompt" && event.role === "user" && event.source === "app" && event.key && event.text !== undefined) {
      const facts = store.supplement(session, supplementIdentity(event.key, event.text));
      if (facts) pending.set(event.steerId, facts);
      return;
    }
    if (event.type === "steer-withdrawn") { pending.delete(event.steerId); return; }
    if (event.type !== "steer-applied") return;
    const facts = pending.get(event.steerId);
    if (!facts) return;
    pending.delete(event.steerId);
    try {
      if ((!select && facts.clauses.length) || (!replay && facts.roles?.length)) return reject();
      for (const use of facts.roles ?? []) replay!(use);
      for (const clause of facts.clauses) select!(clause);
      if (facts.named.length || facts.categories.length) {
        const targets = new Set(clients.filter(client => client?.includeSkills));
        if (!targets.size) return reject();
        for (const client of targets) client!.includeSkills!(facts.named, facts.categories);
      }
    } catch {
      // A subscriber exception cannot stop a request. Explicitly stop before the runtime uses a stale declaration.
      reject();
    }
  };
}
