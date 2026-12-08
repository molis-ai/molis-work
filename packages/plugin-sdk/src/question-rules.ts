import { AGENT_QUESTION_TYPES, type AgentQuestion, type AgentQuestionAnswer, type AgentQuestionProblem, type AgentQuestionProblemReason, type AgentQuestionValue } from "@molis-ai/molis-work-contracts/services/agent-interaction";

/**
 * The rules a question set and its answer follow, for a plugin that asks without an Agent run (specs/ai-interaction-experience
 * S1, §15.7): its model says it needs something before it can finish, the plugin keeps the questions, the person answers in the
 * shared question card, and the plugin calls its model again with the answer. The Agent runtime checks the same rules for an
 * Agent's questions (Prologue's `validateQuestionnaireAnswer`), and `tests/question-rules-consistency.test.ts` holds the two to
 * the same verdicts on declared constraints. Each owner determines the size of its own questions and answers.
 */
type Flaw = AgentQuestionProblemReason | undefined;
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
// The offset may be left out: a browser's `datetime-local` gives a local wall-clock moment without one.
const DATETIME = /^((\d{4}-\d{2}-\d{2})T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?)(Z|[+-]\d{2}:\d{2})?$/;
const ID = /^[a-z][a-z0-9_]{0,31}$/;

function realDate(text: string): boolean {
  const match = DATE.exec(text);
  if (!match) return false;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

/** A date or a moment as something to compare: its wall clock, and the instant when it states its offset. */
type Moment = { wall: string | number; at?: number };

/** Undefined when it is not written as the question takes it. */
function momentKey(type: "date" | "datetime", text: unknown): Moment | undefined {
  if (typeof text !== "string") return undefined;
  if (type === "date") return realDate(text) ? { wall: text } : undefined;
  const match = DATETIME.exec(text);
  if (!match || !realDate(match[2] ?? "")) return undefined;
  const wall = Date.parse(`${match[1] ?? ""}Z`);
  if (!Number.isFinite(wall)) return undefined;
  if (match[3] === undefined) return { wall };
  const at = Date.parse(text);
  return Number.isFinite(at) ? { wall, at } : undefined;
}

/** Which comes first. Two moments that state their offsets compare as instants; when either is a local wall clock, which
 * cannot say its zone, both compare as written, so 17:00 is not pushed out of bounds by the other side's +08:00. */
function momentOrder(a: Moment, b: Moment): number {
  if (a.at !== undefined && b.at !== undefined) return a.at - b.at;
  return a.wall < b.wall ? -1 : a.wall > b.wall ? 1 : 0;
}

function referenceFlaw(question: AgentQuestion, value: unknown): Flaw {
  if (!Array.isArray(value)) return "wrong-shape";
  const most = question.multiple ? question.max_count : 1;
  if (most !== undefined && value.length > most) return "too-many";
  const seen = new Set<string>();
  for (const one of value) {
    const row = one && typeof one === "object" ? one as Record<string, unknown> : undefined;
    if ([row?.kind, row?.id, row?.label].some(field => typeof field !== "string" || field.length < 1)) return "wrong-shape";
    if (!(question.ref_kinds ?? []).includes(row!.kind as string)) return "kind-not-allowed";
    const key = `${row!.kind}\u0000${row!.id}`;
    if (seen.has(key)) return "duplicate";
    seen.add(key);
  }
  return undefined;
}

/** Whether a value fits a question that is not a choice. Blank is not judged here: required or not is the caller's. */
function valueFlaw(question: AgentQuestion, value: unknown): Flaw {
  const type = question.type;
  if (type === "text") return typeof value !== "string" ? "wrong-shape" : question.max_length !== undefined && value.length > question.max_length ? "too-long" : undefined;
  if (type === "number") {
    if (typeof value !== "number" || !Number.isFinite(value)) return "not-a-number";
    if (question.integer && !Number.isInteger(value)) return "not-an-integer";
    if (typeof question.min === "number" && value < question.min) return "too-small";
    return typeof question.max === "number" && value > question.max ? "too-large" : undefined;
  }
  if (type === "date" || type === "datetime") {
    const key = momentKey(type, value);
    if (key === undefined) return "bad-date";
    const min = momentKey(type, question.min), max = momentKey(type, question.max);
    if (min !== undefined && momentOrder(key, min) < 0) return "too-early";
    return max !== undefined && momentOrder(key, max) > 0 ? "too-late" : undefined;
  }
  return type === "reference" ? referenceFlaw(question, value) : "wrong-shape";
}

const blank = (question: AgentQuestion, value: AgentQuestionValue | undefined): boolean =>
  value === null || (Array.isArray(value) && value.length === 0) || (typeof value === "string" && !value.trim() && question.type === "text");

function choiceFlaw(question: AgentQuestion, answer: Pick<AgentQuestionAnswer, "indexes" | "other" | "value">): Flaw {
  if (answer.value !== undefined || !Array.isArray(answer.indexes)) return "wrong-shape";
  if (!question.multiple && answer.indexes.length > 1) return "single-select";
  const seen = new Set<number>();
  for (const index of answer.indexes) {
    if (seen.has(index)) return "duplicate";
    seen.add(index);
    if (!question.options.some(option => option.index === index)) return "unknown-option";
  }
  if (answer.other !== undefined) {
    if (!question.allow_other) return "other-not-allowed";
  }
  return answer.indexes.length < 1 && answer.other === undefined && question.required ? "required" : undefined;
}

function typedFlaw(question: AgentQuestion, answer: AgentQuestionAnswer): Flaw {
  if ((answer.indexes !== undefined && answer.indexes.length > 0) || answer.value === undefined) return "wrong-shape";
  if (answer.other !== undefined) return "other-not-allowed";
  if (blank(question, answer.value)) return question.required ? "required" : undefined;
  return valueFlaw(question, answer.value);
}

/**
 * Every problem of an answer, each on its own question with a closed reason the card turns into a sentence beside that field.
 * Empty means it may be sent. Every question is answered exactly once.
 */
export function questionProblems(questions: readonly AgentQuestion[], answers: readonly AgentQuestionAnswer[]): AgentQuestionProblem[] {
  const problems: AgentQuestionProblem[] = [];
  const raise = (index: number, reason: AgentQuestionProblemReason, question?: AgentQuestion) =>
    problems.push({ question: index, ...(question?.id === undefined ? {} : { id: question.id }), reason });
  const answered = new Set<number>();
  for (const answer of answers) {
    const question = questions.find(each => each.index === answer.question);
    if (!question) { raise(answer.question, "unknown-question"); continue; }
    if (answered.has(answer.question)) { raise(answer.question, "answered-twice", question); continue; }
    answered.add(answer.question);
    const flaw = question.type === "choice" ? choiceFlaw(question, answer) : typedFlaw(question, answer);
    if (flaw) raise(answer.question, flaw, question);
  }
  for (const question of questions) if (!answered.has(question.index)) raise(question.index, "unanswered", question);
  return problems;
}

/** Fields that belong to some types only: on another type the question was written wrong, so it is refused, not trimmed. */
const OWN_FIELDS: Readonly<Record<string, readonly string[]>> = {
  max_length: ["text"], multiline: ["text"], integer: ["number"], unit: ["number"], min: ["number", "date", "datetime"], max: ["number", "date", "datetime"],
  ref_kinds: ["reference"], max_count: ["reference"],
};

function constraintFlaw(question: AgentQuestion): string | null {
  const { type, index } = question;
  if (type === "choice" ? question.options.length < 1 : question.options.length > 0) {
    return `Question ${index}: only choice questions carry options and need at least one.`;
  }
  if (type !== "choice" && question.allow_other) return `Question ${index}: only choice questions take an answer of their own.`;
  if (question.multiple && type !== "choice" && type !== "reference") return `Question ${index}: only choice and reference questions take several answers.`;
  if (type === "text" && question.max_length !== undefined && (!Number.isInteger(question.max_length) || question.max_length < 1)) {
    return `Question ${index}: max_length must be a positive integer.`;
  }
  if (type === "number" && [question.min, question.max].some(bound => bound !== undefined && (typeof bound !== "number" || !Number.isFinite(bound)))) return `Question ${index}: its bounds must be numbers.`;
  if (type === "number" && question.unit !== undefined && (typeof question.unit !== "string" || !question.unit.trim() || /[\r\n]/.test(question.unit))) {
    return `Question ${index}: its unit must be one line of nonblank text.`;
  }
  if ((type === "date" || type === "datetime") && [question.min, question.max].some(bound => bound !== undefined && momentKey(type, bound) === undefined)) {
    return `Question ${index}: its bounds must be written like its answers.`;
  }
  if (type === "number" && typeof question.min === "number" && typeof question.max === "number" && question.min > question.max) return `Question ${index}: its min is above its max.`;
  if (type === "date" || type === "datetime") {
    const min = momentKey(type, question.min), max = momentKey(type, question.max);
    // Bounds in different offsets can be in order as instants and inverted as wall clocks; a local answer compares by its wall
    // clock and could fit neither, so that is inverted too.
    if (min !== undefined && max !== undefined && (momentOrder(min, max) > 0 || min.wall > max.wall)) return `Question ${index}: its min is above its max.`;
  }
  if (type === "reference") {
    const kinds = question.ref_kinds ?? [];
    if (kinds.length < 1 || new Set(kinds).size !== kinds.length || kinds.some(kind => !kind)) {
      return `Question ${index}: name one or more distinct kinds of object.`;
    }
    if (question.max_count !== undefined && (!question.multiple || !Number.isInteger(question.max_count) || question.max_count < 1)) {
      return `Question ${index}: max_count needs multiple and must be a positive integer.`;
    }
  }
  return null;
}

/** A starting value is measured as an answer would be: a default the person could not send teaches them to send it wrong. */
function defaultFlaw(question: AgentQuestion): string | null {
  const value = question.default;
  if (value === undefined) return null;
  if (question.type === "reference") return `Question ${question.index}: the person picks the object; nothing is prefilled.`;
  if (question.type === "choice") {
    const flaw = Array.isArray(value) ? choiceFlaw(question, { indexes: value }) : undefined;
    return !Array.isArray(value) || (flaw !== undefined && flaw !== "required") ? `Question ${question.index}: its default must be option numbers.` : null;
  }
  return Array.isArray(value) || valueFlaw(question, value) !== undefined ? `Question ${question.index}: its default does not fit the question.` : null;
}

/**
 * What is wrong with a question set before anyone is asked it (a plugin's model wrote it), or null when it may be shown:
 * numbered once each, every field on a type it belongs to, bounds and defaults that fit.
 */
export function questionSetFlaw(questions: readonly AgentQuestion[]): string | null {
  if (questions.length < 1) return `A question set needs at least one question.`;
  const seen = new Set<number>(), ids = new Set<string>();
  for (const question of questions) {
    if (seen.has(question.index)) return `Question ${question.index} appears twice.`;
    if (!(AGENT_QUESTION_TYPES as readonly string[]).includes(question.type)) return `Question ${question.index} has an unknown type.`;
    seen.add(question.index);
    if (question.id !== undefined) {
      if (!ID.test(question.id) || ids.has(question.id)) return `Question ${question.index}: its id must be unique and look like "deadline".`;
      ids.add(question.id);
    }
    const present: Record<string, unknown> = { max_length: question.max_length, multiline: question.multiline, integer: question.integer, unit: question.unit, min: question.min,
      max: question.max, ref_kinds: question.ref_kinds, max_count: question.max_count };
    for (const [field, types] of Object.entries(OWN_FIELDS)) {
      if (present[field] !== undefined && !types.includes(question.type)) return `Question ${question.index}: "${field}" does not apply to a ${question.type} question.`;
    }
    const flaw = constraintFlaw(question) ?? defaultFlaw(question);
    if (flaw) return flaw;
  }
  return null;
}
