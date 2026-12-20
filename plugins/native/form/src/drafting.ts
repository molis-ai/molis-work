import { isDeepStrictEqual } from "node:util";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { ActionError, type ActionExecutionContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { FormDraftRequest } from "./action-schema.js";
import { planPromptMaterials, type PromptCall } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { AGENT_TEXT_MATERIAL_CHARS } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { FormQuestionInput, FormQuestionType, FormRecord } from "./contract.js";
import { AGENT_QUESTION_ID_PATTERN, type AgentQuestion, type AgentQuestionProblem, type InteractionRequest } from "@molis-ai/molis-work-contracts/services/agent-interaction";
import { questionAnswer, questionProblems, questionSetFlaw } from "@molis-ai/molis-work-plugin-sdk";
import type { PluginModelRequest, PluginModelResult, PluginModelRetry, PluginModelSchemaOutput } from "@molis-ai/molis-work-contracts/platform/plugin";
import { formErrors } from "./error.js";

interface RawReply { raw_reply: string; json_invalid: true }

/**
 * For 「AI 生成题目」(specs/ai-interaction-experience S1), the model drafts questions from the person's request or first
 * asks about the audience, number of questions and purpose through a short set of multiple-choice questions. The
 * plugin keeps the questions with the form. The Host adds a localized view to the interaction. The form's browser frame
 * draws the card with the SDK. The plugin checks the answer against the original questions before sending it to the model.
 * The request lasts for this plugin run, up to one day. A form edited meanwhile still gets the paid draft, added to its
 * latest version.
 */
export type FormDraftResult = ({ status: "done"; form: FormRecord; truncated?: true } & Partial<RawReply>) | { status: "needs_input"; interaction: InteractionRequest; truncated?: true };

const string = { type: "string" }, bool = { type: "boolean" }, index = { type: "integer", minimum: 0 };
const askedQuestion = { type: "object", properties: { index, id: string, prompt: string, type: { const: "choice" }, required: bool, multiple: bool, allow_other: bool,
  options: { type: "array", items: { type: "object", properties: { index, label: string, description: string, recommended: bool }, required: ["index", "label"] } } },
  required: ["index", "prompt", "type", "required", "multiple", "allow_other", "options"] };
/** Done with the form as it now is (`form`), or the questions to answer first (`interaction`). One object, so an MCP tool returns it as it is. */
export const formDraftOutputSchema = (record: Record<string, unknown>) => ({ type: "object", properties: { status: { enum: ["done", "needs_input"] }, form: record, raw_reply: string, json_invalid: bool, truncated: bool,
  interaction: { type: "object", properties: { interaction_id: string, why: string, note: string, questions: { type: "array", items: askedQuestion } },
    required: ["interaction_id", "why", "questions"] } }, required: ["status"] });
const MAX_KEPT_DRAFTS = 200;
const TYPES: readonly FormQuestionType[] = ["text", "singleChoice", "multiChoice", "dropdown", "rating", "date"];
/** A question it drafted, in Form's terms. A missing title gets the form's own "question n"; options are for the choice types. */
const replyDrafted = { type: "object", properties: { title: string, type: { enum: TYPES }, required: bool, options: { type: "array", items: string } }, required: ["type"] };
/** A question it asks first: a choice question the shared card draws. */
const replyAsked = { type: "object", properties: { id: { ...string, pattern: AGENT_QUESTION_ID_PATTERN }, prompt: string, required: bool, multiple: bool, allow_other: bool,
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
interface Drafted { status: "drafted"; questions: FormQuestionInput[]; raw?: RawReply; truncated?: true }
interface Asked {
  form_id: string; project_id: string; prompt: string; questions: AgentQuestion[]; at: number; earlier: Heard[];
  actor: string;
  pending?: { answers: Heard[]; result: Drafted; retry: PluginModelRetry };
  refusal?: Pick<ActionError, "code" | "text_key" | "text_args">;
}
type Heard = ReturnType<typeof heard>[number];

/**
 * The questions it drafted, in Form's own shape, as many as it wrote (B-F1: no count or length cap). Every non-empty row keeps its
 * declared type and options verbatim (including single-option choice questions, so the person decides whether to add options or
 * change the type — 3C #56). Missing titles get the form's own "question n" (the store's). Only a row with nothing in it is left out.
 */
function drafted(rows: readonly DraftedRow[], truncated?: boolean): FormQuestionInput[] {
  const questions = rows.flatMap((item): FormQuestionInput[] => {
    const title = item.title?.trim() ?? "", options = (item.options ?? []).filter(label => label.trim()).map(label => ({ label: label.trim() }));
    if (!title && !options.length) return [];
    const choices = item.type === "singleChoice" || item.type === "multiChoice" || item.type === "dropdown";
    return [{ type: item.type, title, required: item.required === true, ...(choices ? { options } : {}) }];
  });
  if (!questions.length) throw formErrors.invalid(
    truncated ? "The draft reached the model output limit." : "The model drafted no usable questions",
    { key: truncated ? "common.error.model-output-truncated" : "form.error.no-questions" },
    truncated ? { truncated: true } : undefined,
  );
  return questions;
}

/** What it asks first, as questions the shared card draws: choice questions only, numbered in order and well formed. */
function asked(rows: readonly AskedRow[], truncated?: boolean): AgentQuestion[] {
  const questions: AgentQuestion[] = rows.map((item, index) => ({ index, prompt: item.prompt.trim(), type: "choice",
    required: item.required !== false, ...(item.id !== undefined ? { id: item.id } : {}), multiple: item.multiple === true, allow_other: item.allow_other === true,
    options: item.options.map((option, at) => ({ index: at, label: option.label.trim(),
      ...(option.description?.trim() ? { description: option.description.trim() } : {}), ...(option.recommended === true ? { recommended: true } : {}) })) }));
  if (!questions.length || questions.some(question => !question.prompt || question.options.some(option => !option.label)) || questionSetFlaw(questions)) {
    throw formErrors.invalid(
      truncated ? "The draft reached the model output limit." : "The model returned incomplete follow-up questions",
      { key: truncated ? "common.error.model-output-truncated" : "form.error.follow-up-incomplete" },
      truncated ? { truncated: true } : undefined,
    );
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
export type FormModelCall = (prompt: PromptCall, request: Pick<PluginModelRequest, "signal" | "text_materials" | "retain_for_retry"> & { output: PluginModelSchemaOutput; beforeDispatch: ActionExecutionContext["beforeEffect"] })
  => Promise<Pick<PluginModelResult, "text" | "value" | "json_invalid" | "truncated" | "retry">>;
interface FormDraftPorts {
  complete: FormModelCall;
  now?(): number;
}

/** A follow-up stays with its form until the answer is saved or the conversation expires. */
export function createFormDrafting(ports: FormDraftPorts) {
  const kept = new Map<string, Asked>();
  const now = () => ports.now?.() ?? Date.now();
  const forget = (id?: string) => {
    if (!id) return;
    kept.get(id)?.pending?.retry.release();
    kept.delete(id);
  };
  const expire = () => {
    while (kept.size > MAX_KEPT_DRAFTS) {
      const oldest = kept.keys().next().value;
      if (oldest === undefined) break;
      forget(oldest);
    }
  };
  /** The questions asked before, answered: refused with each field's reason, or when they no longer fit the form. */
  const answered = (input: FormDraftRequest, form: FormRecord, actor: string) => {
    const id = input.interaction!.interaction_id;
    const row = kept.get(id);
    if (row) {
      kept.delete(id);
      kept.set(id, row);
    }
    if (!row || row.actor !== actor || row.form_id !== form.id || row.project_id !== form.project_id || row.prompt !== input.prompt.trim())
      throw formErrors.invalid("Follow-up questions expired or do not match the request", { key: "form.error.follow-up-expired" });
    if (row.refusal) throw new ActionError(row.refusal.code, "Model configuration changed while drafting questions",
      { text_key: row.refusal.text_key ?? "form.ai.binding-changed", text_args: row.refusal.text_args });
    const answer = questionAnswer(input.interaction!.values);
    const answers = answer && "answers" in answer ? answer.answers : [];
    const problems: AgentQuestionProblem[] = questionProblems(row.questions, answers);
    if (problems.length) throw formErrors.answer_invalid("Invalid answers to follow-up questions",
      { key: "form.error.follow-up-answers", args: { count: problems.length } }, { problems });
    return { row, answers };
  };
  return {
    /** Drops an answered question set once its questions are stored. Until then the same card can be sent again. */
    forget,
    // PG-047 is terminal for this card, even if a later action restores the original endpoint.
    refuse(id: string, error: ActionError) {
      const row = kept.get(id);
      if (!row) return;
      row.pending?.retry.release();
      delete row.pending;
      row.refusal = { code: error.code, text_key: error.text_key, text_args: error.text_args };
    },
    async draft(input: FormDraftRequest, form: FormRecord, call: Pick<ActionExecutionContext, "actor_id" | "audience" | "signal" | "beforeEffect">): Promise<FormDraftResult | Drafted> {
      expire();
      const id = input.interaction?.interaction_id;
      const prior = input.interaction ? answered(input, form, call.actor_id) : null;
      const request = prior ? prior.row.prompt : input.prompt.trim();
      if (!request) throw formErrors.invalid("Question drafting request is empty", { key: "form.error.prompt-required" });
      // The form's own questions stay on this computer: only the request and the answers go to the model.
      const answers = prior ? [...prior.row.earlier, ...heard(prior.row.questions, prior.answers)] : [];
      // A write may fail after the model has answered. Retry that write for the same answers until it succeeds.
      if (prior?.row.pending) {
        const pending = prior.row.pending;
        if (isDeepStrictEqual(pending.answers, answers)) {
          await pending.retry.recheck();
          call.signal?.throwIfAborted();
          return pending.result;
        }
        pending.retry.release();
        delete prior.row.pending;
      }
      const data = JSON.stringify({ request, ...(answers.length ? { answers: answers.map(({ selected, other }) => ({
        picked: selected.map(option => option.index), other,
      })) } : {}) });
      const { materials, text_materials } = answers.length ? planPromptMaterials({
        source: "form-clarification", questions: answers.map(({ question, selected }) => ({ question, selected })),
      }, "Clarification questions and selected labels", AGENT_TEXT_MATERIAL_CHARS) : {};
      const answer = await ports.complete({ prompt_id: "form.draft-questions", data, materials },
        { output: { schema: FORM_DRAFT_REPLY_SCHEMA, name: "form_draft" }, signal: call.signal, text_materials, beforeDispatch: () => call.beforeEffect(),
          ...(prior ? { retain_for_retry: true } : {}) });
      try {
        call.signal?.throwIfAborted();
        if (id && kept.get(id) !== prior?.row) throw formErrors.invalid("Follow-up questions expired during drafting", { key: "form.error.follow-up-expired" });
        const reply = answer.value as FormDraftReply;
        let result: Drafted;
        if (answer.json_invalid) {
          if (!answer.text.trim()) throw formErrors.invalid(
            answer.truncated ? "The draft reached the model output limit." : "The model returned an empty draft",
            { key: answer.truncated ? "common.error.model-output-truncated" : "form.error.no-questions" },
            { json_invalid: true, ...(answer.truncated ? { truncated: true } : {}) },
          );
          // P1-07: keep the whole answer as an editable draft even when it missed the requested structure.
          result = { status: "drafted", questions: [{ type: "text", title: answer.text, required: false }],
            raw: { raw_reply: answer.text, json_invalid: true },
            ...(answer.truncated ? { truncated: true as const } : {}) };
        } else if (reply.status === "needs_input") {
          const questions = asked(reply.questions, answer.truncated), interaction_id = `draft-${crypto.randomUUID()}`;
          // A page can supply a title and footer in the reader's language. A tool receives the model's words.
          const page = call.audience === "user";
          const why = reply.why?.trim() || (page && tryUiText("form.ai.ask-title")) || questions[0]!.prompt;
          const note = page ? tryUiText("form.ai.answer-note") : undefined;
          forget(id);
          kept.set(interaction_id, { form_id: form.id, project_id: form.project_id, actor: call.actor_id,
            prompt: request, questions, at: now(), earlier: answers });
          expire();
          return { status: "needs_input", interaction: { interaction_id, why, questions, ...(note ? { note } : {}) },
            ...(answer.truncated ? { truncated: true as const } : {}) };
        } else result = { status: "drafted", questions: drafted(reply.questions, answer.truncated),
          ...(answer.truncated ? { truncated: true as const } : {}) };
        if (prior) {
          if (!answer.retry) throw new ActionError("actions.unavailable", "Cannot recheck the draft answer before saving", { text_key: "common.error.unavailable" });
          prior.row.pending = { answers, result, retry: answer.retry };
        }
        return result;
      } finally {
        if (answer.retry && prior?.row.pending?.retry !== answer.retry) answer.retry.release();
      }
    },
  };
}
