import { createHash } from "node:crypto";
import { QUESTIONNAIRE_LIMITS, validateQuestionnaireAnswer, type HookHandler, type ModelEvent, type PendingQuestion, type QuestionnaireAnswer, type Runtime, type ExactRef, type PendingAnswer, type SubagentHandle } from "@prologue/sdk";
import { agentErrors } from "../errors.js";
import { type AgentQuestion, type AgentQuestionProblem, AGENT_QUESTION_UNAVAILABLE_KEYS, type AgentPendingQuestion, type AgentSaidAnswer, pickedOptions, writtenAnswers } from "@molis-ai/molis-work-contracts/services/agent-interaction";
import type { AgentRunRef } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { RunDeps } from "./prologue-node-port.js";
import { type NodeHost, sameRef } from "./prologue-node-kit.js";
import type { SessionIndex, SessionIndexStore } from "./prologue-session-index.js";
import type { PrologueAdapterOptions } from "./prologue.js";

// The SDK's questionnaire limits are unbounded by default; its policy accepts at most 1,000,000 for these two overrides,
// which Work sets so an answer's other text and reference fields keep that one physical bound. The person's text answers have
// no model-set cap.
export const QUESTIONNAIRE_OVERRIDES = { maxOtherChars: 1_000_000, maxReferenceChars: 1_000_000 };

const answerLimits = { ...QUESTIONNAIRE_LIMITS, ...QUESTIONNAIRE_OVERRIDES };

/** Discard model-supplied text limits before the SDK freezes the question. The person's answer never passes through this hook. */
export const unconstrainedTextQuestions: HookHandler = context => {
  const input = context.input as { questions?: unknown } | undefined;
  if (context.toolName !== "ask-user" || !Array.isArray(input?.questions)
    || !input.questions.some(q => q && typeof q === "object" && "maxLength" in q)) return { kind: "allow" };
  const questions = input.questions.map(q => {
    if (!q || typeof q !== "object") return q;
    const { maxLength: _discard, ...question } = q;
    return question;
  });
  return { kind: "rewrite", input: { ...input, questions }, why: "The person chooses how much to write." };
};

/** Historical questions remain readable, but only their live owner can accept answers. */
function questionUnavailable(pending: { state: string }, live: boolean) {
  return pending.state !== "open" ? "closed"
    : !live ? "offline" : undefined;
}

/** A malformed question or confirmation may be corrected once. Stop at the second invalid receipt with no other tool done between them (work
 * that goes on well is not ended for a card), before the next model call; a prompt alone cannot enforce this limit. The stop's category says which of the two was refused twice;
 * the page says it in the person's words, without the refusal's internal text. */
export function withInteractionRepairLimit(stop: (category: "question-unreadable" | "suggestion-unreadable", reason: string) => void,
  listener: (event: ModelEvent) => void) {
  const invalidCalls = new Map<string, Set<string>>();
  return (event: ModelEvent) => {
    listener(event);
    if (event.type !== "tool-result") return;
    if (event.outcome === "returned" && !event.errorCode) invalidCalls.clear();
    if (!["ask-user", "suggest-action"].includes(event.name)) return;
    if (event.errorCode !== "TOOL_ARGUMENTS_INVALID") return;
    const calls = invalidCalls.get(event.name) ?? new Set<string>();
    calls.add(event.callId); invalidCalls.set(event.name, calls);
    if (calls.size >= 2) {
      stop(event.name === "ask-user" ? "question-unreadable" : "suggestion-unreadable", `${event.name} arguments were invalid twice in a row`);
    }
  };
}

/** A frozen SDK question as Molis shows it: type and requiredness explicit, each option's reason kept, no SDK object passed through. */
export function projectQuestion(question: PendingQuestion): AgentQuestion {
  const has = <K extends keyof PendingQuestion>(key: K) => question[key] !== undefined;
  return {
    index: question.index, prompt: question.prompt, type: question.type ?? "choice", required: question.required !== false,
    ...(question.id === undefined ? {} : { id: question.id }), ...(question.help ? { help: question.help } : {}),
    options: question.options.map(option => ({ index: option.index, label: option.label,
      ...(option.description ? { description: option.description } : {}), ...(option.recommended ? { recommended: true } : {}) })),
    multiple: question.multiple === true, allow_other: question.allowOther === true,
    ...(has("default") ? { default: typeof question.default === "object" ? [...question.default!] : question.default! } : {}),
    ...(has("multiline") ? { multiline: question.multiline! } : {}),
    ...(has("min") ? { min: question.min! } : {}), ...(has("max") ? { max: question.max! } : {}), ...(has("integer") ? { integer: question.integer! } : {}), ...(has("unit") ? { unit: question.unit! } : {}),
    ...(has("refKinds") ? { ref_kinds: [...question.refKinds!] } : {}), ...(has("maxCount") ? { max_count: question.maxCount! } : {}),
  };
}

/** Every question the answer cannot be accepted for; the SDK's own rules, so what is shown here is what `answer` will decide. */
export function answerProblems(questions: readonly PendingQuestion[], answers: QuestionnaireAnswer["answers"]): AgentQuestionProblem[] {
  return validateQuestionnaireAnswer(questions, answers, answerLimits).map(problem => {
    if (problem.reason === "too-long") {
      const limit = questions.find(q => q.index === problem.question)?.maxLength ?? answerLimits.maxOtherChars;
      throw agentErrors.material_too_large("Answer exceeds the character limit", { key: "workbench.agent-question-card.runtime-answer-capacity", args: { limit } });
    }
    return { question: problem.question, ...(problem.id === undefined ? {} : { id: problem.id }), reason: problem.reason };
  });
}

/** Reads each picked object again from its owner, as the session's owner (the Host's; S-26): its label now, or null once it is not theirs to use. */
export type ReferenceReader = (owner: { project_id: string; actor_id: string }, picked: readonly { kind: string; id: string }[], kinds: readonly string[]) => Promise<readonly ({ label: string } | null)[]>;

/**
 * The answers as the run may take them, and the questions whose picked objects the Host will not let through
 * (specs/ai-interaction-experience H3, T2): each reference is read again from its owner right before the answer goes on,
 * and goes with the label its owner gives it now; a label the page sent is never used. Without a Host to ask, or without
 * the run's owner, none passes.
 */
async function ownedReferences(read: ReferenceReader | undefined, owner: { project_id: string; actor_id: string } | undefined,
  questions: readonly PendingQuestion[], answers: QuestionnaireAnswer["answers"]): Promise<{ answers: QuestionnaireAnswer["answers"]; refused: AgentQuestionProblem[] }> {
  const refused: AgentQuestionProblem[] = [];
  const owned = await Promise.all(answers.map(async answer => {
    const question = questions.find(each => each.index === answer.question);
    const list: readonly unknown[] = question?.type === "reference" && Array.isArray(answer.value) ? answer.value : [];
    // A reference not written as one is the Runtime's to refuse (`wrong-shape`), as sent.
    if (!question || !list.length || !list.every(ref => typeof (ref as { kind?: unknown })?.kind === "string" && typeof (ref as { id?: unknown })?.id === "string")) return answer;
    const picked = (list as { kind: string; id: string }[]).map(({ kind, id }) => ({ kind, id }));
    const now = read && owner ? await read(owner, picked, question.refKinds ?? []) : [];
    if (picked.some((_, index) => !now[index])) refused.push({ question: question.index, ...(question.id === undefined ? {} : { id: question.id }), reason: "reference-unavailable" });
    return { ...answer, value: picked.map((ref, index) => ({ ...ref, label: now[index]?.label || ref.id })) };
  }));
  return { answers: owned, refused: refused.sort((a, b) => a.question - b.question) };
}

/**
 * A prompt that hands a round the answer to a question whose own round had ended (`answer.<question>` is its key and its id, which no supplement's
 * are): what the person answered, null where they did not. Undefined for any other prompt. The runtime words it as a heading over one line of data. A
 * question they left out has no line, and an answer of nothing but blanks is none.
 */
export function takenUpAnswer({ key, steerId, text }: { readonly key?: string | undefined; readonly steerId?: string | undefined; readonly text: string }): string | null | undefined {
  if (key === undefined || key !== steerId || !key.startsWith("answer.")) return undefined;
  let answer: unknown;
  try { ({ answer } = JSON.parse(text.slice(text.lastIndexOf("\n") + 1)) as { answer?: unknown }); } catch { return null; }
  const words = answeredWords(JSON.stringify(answer)), said = words?.answered_by_parent ? undefined : words?.answers.flatMap(({ values }) => values).join("\n");
  return said?.trim() ? said : null;
}

/**
 * What the Host heard the person write on its question cards, by the card: the round that asked, and for each question a digest of the words with when
 * they came. The words themselves stay in the runtime's receipt, and only the very same words there are the person's: an answer that was refused, or
 * that another one got ahead of, leaves nothing behind. `picks`: the same for the options they picked.
 */
export type HeardAnswers = Record<string, { run: string; words: Record<string, number>; picks?: Record<string, number> }>;
const heardKey = (question: number, text: string) => `${question}:${createHash("sha256").update(text.trim()).digest("hex")}`;

/** With these words heard too. Heard before, they keep the moment they were first said. */
export function withHeard(heard: HeardAnswers | undefined, run: string, card: string, written: readonly { question: number; text: string }[], picked: readonly { question: number; label: string }[], at_ms: number): HeardAnswers {
  const words = Object.fromEntries(written.map(one => [heardKey(one.question, one.text), at_ms])), picks = Object.fromEntries(picked.map(one => [heardKey(one.question, one.label), at_ms])), before = heard?.[card];
  return { ...heard, [card]: { run, words: { ...words, ...before?.words }, ...(picked.length || before?.picks ? { picks: { ...picks, ...before?.picks } } : {}) } };
}

/** What the person wrote themselves in one answer, out of the runtime's receipt of it. */
export function saidIn(receipt: unknown, heard: HeardAnswers | undefined): AgentSaidAnswer[] {
  const { answered, answeredBy, value, picked } = (receipt ?? {}) as { answered?: unknown; answeredBy?: unknown; value?: unknown; picked?: unknown };
  const card = typeof answered === "string" && !answeredBy && heard && Object.hasOwn(heard, answered) ? heard[answered] : undefined;
  if (!card) return [];
  const answers = Array.isArray(picked) ? picked as { question?: unknown; other?: unknown; value?: unknown }[] : [{ question: 0, value }];
  return answers.flatMap(one => {
    const text = one.other ?? one.value, question = one.question;
    const at_ms = typeof question === "number" && typeof text === "string" ? card.words[heardKey(question, text)] : undefined;
    return at_ms === undefined ? [] : [{ input_id: `${card.run}/${answered as string}/${question as number}`, question: question as number, text: text as string, at_ms }];
  });
}
/** The options the person picked in one answer, out of the same receipt. */
export function pickedIn(receipt: unknown, heard: HeardAnswers | undefined): string[] {
  const { answered, answeredBy, picked } = (receipt ?? {}) as { answered?: unknown; answeredBy?: unknown; picked?: unknown };
  const picks = typeof answered === "string" && !answeredBy && heard && Object.hasOwn(heard, answered) ? heard[answered]!.picks : undefined;
  return !picks || !Array.isArray(picked) ? [] : (picked as { question?: unknown; labels?: unknown }[]).flatMap(({ question, labels }) =>
    typeof question === "number" && Array.isArray(labels) ? labels.filter((label): label is string => typeof label === "string" && Object.hasOwn(picks, heardKey(question, label))) : []);
}
const parsed = (json: string): unknown => { try { return JSON.parse(json); } catch { return undefined; } };
/** `saidIn` of an `ask-user` step's result. */
export const saidInStep = (text: string, heard: HeardAnswers | undefined): AgentSaidAnswer[] => saidIn(parsed(text), heard);
export const pickedInStep = (text: string, heard: HeardAnswers | undefined): string[] => pickedIn(parsed(text), heard);
const takenUp = (text: string): unknown => (parsed(text.slice(text.lastIndexOf("\n") + 1)) as { answer?: unknown } | undefined)?.answer;
/** `saidIn` of an answer a later round was given (`takenUpAnswer`). */
export const saidInTakenUp = (text: string, heard: HeardAnswers | undefined): AgentSaidAnswer[] => saidIn(takenUp(text), heard);
export const pickedInTakenUp = (text: string, heard: HeardAnswers | undefined): string[] => pickedIn(takenUp(text), heard);

/** Keep only the person's words and chosen labels from the SDK receipt. The diagnostic excerpt may end mid-JSON. */
export function answeredWords(receipt: string) {
  let parsed: { kind?: unknown; value?: unknown; picked?: unknown; answeredBy?: { kind?: unknown } } | null;
  try { parsed = JSON.parse(receipt); } catch { return; }
  const source = parsed?.answeredBy?.kind === "parent" ? { answered_by_parent: true as const } : {};
  if (parsed?.kind === "text" && (typeof parsed.value === "string" || typeof parsed.value === "boolean")) return { ...source, answers: [{ values: [String(parsed.value)] }] };
  if (parsed?.kind !== "questionnaire" || !Array.isArray(parsed.picked)) return;
  return { ...source, answers: parsed.picked.map((one: { id?: unknown; labels?: unknown; other?: unknown; value?: unknown } | null) => {
    const values = typeof one?.value === "string" || typeof one?.value === "number" ? [String(one.value)]
      : Array.isArray(one?.value) ? one.value.flatMap(ref => typeof ref?.label === "string" ? [ref.label] : [])
      : Array.isArray(one?.labels) ? one.labels.filter((label): label is string => typeof label === "string") : [];
    if (typeof one?.other === "string" && one.other) values.push(one.other);
    return { ...(typeof one?.id === "string" ? { question_id: one.id } : {}), values };
  }) };
}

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
  return async (run, answer, fromParent, heard) => {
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
    const theirs = heard && !fromParent && !scope && !pending.options.length, written = theirs ? writtenAnswers(pending.questions, answer) : [], picked = theirs && heard.what === true ? pickedOptions(pending.questions, answer) : [];
    if (written.length || picked.length) {
      const at_ms = (await runtime.readClock()).wallTimeMs, add = (held: HeardAnswers | undefined) => withHeard(held, run.run_id, pending.ref.id, written, picked, at_ms);
      // Kept first: the round goes on with the answer at once.
      await deps.index.update(run.session_id, saved => { saved.heard_answers = add(saved.heard_answers); });
      heard!.keep(add);
    }
    if (fromParent) {
      // For an SDK child, childQuestionScope has proved the exact parent, original run and owner.
      // Read-only children have no separate review index. A standalone work still needs its own.
      const child = scope ?? await deps.index.read(run.session_id), parent = await deps.index.read(fromParent.run.session_id);
      const session = child && ("session" in child ? child.session : child.ref);
      // A part another plugin took is that plugin's conversation, on a step of the parent's board (`AgentHandedFrom.taken_as`): never of another space or person.
      const same = child && "handed_from" in child && child.handed_from?.taken_as ? ["project_id", "actor_id"] as const : ["project_id", "plugin_id", "install_id", "actor_id"] as const;
      if (!child || !session || session.id !== run.session_id || !parent || pending.questionParent?.session !== parent.ref.id || pending.purpose !== "information"
        || same.some(key => child.owner[key] !== parent.owner[key]))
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
