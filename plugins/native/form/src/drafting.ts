import { fencedMaterials, instructed, type InstructedPrompt } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import type { FormQuestionInput, FormQuestionType, FormRecord } from "./contract.js";
import type { AgentQuestion, AgentQuestionProblem, InteractionRequest } from "@molis-ai/molis-work-contracts/services/agent-interaction";
import { questionAnswer, questionProblems, questionSetFlaw } from "@molis-ai/molis-work-plugin-sdk";
import { formErrors } from "./error.js";
import { FORM_DRAFT_QUESTIONS } from "./prompts.js";

/**
 * 「AI 生成题目」(specs/ai-interaction-experience S1): the model drafts a few questions from the person's request, or first
 * says what it needs to know (who fills it in, how many questions, what it is for) as a short set of choice questions. The
 * questions it asked are kept here, with the form they were asked about, until the person answers them in the shared
 * question card (contracts `InteractionRequest`; the Host draws it on the way out); the answer is checked against those exact
 * questions and goes back to the model once. This is not a durable wait: what was asked lives as long as this plugin runs (at
 * most a day). The drafted questions are paid for: a form edited meanwhile still gets them, added to its latest version. The
 * model only asks choice questions: that is what every question card draws today.
 */
export interface FormDraftRequest { id: string; prompt: string; interaction?: { interaction_id: string; values: unknown } }
export type FormDraftResult = { status: "done"; form: FormRecord; raw_reply?: string } | { status: "needs_input"; interaction: InteractionRequest };

const string = { type: "string" }, bool = { type: "boolean" }, index = { type: "integer", minimum: 0 };
const askedQuestion = { type: "object", properties: { index, id: string, prompt: string, type: { const: "choice" }, required: bool, multiple: bool, allow_other: bool,
  options: { type: "array", items: { type: "object", properties: { index, label: string, description: string, recommended: bool }, required: ["index", "label"] } } },
  required: ["index", "prompt", "type", "required", "multiple", "allow_other", "options"] };
/** The action's input: the request, or the answer to what was asked first (the card's field values, read as the card names them). */
export const FORM_DRAFT_INPUT_SCHEMA = { type: "object", properties: { id: { type: "string", minLength: 1, pattern: "\\S" },
  prompt: { type: "string" }, interaction: { type: "object", properties: { interaction_id: { type: "string", minLength: 1, maxLength: 200 }, values: { type: "object" } },
    required: ["interaction_id", "values"] } }, required: ["id", "prompt"] };
/** Done with the form as it now is (`form`), or the questions to answer first (`interaction`). One object, so an MCP tool returns it as it is. */
export const formDraftOutputSchema = (record: Record<string, unknown>) => ({ type: "object", properties: { status: { enum: ["done", "needs_input"] }, form: record, raw_reply: string,
  interaction: { type: "object", properties: { interaction_id: string, why: string, note: string, questions: { type: "array", items: askedQuestion } },
    required: ["interaction_id", "why", "questions"] } }, required: ["status"] });
const KEPT = 32, LIFETIME_MS = 24 * 60 * 60 * 1000;
/** The card's footer line: what answering leads to here (the Host draws the card and puts it in the reader's language). */
const ANSWER_NOTE = "回答后接着生成题目。";
const TYPES: readonly FormQuestionType[] = ["text", "singleChoice", "multiChoice", "dropdown", "rating", "date"];
interface Asked { form_id: string; project_id: string; prompt: string; why: string; questions: AgentQuestion[]; at: number; earlier: Heard[] }
type Heard = ReturnType<typeof heard>[number];

/** The model's reply, parsed: a JSON object, possibly inside a code fence. Anything else is no reply. */
function parsed(text: string): Record<string, unknown> | null {
  const body = text.trim().replace(/^```(?:json)?\s*/u, "").replace(/\s*```$/u, "");
  try { const value = JSON.parse(body); return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null; }
  catch { return null; }
}

/**
 * The questions it drafted, in Form's own shape, as many as it wrote (B-F1: no count or length cap). They are paid for, so each one Form
 * can hold is kept as written, and one it cannot is kept as a text question for the person to finish: no type Form knows, or a choice
 * with fewer than two options, becomes text; no title gets the form's own "question n" (the store's). Only a row with nothing in it is left out.
 */
function drafted(value: unknown): FormQuestionInput[] {
  const rows = Array.isArray(value) ? value.flatMap((row): FormQuestionInput[] => {
    const item: Record<string, unknown> = typeof row === "string" ? { title: row } : row && typeof row === "object" ? row as Record<string, unknown> : {};
    const title = typeof item.title === "string" ? item.title.trim() : "", type = TYPES.includes(item.type as FormQuestionType) ? item.type as FormQuestionType : null;
    const options = Array.isArray(item.options) ? item.options.filter((label): label is string => typeof label === "string" && !!label.trim()).map(label => ({ label: label.trim() })) : [];
    if (!title && !options.length) return [];
    const choices = type === "singleChoice" || type === "multiChoice" || type === "dropdown", choice = choices && options.length >= 2;
    return [{ type: type && (choice || !choices) ? type : "text", title, required: item.required === true, ...(choice ? { options } : {}) }];
  }) : [];
  if (!rows.length) throw formErrors.invalid("模型没有返回有效题目，请调整提示后重试");
  return rows;
}

/** At most `units` UTF-16 units of `text`, in whole characters: the question rules count an option's description in units, not characters. */
function clipUnits(text: string, units: number): string {
  let kept = "", used = 0;
  for (const character of text) {
    if (used + character.length > units) break;
    kept += character;
    used += character.length;
  }
  return kept;
}

/** What it asks first, as questions the shared card draws: choice questions only, numbered in order, bounded and well formed. */
function asked(value: unknown): AgentQuestion[] {
  const rows = Array.isArray(value) ? value.slice(0, 4) : [];
  const questions: AgentQuestion[] = rows.map((row, index) => {
    const item = row && typeof row === "object" ? row as Record<string, unknown> : {};
    const options = Array.isArray(item.options) ? item.options : [];
    return { index, prompt: typeof item.prompt === "string" ? [...item.prompt.trim()].slice(0, 300).join("") : "", type: "choice", required: item.required !== false,
      ...(typeof item.id === "string" ? { id: item.id } : {}), multiple: item.multiple === true, allow_other: item.allow_other === true,
      options: options.map((option, at) => {
        const one: Record<string, unknown> = option && typeof option === "object" ? option as Record<string, unknown> : { label: option };
        return { index: at, label: typeof one.label === "string" ? [...one.label.trim()].slice(0, 120).join("") : "",
          ...(typeof one.description === "string" && one.description.trim() ? { description: clipUnits(one.description.trim(), 300) } : {}), ...(one.recommended === true ? { recommended: true } : {}) };
      }) };
  });
  if (!questions.length || questions.some(question => !question.prompt || question.options.some(option => !option.label)) || questionSetFlaw(questions)) {
    throw formErrors.invalid("模型想先问几个问题，但问题写得不完整，请把要求写得更具体后重试");
  }
  return questions;
}

/** The answer in the model's words: each question with the options picked and what the person wrote. */
function heard(questions: readonly AgentQuestion[], answers: ReadonlyArray<{ question: number; indexes: number[]; other?: string } | { question: number; value: unknown }>) {
  // Only choice questions are asked here, and the answer passed their rules, so each answer is a pick.
  return answers.flatMap(answer => "indexes" in answer ? [answer] : []).map(answer => {
    const question = questions.find(item => item.index === answer.question)!;
    return { question: question.prompt, picked: answer.indexes.map(index => question.options.find(option => option.index === index)?.label ?? ""), ...(answer.other ? { other: answer.other } : {}) };
  });
}

interface FormDraftPorts {
  completeText(prompt: InstructedPrompt, options: { signal?: AbortSignal; beforeDispatch?: () => Promise<void> }): Promise<string>;
  now?(): number;
}

/** One drafting conversation per form at a time, kept by this plugin for the person to answer. */
export function createFormDrafting(ports: FormDraftPorts) {
  const kept = new Map<string, Asked>();
  const now = () => ports.now?.() ?? Date.now();
  const forget = () => { for (const [id, row] of kept) if (now() - row.at > LIFETIME_MS) kept.delete(id); while (kept.size > KEPT) kept.delete(kept.keys().next().value!); };
  /** The questions asked before, answered: refused with each field's reason, or when they no longer fit the form. */
  const answered = (input: FormDraftRequest, form: FormRecord) => {
    const row = kept.get(input.interaction!.interaction_id);
    if (!row || row.form_id !== form.id || row.project_id !== form.project_id) throw formErrors.invalid("这几个补充问题已失效，请重新生成");
    const answer = questionAnswer(input.interaction!.values);
    const answers = answer && "answers" in answer ? answer.answers : [];
    const problems: AgentQuestionProblem[] = questionProblems(row.questions, answers);
    if (problems.length) throw formErrors.answer_invalid(`有 ${problems.length} 题的回答不能提交`, { problems });
    return { row, answers };
  };
  return {
    /** Drops an answered question set once its questions are stored. Until then the same card can be sent again. */
    forget(id: string | undefined) { if (id) kept.delete(id); },
    async draft(input: FormDraftRequest, form: FormRecord, call: { signal?: AbortSignal; beforeEffect(): Promise<void> }): Promise<FormDraftResult | { status: "drafted"; questions: FormQuestionInput[]; raw_reply?: string }> {
      forget();
      const prior = input.interaction ? answered(input, form) : null;
      const request = prior ? prior.row.prompt : input.prompt.trim();
      if (!request) throw formErrors.invalid("请写下要生成什么样的题目");
      // The form's own questions stay on this computer: only the request and the answers go to the model.
      const answers = prior ? [...prior.row.earlier, ...heard(prior.row.questions, prior.answers)] : [];
      const data = { request, ...(answers.length ? { answers } : {}) };
      const raw = await ports.completeText(instructed(FORM_DRAFT_QUESTIONS, fencedMaterials(data, "FORM_" + crypto.randomUUID().replaceAll("-", ""))), { signal: call.signal, beforeDispatch: call.beforeEffect });
      call.signal?.throwIfAborted();
      const reply = parsed(raw);
      if (!reply) {
        const preserved = raw.trim();
        if (!preserved) throw formErrors.invalid("模型没有返回有效题目，请调整提示后重试");
        // Non-interference (P1-07 / plugins-04): keep paid non-JSON model output as an editable draft rather than discarding it.
        return { status: "drafted", questions: [{ type: "text", title: preserved, required: false }], raw_reply: preserved };
      }
      if (reply.status === "needs_input") {
        // Asked again after an answer: shown like the first time, and what was answered before goes along with the next answer.
        const questions = asked(reply.questions), interaction_id = `draft-${crypto.randomUUID()}`;
        const why = typeof reply.why === "string" && reply.why.trim() ? reply.why.trim() : "生成前想先确认几件事";
        kept.set(interaction_id, { form_id: form.id, project_id: form.project_id, prompt: request, why, questions, at: now(), earlier: answers });
        return { status: "needs_input", interaction: { interaction_id, why, questions, note: ANSWER_NOTE } };
      }
      // Any other status: what it drafted so far is kept.
      return { status: "drafted", questions: drafted(reply.questions) };
    },
  };
}
