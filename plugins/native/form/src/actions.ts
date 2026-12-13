import type { PluginFixedVersionsClient } from "@molis-ai/molis-work-contracts/platform/plugin-fixed-versions";
import { ARTIFACT_REFERENCE_SCHEMA, type ArtifactReference } from "@molis-ai/molis-work-contracts/modules/artifacts";
import type { Page } from "@molis-ai/molis-work-contracts/platform/refresh";
import { pageFields, pageResult, type ResultAnalysis } from "./pagination.js";
import { afterWrite, indexedTopics, notify, notifyingWrite, refreshMetadata } from "./refresh.js";
import { t, tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { callerProject, objectSchema as object, arraySchema as array, createActionDefinition, type ActionShape } from "@molis-ai/molis-work-plugin-sdk";
import { createFormDrafting, formDraftOutputSchema, type FormDraftResult, type FormModelCall } from "./drafting.js";
import { bindActionHandler, ActionError, defineArtifactPreviewAction, bindArtifactPreview, defineArtifactPinAction, defineArtifactCompareAction, defineArtifactContinueAction, bindArtifactContinue, isFixedArtifact, bindArtifactCompare, objectOrMissing, sameArtifactFields, defineObjectExportAction, defineObjectPutAction, defineObjectRemoveAction, type ActionDefinition, type ActionSchema, type InferActionInput, type ActionCallContext, type ActionExecutionContext, type ActionHandlerBinding, type ActionAvailability } from "@molis-ai/molis-work-contracts/platform/actions";
import { FORM_ARTIFACT_TYPE_ID, FORM_ARTIFACT_SCHEMA_VERSION, FORM_PLUGIN_ID, formContent, type FormRecord, type FormSubmissionRecord, type FormSubmissionSource } from "./contract.js";
import { formMarkdown } from "./content-actions.js";
import { formErrors } from "./error.js";
import { createInput, id, identity, text, updateInput, version, answers, FORM_DRAFT_INPUT_SCHEMA, importAnswersInput, optionFields, questionFields, submitInput, type FormSubmit } from "./action-schema.js";
import { readFixedForm, type FormStores } from "./store.js";
import { createFormSearchHandlers, formSearchActions } from "./search.js";
import { formFillPageFilename, formFillPageHtml, formResultsCsv, formResultsCsvFilename, formResultsTable } from "./fillpage.js";

const storedQuestion = { ...questionFields, order: { type: "integer" } } as const;
const question = object({ ...storedQuestion, options: array(object(optionFields)), added_at_version: { type: "integer", minimum: 0 }, changed_at_version: { type: "integer", minimum: 0 }, copy_of: text }, Object.keys(storedQuestion));
const recordFields = { id, project_id: id, title: text, description: text, status: { enum: ["draft", "published", "closed"] }, share_id: { type: ["string", "null"] }, questions: array(question), created_at: text, updated_at: text, version };
const record = object({ ...recordFields, source_text: text }, Object.keys(recordFields));
const submission = object({ id, form_id: id, request_id: { type: ["string", "null"], maxLength: 200 }, answers, submitted_at: text, form_version: { type: "integer", minimum: 1 }, questions: array(question),
  source: { enum: ["preview", "fill", "file", "agent", "mcp", "workflow", "plugin"] } }, ["id", "form_id", "answers", "submitted_at", "form_version", "questions", "source"]);
const count = { type: "integer", minimum: 0 };
const changed = object({ form: record });
const read = ["form:read"], write = ["form:read", "form:write"];
const recordChange = { invalidates: indexedTopics, result_subject: { id: "form.id", revision: "form.version" } };
const commandRefresh: Readonly<Record<string, Pick<ActionDefinition["action"], "invalidates" | "result_subject">>> = {
  create: recordChange, "questions.add": recordChange, promote: afterWrite,
  update: afterWrite, delete: afterWrite, publish: afterWrite, close: afterWrite, "questions.draft": afterWrite, submit: afterWrite, "answers.import": afterWrite,
};
const define = <O>() => <const S extends ActionSchema>(name: string, title: string, description: string, operation: ActionShape, input: S, output: ActionSchema, permissions: readonly string[] = operation === "query" ? read : write, execution?: ActionDefinition["action"]["execution"]) => {
  return createActionDefinition<InferActionInput<S>, O>(`form.${name}`, operation, { title, description, ...commandRefresh[name], ...(execution ? { execution } : {}), audiences: ["user", "workflow", "agent", "mcp"], subject_kinds: ["form"], input_schema: input, output_schema: output, permissions, ...(name === "questions.draft" || name === "promote" ? { scheduling: "concurrent" as const } : {}) });
};
const artifactPin = defineArtifactPinAction("form.artifacts.pin", "form", "问卷", [...write, "artifact:write"]);

export const formActions = {
  /** A pinned version as the 成果库 and side panel show it (artifact-positioning A4). */
  artifactPreview: defineArtifactPreviewAction("form.artifacts.preview", "问卷", read),
  /** Pins the current revision on the spot, for a Goal handing it in (A5); the same publication as `promote`. */
  artifactPin: { ...artifactPin, action: { ...artifactPin.action, ...afterWrite, scheduling: "concurrent" as const } },
  /** Whether a pinned version still matches the form object it came from (A4b, 「原文已改」); compares content, not revisions. */
  artifactCompare: defineArtifactCompareAction("form.artifacts.compare", "问卷", read),
  /** 「从这一版继续」 (A4b): a new 问卷 with the content of a pinned version; the version itself is unchanged. */
  artifactContinue: refreshMetadata(defineArtifactContinueAction("form.artifacts.continue", "问卷", write, { item_kind: "form", artifact_types: [{ artifact_type_id: FORM_ARTIFACT_TYPE_ID, schema_version: FORM_ARTIFACT_SCHEMA_VERSION }] }), afterWrite),
  list: define<Page<FormRecord & { fixed_ordinal: number }> & { ai_available: boolean; ai_unavailable_reason: string | null }>()("list", "问卷列表", "按游标读取当前项目问卷和 AI 加题可用性", "query", object(pageFields, []),
    object({ items: array(object({ ...recordFields, source_text: text, fixed_ordinal: count }, [...Object.keys(recordFields), "fixed_ordinal"])), ...pageResult, ai_available: { type: "boolean" }, ai_unavailable_reason: { type: ["string", "null"] } })),
  get: define<{ form: FormRecord; fixed_ordinal: number }>()("get", "读取问卷", "读取题目、选项、收集状态、编辑版本和最新固定版号", "query", object({ id }), object({ form: record, fixed_ordinal: count })),
  create: define<{ form: FormRecord }>()("create", "新建问卷", "在当前项目新建一份草稿问卷（可带标题）并返回它；只创建草稿，不会固定成成果版本。添加题目用「编辑问卷」", "local_write", createInput, changed),
  update: define<{ form: FormRecord }>()("update", "编辑问卷", "替换指定字段或题目列表。先读后改时带上读到的版本（read_version）和改过的题目（edited）：别处在那之后加的、改的题目会留下，同一道题两边都改了就两份都留，另一份标为「另一处的修改」；只带 read_version 不带 edited 时，与存着的不同之处都算这次改的。", "local_write", updateInput, changed),
  publish: define<{ form: FormRecord }>()("publish", "开始收集答卷", "开始在这台电脑上收集答卷：本机填写页可以提交，也可以导出填写页文件发给别人，对方生成的答卷文件导回结果；收集中才接受助理、MCP、流程和插件的提交与答卷文件导入；不会生成外网链接，也不发布成果", "local_write", object(identity, ["id"]), changed),
  delete: define<{ ok: true }>()("delete", "删除问卷", "删除问卷和答卷，已固定的题目版本仍保留", "destructive", object(identity, ["id"]), object({ ok: { const: true } })),
  generate: define<{ form: FormRecord }>()("questions.add", "按题目加题", "本地追加一题填空，以输入作为题目，不调用模型", "local_write", object({ ...identity, prompt: text }, ["id", "prompt"]), changed),
  /** 「AI 生成题目」(S1): several questions from the request, or first the few things it needs to know, asked in the shared question card. */
  draft: define<FormDraftResult>()("questions.draft", "AI 生成题目", "按要求拟几道题追加到问卷；信息不够时先返回几个选择题（needs_input），用户回答后带着 interaction 再调一次接着生成。调用当前文字模型，失败时不写入；问卷在生成期间被改动时，仍按最新问卷追加这些题目",
    "local_write", FORM_DRAFT_INPUT_SCHEMA, formDraftOutputSchema(record), [...write, "model:invoke"], { cost: "metered" }),
  submit: define<{ submission: FormSubmissionRecord }>()("submit", "提交答卷", "按题号提交文字答案，落在问卷此刻的题目上：填写期间题目措辞被改过时，答案按新措辞存，答卷记下提交时的题目；答案对不上此刻的题目（对应的题已删掉、选的选项已不在或不合现在的题型）时以 form.invalid 拒绝，不写答卷；多选以换行分隔选项文字。request_id 用于同一次提交恢复。来源按调用方记录：只有本机界面的填写页和试填可以用 source 自称 fill 或 preview，助理、MCP、流程和插件的答卷一律记为各自的来源，source 对它们无效。问卷在收集中才接受提交；草稿或已停止收集时，只有本人在本机界面的试填可以提交，填写页和助理、MCP、流程、插件的提交以 form.closed 拒绝，不写任何答卷", "local_write", submitInput, object({ submission }), ["form:read", "form:submit"]),
  results: define<Page<FormSubmissionRecord> & { analysis: ResultAnalysis }>()("results", "读取答卷", "按游标读取答卷及其题目快照，首屏附全部答卷的逐题统计", "query",
    object({ id, ...pageFields }, ["id"]), object({ items: array(submission), ...pageResult, analysis: object({ form_id: id, submission_count: count,
      statistics: object({ sources: array(object({ source: text, count })), answers: array(object({ question_id: id, type: questionFields.type, title: text, value: text, count })) }) }, ["form_id", "submission_count"]) })),
  promote: define<{ form: FormRecord; artifact: ArtifactReference; ordinal: number; recovered: boolean }>()("promote", "问卷存为成果", "将当前问卷固定为成果，答卷不纳入，问卷仍可编辑", "local_write", object(identity, ["id"]), object({ form: record, artifact: ARTIFACT_REFERENCE_SCHEMA, ordinal: version, recovered: { type: "boolean" } }), [...write, "artifact:write"]),
  close: define<{ form: FormRecord }>()("close", "停止收集答卷", "停止收集：本机填写页和助理、MCP、流程、插件的提交与答卷文件导入都不再被接受（本人的试填和导入除外），已有答卷保留；之后可以重新开始收集", "local_write", object(identity, ["id"]), changed),
  importAnswers: define<{ imported: number; skipped: number; rejected: { name: string; reason: string }[] }>()("answers.import", "导入答卷文件",
    "导入别人用填写页生成的答卷文件；同一份只算一次，属于其他问卷或内容无效的会列出原因、不写入。导入的答卷来源一律记为 file，不论谁导入。问卷在收集中才接受助理、MCP、流程和插件的导入；草稿或已停止收集时，只有本人在本机界面可以导入，其余以 form.closed 拒绝整次调用，不写任何答卷", "local_write",
    importAnswersInput,
    object({ imported: { type: "integer", minimum: 0 }, skipped: { type: "integer", minimum: 0 }, rejected: array(object({ name: text, reason: text })) }), ["form:read", "form:submit"]),
  csv: define<{ filename: string; mime_type: "text/csv" | "application/json"; content: string; count: number }>()("results.csv", "导出答卷表格", "全部答卷按题目成列的 CSV（UTF-8，Excel、Numbers 可直接打开），含提交时间与来源", "query",
    object({ id, dataset: { type: "boolean" } }, ["id"]), object({ filename: text, mime_type: { enum: ["text/csv", "application/json"] }, content: text, count: { type: "integer", minimum: 0 } })),
  fillPage: define<{ filename: string; mime_type: "text/html"; content: string }>()("fillpage", "导出填写页文件", "生成一个独立的 HTML 填写页：对方在自己的浏览器里填写，得到答卷文件发回；页面不上传任何内容", "query",
    object({ id }), object({ filename: text, mime_type: { const: "text/html" }, content: text })),
  /**
   * Where a form lives (specs/archive/work-placement): each partition keeps its own library, so placement carries a form across
   * (export here, put there, then remove here for a move); the platform rolls the carry back if a step fails.
   */
  placementExport: defineObjectExportAction("form.placement.export", ["form"], "问卷", read),
  placementPut: refreshMetadata(defineObjectPutAction("form.placement.put", ["form"], "问卷", write), afterWrite),
  placementRemove: refreshMetadata(defineObjectRemoveAction("form.placement.remove", ["form"], "问卷", write), afterWrite),
  searchEntries: formSearchActions.entries,
  subject: formSearchActions.subject,
};
export const FORM_ACTION_PERMISSIONS = [...new Set(Object.values(formActions).flatMap(d => d.action.permissions))];
export interface FormActionPorts extends FormStores {
  modelAvailability(): ActionAvailability;
  complete?: FormModelCall;
  fixed?: Pick<PluginFixedVersionsClient, "fix" | "readJson" | "latest">;
}
/**
 * Where an answer came from is the call's, not the caller's word: the fill page and the trial fill are a person at the
 * Host's own page (user audience) and may say which; every other audience is recorded as itself, whatever `source` it sent.
 * An import has no `source` to claim: it says only who imports (the person is `preview`), and what comes in is `file`.
 */
function submissionSource(caller: ActionCallContext, claimed: FormSubmit["source"] = "preview"): Exclude<FormSubmissionSource, "file"> {
  return caller.audience === "user" ? claimed : caller.audience;
}
export function createFormActionHandlers(ports: FormActionPorts): ActionHandlerBinding[] {
  const { read, write, fixed } = ports;
  const kept = fixed && ((uuid: string) => fixed.readJson(uuid, FORM_ARTIFACT_TYPE_ID));
  const promote = async (id: string, caller: ActionExecutionContext) => {
    callerProject(caller);
    if (!fixed) throw formErrors.unavailable("当前环境不能发出成果");
    await caller.beforeEffect();
    const form = read(store => store.get(id));
    const { version, created } = await fixed.fix({ object_kind: "form", object_id: id, source_revision: String(form.version),
      artifact_type_id: FORM_ARTIFACT_TYPE_ID, schema_version: FORM_ARTIFACT_SCHEMA_VERSION,
      title: form.title || tryUiText("form.untitled") || "Form", content: { json: formContent(form) } });
    if (created) notify(ports, caller, id, ["self"]);
    return { form, artifact: { version_uuid: version.version_uuid }, ordinal: version.ordinal, recovered: !created };
  };
  const changedWrite = notifyingWrite(ports);
  const answerWrite = notifyingWrite(ports, ["self"]);
  const publishable = () => fixed ? { available: true as const } : { available: false as const, code: "form.unavailable", kind: "conflict" as const, reason: "当前环境不能发出成果" };
  const answering = new Set<string>();
  const drafting = ports.complete ? createFormDrafting({ complete: ports.complete }) : null;
  return [
    bindArtifactPreview(formActions.artifactPreview, FORM_ARTIFACT_TYPE_ID, (_artifact, value) => ({
      media_type: "text/markdown", text: formMarkdown(readFixedForm(value)),
    }), kept),
    bindActionHandler(formActions.list, (input, caller) => read(store => {
      const ai = ports.modelAvailability(), permitted = formActions.draft.action.permissions.every(p => caller.permissions.includes(p));
      const page = store.listPage(input);
      const versions = fixed?.latest("form", page.items.map(item => item.id));
      const items = page.items.map(item => ({ ...item, fixed_ordinal: versions?.get(item.id)?.ordinal ?? 0 }));
      return { ...page, items, ai_available: ai.available && permitted, ai_unavailable_reason: !permitted ? "当前调用方未获 AI 加题权限" : !ai.available ? ai.reason : null };
    })),
    bindActionHandler(formActions.get, ({ id }) => ({ form: read(store => store.get(id)),
      fixed_ordinal: fixed?.latest("form", [id]).get(id)?.ordinal ?? 0 })),
    bindActionHandler(formActions.create, (input, caller) => write(caller, store => ({ form: store.create(input) }))),
    bindActionHandler(formActions.update, (input, caller) => changedWrite(caller, store => ({ form: store.update(input.id, input) }))),
    bindActionHandler(formActions.publish, (input, caller) => changedWrite(caller, store => ({ form: store.publish(input.id) }))),
    bindActionHandler(formActions.delete, (input, caller) => changedWrite(caller, store => { store.delete(input.id); return { ok: true }; })),
    bindActionHandler(formActions.generate, (input, caller) => write(caller, store => ({ form: store.generateQuestions(input.id, input.prompt) }))),
    bindActionHandler(formActions.draft, async (input, caller) => {
      const current = read(store => store.get(input.id));
      if (!drafting) throw new ActionError("actions.connection_required", "请先配置可用的文字模型");
      const interactionId = input.interaction?.interaction_id;
      if (interactionId && answering.has(interactionId)) throw formErrors.conflict("这份回答正在生成题目");
      if (interactionId) answering.add(interactionId);
      try {
        const result = await drafting.draft(input, current, caller);
        if (result.status !== "drafted") return result;
        // The questions are paid for: a form edited while the model answered still gets them, added to its latest version.
        const form = await changedWrite(caller, store => {
          const latest = store.get(input.id);
          return store.update(input.id, { questions: [...latest.questions, ...result.questions] });
        });
        drafting.forget(interactionId);
        return { status: "done" as const, form, ...(result.raw_reply !== undefined ? { raw_reply: result.raw_reply } : {}) };
      } finally {
        if (interactionId) answering.delete(interactionId);
      }
    }, { availability: () => ports.modelAvailability() }),
    bindActionHandler(formActions.submit, (input, caller) => answerWrite(caller, store => ({ submission: store.submit(input.id, input.answers, { requestId: input.request_id, source: submissionSource(caller, input.source) }) }))),
    bindActionHandler(formActions.close, (input, caller) => changedWrite(caller, store => ({ form: store.closeCollection(input.id) }))),
    bindActionHandler(formActions.importAnswers, (input, caller) => answerWrite(caller, store => store.importAnswers(input.id, input.files, { source: submissionSource(caller) }))),
    bindActionHandler(formActions.csv, (input) => read(store => {
      const form = store.get(input.id);
      const submissions = store.listSubmissions(input.id);
      if (input.dataset) return { filename: "responses.json", mime_type: "application/json" as const,
        content: JSON.stringify(formResultsTable(form, submissions)), count: submissions.length };
      return { filename: formResultsCsvFilename(form.title || t.text("form.untitled")), mime_type: "text/csv" as const, content: formResultsCsv(form, submissions), count: submissions.length };
    })),
    bindActionHandler(formActions.fillPage, (input) => read(store => {
      const form = store.get(input.id);
      if (!form.questions.length) throw formErrors.invalid("还没有题目，先加题再导出填写页");
      return { filename: formFillPageFilename(form.title || t.text("form.untitled")), mime_type: "text/html" as const, content: formFillPageHtml(form) };
    })),
    bindActionHandler(formActions.placementExport, input => read(store => store.exportRecord(input.subject.id))),
    bindActionHandler(formActions.placementPut, (input, caller) => {
      if (input.kind !== "form") throw formErrors.invalid("这里只能放问卷");
      return changedWrite(caller, store => {
        const form = store.putRecord(input.record, input.request_id, input.target_id);
        return { subject: { kind: "form", id: form.id }, project_id: form.project_id, revision: store.exportRecord(form.id).revision };
      });
    }),
    bindActionHandler(formActions.placementRemove, (input, caller) => changedWrite(caller, store => ({ subject: input.subject, removed: store.removeCarried(input.subject.id, input.revision) }))),
    bindActionHandler(formActions.results, input => read(store => store.submissionPage(input.id, input))),
    bindActionHandler(formActions.promote, (input, caller) => promote(input.id, caller), { availability: publishable }),
    bindActionHandler(formActions.artifactPin, async (input, caller) => {
      const { artifact, recovered } = await promote(input.subject_id, caller);
      return { artifact, recovered };
    }, { availability: publishable }),
    bindArtifactContinue(formActions.artifactContinue, [FORM_ARTIFACT_TYPE_ID], (artifact, caller, value, requestId) => {
      if (!isFixedArtifact(artifact))
        throw formErrors.invalid("请指定可读取的问卷固定版本");
      const content = readFixedForm(value);
      return changedWrite(caller, store => {
        const copy = store.copyDraft(content, requestId, artifact.version_uuid);
        return { surface: FORM_PLUGIN_ID, id: copy.id, title: copy.title || t.text("form.untitled") };
      });
    }, kept),
    bindArtifactCompare(formActions.artifactCompare, FORM_ARTIFACT_TYPE_ID,
      id => objectOrMissing(() => read(store => formContent(store.get(id)))),
      (value, current) => sameArtifactFields(readFixedForm(value), current, ["title", "description", "questions"]), undefined, kept),
    ...createFormSearchHandlers(read),
  ];
}
