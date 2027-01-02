import { isDeepStrictEqual } from "node:util";
import type { PluginFixedVersionsClient } from "@molis-ai/molis-work-contracts/platform/plugin-fixed-versions";
import { defineDirectoryListAction } from "@molis-ai/molis-work-contracts/platform/workbench-directory";
import type { Page } from "@molis-ai/molis-work-contracts/platform/refresh";
import { planPromptMaterials, type PromptCall } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { AGENT_TEXT_MATERIAL_CHARS } from "@molis-ai/molis-work-contracts/services/agent-host";
import { AGENT_QUESTION_ID_PATTERN, type AgentQuestion, type AgentQuestionProblem, type InteractionRequest } from "@molis-ai/molis-work-contracts/services/agent-interaction";
import type { PluginActionDirectory, PluginModelRequest, PluginModelResult, PluginModelRetry, PluginModelSchemaOutput } from "@molis-ai/molis-work-contracts/platform/plugin";
import { t as uiText, tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import {
  bindTitleDirectoryHandler, bindSearchEntriesHandler, collectPagesSync, callerProject,
  objectSchema as object, arraySchema as array, createActionDefinition, onlyTakesBack,
  questionAnswer, questionProblems, questionSetFlaw, subjectContextPage, type ActionShape, withResultItems } from "@molis-ai/molis-work-plugin-sdk";
import {
  actionAvailabilityForCaller, actionAvailabilityReason, platformActionUnavailable, bindActionHandler, ActionError,
  defineArtifactPreviewAction, bindArtifactPreview, defineArtifactPinAction, defineArtifactCompareAction,
  defineArtifactContinueAction, bindArtifactContinue, isFixedArtifact, bindArtifactCompare, objectOrMissing,
  sameArtifactFields, defineObjectExportAction, defineObjectPutAction, defineObjectRemoveAction,
  defineSearchEntriesAction, defineSubjectContextAction, searchText,
  type ActionDefinition, type ActionSchema, type InferActionInput, type ActionCallContext,
  type ActionExecutionContext, type ActionHandlerBinding, type ActionAvailability,
  type ArtifactPinInput, type ArtifactPinResult,
} from "@molis-ai/molis-work-contracts/platform/actions";
import { FORM_ARTIFACT_TYPE_ID, FORM_ARTIFACT_SCHEMA_VERSION, FORM_PLUGIN_ID, formContent, type FormBefore, type FormQuestionInput, type FormQuestionType, type FormRecord, type FormSubmissionRecord, type FormSubmissionSource } from "./contract.js";
import { formMarkdown } from "./content-actions.js";
import { formFillPageFilename, formFillPageHtml, formResultsCsv, formResultsCsvFilename, formResultsTable } from "./fillpage.js";
import { createFormTables, type FormTable, type FormTableNotices, type FormTableStatus } from "./tables.js";
import { pageFields, pageResult, QUESTION_TYPES, SUBMISSION_SOURCES, usesOptions, type ResultAnalysis } from "./pagination.js";
import { afterWrite, appendFormQuestion, discardUndo, FORM_FIRST_VERSION, formErrors, formTitle, indexedTopics, notify, notifyingWrite, readFixedForm, readSubmissionPage, refreshMetadata, type FormStore, type FormStores } from "./store.js";

const text = { type: "string" } as const, id = { ...text, minLength: 1, pattern: "\\S" } as const, version = { type: "integer", minimum: 1 } as const;
const identity = { id } as const;
const optionFields = { id: text, label: text } as const;
const questionFields = { id: text, type: { enum: QUESTION_TYPES }, title: text, required: { type: "boolean" } } as const;
const answers = { type: "object", additionalProperties: text } as const;
const createInput = object({ title: text }, []);
/**
 * `read_version` is the form version the page or tool read; a question list saved with it keeps what was added or changed after it.
 * `edited` names the questions the person added or changed since that read; without it, every sent question that differs counts.
 */
const updateInput = object({ ...identity, read_version: version, edited: array(text), title: text, description: text, questions: array(object({ ...questionFields, options: array(object(optionFields, [])) }, [])) }, ["id"]);
const submitInput = object({ ...identity, answers, request_id: { ...id, maxLength: 200 }, source: { enum: ["preview", "fill"] } }, ["id", "answers"]);
const importAnswersInput = object({ id, files: { ...array(object({ name: text, content: text })), minItems: 1 } });
/** The action's input: the request, or the answer to what was asked first (the card's field values, read as the card names them). */
const FORM_DRAFT_INPUT_SCHEMA = { type: "object", properties: { id: { type: "string", minLength: 1, pattern: "\\S" },
  prompt: { type: "string" }, interaction: { type: "object", properties: { interaction_id: { type: "string", minLength: 1, maxLength: 200 }, values: { type: "object" } },
    required: ["interaction_id", "values"] } }, required: ["id", "prompt"] } as const;
type FormDraftRequest = InferActionInput<typeof FORM_DRAFT_INPUT_SCHEMA>;
type FormSubmit = InferActionInput<typeof submitInput>;

// --- AI question drafting (specs/ai-interaction-experience S1) ---

interface RawReply { raw_reply: string; json_invalid: true }
type FormDraftResult = ({ status: "done"; form: FormRecord; truncated?: true } & Partial<RawReply>) | { status: "needs_input"; interaction: InteractionRequest; truncated?: true };
const bool = { type: "boolean" }, idx = { type: "integer", minimum: 0 };
const askedQuestion = { type: "object", properties: { index: idx, id: text, prompt: text, type: { const: "choice" }, required: bool, multiple: bool, allow_other: bool,
  options: { type: "array", items: { type: "object", properties: { index: idx, label: text, description: text, recommended: bool }, required: ["index", "label"] } } },
  required: ["index", "prompt", "type", "required", "multiple", "allow_other", "options"] };
const formDraftOutputSchema = (recordSchema: Record<string, unknown>) => ({ type: "object", properties: { status: { enum: ["done", "needs_input"] }, form: recordSchema, raw_reply: text, json_invalid: bool, truncated: bool,
  interaction: { type: "object", properties: { interaction_id: text, why: text, note: text, questions: { type: "array", items: askedQuestion } },
    required: ["interaction_id", "why", "questions"] } }, required: ["status"] });
const MAX_KEPT_DRAFTS = 200;
const replyDrafted = { type: "object", properties: { title: text, type: { enum: QUESTION_TYPES }, required: bool, options: { type: "array", items: text } }, required: ["type"] };
const replyAsked = { type: "object", properties: { id: { ...text, pattern: AGENT_QUESTION_ID_PATTERN }, prompt: text, required: bool, multiple: bool, allow_other: bool,
  options: { type: "array", items: { type: "object", properties: { label: text, description: text, recommended: bool }, required: ["label"] } } }, required: ["prompt", "options"] };
const FORM_DRAFT_REPLY_SCHEMA = { type: "object", anyOf: [
  { type: "object", properties: { status: { enum: ["done"] }, questions: { type: "array", items: replyDrafted } }, required: ["status", "questions"] },
  { type: "object", properties: { status: { enum: ["needs_input"] }, why: text, questions: { type: "array", items: replyAsked } }, required: ["status", "questions"] },
] };

interface DraftedRow { title?: string; type: FormQuestionType; required?: boolean; options?: string[] }
interface AskedRow { id?: string; prompt: string; required?: boolean; multiple?: boolean; allow_other?: boolean; options: Array<{ label: string; description?: string; recommended?: boolean }> }
type FormDraftReply = { status: "done"; questions: DraftedRow[] } | { status: "needs_input"; why?: string; questions: AskedRow[] };
interface Drafted { status: "drafted"; questions: FormQuestionInput[]; raw?: RawReply; truncated?: true }
interface HeardAnswer { question: string; selected: Array<{ index: number; label: string }>; other?: string }
interface Asked {
  form_id: string; project_id: string; prompt: string; questions: AgentQuestion[]; earlier: HeardAnswer[]; actor: string;
  pending?: { answers: HeardAnswer[]; result: Drafted; retry: PluginModelRetry };
  refusal?: Pick<ActionError, "code" | "text_key" | "text_args">;
}

/** One call to the Host's text model for an answer in `output`'s structure: `value` when it fits, the text with `json_invalid` when not. */
export type FormModelCall = (prompt: PromptCall, request: Pick<PluginModelRequest, "signal" | "text_materials" | "retain_for_retry"> & { output: PluginModelSchemaOutput; beforeDispatch: ActionExecutionContext["beforeEffect"] })
  => Promise<Pick<PluginModelResult, "text" | "value" | "json_invalid" | "truncated" | "retry">>;

const draftInvalid = (truncated: boolean | undefined, message: string, kind: "no-questions" | "follow-up-incomplete", extra?: Record<string, unknown>) =>
  formErrors.invalid(
    truncated ? "The draft reached the model output limit." : message,
    { key: truncated ? "common.error.model-output-truncated" : kind === "no-questions" ? "form.error.no-questions" : "form.error.follow-up-incomplete" },
    truncated || extra ? { ...extra, ...(truncated ? { truncated: true } : {}) } : undefined,
  );

/** Every non-empty drafted row keeps its declared type and options verbatim; missing titles get the store's "question n". */
function drafted(rows: readonly DraftedRow[], truncated?: boolean): FormQuestionInput[] {
  const questions = rows.flatMap((item): FormQuestionInput[] => {
    const title = item.title?.trim() ?? "", options = (item.options ?? []).filter(label => label.trim()).map(label => ({ label: label.trim() }));
    if (!title && !options.length) return [];
    return [{ type: item.type, title, required: item.required === true, ...(usesOptions(item.type) ? { options } : {}) }];
  });
  if (!questions.length) throw draftInvalid(truncated, "The model drafted no usable questions", "no-questions");
  return questions;
}

/** What it asks first, as questions the shared card draws: choice questions only, numbered in order and well formed. */
function asked(rows: readonly AskedRow[], truncated?: boolean): AgentQuestion[] {
  const questions: AgentQuestion[] = rows.map((item, index) => ({ index, prompt: item.prompt.trim(), type: "choice",
    required: item.required !== false, ...(item.id !== undefined ? { id: item.id } : {}), multiple: item.multiple === true, allow_other: item.allow_other === true,
    options: item.options.map((option, at) => ({ index: at, label: option.label.trim(),
      ...(option.description?.trim() ? { description: option.description.trim() } : {}), ...(option.recommended === true ? { recommended: true } : {}) })) }));
  if (!questions.length || questions.some(q => !q.prompt || q.options.some(option => !option.label)) || questionSetFlaw(questions)) {
    throw draftInvalid(truncated, "The model returned incomplete follow-up questions", "follow-up-incomplete");
  }
  return questions;
}

function heard(questions: readonly AgentQuestion[], answersInput: ReadonlyArray<{ question: number; indexes: number[]; other?: string } | { question: number; value: unknown }>): HeardAnswer[] {
  return answersInput.flatMap(answer => "indexes" in answer ? [answer] : []).map(answer => {
    const question = questions.find(item => item.index === answer.question)!;
    const selected = answer.indexes.map(index => ({ index, label: question.options.find(option => option.index === index)!.label }));
    return { question: question.prompt, selected, ...(answer.other ? { other: answer.other } : {}) };
  });
}

function createFormDrafting(complete: FormModelCall) {
  const kept = new Map<string, Asked>();
  const forget = (key?: string) => {
    if (!key) return;
    kept.get(key)?.pending?.retry.release();
    kept.delete(key);
  };
  const expire = () => {
    while (kept.size > MAX_KEPT_DRAFTS) {
      const oldest = kept.keys().next().value;
      if (oldest === undefined) break;
      forget(oldest);
    }
  };
  const answered = (input: FormDraftRequest, form: FormRecord, actor: string) => {
    const key = input.interaction!.interaction_id, row = kept.get(key);
    if (row) { kept.delete(key); kept.set(key, row); }
    if (!row || row.actor !== actor || row.form_id !== form.id || row.project_id !== form.project_id || row.prompt !== input.prompt.trim())
      throw formErrors.invalid("Follow-up questions expired or do not match the request", { key: "form.error.follow-up-expired" });
    if (row.refusal) throw new ActionError(row.refusal.code, "Model configuration changed while drafting questions",
      { text_key: row.refusal.text_key ?? "form.ai.binding-changed", text_args: row.refusal.text_args });
    const parsed = questionAnswer(input.interaction!.values);
    const values = parsed && "answers" in parsed ? parsed.answers : [];
    const problems: AgentQuestionProblem[] = questionProblems(row.questions, values);
    if (problems.length) throw formErrors.answer_invalid("Invalid answers to follow-up questions",
      { key: "form.error.follow-up-answers", args: { count: problems.length } }, { problems });
    return { row, values };
  };
  return {
    forget,
    // PG-047 is terminal for this card, even if a later action restores the original endpoint.
    refuse(key: string, error: ActionError) {
      const row = kept.get(key);
      if (!row) return;
      row.pending?.retry.release();
      delete row.pending;
      row.refusal = { code: error.code, text_key: error.text_key, text_args: error.text_args };
    },
    async draft(input: FormDraftRequest, form: FormRecord, call: Pick<ActionExecutionContext, "actor_id" | "audience" | "signal" | "beforeEffect">): Promise<FormDraftResult | Drafted> {
      expire();
      const key = input.interaction?.interaction_id;
      const prior = input.interaction ? answered(input, form, call.actor_id) : null;
      const request = prior ? prior.row.prompt : input.prompt.trim();
      if (!request) throw formErrors.invalid("Question drafting request is empty", { key: "form.error.prompt-required" });
      const collected = prior ? [...prior.row.earlier, ...heard(prior.row.questions, prior.values)] : [];
      if (prior?.row.pending) {
        const pending = prior.row.pending;
        if (isDeepStrictEqual(pending.answers, collected)) {
          await pending.retry.recheck();
          call.signal?.throwIfAborted();
          return pending.result;
        }
        pending.retry.release();
        delete prior.row.pending;
      }
      const data = JSON.stringify({ request, ...(collected.length ? { answers: collected.map(({ selected, other }) => ({ picked: selected.map(option => option.index), other })) } : {}) });
      const { materials, text_materials } = collected.length ? planPromptMaterials({
        source: "form-clarification", questions: collected.map(({ question, selected }) => ({ question, selected })),
      }, "Clarification questions and selected labels", AGENT_TEXT_MATERIAL_CHARS) : {};
      // Going on after questions, the request was said before, and what they wrote in answer is new.
      const person_words = prior ? heard(prior.row.questions, prior.values).flatMap(({ other }) => other ? [other] : []) : [request];
      const answer = await complete({ prompt_id: "form.draft-questions", data, materials, person_words },
        { output: { schema: FORM_DRAFT_REPLY_SCHEMA, name: "form_draft" }, signal: call.signal, text_materials, beforeDispatch: () => call.beforeEffect(),
          ...(prior ? { retain_for_retry: true } : {}) });
      try {
        call.signal?.throwIfAborted();
        if (key && kept.get(key) !== prior?.row) throw formErrors.invalid("Follow-up questions expired during drafting", { key: "form.error.follow-up-expired" });
        const reply = answer.value as FormDraftReply;
        let result: Drafted;
        if (answer.json_invalid) {
          if (!answer.text.trim()) throw draftInvalid(answer.truncated, "The model returned an empty draft", "no-questions", { json_invalid: true });
          // P1-07: keep the whole answer as an editable draft even when it missed the requested structure.
          result = { status: "drafted", questions: [{ type: "text", title: answer.text, required: false }],
            raw: { raw_reply: answer.text, json_invalid: true },
            ...(answer.truncated ? { truncated: true as const } : {}) };
        } else if (reply.status === "needs_input") {
          const questions = asked(reply.questions, answer.truncated), interaction_id = `draft-${crypto.randomUUID()}`;
          const page = call.audience === "user";
          const why = reply.why?.trim() || (page && tryUiText("form.ai.ask-title")) || questions[0]!.prompt;
          const note = page ? tryUiText("form.ai.answer-note") : undefined;
          forget(key);
          kept.set(interaction_id, { form_id: form.id, project_id: form.project_id, actor: call.actor_id, prompt: request, questions, earlier: collected });
          expire();
          return { status: "needs_input", interaction: { interaction_id, why, questions, ...(note ? { note } : {}) },
            ...(answer.truncated ? { truncated: true as const } : {}) };
        } else {
          result = { status: "drafted", questions: drafted(reply.questions, answer.truncated), ...(answer.truncated ? { truncated: true as const } : {}) };
        }
        if (prior) {
          if (!answer.retry) throw new ActionError("actions.unavailable", "Cannot recheck the draft answer before saving", { text_key: "common.error.unavailable" });
          prior.row.pending = { answers: collected, result, retry: answer.retry };
        }
        return result;
      } finally {
        if (answer.retry && prior?.row.pending?.retry !== answer.retry) answer.retry.release();
      }
    },
  };
}

// --- Action definitions & handlers ---

const storedQuestion = { ...questionFields, order: { type: "integer" } } as const;
const question = object({ ...storedQuestion, options: array(object(optionFields)), added_at_version: { type: "integer", minimum: 0 }, changed_at_version: { type: "integer", minimum: 0 }, copy_of: text }, Object.keys(storedQuestion));
const recordFields = { id, project_id: id, title: text, description: text, status: { enum: ["draft", "published", "closed"] }, share_id: { type: ["string", "null"] }, questions: array(question), created_at: text, updated_at: text, version };
const record = object({ ...recordFields, source_text: text }, Object.keys(recordFields));
const submission = object({ id, form_id: id, request_id: { type: ["string", "null"], maxLength: 200 }, answers, submitted_at: text, form_version: { type: "integer", minimum: 1 }, questions: array(question),
  source: { enum: SUBMISSION_SOURCES } }, ["id", "form_id", "answers", "submitted_at", "form_version", "questions", "source"]);
/** What a response is called in a list: the first thing it answers, in the order it was asked. */
const firstAnswer = ({ questions, answers: given }: FormSubmissionRecord): string => questions.map(({ id: asked }) => given[asked]?.trim()).find(Boolean) ?? "";
/** The whole of it to read, question by question; one left empty is not in it. */
const answered = ({ questions, answers: given }: FormSubmissionRecord): string => questions.filter(({ id: asked }) => given[asked]?.trim()).map(({ id: asked, title }) => uiText.text("form.results.answer-line", { question: title, answer: given[asked]! })).join("\n");
const count = { type: "integer", minimum: 0 };
const changed = object({ form: record });
const before = object({ title: text, description: text, questions: array(question), status: recordFields.status, share_id: recordFields.share_id });
/** `before` is what the change replaced; a call that changed nothing has none. */
const replaced = object({ form: record, before }, ["form"]);
interface FormReplaced { form: FormRecord; before?: FormBefore }
const revertUndo = { capability_id: "form.revert", input: { id: "form.id", version: "form.version", before: "before" } } as const;
const UNDOS: Readonly<Record<string, ActionDefinition["action"]["undo"]>> = { create: discardUndo, update: revertUndo, publish: revertUndo, close: revertUndo, "questions.add": revertUndo };
const read = ["form:read"], write = ["form:read", "form:write"];
const tableFields = { provider_id: id, item_id: id, title: text };
const tableStatus = object({ link: { anyOf: [{ type: "null" }, object({ ...tableFields, automatic: { type: "boolean" }, state: { enum: ["ready", "stopped", "missing"] } })] }, waiting: count,
  tables: array(object({ ...tableFields, provider_title: text })), stations: array(object({ provider_id: id, title: text })) });
const formResult = { result_subject: { id: "form.id", revision: "form.version", state: "form.status" } } as const;
const recordChange = { invalidates: indexedTopics, ...formResult };
const commandRefresh: Readonly<Record<string, Pick<ActionDefinition["action"], "invalidates" | "result_subject">>> = {
  create: { ...recordChange, result_subject: { ...formResult.result_subject, made: true } }, "questions.add": recordChange, revert: { ...afterWrite, ...formResult }, discard: afterWrite,
  update: { ...afterWrite, ...formResult }, publish: { ...afterWrite, ...formResult }, close: { ...afterWrite, ...formResult }, "questions.draft": { ...afterWrite, ...formResult },
  // An answer names the form it is for. The form itself stays as it was.
  submit: { ...afterWrite, result_subject: { id: "submission.form_id" } }, delete: afterWrite, "answers.import": afterWrite, "table.link": afterWrite, "table.new": afterWrite, "table.fill": afterWrite,
};
/** These wait for a model or another plugin after saving, so they do not hold up the project's other work. */
const WAITS_FOR_OTHERS: ReadonlySet<string> = new Set(["questions.draft", "submit", "answers.import", "table.link", "table.new", "table.fill"]);
const define = <O>() => <const S extends ActionSchema>(name: string, title: string, description: string, operation: ActionShape, input: S, output: ActionSchema, permissions: readonly string[] = operation === "query" ? read : write, execution?: ActionDefinition["action"]["execution"]) =>
  createActionDefinition<InferActionInput<S>, O>(`form.${name}`, operation, { title, description, ...commandRefresh[name], ...(name === "delete" || name === "discard" ? { removes_subject: true as const } : {}), ...(UNDOS[name] ? { undo: UNDOS[name] } : {}), ...(execution ? { execution } : {}), audiences: ["user", "workflow", "agent", "mcp"], subject_kinds: ["form"], input_schema: input, output_schema: output, permissions, ...(WAITS_FOR_OTHERS.has(name) ? { scheduling: "concurrent" as const } : {}) });
const artifactPin = defineArtifactPinAction("form.artifacts.pin", "form", "问卷", [...write, "artifact:write"]);
const searchEntriesBase = defineSearchEntriesAction("form.search.entries", [{ kind: "form", title: "Form", title_text: { key: "form.create.kind-title" }, surface: FORM_PLUGIN_ID, glyph: "note", watchable: true }], "forms", read);
const subjectReaderBase = defineSubjectContextAction("form.subject.read", "form", "form", read);

export const formActions = {
  /** A pinned version as the 成果库 and side panel show it (artifact-positioning A4). */
  artifactPreview: defineArtifactPreviewAction("form.artifacts.preview", "问卷", read),
  /** Pins the current revision on the spot: the page's own save, a Goal handing it in (A5), an agent or an outside client. */
  artifactPin: { ...artifactPin, action: { ...artifactPin.action, ...afterWrite, scheduling: "concurrent" as const } },
  /** Whether a pinned version still matches the form object it came from (A4b, 「原文已改」); compares content, not revisions. */
  artifactCompare: defineArtifactCompareAction("form.artifacts.compare", "问卷", read),
  /** 「从这一版继续」 (A4b): a new 问卷 with the content of a pinned version; the version itself is unchanged. */
  artifactContinue: refreshMetadata(defineArtifactContinueAction("form.artifacts.continue", "问卷", write, { item_kind: "form", artifact_types: [{ artifact_type_id: FORM_ARTIFACT_TYPE_ID, schema_version: FORM_ARTIFACT_SCHEMA_VERSION }] }), afterWrite),
  list: withResultItems(define<Page<FormRecord & { fixed_ordinal: number }> & { ai_available: boolean; ai_unavailable_reason: string | null }>()("list", "问卷列表", "Read a page of forms and AI drafting availability. Each form includes fixed_ordinal, its latest fixed version number or 0 if none. Pass next_cursor as cursor to continue.", "query", object(pageFields, []),
    object({ items: array(object({ ...recordFields, source_text: text, fixed_ordinal: count }, [...Object.keys(recordFields), "fixed_ordinal"])), ...pageResult, ai_available: { type: "boolean" }, ai_unavailable_reason: { type: ["string", "null"] } })), { list: "items", id: "id", title: "title" }),
  get: define<{ form: FormRecord; fixed_ordinal: number }>()("get", "读取问卷", "Read the form with its questions, options, collection status and current edit version. The separate fixed_ordinal is its latest fixed version number or 0 if none.", "query", object({ id }), object({ form: record, fixed_ordinal: count })),
  create: define<{ form: FormRecord }>()("create", "新建问卷", "Create and return a draft form in this project, optionally with a title. Use form.update to add questions. This does not pin an Artifact.", "local_write", createInput, changed),
  update: define<FormReplaced>()("update", "编辑问卷", "Replace selected fields or the question list. Send read_version and edited question IDs to retain concurrent changes. If both sides edited one question, both versions are kept. With read_version alone, all differences count as edits.", "local_write", updateInput, replaced),
  publish: define<FormReplaced>()("publish", "开始收集答卷", "Start collecting responses locally. While collecting, the fill page, assistant, workflows, plugins and MCP can submit responses or import response files. This creates no public link or Artifact.", "local_write", object(identity, ["id"]), replaced),
  revert: define<{ form: FormRecord }>()("revert", "撤销问卷改动", "Undo one change of a form with the version and before that change returned. Restores the title, description, questions and collection status, and keeps every response. Refused if the form changed since.", "local_write", object({ id, version, before }), changed),
  discard: onlyTakesBack(define<{ ok: true }>()("discard", "撤销新建问卷", "Undo the creation of a form. Refused once the form was edited, received a response or was linked to a table.", "local_write", object({ id }), object({ ok: { const: true } }))),
  delete: define<{ ok: true }>()("delete", "删除问卷", "Permanently delete the form and its responses. Previously fixed versions of the questions remain available. For a new form, pass discard_version from creation to refuse deletion after changes.", "destructive", object({ ...identity, discard_version: version }, ["id"]), object({ ok: { const: true } })),
  generate: define<FormReplaced>()("questions.add", "手动添加题目", "Append one short-answer question using the supplied text. This is a local operation without a model call.", "local_write", object({ ...identity, prompt: text }, ["id", "prompt"]), replaced),
  /** 「AI 生成题目」(S1): several questions from the request, or first the few things it needs to know, asked in the shared question card. */
  draft: define<FormDraftResult>()("questions.draft", "AI 生成题目", "Ask the configured text model to draft questions. For needs_input, keep the original prompt and return the person's answers in interaction. After a temporary save failure, resubmit the same card and answers to retry the write. Changing answers requests a new generation. Append to the latest form even if it changed during drafting. If a follow-up returns actions.configuration_changed, stop and ask before starting a new paid request. A failed model request adds no questions. A nonempty reply outside the expected format is kept as a single editable text question and returned in raw_reply.",
    "local_write", FORM_DRAFT_INPUT_SCHEMA, formDraftOutputSchema(record), [...write, "model:invoke"], { cost: "metered" }),
  submit: define<{ submission: FormSubmissionRecord }>()("submit", "提交答卷", "Submit answers by question ID. Use newline-separated option labels for multiple selections and the same request_id for retries. Answers use current wording. If an answer no longer fits, form.invalid rejects the whole submission. The caller determines the source. Only the local user's own preview can submit while collection is closed.", "local_write", submitInput, object({ submission }), ["form:read", "form:submit"]),
  results: withResultItems(define<Page<FormSubmissionRecord & { title: string; answered: string }> & { analysis: ResultAnalysis }>()("results", "读取答卷", "Read a page of responses with question snapshots and a total count. title is the first answer given and answered the questions and answers as text. The first page includes per-question statistics across all responses. Pass next_cursor as cursor to continue.", "query",
    object({ id, ...pageFields }, ["id"]), object({ items: array(object({ ...submission.properties, submitted_at: { ...text, title: "Submitted", title_text: { key: "form.csv.submitted-at" } }, title: text,
      answered: { ...text, title: "Answers", title_text: { key: "form.results.answered" } } }, [...submission.required, "title", "answered"])), ...pageResult, analysis: object({ form_id: id, submission_count: count,
      statistics: object({ sources: array(object({ source: text, count })), answers: array(object({ question_id: id, type: questionFields.type, title: text, value: text, count })) }) }, ["form_id", "submission_count"]) })), { list: "items", id: "id", title: "title" }),
  close: define<FormReplaced>()("close", "停止收集答卷", "Stop collecting responses and keep existing ones. The local user can still test the form or import files. Collection can resume later.", "local_write", object(identity, ["id"]), replaced),
  importAnswers: define<{ imported: number; skipped: number; rejected: { name: string; reason: string }[] }>()("answers.import", "导入答卷文件",
    "Import response files from exported fill pages. Count duplicates once, report invalid or unrelated files and record file as the source. Outside collection, only the local user can import files. Other callers receive form.closed without writes.", "local_write",
    importAnswersInput,
    object({ imported: { type: "integer", minimum: 0 }, skipped: { type: "integer", minimum: 0 }, rejected: array(object({ name: text, reason: text })) }), ["form:read", "form:submit"]),
  csv: define<{ filename: string; mime_type: "text/csv" | "application/json"; content: string; count: number }>()("results.csv", "导出答卷表格", "Export all responses with submission times and sources, one column per question. Use UTF-8 CSV by default or pass dataset=true for a JSON table.", "query",
    object({ id, dataset: { type: "boolean" } }, ["id"]), object({ filename: text, mime_type: { enum: ["text/csv", "application/json"] }, content: text, count: { type: "integer", minimum: 0 } })),
  fillPage: define<{ filename: string; mime_type: "text/html"; content: string }>()("fillpage", "导出离线填写页", "Export a standalone HTML form for offline use. Respondents return a response file. The page uploads nothing.", "query",
    object({ id }), object({ filename: text, mime_type: { const: "text/html" }, content: text })),
  table: define<FormTableStatus>()("table.get", "查看答卷关联的数据表", "Read which table this form’s responses go to, how many it still lacks, and the tables and plugins that can take them.", "query", object({ id }), tableStatus),
  linkTable: define<FormTableStatus>()("table.link", "关联答卷数据表", "Choose the table this form’s responses go to by provider_id and item_id from form.table.get, or null for none. Setting automatic to true immediately attempts to add missing past responses and then adds new ones as they arrive. Check waiting for any responses still missing. Use form.table.fill to add them manually.", "local_write",
    object({ id, target: { anyOf: [{ type: "null" }, object({ provider_id: id, item_id: id })] }, automatic: { type: "boolean" } }, ["id", "target"]), tableStatus),
  makeTable: define<{ table: FormTable; kind: string; added: number }>()("table.new", "将答卷另存为新数据表", "Make a new table of every response so far at the plugin named by provider_id from form.table.get. Use it for future responses if no table is selected or the selected table was deleted. Keep any other selection.", "local_write",
    object({ id, provider_id: id, title: text, request_id: { ...id, maxLength: 160 } }, ["id", "provider_id", "title"]), object({ table: object(tableFields), kind: id, added: count })),
  fillTable: define<{ added: number }>()("table.fill", "补入未写入的答卷", "Add the responses the chosen table still lacks. Each response is added once, however often this runs.", "local_write", object(identity, ["id"]), object({ added: count })),
  placementExport: defineObjectExportAction("form.placement.export", ["form"], "问卷", read),
  placementPut: refreshMetadata(defineObjectPutAction("form.placement.put", ["form"], "问卷", write), afterWrite),
  placementRemove: refreshMetadata(defineObjectRemoveAction("form.placement.remove", ["form"], "问卷", write), afterWrite),
  searchEntries: { ...searchEntriesBase, action: { ...searchEntriesBase.action, search_source: { ...searchEntriesBase.action.search_source!, refresh: { revalidate_on_visible: true } } } },
  directoryList: defineDirectoryListAction("form.directory.list", read),
  subject: { ...subjectReaderBase, action: { ...subjectReaderBase.action, execution: { cost: "none" as const } } },
};
export const FORM_ACTION_PERMISSIONS = [...new Set(Object.values(formActions).flatMap(d => d.action.permissions))];
export interface FormActionPorts extends FormStores {
  modelAvailability(): ActionAvailability;
  complete?: FormModelCall;
  fixed?: Pick<PluginFixedVersionsClient, "fix" | "readJson" | "latest">;
  /** The other plugins in this space, asked as the caller; absent when this one may not. */
  directory?: PluginActionDirectory;
  /** Tells the person that answers stopped going into the table by themselves; absent when this one may not. */
  notices?: FormTableNotices;
}
/**
 * Where an answer came from is the call's, not the caller's word: the fill page and the trial fill are a person at the
 * Host's own page (user audience) and may say which; every other audience is recorded as itself, whatever `source` it sent.
 */
function submissionSource(caller: ActionCallContext, claimed: FormSubmit["source"] = "preview"): Exclude<FormSubmissionSource, "file"> {
  return caller.audience === "user" ? claimed : caller.audience;
}

/** All answers as one table another plugin makes a new item from: the columns keep their identity whatever they are called. */
const keyedResults = (form: FormRecord, submissions: readonly FormSubmissionRecord[]) => {
  const { keys, header, rows } = formResultsTable(form, submissions);
  return { format: "molis.keyed-table.v1", keys, header, rows };
};

const formSearchContent = (form: FormRecord): string =>
  [form.description, ...form.questions.map(q => [q.title, ...(q.options ?? []).map(o => o.label)].filter(Boolean).join("\n"))]
    .filter(Boolean).join("\n\n");

export function createFormActionHandlers(ports: FormActionPorts): ActionHandlerBinding[] {
  const { read, write, fixed } = ports;
  const kept = fixed && ((uuid: string) => fixed.readJson(uuid, FORM_ARTIFACT_TYPE_ID));
  const pin = async ({ subject_id: targetId }: ArtifactPinInput, caller: ActionExecutionContext): Promise<ArtifactPinResult> => {
    callerProject(caller);
    if (!fixed) throw formErrors.unavailable("Cannot pin a form without the fixed version service", { key: "form.error.fixed-unavailable" });
    const form = read(store => store.get(targetId));
    const { version: fixedVersion, created } = await fixed.fix({ object_kind: "form", object_id: targetId, source_revision: String(form.version),
      artifact_type_id: FORM_ARTIFACT_TYPE_ID, schema_version: FORM_ARTIFACT_SCHEMA_VERSION,
      title: form.title, content: { json: formContent(form) } });
    if (created) notify(ports, targetId, ["self"], "same");
    return { artifact: { version_uuid: fixedVersion.version_uuid }, ordinal: fixedVersion.ordinal, recovered: !created };
  };
  const changedWrite = notifyingWrite(ports), answerWrite = notifyingWrite(ports, ["self"]);
  const replacing = (run: (store: FormStore) => FormRecord, id: string) => (store: FormStore): FormReplaced => {
    const { version: from, title, description, questions, status, share_id } = store.get(id), form = run(store);
    return { form, ...(form.version === from ? {} : { before: { title, description, questions, status, share_id } }) };
  };
  const publishable = () => fixed ? { available: true as const } : { available: false as const, code: "form.unavailable", kind: "conflict" as const,
    reason: "Cannot pin a form without the fixed version service", text_key: "form.error.fixed-unavailable" };
  const tables = createFormTables(ports, ports.directory, ports.notices);
  const answering = new Set<string>();
  const drafting = ports.complete ? createFormDrafting(ports.complete) : null;
  return [
    bindArtifactPreview(formActions.artifactPreview, FORM_ARTIFACT_TYPE_ID, (_artifact, value) => ({ media_type: "text/markdown", text: formMarkdown(readFixedForm(value)) }), kept),
    bindActionHandler(formActions.list, (input, caller) => read(store => {
      const ai = ports.modelAvailability(), draft = formActions.draft;
      const permitted = draft.action.permissions.every(p => caller.permissions.includes(p))
        && (!caller.allowed_actions || caller.allowed_actions.some(reference => reference.capability_id === draft.capability_id));
      const page = store.listPage(input);
      const versions = fixed?.latest("form", page.items.map(item => item.id));
      const items = page.items.map(item => ({ ...item, fixed_ordinal: versions?.get(item.id)?.ordinal ?? 0 }));
      const access: ActionAvailability = permitted ? ai : platformActionUnavailable("actions.forbidden", "Caller lacks permission to draft form questions");
      const reason = caller.audience === "user" && !access.available && access.text_key
        ? tryUiText(access.text_key, access.text_args) ?? null : actionAvailabilityReason(caller, access);
      return { ...page, items, ai_available: access.available, ai_unavailable_reason: reason };
    })),
    bindActionHandler(formActions.get, input => ({ form: read(store => store.get(input.id)), fixed_ordinal: fixed?.latest("form", [input.id]).get(input.id)?.ordinal ?? 0 })),
    bindActionHandler(formActions.create, (input) => write(store => ({ form: store.create(input) }))),
    bindActionHandler(formActions.update, (input) => changedWrite(replacing(store => store.update(input.id, input), input.id))),
    bindActionHandler(formActions.publish, (input) => changedWrite(replacing(store => store.publish(input.id), input.id))),
    bindActionHandler(formActions.revert, input => changedWrite(store => ({ form: store.revert(input.id, input.version, input.before as FormBefore) }))),
    bindActionHandler(formActions.discard, input => changedWrite(store => { store.delete(input.id, FORM_FIRST_VERSION); return { ok: true as const }; })),
    bindActionHandler(formActions.delete, async (input) => {
      const deleted = await changedWrite(store => { store.delete(input.id, input.discard_version); return { ok: true as const }; });
      await ports.notices?.over(input.id);
      return deleted;
    }),
    bindActionHandler(formActions.generate, (input) => write(replacing(store => appendFormQuestion(store, input.id, input.prompt), input.id))),
    bindActionHandler(formActions.draft, async (input, caller) => {
      const current = read(store => store.get(input.id));
      if (!drafting) throw new ActionError("actions.model_required", "No text model for drafting questions", { text_key: "common.error.model-required" });
      const interactionId = input.interaction?.interaction_id;
      if (interactionId && answering.has(interactionId)) throw formErrors.conflict("Already drafting questions from these answers", { key: "form.error.drafting" });
      if (interactionId) answering.add(interactionId);
      try {
        const result = await drafting.draft(input, current, caller);
        if (result.status !== "drafted") return result;
        // The questions are paid for: a form edited while the model answered still gets them, added to its latest version.
        const form = await changedWrite(store => store.update(input.id, { questions: [...store.get(input.id).questions, ...result.questions] }));
        drafting.forget(interactionId);
        return { status: "done" as const, form, ...result.raw, ...(result.truncated ? { truncated: true as const } : {}) };
      } catch (error) {
        if (interactionId && error instanceof ActionError && error.code === "actions.configuration_changed") drafting.refuse(interactionId, error);
        throw error;
      } finally {
        if (interactionId) answering.delete(interactionId);
      }
    }, { availability: caller => actionAvailabilityForCaller(caller, ports.modelAvailability()) }),
    bindActionHandler(formActions.submit, async (input, caller) => {
      const saved = await answerWrite(store => ({ submission: store.submit(input.id, input.answers, { requestId: input.request_id, source: submissionSource(caller, input.source) }) }));
      await tables.follow(input.id);
      return saved;
    }),
    bindActionHandler(formActions.table, (input, caller) => tables.status(input.id, caller)),
    bindActionHandler(formActions.linkTable, async (input, caller) => { await tables.link(input.id, input.target, input.automatic ?? false, caller); return tables.status(input.id, caller); }),
    bindActionHandler(formActions.makeTable, (input, caller) => tables.make(input.id, input, caller)),
    bindActionHandler(formActions.fillTable, input => tables.fill(input.id)),
    bindActionHandler(formActions.close, (input) => changedWrite(replacing(store => store.closeCollection(input.id), input.id))),
    bindActionHandler(formActions.importAnswers, async (input, caller) => {
      const result = await answerWrite(store => store.importAnswers(input.id, input.files, { source: submissionSource(caller) }));
      if (result.imported) await tables.follow(input.id);
      return result;
    }),
    bindActionHandler(formActions.csv, input => read(store => {
      const form = store.get(input.id), submissions = store.listSubmissions(input.id);
      if (input.dataset) return { filename: "responses.json", mime_type: "application/json" as const, content: JSON.stringify(keyedResults(form, submissions)), count: submissions.length };
      return { filename: formResultsCsvFilename(formTitle(form)), mime_type: "text/csv" as const, content: formResultsCsv(form, submissions), count: submissions.length };
    })),
    bindActionHandler(formActions.fillPage, input => read(store => {
      const form = store.get(input.id);
      if (!form.questions.length) throw formErrors.invalid("Cannot export a fill page without questions", { key: "form.error.fill-page-empty" });
      return { filename: formFillPageFilename(formTitle(form)), mime_type: "text/html" as const, content: formFillPageHtml(form) };
    })),
    bindActionHandler(formActions.placementExport, input => read(store => store.exportRecord(input.subject.id))),
    bindActionHandler(formActions.placementPut, (input) => {
      if (input.kind !== "form") throw formErrors.invalid("Placement expected a form", { key: "common.error.invalid" });
      return changedWrite(store => {
        const form = store.putRecord(input.record, input.request_id, input.target_id);
        return { subject: { kind: "form", id: form.id }, project_id: form.project_id, revision: store.exportRecord(form.id).revision };
      });
    }),
    bindActionHandler(formActions.placementRemove, (input) => changedWrite(store => ({ subject: input.subject, removed: store.removeCarried(input.subject.id, input.revision) }))),
    bindActionHandler(formActions.results, input => read(store => { const page = readSubmissionPage(store, input.id, input); return { ...page, items: page.items.map(one => ({ ...one, title: firstAnswer(one), answered: answered(one) })) }; })),
    bindActionHandler(formActions.artifactPin, pin, { availability: publishable }),
    bindArtifactContinue(formActions.artifactContinue, [FORM_ARTIFACT_TYPE_ID], (artifact, _caller, value, requestId) => {
      if (!isFixedArtifact(artifact)) throw formErrors.invalid("Continuing a form requires a fixed version", { key: "form.error.fixed-required" });
      const content = readFixedForm(value);
      return changedWrite(store => { const copy = store.copyDraft(content, requestId, artifact.version_uuid); return { surface: FORM_PLUGIN_ID, id: copy.id, title: formTitle(copy) }; });
    }, kept),
    bindArtifactCompare(formActions.artifactCompare, FORM_ARTIFACT_TYPE_ID,
      formId => objectOrMissing(() => read(store => formContent(store.get(formId)))),
      (value, current) => sameArtifactFields(readFixedForm(value), current, ["title", "description", "questions"]), undefined, kept),
    bindTitleDirectoryHandler(formActions.directoryList, () => read(store => [{ rows: collectPagesSync(cursor => store.listPage({ cursor })).map(form => ({ id: form.id, title: formTitle(form), kind: "form" })) }])),
    bindSearchEntriesHandler(formActions.searchEntries, () => read(store => store.list().map(form => ({
      subject: { kind: "form", id: form.id }, revision: String(form.version), title: formTitle(form), summary: searchText(form.description, 400),
      updated_at: form.updated_at, content: "context" as const, open: { surface: FORM_PLUGIN_ID, id: form.id } })))),
    bindActionHandler(formActions.subject, (input, caller) => read(store => {
      const form = store.get(input.subject_id);
      return subjectContextPage({ subject: { kind: "form", id: form.id }, revision: String(form.version), title: formTitle(form), content: formSearchContent(form), open: { surface: FORM_PLUGIN_ID, id: form.id } }, input, caller);
    })),
  ];
}
