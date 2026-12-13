import { isDeepStrictEqual } from "node:util";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { FormDraftRequest } from "./action-schema.js";
import { planPromptMaterials, type PromptCall } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { AGENT_TEXT_MATERIAL_CHARS } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { FormQuestionInput, FormQuestionType, FormRecord } from "./contract.js";
import type { AgentQuestion, AgentQuestionProblem, InteractionRequest } from "@molis-ai/molis-work-contracts/services/agent-interaction";
import { questionAnswer, questionProblems, questionSetFlaw } from "@molis-ai/molis-work-plugin-sdk";
import type { PluginModelRequest, PluginModelResult, PluginModelSchemaOutput } from "@molis-ai/molis-work-contracts/platform/plugin";
import { formErrors } from "./error.js";

/**
 * 「AI 生成题目」(specs/ai-interaction-experience S1): the model drafts a few questions from the person's request, or first
 * says what it needs to know (who fills it in, how many questions, what it is for) as a short set of choice questions. The
 * questions it asked are kept here, with the form they were asked about, until the person answers them in the shared
 * question card (contracts `InteractionRequest`; the Host draws it on the way out); the answer is checked against those exact
 * questions and goes back to the model once. This is not a durable wait: what was asked lives as long as this plugin runs (at
 * most a day). The drafted questions are paid for: a form edited meanwhile still gets them, added to its latest version. The
 * model only asks choice questions: that is what every question card draws today.
 */
export type FormDraftResult = { status: "done"; form: FormRecord; raw_reply?: string } | { status: "needs_input"; interaction: InteractionRequest };

const string = { type: "string" }, bool = { type: "boolean" }, index = { type: "integer", minimum: 0 };
const askedQuestion = { type: "object", properties: { index, id: string, prompt: string, type: { const: "choice" }, required: bool, multiple: bool, allow_other: bool,
  options: { type: "array", items: { type: "object", properties: { index, label: string, description: string, recommended: bool }, required: ["index", "label"] } } },
  required: ["index", "prompt", "type", "required", "multiple", "allow_other", "options"] };
/** Done with the form as it now is (`form`), or the questions to answer first (`interaction`). One object, so an MCP tool returns it as it is. */
export const formDraftOutputSchema = (record: Record<string, unknown>) => ({ type: "object", properties: { status: { enum: ["done", "needs_input"] }, form: record, raw_reply: string,
  interaction: { type: "object", properties: { interaction_id: string, why: string, note: string, questions: { type: "array", items: askedQuestion } },
    required: ["interaction_id", "why", "questions"] } }, required: ["status"] });
const LIFETIME_MS = 24 * 60 * 60 * 1000;
/** The card's footer line: what answering leads to here (the Host draws the card and puts it in the reader's language). */
const ANSWER_NOTE = "回答后接着生成题目。";
const TYPES: readonly FormQuestionType[] = ["text", "singleChoice", "multiChoice", "dropdown", "rating", "date"];
/** A question it drafted, in Form's terms. A missing title gets the form's own "question n"; options are for the choice types. */
const replyDrafted = { type: "object", properties: { title: string, type: { enum: TYPES }, required: bool, options: { type: "array", items: string } }, required: ["type"] };
/** A question it asks first: a choice question the shared card draws. */
const replyAsked = { type: "object", properties: { id: string, prompt: string, required: bool, multiple: bool, allow_other: bool,
  options: { type: "array", items: { type: "object", properties: { label: string, description: string, recommended: bool }, required: ["label"] } } }, required: ["prompt", "options"] };
/**
 * What the model hands back, through the Host's structured output (hardcoding-remediation Q7: never text Form parses): "done" with
 * the questions it drafted, or "needs_input" with why and the questions to ask first.
 */
export const FORM_DRAFT_REPLY_SCHEMA = { type: "object", anyOf: [
  { type: "object", properties: { status: { enum: ["done"] }, questions: { type: "array", items: replyDrafted } }, required: ["status", "questions"] },
  { type: "object", properties: { status: { enum: ["needs_input"] }, why: string, questions: { type: "array", items: replyAsked } }, required: ["status", "questions"] },
] };
interface DraftedRow { title?: string; type: FormQuestionType; required?: boolean; options?: string[] }
interface AskedRow { id?: string; prompt: string; required?: boolean; multiple?: boolean; allow_other?: boolean; options: Array<{ label: string; description?: string; recommended?: boolean }> }
type FormDraftReply = { status: "done"; questions: DraftedRow[] } | { status: "needs_input"; why?: string; questions: AskedRow[] };
interface Drafted { status: "drafted"; questions: FormQuestionInput[]; raw_reply?: string }
interface Asked {
  form_id: string; project_id: string; prompt: string; questions: AgentQuestion[]; at: number; earlier: Heard[];
  pending?: { actor: string; answers: Heard[]; result: Drafted };
  refusal?: Pick<ActionError, "code" | "message">;
}
type Heard = ReturnType<typeof heard>[number];

/**
 * The questions it drafted, in Form's own shape, as many as it wrote (B-F1: no count or length cap). They are paid for, so each one Form
 * can hold is kept as written, and one it cannot is kept as a text question for the person to finish: a choice with fewer than two
 * options becomes text; no title gets the form's own "question n" (the store's). Only a row with nothing in it is left out.
 */
function drafted(rows: readonly DraftedRow[]): FormQuestionInput[] {
  const questions = rows.flatMap((item): FormQuestionInput[] => {
    const title = item.title?.trim() ?? "", options = (item.options ?? []).filter(label => label.trim()).map(label => ({ label: label.trim() }));
    if (!title && !options.length) return [];
    const choices = item.type === "singleChoice" || item.type === "multiChoice" || item.type === "dropdown", choice = choices && options.length >= 2;
    return [{ type: choice || !choices ? item.type : "text", title, required: item.required === true, ...(choice ? { options } : {}) }];
  });
  if (!questions.length) throw formErrors.invalid("模型没有返回有效题目，请调整提示后重试");
  return questions;
}

/** What it asks first, as questions the shared card draws: choice questions only, numbered in order and well formed. */
function asked(rows: readonly AskedRow[]): AgentQuestion[] {
  const questions: AgentQuestion[] = rows.map((item, index) => ({ index, prompt: item.prompt.trim(), type: "choice",
    required: item.required !== false, ...(item.id !== undefined ? { id: item.id } : {}), multiple: item.multiple === true, allow_other: item.allow_other === true,
    options: item.options.map((option, at) => ({ index: at, label: option.label.trim(),
      ...(option.description?.trim() ? { description: option.description.trim() } : {}), ...(option.recommended === true ? { recommended: true } : {}) })) }));
  if (!questions.length || questions.some(question => !question.prompt || question.options.some(option => !option.label)) || questionSetFlaw(questions)) {
    throw formErrors.invalid("模型想先问几个问题，但问题写得不完整，请把要求写得更具体后重试");
  }
  return questions;
}

/** Retain the person's choices and text separately from the question and labels the model supplied. */
function heard(questions: readonly AgentQuestion[], answers: ReadonlyArray<{ question: number; indexes: number[]; other?: string } | { question: number; value: unknown }>) {
  // Only choice questions are asked here, and the answer passed their rules, so each answer is a pick.
  return answers.flatMap(answer => "indexes" in answer ? [answer] : []).map(answer => {
    const question = questions.find(item => item.index === answer.question)!;
    const selected = answer.indexes.map(index => ({ index, label: question.options.find(option => option.index === index)!.label }));
    return { question: question.prompt, selected, ...(answer.other ? { other: answer.other } : {}) };
  });
}

/** One call to the Host's text model for an answer in `output`'s structure: `value` when it fits, the text with `json_invalid` when not. */
export type FormModelCall = (prompt: PromptCall, request: Pick<PluginModelRequest, "signal" | "text_materials"> & { output: PluginModelSchemaOutput; beforeDispatch?: () => Promise<void> })
  => Promise<Pick<PluginModelResult, "text" | "value" | "json_invalid">>;
interface FormDraftPorts {
  complete: FormModelCall;
  now?(): number;
}

/** A follow-up stays with its form until the answer is saved or the conversation expires. */
export function createFormDrafting(ports: FormDraftPorts) {
  const kept = new Map<string, Asked>();
  const now = () => ports.now?.() ?? Date.now();
  const expire = () => {
    const cutoff = now() - LIFETIME_MS;
    for (const [id, row] of kept) {
      if (row.at >= cutoff) break;
      kept.delete(id);
    }
  };
  /** The questions asked before, answered: refused with each field's reason, or when they no longer fit the form. */
  const answered = (input: FormDraftRequest, form: FormRecord) => {
    const row = kept.get(input.interaction!.interaction_id);
    if (!row || row.form_id !== form.id || row.project_id !== form.project_id) throw formErrors.invalid("这几个补充问题已失效，请重新生成");
    if (row.refusal) throw new ActionError(row.refusal.code, row.refusal.message);
    const answer = questionAnswer(input.interaction!.values);
    const answers = answer && "answers" in answer ? answer.answers : [];
    const problems: AgentQuestionProblem[] = questionProblems(row.questions, answers);
    if (problems.length) throw formErrors.answer_invalid(`有 ${problems.length} 题的回答不能提交`, { problems });
    return { row, answers };
  };
  return {
    /** Drops an answered question set once its questions are stored. Until then the same card can be sent again. */
    forget(id: string | undefined) { if (id) kept.delete(id); },
    // PG-047 checks the model binding inside the originating action. Keep its terminal refusal beside the paid answer,
    // so another invocation cannot write it or trigger another paid call by resending this card.
    refuse(id: string, error: ActionError) {
      const row = kept.get(id);
      if (row) row.refusal = { code: error.code, message: error.message };
    },
    async draft(input: FormDraftRequest, form: FormRecord, call: { actor_id: string; signal?: AbortSignal; beforeEffect(): Promise<void> }): Promise<FormDraftResult | Drafted> {
      expire();
      const prior = input.interaction ? answered(input, form) : null;
      const request = prior ? prior.row.prompt : input.prompt.trim();
      if (!request) throw formErrors.invalid("请写下要生成什么样的题目");
      // The form's own questions stay on this computer: only the request and the answers go to the model.
      const answers = prior ? [...prior.row.earlier, ...heard(prior.row.questions, prior.answers)] : [];
      // A write may fail after the model has answered. Retry that write for the same answers until it succeeds.
      const pending = prior?.row.pending;
      if (pending && pending.actor === call.actor_id && isDeepStrictEqual(pending.answers, answers)) return pending.result;
      const ready = (result: Drafted) => {
        if (prior) prior.row.pending = { actor: call.actor_id, answers, result };
        return result;
      };
      const data = JSON.stringify({ request, ...(answers.length ? { answers: answers.map(({ selected, other }) => ({
        picked: selected.map(option => option.index), other,
      })) } : {}) });
      const { materials, text_materials } = answers.length ? planPromptMaterials({
        source: "form-clarification", questions: answers.map(({ question, selected }) => ({ question, selected })),
      }, "Clarification questions and selected labels", AGENT_TEXT_MATERIAL_CHARS) : {};
      const answer = await ports.complete({ prompt_id: "form.draft-questions", data, materials },
        { output: { schema: FORM_DRAFT_REPLY_SCHEMA, name: "form_draft" }, signal: call.signal, text_materials, beforeDispatch: call.beforeEffect });
      call.signal?.throwIfAborted();
      if (answer.json_invalid) {
        const preserved = answer.text.trim();
        if (!preserved) throw formErrors.invalid("模型没有返回有效题目，请调整提示后重试");
        // Non-interference (P1-07 / plugins-04): an answer outside the structure is still paid for, so it is kept whole as an editable draft.
        return ready({ status: "drafted", questions: [{ type: "text", title: preserved, required: false }], raw_reply: preserved });
      }
      const reply = answer.value as FormDraftReply;
      if (reply.status === "needs_input") {
        // Asked again after an answer: shown like the first time, and what was answered before goes along with the next answer.
        const questions = asked(reply.questions), interaction_id = `draft-${crypto.randomUUID()}`;
        const why = reply.why?.trim() || "生成前想先确认几件事";
        kept.set(interaction_id, { form_id: form.id, project_id: form.project_id, prompt: request, questions, at: now(), earlier: answers });
        return { status: "needs_input", interaction: { interaction_id, why, questions, note: ANSWER_NOTE } };
      }
      return ready({ status: "drafted", questions: drafted(reply.questions) });
    },
  };
}
