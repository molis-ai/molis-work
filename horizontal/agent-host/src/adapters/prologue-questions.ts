import { QUESTIONNAIRE_LIMITS, validateQuestionnaireAnswer, type HookHandler, type ModelEvent, type PendingQuestion, type QuestionnaireAnswer } from "@prologue/sdk";
import { agentErrors } from "../errors.js";
import type { AgentQuestion, AgentQuestionProblem } from "@molis-ai/molis-work-contracts/services/agent-interaction";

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
export function questionUnavailable(pending: { state: string }, live: boolean) {
  return pending.state !== "open" ? "closed"
    : !live ? "offline" : undefined;
}

/** A malformed question or confirmation may be corrected once. Stop at the second consecutive invalid receipt,
 * before the next model call; a prompt alone cannot enforce this limit. The stop's category says which of the two was refused twice;
 * the page says it in the person's words, without the refusal's internal text. */
export function withInteractionRepairLimit(stop: (category: "question-unreadable" | "suggestion-unreadable", reason: string) => void,
  listener: (event: ModelEvent) => void) {
  const invalidCalls = new Map<string, Set<string>>();
  return (event: ModelEvent) => {
    listener(event);
    if (event.type !== "tool-result" || !["ask-user", "suggest-action"].includes(event.name)) return;
    if (event.outcome === "returned" && !event.errorCode) invalidCalls.delete(event.name);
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
export async function ownedReferences(read: ReferenceReader | undefined, owner: { project_id: string; actor_id: string } | undefined,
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
