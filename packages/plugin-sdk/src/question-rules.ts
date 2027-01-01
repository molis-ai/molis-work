import { type AgentPendingQuestion, type AgentQuestion, AGENT_QUESTION_ID_PATTERN, writtenAnswers, AGENT_QUESTION_TYPES, type AgentQuestionAnswer, type AgentQuestionProblem, type AgentQuestionProblemReason, type AgentQuestionValue } from "@molis-ai/molis-work-contracts/services/agent-interaction";
import { isCalendarDate } from "./local-date.js";

/**
 * What a question card sends back, as an Agent run takes it (specs/ai-interaction-experience A1, A2, T1).
 *
 * The Assistant and plugin pages share a field convention. A questionnaire uses `q<n>` for choice question `n`,
 * and `t<n>`, `n<n>`, `d<n>`, `w<n>` and `r<n>` for text, number, date, date and time, and reference questions.
 * A single prompt uses `pick` and `text`. The shared client reads these fields into an answer. The Runtime checks
 * the answer against its pending question, including whether each field belongs to that question.
 *
 * A questionnaire is answered question by question (every question once, one left untouched as an empty pick or `null`); a
 * number that reads as one goes as a number and anything else as written, for the rules to refuse; a date and time goes in
 * this computer's time zone. A question in words goes with the words written, or else the option picked. Nothing given is
 * `null`, so the surface asks for an answer instead of sending an empty one. A date and time is written with this
 * computer's offset on that day; one with an unreadable part goes as written. A picked object is held as `<kind> <id>` with the
 * label it was offered with; the Host replaces that label with its owner's before the run sees it (S-26).
 *
 * Self-contained on purpose (no imports at run time, no module state): a page factory embeds it as text.
 */
export function questionAnswer(values: unknown):
  { answers: Array<{ question: number; indexes: number[]; other?: string } | { question: number; value: string | number | null | Array<{ kind: string; id: string; label: string }> }> } | { text: string } | null {
  if (!values || typeof values !== "object" || Array.isArray(values)) return null;
  const held = values as Record<string, unknown>;
  const picked = (value: unknown): string[] => {
    const list = Array.isArray(value) ? value : value && typeof value === "object" ? (value as { picked?: unknown }).picked : typeof value === "string" && value ? [value] : [];
    return Array.isArray(list) ? list.filter((item): item is string => typeof item === "string") : [];
  };
  const trim = (value: unknown) => typeof value === "string" ? value.trim() : "";
  const two = (n: number) => String(n).padStart(2, "0");
  const moment = (value: unknown): string | null => {
    const { date: d, time: t } = (value && typeof value === "object" ? value : {}) as { date?: unknown; time?: unknown };
    const date = trim(d), time = trim(t), day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date), at = /^(\d{1,2}):(\d{2})$/.exec(time);
    if (!day || !at) return date || time ? `${date}T${time}` : null;
    const local = new Date(+day[1]!, +day[2]! - 1, +day[3]!, +at[1]!, +at[2]!);
    // A gap in the local clock rolls forward in Date. Keep it visibly invalid for the card to correct.
    if (local.getFullYear() !== +day[1]! || local.getMonth() !== +day[2]! - 1 || local.getDate() !== +day[3]!
      || local.getHours() !== +at[1]! || local.getMinutes() !== +at[2]!) return `${date} ${time}`;
    const off = -local.getTimezoneOffset(), size = Math.abs(off);
    return `${date}T${two(+at[1]!)}:${at[2]}${off < 0 ? "-" : "+"}${two(Math.floor(size / 60))}:${two(size % 60)}`;
  };
  const objects = (value: unknown) => (Array.isArray(value) ? value : []).map(ref => {
    const named = String((ref as { value?: unknown })?.value ?? ""), at = named.indexOf(" ");
    return { kind: named.slice(0, Math.max(at, 0)), id: named.slice(at + 1), label: String((ref as { label?: unknown })?.label ?? "") };
  });
  const typed: Record<string, (value: unknown) => string | number | null | ReturnType<typeof objects>> = {
    t: value => trim(value) || null, d: value => trim(value) || null, w: moment, r: objects,
    n: value => {
      const text = trim(value);
      if (!text) return null;
      if (!/^[+-]?(\d+\.?\d*|\.\d+)$/.test(text)) return text;
      const parsed = Number(text);
      // Never turn an inexact decimal into an integer answer or round an oversized integer.
      if (Number.isInteger(parsed) && (!Number.isSafeInteger(parsed) || /\.\d*[1-9]/.test(text))) return text;
      return Number.isFinite(parsed) ? parsed : text;
    },
  };
  const numbered = Object.keys(held).filter(id => /^[qtndwr]\d+$/.test(id));
  if (numbered.length) {
    return { answers: numbered.map(id => {
      const question = Number(id.slice(1)), read = typed[id[0]!];
      if (read) return { question, value: read(held[id]) };
      const own = trim(held[id] && typeof held[id] === "object" && !Array.isArray(held[id]) ? (held[id] as { other?: unknown }).other : undefined);
      return { question, indexes: picked(held[id]).map(Number).filter(Number.isSafeInteger), ...(own ? { other: own } : {}) };
    }) };
  }
  const text = trim(held.text);
  const pick = picked(held.pick)[0];
  return text ? { text } : pick ? { text: pick } : null;
}

/**
 * What the person wrote on a question card rather than picked, as the page sends it beside the card's `values` to its own route: the Host stamps the
 * words as theirs, and the plugin's action cannot. Nothing where they only picked.
 */
export function writtenOnCard(pending_id: string, values: unknown): { original_input?: { input_id: string; text: string; use: "answer" } } {
  const answer = questionAnswer(values), held = (values ?? {}) as Record<string, unknown>;
  if (!answer || "text" in answer && answer.text !== words(held.text)) return {};
  const questions = Object.keys(held).filter(id => /^[qtndwr]\d+$/.test(id)).map(id => ({ index: Number(id.slice(1)), type: id.startsWith("t") ? "text" : id.startsWith("q") ? "choice" : "picked" }));
  const text = writtenAnswers(questions, answer).map(one => one.text).join("\n");
  return text ? { original_input: { input_id: pending_id, text, use: "answer" } } : {};
}

/**
 * A question that closed before it was answered (it expired, or the Host restarted while it waited), asked again
 * (specs/ai-interaction-experience D5): the person presses 「请 AI 重新问」 and a new round starts, carrying what they had
 * written on the card. The Assistant and Coding both build that round's material here, from the closed question the run
 * still holds and the draft the surface kept, so the model sees one form wherever the question was asked.
 *
 * The event names the request without impersonating a personal statement. The Agent Host selects the registered
 * re-ask rule from the typed start option. Only recognized fields of the saved card travel, in full, as untrusted data.
 */
export const QUESTION_REASK = Object.freeze({
  task: JSON.stringify({ source: "reask" }),
  title: "Unsubmitted answer draft",
});

const words = (value: unknown): string => typeof value === "string" ? value.trim() : "";

/** One question's draft, in words: what the person picked or wrote, or nothing. */
function draftOf(item: AgentQuestion, draft: Record<string, unknown>) {
  const field = `${({ text: "t", number: "n", date: "d", datetime: "w", reference: "r" } as Record<string, string>)[item.type] ?? "q"}${item.index}`;
  const value = draft[field];
  if (field.startsWith("q")) {
    const held = value && typeof value === "object" && !Array.isArray(value) ? value as { picked?: unknown; other?: unknown } : { picked: value };
    const picked = (Array.isArray(held.picked) ? held.picked : typeof held.picked === "string" ? [held.picked] : []).map(Number);
    const labels = item.options.filter(option => picked.includes(option.index)).map(option => option.label);
    return { selected: labels, other: words(held.other) };
  }
  if (item.type === "number") return { value: words(value), unit: item.unit };
  if (item.type === "datetime") {
    const { date, time } = (value && typeof value === "object" ? value : {}) as { date?: unknown; time?: unknown };
    return [words(date), words(time)].filter(Boolean).join(" ");
  }
  if (item.type === "reference") return (Array.isArray(value) ? value : []).map(ref => words((ref as { label?: unknown })?.label)).filter(Boolean);
  return words(value);
}

/** The material a re-asked round carries: the closed question and the person's draft, marked as a draft and as data. */
export function questionDraftMaterial(question: AgentPendingQuestion, draft: unknown): { title: string; text: string } {
  const held = draft && typeof draft === "object" && !Array.isArray(draft) ? draft as Record<string, unknown> : {};
  const answers = question.questions?.length
    ? question.questions.map(item => ({ question: item.prompt, answer: draftOf(item, held) }))
    : [{ question: question.prompt, answer: words(held.text) || (Array.isArray(held.pick) ? held.pick.map(words).filter(Boolean) : words(held.pick)) }];
  return { title: QUESTION_REASK.title, text: JSON.stringify({
    source: "question-draft", question: question.prompt, status: question.unavailable_code ?? question.unavailable_reason,
    submitted: false, confirmed: false, answers,
  }) };
}

/**
 * The rules a question set and its answer follow, for a plugin that asks without an Agent run (specs/ai-interaction-experience
 * S1, §15.7): its model says it needs something before it can finish, the plugin keeps the questions, the person answers in the
 * shared question card, and the plugin calls its model again with the answer. The Agent runtime checks the same rules for an
 * Agent's questions (Prologue's `validateQuestionnaireAnswer`), and `tests/question-rules-consistency.test.ts` holds the two to
 * the same verdicts on declared constraints. Each owner determines the size of its own questions and answers.
 */
type Flaw = AgentQuestionProblemReason | undefined;

// The offset may be left out: a browser's `datetime-local` gives a local wall-clock moment without one.
const DATETIME = /^((\d{4}-\d{2}-\d{2})T\d{2}:\d{2}(?::\d{2}(?:\.(\d{1,9}))?)?)(Z|[+-]\d{2}:\d{2})?$/;

const ID = new RegExp(AGENT_QUESTION_ID_PATTERN);

/** A date or a moment as something to compare: its wall clock, and the instant when it states its offset. */
type Moment = { wall: string | bigint; at?: bigint };

/** Undefined when it is not written as the question takes it. */
function momentKey(type: "date" | "datetime", text: unknown): Moment | undefined {
  if (typeof text !== "string") return undefined;
  if (type === "date") return isCalendarDate(text) ? { wall: text } : undefined;
  const match = DATETIME.exec(text);
  if (!match || !isCalendarDate(match[2] ?? "")) return undefined;
  // Date.parse only supplies whole seconds here. Preserve all nine digits for both the instant and the wall clock.
  const [, shown, , fraction = "", offset] = match;
  const whole = shown!.split(".")[0]!, nanos = BigInt(fraction.padEnd(9, "0"));
  if (whole.endsWith("T24:00:00") && nanos !== 0n) return undefined;
  const stamp = (zone: string) => {
    const ms = Date.parse(whole + zone);
    return Number.isFinite(ms) ? BigInt(ms) * 1_000_000n + nanos : undefined;
  };
  const wall = stamp("Z");
  if (wall === undefined) return undefined;
  if (!offset) return { wall };
  const at = stamp(offset);
  return at === undefined ? undefined : { wall, at };
}

/** Which comes first. Two moments that state their offsets compare as instants; when either is a local wall clock, which
 * cannot say its zone, both compare as written, so 17:00 is not pushed out of bounds by the other side's +08:00. */
function momentOrder(a: Moment, b: Moment): number {
  const [left, right] = a.at !== undefined && b.at !== undefined ? [a.at, b.at] : [a.wall, b.wall];
  return left < right ? -1 : left > right ? 1 : 0;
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
  if (type === "text") return typeof value === "string" ? undefined : "wrong-shape";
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
  multiline: ["text"], integer: ["number"], unit: ["number"], min: ["number", "date", "datetime"], max: ["number", "date", "datetime"],
  ref_kinds: ["reference"], max_count: ["reference"],
};

function constraintFlaw(question: AgentQuestion): string | null {
  const { type, index } = question;
  if (type === "choice" ? question.options.length < 1 : question.options.length > 0) {
    return `Question ${index}: only choice questions carry options and need at least one.`;
  }
  if (type !== "choice" && question.allow_other) return `Question ${index}: only choice questions take an answer of their own.`;
  if (question.multiple && type !== "choice" && type !== "reference") return `Question ${index}: only choice and reference questions take several answers.`;
  if (type === "number" && [question.min, question.max].some(bound => bound !== undefined && (typeof bound !== "number" || !Number.isFinite(bound)))) return `Question ${index}: its bounds must be numbers.`;
  if (type === "number" && question.unit !== undefined && (typeof question.unit !== "string" || !question.unit.trim() || /[\r\n]/.test(question.unit))) {
    return `Question ${index}: its unit must be one line of nonblank text.`;
  }
  if (type === "number" && typeof question.min === "number" && typeof question.max === "number" && question.min > question.max) return `Question ${index}: its min is above its max.`;
  if (type === "date" || type === "datetime") {
    const min = momentKey(type, question.min), max = momentKey(type, question.max);
    if ((question.min !== undefined && min === undefined) || (question.max !== undefined && max === undefined)) {
      return `Question ${index}: its bounds must be written like its answers.`;
    }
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
    const present: Record<string, unknown> = { multiline: question.multiline, integer: question.integer, unit: question.unit, min: question.min,
      max: question.max, ref_kinds: question.ref_kinds, max_count: question.max_count };
    for (const [field, types] of Object.entries(OWN_FIELDS)) {
      if (present[field] !== undefined && !types.includes(question.type)) return `Question ${question.index}: "${field}" does not apply to a ${question.type} question.`;
    }
    const flaw = constraintFlaw(question) ?? defaultFlaw(question);
    if (flaw) return flaw;
  }
  return null;
}
