import type { Runtime, ExactRef, PendingAnswer, SubagentHandle } from "@prologue/sdk";
import type { AgentRunRef } from "@molis-ai/molis-work-contracts/services/agent-host";
import { AGENT_QUESTION_UNAVAILABLE_KEYS, type AgentPendingQuestion } from "@molis-ai/molis-work-contracts/services/agent-interaction";
import type { RunDeps } from "./prologue-run-deps.js";
import type { NodeHost } from "./prologue-node-kit.js";
import { sameRef } from "./prologue-node-kit.js";
import type { SessionIndex, SessionIndexStore } from "./prologue-session-index.js";
import type { PrologueAdapterOptions } from "./prologue.js";
import { answerProblems, ownedReferences, projectQuestion, questionUnavailable } from "./prologue-questions.js";
import { agentErrors } from "../errors.js";

type QuestionDeps = Pick<RunDeps, "runtime" | "state" | "index" | "options" | "effects"> & { host: NodeHost; readQuestion: ReturnType<typeof questionReader> };
interface QuestionScope { session: ExactRef<"session">; owner: SessionIndex["owner"] }

/** Missing child indexes are normal for read-only children; a damaged or mismatching index is never a fallback. */
export async function childQuestionScope(index: SessionIndexStore, parentRun: AgentRunRef, child: SubagentHandle): Promise<QuestionScope> {
  if (child.parentSession.id !== parentRun.session_id || child.parentRun.id !== parentRun.run_id) throw agentErrors.collaboration_unknown("Question belongs to another parent run", { key: "common.error.invalid" });
  const parent = await index.read(parentRun.session_id), saved = await index.read(child.session.id);
  if (!parent?.attempts.some(attempt => attempt.run_id === parentRun.run_id)) throw agentErrors.run_unknown("Cannot verify parent run ownership", { key: "common.error.invalid" });
  if (saved && (saved.ref.id !== child.session.id || saved.parent_run?.session_id !== parentRun.session_id || saved.parent_run.run_id !== parentRun.run_id
    || (["project_id", "plugin_id", "install_id", "actor_id"] as const).some(key => saved.owner[key] !== parent.owner[key]))) throw agentErrors.collaboration_unknown("Subtask session owner mismatch", { key: "common.error.invalid" });
  return { session: child.session, owner: parent.owner };
}

export async function readPendingQuestion(deps: QuestionDeps, run: AgentRunRef, id: string, revision: number, scope?: QuestionScope): Promise<AgentPendingQuestion | null> {
  const pending = await deps.readQuestion(run, id, revision);
  if (pending.state === "settled") return null;
  const live = Boolean(deps.state.activeRuns.get(run.run_id)?.live() && deps.runtime.effects.pendings.hasLiveWaiter(pending.ref));
  const parked = !live && pending.state === "open" ? await parkedOn(deps.runtime, deps.index, run, pending.ref, scope?.session) : undefined;
  const unavailable = questionUnavailable(pending, live || parked !== undefined);
  return { pending_id: pending.ref.id, pending_revision: pending.ref.revision, kind: pending.kind,
    ...(pending.purpose === "information" && pending.questionParent
      ? { information: { parent_session: pending.questionParent.session, asked_at: new Date(pending.preparedAtMs).toISOString() } } : {}),
    prompt: pending.why, options: [], allows_free_text: pending.kind === "text",
    ...(pending.kind === "questionnaire" ? { questions: pending.questions.map(projectQuestion) } : {}), answerable: unavailable === undefined,
    ...(parked && !unavailable ? { parked: true as const } : {}), ...(unavailable ? { unavailable_code: unavailable } : {}) };
}

/** A question the round asked, read for its own run only (text or questionnaire). */
export function questionReader(runtime: Runtime) {
  return async (run: AgentRunRef, id: string, revision: number) => {
    const pending = await runtime.effects.pendings.read({ kind: "pending", id, revision });
    if (!pending || pending.origin?.session !== run.session_id || pending.origin.run !== run.run_id
      || !["text", "questionnaire"].includes(pending.kind)) {
      throw agentErrors.pending_not_open("Question is not pending on this run", { key: "workbench.prologue.error.question-inactive" });
    }
    return pending;
  };
}

/**
 * The round's parked view, when a normal shutdown parked it on exactly this question and the runtime says it can be answered
 * now (prologue#40). A crash orphan has no marker and is never answerable.
 */
async function parkedOn(runtime: Runtime, index: SessionIndexStore, run: AgentRunRef, pending: ExactRef<"pending">, session?: ExactRef<"session">) {
  const ref = session ?? (await index.read(run.session_id))?.ref;
  const report = ref && await runtime.sessions.inspectRecovery(ref);
  const view = report?.runs.find(entry => entry.ref.id === run.run_id && entry.parked && sameRef(entry.parked.pending, pending));
  return ref && view?.canAnswer ? { session: ref, view } : undefined;
}

/**
 * The adapter's answer path: the original question, still open, answered in its own kind. A live run takes the answer at
 * once (`delivered`). A run parked at a normal shutdown ends with the question answered and the answer queued as the
 * person's input for the session's next round, which the caller opens (`queued`); the runtime settles it under this call's
 * own final authority check, the gateway's, at the moment it writes (S-33).
 */
export function answerPending(deps: QuestionDeps, scope?: QuestionScope): NonNullable<PrologueAdapterOptions["answerPending"]> {
  return async (run, answer, fromParent) => {
    const { runtime } = deps;
    if (!Number.isInteger(answer.pending_revision) || answer.pending_revision! < 1) {
      throw agentErrors.pending_not_open("Missing original question revision", { key: "common.agent.question.unreadable" });
    }
    const pending = await deps.readQuestion(run, answer.pending_id, answer.pending_revision!);
    const live = Boolean(deps.state.activeRuns.get(run.run_id)?.live() && runtime.effects.pendings.hasLiveWaiter(pending.ref));
    const parked = !live && pending.state === "open" ? await parkedOn(runtime, deps.index, run, pending.ref, scope?.session) : undefined;
    const unavailable = questionUnavailable(pending, live || parked !== undefined);
    if (unavailable) throw agentErrors.pending_not_open(`Question is ${unavailable}`, { key: AGENT_QUESTION_UNAVAILABLE_KEYS[unavailable] });
    let reply: PendingAnswer;
    if (pending.kind === "text") {
      if (typeof answer.text !== "string" || !answer.text.trim() || answer.answers !== undefined) throw agentErrors.answer_invalid("Missing text answer", { key: "workbench.agent-question-card.this-question-needs-an-answer" });
      reply = { kind: "text", text: answer.text };
    } else {
      if (!answer.answers || answer.text !== undefined) throw agentErrors.answer_invalid("Expected questionnaire answers", { key: "workbench.prologue.error.questionnaire-required" });
      // A picked object is used only while its owner still hands it to the session's owner, under the owner's label (S-26).
      const owned = await ownedReferences(deps.options.readReferences, scope?.owner ?? (await deps.index.read(run.session_id))?.owner, pending.questions, answer.answers);
      const problems = answerProblems(pending.questions, owned.answers);
      if (problems.length) throw Object.assign(agentErrors.answer_invalid("Questionnaire validation failed", { key: "workbench.prologue.error.answers-invalid", args: { count: problems.length } }, { problems }), { problems });
      if (owned.refused.length) throw Object.assign(agentErrors.answer_invalid("Selected answer reference unavailable", { key: "workbench.agent-question-card.the-object-you-picked-is-gone-or-not-available-to-you-now-pick-aga" }, { problems: owned.refused }), { problems: owned.refused });
      reply = { kind: "questionnaire", answers: owned.answers };
    }
    await deps.effects.beforeEffect();
    if (fromParent) {
      // For an SDK child, childQuestionScope has proved the exact parent, original run and owner.
      // Read-only children have no separate review index. A standalone work still needs its own.
      const child = scope ?? await deps.index.read(run.session_id), parent = await deps.index.read(fromParent.run.session_id);
      const session = child && ("session" in child ? child.session : child.ref);
      if (!child || !session || session.id !== run.session_id || !parent || pending.questionParent?.session !== parent.ref.id || pending.purpose !== "information"
        || (["project_id", "plugin_id", "install_id", "actor_id"] as const).some(key => child.owner[key] !== parent.owner[key]))
        throw agentErrors.collaboration_unknown("Question belongs to another assignment", { key: "common.error.invalid" });
      const outcome = await runtime.answerAndContinue({
        session, run: { kind: "run", id: run.run_id, revision: 1 }, pending: pending.ref, answer: reply,
        ...(parked ? { expectedVersion: parked.view.version } : {}),
        fromParent: { run: { kind: "run", id: fromParent.run.run_id, revision: 1 }, basis: fromParent.basis },
        assertCurrent: deps.effects.assertCurrent,
      });
      return outcome.status === "queued" ? "queued" : "delivered";
    }
    if (!parked) { await runtime.effects.answer(pending.ref, reply, { assertBeforeAnswer: deps.effects.assertCurrent }); return "delivered"; }
    await runtime.sessions.answerInterrupted(parked.session, parked.view.ref, parked.view.version, pending.ref, reply, { assertBeforeAnswer: deps.effects.assertCurrent });
    return "queued";
  };
}
