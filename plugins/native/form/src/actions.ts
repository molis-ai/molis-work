import type { PluginUiClient } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { Page, PageRequest } from "@molis-ai/molis-work-contracts/platform/refresh";
import { pageFields, nextCursor } from "./pagination.js";
import { objectSchema as object, arraySchema as array, createActionDefinition, type ActionShape } from "@molis-ai/molis-work-plugin-sdk";
import type { InstructedPrompt } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { createFormDrafting, FORM_DRAFT_INPUT_SCHEMA, formDraftOutputSchema, type FormDraftRequest, type FormDraftResult } from "./drafting.js";
import { bindActionHandler as bind, ActionError, defineArtifactPinAction, defineArtifactCompareAction, defineArtifactContinueAction, bindArtifactContinue, bindArtifactCompare, objectOrMissing, sameArtifactFields, defineObjectExportAction, defineObjectPutAction, defineObjectRemoveAction, type ActionDefinition, type ActionSchema, type ActionCallContext, type ActionExecutionContext, type ActionHandlerBinding, type ActionAvailability } from "@molis-ai/molis-work-contracts/platform/actions";
import { FORM_ARTIFACT_TYPE_ID, FORM_ARTIFACT_SCHEMA_VERSION, FORM_PROJECT_PLUGIN_ID, formContent, type FormRecord, type FormQuestionInput, type FormSubmissionRecord, type FormSubmissionSource, type FormQuestion } from "./contract.js";
import type { promoteForm } from "./promote.js";
import { formErrors } from "./error.js";
import type { FormStores } from "./store.js";
import { createFormSearchHandlers, formSearchActions } from "./search.js";
import { formFillPageFilename, formFillPageHtml, formResultsCsv, formResultsCsvFilename } from "./fillpage.js";
import { formArtifactPreview, formArtifactPreviewHandler } from "./artifact-preview.js";

const text = { type: "string" }, id = { ...text, minLength: 1, pattern: "\\S" }, version = { type: "integer", minimum: 1 };
const optionFields = { id: text, label: text };
const questionFields = { id: text, type: { enum: ["text", "singleChoice", "multiChoice", "dropdown", "rating", "date"] }, title: text, required: { type: "boolean" }, order: { type: "integer" } };
const question = object({ ...questionFields, options: array(object(optionFields)), added_at_version: { type: "integer", minimum: 0 }, changed_at_version: { type: "integer", minimum: 0 }, copy_of: text }, Object.keys(questionFields));
const questionInput = object({ ...questionFields, options: array(object(optionFields, [])) }, []);
const recordFields = { id, project_id: id, title: text, description: text, status: { enum: ["draft", "published", "closed"] }, share_id: { type: ["string", "null"] }, questions: array(question), created_at: text, updated_at: text, version, artifact_id: text, artifact_version: { type: "integer", minimum: 0 } };
const record = object({ ...recordFields, publication_pending: object({ version, source_version: version }) }, Object.keys(recordFields));
const answers = { type: "object", additionalProperties: text };
const submission = object({ id, form_id: id, request_id: { type: ["string", "null"], maxLength: 200 }, answers, submitted_at: text, form_version: { type: "integer", minimum: 1 }, questions: array(question),
  source: { enum: ["preview", "fill", "file", "agent", "mcp", "workflow", "plugin"] } }, ["id", "form_id", "answers", "submitted_at", "form_version", "questions", "source"]);
const changed = object({ form: record }), identity = { id };
const read = ["form:read"], write = ["form:read", "form:write"];
type Identity = { id: string };
type Edit = Identity & { read_version?: number; edited?: readonly string[]; title?: string; description?: string; questions?: readonly FormQuestionInput[] };
function define<I, O>(name: string, version: number, title: string, description: string, operation: ActionShape, input: ActionSchema, output: ActionSchema, permissions: readonly string[] = operation === "query" ? read : write, execution?: ActionDefinition["action"]["execution"]): ActionDefinition<I, O> {
  return createActionDefinition<I, O>(`form.${name}`, operation, { title, description, ...(execution ? { execution } : {}),
    ...(name === "questions.draft" || name === "answers.import" ? { invalidates: [] } : {}),
    ...(name === "submit" ? { result_subject: { id: "submission.form_id" } } : {}), audiences: ["user", "workflow", "agent", "mcp"], subject_kinds: ["form"], input_schema: input, output_schema: output, permissions, ...(name === "questions.draft" || name === "promote" ? { scheduling: "concurrent" as const } : {}) }, version);
}
const artifactPin = defineArtifactPinAction("form.artifacts.pin", 1, "form", "问卷", [...write, "artifact:write"]);

export function indexed<I, O>(definition: ActionDefinition<I, O>): ActionDefinition<I, O> {
  return { ...definition, action: { ...definition.action, invalidates: ["self", "search"] } };
}

const remove = defineObjectRemoveAction("form.placement.remove", 1, ["form"], "问卷", write);

export const formActions = {
  /** A pinned version as the 成果库 and side panel show it (artifact-positioning A4). */
  artifactPreview: formArtifactPreview,
  /** Pins the current revision on the spot, for a Goal handing it in (A5); the same publication as `promote`. */
  artifactPin: { ...artifactPin, action: { ...artifactPin.action, scheduling: "concurrent" as const, invalidates: [] } },
  /** Whether a pinned version still matches the form object it came from (A4b, 「原文已改」); compares content, not revisions. */
  artifactCompare: defineArtifactCompareAction("form.artifacts.compare", 1, "问卷", read),
  /** 「从这一版继续」 (A4b): a new 问卷 with the content of a pinned version; the version itself is unchanged. */
  artifactContinue: indexed(defineArtifactContinueAction("form.artifacts.continue", 1, "问卷", write, { item_kind: "form", artifact_types: [{ artifact_type_id: FORM_ARTIFACT_TYPE_ID, schema_version: FORM_ARTIFACT_SCHEMA_VERSION }] })),
  list: define<PageRequest, Page<FormRecord> & { ai_available: boolean; ai_unavailable_reason: string | null }>("list", 1, "问卷列表", "读取当前项目问卷和 AI 加题可用性", "query", object(pageFields, []), object({ items: array(record), next_cursor: nextCursor, ai_available: { type: "boolean" }, ai_unavailable_reason: { type: ["string", "null"] } })),
  get: define<{ id: string }, { form: FormRecord }>("get", 1, "读取问卷", "读取题目、选项、状态、版本和发布状态", "query", object({ id }), changed),
  create: indexed(define<{ title?: string }, { form: FormRecord }>("create", 1, "新建问卷", "在当前项目新建一份草稿问卷（可带标题）并返回它；只创建草稿，不会固定成成果版本。添加题目用「编辑问卷」", "local_write", object({ title: text }, []), changed)),
  update: indexed(define<Edit, { form: FormRecord }>("update", 1, "编辑问卷", "替换指定字段或题目列表。先读后改时带上读到的版本（read_version）和改过的题目（edited）：别处在那之后加的、改的题目会留下，同一道题两边都改了就两份都留，另一份标为「另一处的修改」；只带 read_version 不带 edited 时，与存着的不同之处都算这次改的。", "local_write", object({ ...identity, read_version: version, edited: array(text), title: text, description: text, questions: array(questionInput) }, ["id"]), changed)),
  publish: indexed(define<Identity, { form: FormRecord }>("publish", 1, "开始收集答卷", "开始在这台电脑上收集答卷：本机填写页可以提交，也可以导出填写页文件发给别人，对方生成的答卷文件导回结果；收集中才接受助理、MCP、流程和插件的提交与答卷文件导入；不会生成外网链接，也不发布成果", "local_write", object(identity, ["id"]), changed)),
  delete: indexed(define<Identity, { ok: true }>("delete", 1, "删除问卷", "原子删除问卷和答卷；未完成的成果发布需先恢复", "destructive", object(identity, ["id"]), object({ ok: { const: true } }))),
  generate: indexed(define<Identity & { prompt: string }, { form: FormRecord }>("questions.add", 1, "按题目加题", "本地追加一题填空，以输入作为题目，不调用模型", "local_write", object({ ...identity, prompt: text }, ["id", "prompt"]), changed)),
  /** 「AI 生成题目」(S1): several questions from the request, or first the few things it needs to know, asked in the shared question card. */
  draft: define<FormDraftRequest, FormDraftResult>("questions.draft", 1, "AI 生成题目", "按要求拟几道题追加到问卷；信息不够时先返回几个选择题（needs_input），用户回答后带着 interaction 再调一次接着生成。调用当前文字模型，失败时不写入；问卷在生成期间被改动时，仍按最新问卷追加这些题目",
    "local_write", FORM_DRAFT_INPUT_SCHEMA, formDraftOutputSchema(record), [...write, "model:invoke"], { cost: "metered" }),
  submit: define<Identity & { answers: Record<string, string>; request_id?: string; source?: "preview" | "fill" }, { submission: FormSubmissionRecord }>("submit", 1, "提交答卷", "按题号提交文字答案，落在问卷此刻的题目上：填写期间题目措辞被改过时，答案按新措辞存，答卷记下提交时的题目；答案对不上此刻的题目（对应的题已删掉、选的选项已不在或不合现在的题型）时以 form.invalid 拒绝，不写答卷；多选以换行分隔选项文字。request_id 用于同一次提交恢复。来源按调用方记录：只有本机界面的填写页和试填可以用 source 自称 fill 或 preview，助理、MCP、流程和插件的答卷一律记为各自的来源，source 对它们无效。问卷在收集中才接受提交；草稿或已停止收集时，只有本人在本机界面的试填可以提交，填写页和助理、MCP、流程、插件的提交以 form.closed 拒绝，不写任何答卷", "local_write", object({ ...identity, answers, request_id: { ...id, maxLength: 200 }, source: { enum: ["preview", "fill"] } }, ["id", "answers"]), object({ submission }), ["form:read", "form:submit"]),
  results: define<Identity & PageRequest, Page<FormSubmissionRecord> & { analysis: { form_id: string; submission_count: number } }>("results", 1, "读取答卷", "读取答卷及计数，新增答卷保留提交时题目；旧答卷快照为 null，不重建未知历史", "query", object({ id, ...pageFields }, ["id"]), object({ analysis: object({ form_id: id, submission_count: { type: "integer", minimum: 0 } }), items: array(submission), next_cursor: nextCursor })),
  promote: indexed(define<Identity, { form: FormRecord; artifact: { artifact_id: string; version: number }; recovered: boolean }>("promote", 1, "问卷存为成果", "将当前问卷固定为成果，答卷不纳入，问卷仍可编辑", "local_write", object(identity, ["id"]), object({ form: record, artifact: object({ artifact_id: id, version }), recovered: { type: "boolean" } }), [...write, "artifact:write"])),
  close: indexed(define<Identity, { form: FormRecord }>("close", 1, "停止收集答卷", "停止收集：本机填写页和助理、MCP、流程、插件的提交与答卷文件导入都不再被接受（本人的试填和导入除外），已有答卷保留；之后可以重新开始收集", "local_write", object(identity, ["id"]), changed)),
  importAnswers: define<{ id: string; files: { name: string; content: string }[] }, { imported: number; skipped: number; rejected: { name: string; reason: string }[] }>("answers.import", 1, "导入答卷文件",
    "导入别人用填写页生成的答卷文件；同一份只算一次，属于其他问卷或内容无效的会列出原因、不写入。导入的答卷来源一律记为 file，不论谁导入。问卷在收集中才接受助理、MCP、流程和插件的导入；草稿或已停止收集时，只有本人在本机界面可以导入，其余以 form.closed 拒绝整次调用，不写任何答卷", "local_write",
    object({ id, files: { ...array(object({ name: text, content: text })), minItems: 1 } }),
    object({ imported: { type: "integer", minimum: 0 }, skipped: { type: "integer", minimum: 0 }, rejected: array(object({ name: text, reason: text })) }), ["form:read", "form:submit"]),
  csv: define<{ id: string }, { filename: string; mime_type: "text/csv"; content: string; count: number }>("results.csv", 1, "导出答卷表格", "全部答卷按题目成列的 CSV（UTF-8，Excel、Numbers 可直接打开），含提交时间与来源", "query",
    object({ id }), object({ filename: text, mime_type: { const: "text/csv" }, content: text, count: { type: "integer", minimum: 0 } })),
  fillPage: define<{ id: string }, { filename: string; mime_type: "text/html"; content: string }>("fillpage", 1, "导出填写页文件", "生成一个独立的 HTML 填写页：对方在自己的浏览器里填写，得到答卷文件发回；页面不上传任何内容", "query",
    object({ id }), object({ filename: text, mime_type: { const: "text/html" }, content: text })),
  /**
   * Where a form lives (specs/archive/work-placement): each partition keeps its own library, so placement carries a form across
   * (export here, put there, then remove here for a move); the platform rolls the carry back if a step fails.
   */
  placementExport: defineObjectExportAction("form.placement.export", 1, ["form"], "问卷", read),
  placementPut: indexed(defineObjectPutAction("form.placement.put", 1, ["form"], "问卷", write)),
  placementRemove: { ...remove, action: { ...remove.action, invalidates: [] } },
  searchEntries: formSearchActions.entries,
  subject: formSearchActions.subject,
};
export const FORM_ACTION_PERMISSIONS = [...new Set(Object.values(formActions).flatMap(d => d.action.permissions))];
export interface FormActionPorts extends FormStores {
  ui?: PluginUiClient;
  modelAvailability(): ActionAvailability;
  completeText?(prompt: InstructedPrompt, options: { signal?: AbortSignal; beforeDispatch?: () => Promise<void> }): Promise<string>;
  promote?(id: string): ReturnType<typeof promoteForm>;
}
/**
 * Where an answer came from is the call's, not the caller's word: the fill page and the trial fill are a person at the
 * Host's own page (user audience) and may say which; every other audience is recorded as itself, whatever `source` it sent.
 * An import has no `source` to claim: it says only who imports (the person is `preview`), and what comes in is `file`.
 */
function submissionSource(caller: ActionCallContext, claimed: "preview" | "fill" = "preview"): Exclude<FormSubmissionSource, "file"> {
  return caller.audience === "user" ? claimed : caller.audience;
}
export function createFormActionHandlers(ports: FormActionPorts): ActionHandlerBinding[] {
  const project = (caller: ActionCallContext) => { if (!caller.project_id) throw new ActionError("actions.project_required", "请选择项目"); return caller.project_id; };
  const { read, write } = ports;
  const promote = (id: string, caller: ActionExecutionContext) => {
    project(caller);
    if (!ports.promote) throw formErrors.unavailable("当前环境不能发出成果");
    return ports.promote(id);
  };
  const publishable = () => ports.promote ? { available: true as const } : { available: false as const, code: "form.unavailable", kind: "conflict" as const, reason: "当前环境不能发出成果" };
  const drafting = ports.completeText ? createFormDrafting({ completeText: ports.completeText }) : null;
  return [
    formArtifactPreviewHandler,
    bind(formActions.list, (input, caller) => read(store => {
      const ai = ports.modelAvailability(), permitted = formActions.draft.action.permissions.every(p => caller.permissions.includes(p))
        && (!caller.allowed_capability_ids || caller.allowed_capability_ids.includes(formActions.draft.capability_id));
      return { ...store.listPage(input), ai_available: ai.available && permitted, ai_unavailable_reason: !permitted ? "当前调用方未获 AI 加题权限" : !ai.available ? ai.reason : null };
    })),
    bind(formActions.get, (input) => read(store => ({ form: store.get(input.id) }))),
    bind(formActions.create, (input, caller) => write(caller, store => ({ form: store.create(input) }))),
    bind(formActions.update, (input, caller) => write(caller, store => ({ form: store.update(input.id, input) }))),
    bind(formActions.publish, (input, caller) => write(caller, store => ({ form: store.publish(input.id) }))),
    bind(formActions.delete, (input, caller) => write(caller, store => { store.delete(input.id); return { ok: true }; })),
    bind(formActions.generate, (input, caller) => write(caller, store => ({ form: store.generateQuestions(input.id, input.prompt) }))),
    bind(formActions.draft, async (input, caller) => {
      const current = read(store => store.get(input.id));
      if (!drafting) throw new ActionError("actions.connection_required", "请先配置可用的文字模型");
      const result = await drafting.draft(input, current, caller);
      if (result.status !== "drafted") return result;
      // The questions are paid for: a form edited while the model answered still gets them, added to its latest version.
      const form = await write(caller, store => {
        const latest = store.get(input.id);
        return store.update(input.id, { questions: [...latest.questions, ...result.questions] });
      });
      drafting.forget(input.interaction?.interaction_id);
      ports.ui?.invalidate({ topics: ["self", "search"], subjects: [{ kind: "form", id: form.id }] });
      return { status: "done" as const, form };
    }, { availability: () => ports.modelAvailability() }),
    bind(formActions.submit, (input, caller) => write(caller, store => ({ submission: store.submit(input.id, input.answers, { requestId: input.request_id, source: submissionSource(caller, input.source) }) }))),
    bind(formActions.close, (input, caller) => write(caller, store => ({ form: store.closeCollection(input.id) }))),
    bind(formActions.importAnswers, async (input, caller) => {
      const receipt = await write(caller, store => store.importAnswers(input.id, input.files, { source: submissionSource(caller) }));
      if (receipt.imported) ports.ui?.invalidate({ topics: ["self"], subjects: [{ kind: "form", id: input.id }] });
      return receipt;
    }),
    bind(formActions.csv, (input) => read(store => {
      const form = store.get(input.id);
      const submissions = store.listSubmissions(input.id);
      return { filename: formResultsCsvFilename(form.title), mime_type: "text/csv" as const, content: formResultsCsv(form, submissions), count: submissions.length };
    })),
    bind(formActions.fillPage, (input) => read(store => {
      const form = store.get(input.id);
      if (!form.questions.length) throw formErrors.invalid("还没有题目，先加题再导出填写页");
      return { filename: formFillPageFilename(form.title), mime_type: "text/html" as const, content: formFillPageHtml(form) };
    })),
    bind(formActions.placementExport, input => read(store => store.exportRecord(input.subject.id))),
    bind(formActions.placementPut, (input, caller) => {
      if (input.kind !== "form") throw formErrors.invalid("这里只能放问卷");
      return write(caller, store => {
        const form = store.putRecord(input.record, input.request_id, input.target_id);
        return { subject: { kind: "form", id: form.id }, project_id: form.project_id, revision: String(form.version) };
      });
    }),
    bind(formActions.placementRemove, async (input, caller) => {
      const removed = await write(caller, store => store.removeCarried(input.subject.id, input.revision));
      if (removed) ports.ui?.invalidate({ topics: ["self", "search"], subjects: [input.subject] });
      return { subject: input.subject, removed };
    }),
    bind(formActions.results, input => read(store => ({ ...store.submissionPage(input.id, input), analysis: store.analyze(input.id) }))),
    bind(formActions.promote, (input, caller) => promote(input.id, caller), { availability: publishable }),
    bind(formActions.artifactPin, async (input, caller) => {
      const { artifact, recovered } = await promote(input.subject_id, caller);
      ports.ui?.invalidate({ topics: ["self", "search"], subjects: [{ kind: "form", id: input.subject_id }] });
      return { artifact, recovered };
    }, { availability: publishable }),
    bindArtifactContinue(formActions.artifactContinue, [FORM_ARTIFACT_TYPE_ID], (artifact, caller) => write(caller, store => {
      const payload = (artifact.payload ?? {}) as Record<string, unknown>;
      const created = store.create({ title: typeof payload.title === "string" ? payload.title : artifact.title });
      // A version the editor cannot take leaves no empty 问卷 behind.
      try { store.update(created.id, Object.fromEntries(["description", "questions"].filter(field => payload[field] !== undefined).map(field => [field, payload[field]]))); }
      catch (error) { store.delete(created.id); throw error; }
      return { surface: FORM_PROJECT_PLUGIN_ID, id: created.id, title: created.title };
    })),
    // Questions are compared without the store's stamps, on the form and on the version alike.
    bindArtifactCompare(formActions.artifactCompare, FORM_ARTIFACT_TYPE_ID, (id) => objectOrMissing(() => read(store => formContent(store.get(id)))),
      (payload, object) => sameArtifactFields(pinnedFormContent(payload), object, ["title", "description", "questions"]),
      // Moved to another project, it is not gone: only the owner can tell, from its Home-wide table.
      id => read(store => objectOrMissing(() => store.get(id)) !== null)),
    ...createFormSearchHandlers(read),
  ];
}

/**
 * A pinned version as this plugin's compare reads it (kept inside the plugin: no other package uses it): the store's merge stamps are bookkeeping, not content, so they are left out of
 * the version too (a version holds whatever its writer put there); anything else in it is compared as it is.
 */
function pinnedFormContent(payload: unknown): unknown {
  const questions = payload && typeof payload === "object" ? (payload as { questions?: unknown }).questions : undefined;
  return Array.isArray(questions) && questions.every(question => question && typeof question === "object") ? formContent(payload as { questions: FormQuestion[] }) : payload;
}
