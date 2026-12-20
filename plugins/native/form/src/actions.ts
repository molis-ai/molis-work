import type { PluginFixedVersionsClient } from "@molis-ai/molis-work-contracts/platform/plugin-fixed-versions";
import { ARTIFACT_REFERENCE_SCHEMA, type ArtifactReference } from "@molis-ai/molis-work-contracts/modules/artifacts";
import { defineDirectoryListAction } from "@molis-ai/molis-work-contracts/platform/workbench-directory";
import type { Page } from "@molis-ai/molis-work-contracts/platform/refresh";
import { pageFields, pageResult, type ResultAnalysis } from "./pagination.js";
import { afterWrite, indexedTopics, notify, notifyingWrite, refreshMetadata } from "./refresh.js";
import { t, tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { bindDirectoryListHandler, collectPagesSync, callerProject, objectSchema as object, arraySchema as array, createActionDefinition, type ActionShape } from "@molis-ai/molis-work-plugin-sdk";
import { createFormDrafting, formDraftOutputSchema, type FormDraftResult, type FormModelCall } from "./drafting.js";
import { actionAvailabilityForCaller, actionAvailabilityReason, platformActionUnavailable, bindActionHandler, ActionError, defineArtifactPreviewAction, bindArtifactPreview, defineArtifactPinAction, defineArtifactCompareAction, defineArtifactContinueAction, bindArtifactContinue, isFixedArtifact, bindArtifactCompare, objectOrMissing, sameArtifactFields, defineObjectExportAction, defineObjectPutAction, defineObjectRemoveAction, type ActionDefinition, type ActionSchema, type InferActionInput, type ActionCallContext, type ActionExecutionContext, type ActionHandlerBinding, type ActionAvailability } from "@molis-ai/molis-work-contracts/platform/actions";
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
  list: define<Page<FormRecord & { fixed_ordinal: number }> & { ai_available: boolean; ai_unavailable_reason: string | null }>()("list", "问卷列表", "Read a page of forms and AI drafting availability. Each form includes fixed_ordinal, its latest fixed version number or 0 if none. Pass next_cursor as cursor to continue.", "query", object(pageFields, []),
    object({ items: array(object({ ...recordFields, source_text: text, fixed_ordinal: count }, [...Object.keys(recordFields), "fixed_ordinal"])), ...pageResult, ai_available: { type: "boolean" }, ai_unavailable_reason: { type: ["string", "null"] } })),
  get: define<{ form: FormRecord; fixed_ordinal: number }>()("get", "读取问卷", "Read the form with its questions, options, collection status and current edit version. The separate fixed_ordinal is its latest fixed version number or 0 if none.", "query", object({ id }), object({ form: record, fixed_ordinal: count })),
  create: define<{ form: FormRecord }>()("create", "新建问卷", "Create and return a draft form in this project, optionally with a title. Use form.update to add questions. This does not pin an Artifact.", "local_write", createInput, changed),
  update: define<{ form: FormRecord }>()("update", "编辑问卷", "Replace selected fields or the question list. Send read_version and edited question IDs to retain concurrent changes. If both sides edited one question, both versions are kept. With read_version alone, all differences count as edits.", "local_write", updateInput, changed),
  publish: define<{ form: FormRecord }>()("publish", "开始收集答卷", "Start collecting responses locally. While collecting, the fill page, assistant, workflows, plugins and MCP can submit responses or import response files. This creates no public link or Artifact.", "local_write", object(identity, ["id"]), changed),
  delete: define<{ ok: true }>()("delete", "删除问卷", "Permanently delete the form and its responses. Previously fixed versions of the questions remain available.", "destructive", object(identity, ["id"]), object({ ok: { const: true } })),
  generate: define<{ form: FormRecord }>()("questions.add", "按题目加题", "Append one short-answer question using the supplied text. This is a local operation without a model call.", "local_write", object({ ...identity, prompt: text }, ["id", "prompt"]), changed),
  /** 「AI 生成题目」(S1): several questions from the request, or first the few things it needs to know, asked in the shared question card. */
  draft: define<FormDraftResult>()("questions.draft", "AI 生成题目", "Ask the configured text model to draft questions. For needs_input, keep the original prompt and return the person's answers in interaction. After a temporary save failure, resubmit the same card and answers to retry the write. Changing answers requests a new generation. Append to the latest form even if it changed during drafting. If a follow-up returns actions.configuration_changed, stop and ask before starting a new paid request. A failed model request adds no questions. A nonempty reply outside the expected format is kept as a single editable text question and returned in raw_reply.",
    "local_write", FORM_DRAFT_INPUT_SCHEMA, formDraftOutputSchema(record), [...write, "model:invoke"], { cost: "metered" }),
  submit: define<{ submission: FormSubmissionRecord }>()("submit", "提交答卷", "Submit answers by question ID. Use newline-separated option labels for multiple selections and the same request_id for retries. Answers use current wording. If an answer no longer fits, form.invalid rejects the whole submission. The caller determines the source. Only the local user's own preview can submit while collection is closed.", "local_write", submitInput, object({ submission }), ["form:read", "form:submit"]),
  results: define<Page<FormSubmissionRecord> & { analysis: ResultAnalysis }>()("results", "读取答卷", "Read a page of responses with question snapshots and a total count. The first page includes per-question statistics across all responses. Pass next_cursor as cursor to continue.", "query",
    object({ id, ...pageFields }, ["id"]), object({ items: array(submission), ...pageResult, analysis: object({ form_id: id, submission_count: count,
      statistics: object({ sources: array(object({ source: text, count })), answers: array(object({ question_id: id, type: questionFields.type, title: text, value: text, count })) }) }, ["form_id", "submission_count"]) })),
  promote: define<{ form: FormRecord; artifact: ArtifactReference; ordinal: number; recovered: boolean }>()("promote", "问卷存为成果", "Save the form's design as a fixed version without responses. Reuse the latest unwithdrawn fixed version if its content matches. Return artifact.version_uuid and the display ordinal. The original stays editable.", "local_write", object(identity, ["id"]), object({ form: record, artifact: ARTIFACT_REFERENCE_SCHEMA, ordinal: version, recovered: { type: "boolean" } }), [...write, "artifact:write"]),
  close: define<{ form: FormRecord }>()("close", "停止收集答卷", "Stop collecting responses and keep existing ones. The local user can still test the form or import files. Collection can resume later.", "local_write", object(identity, ["id"]), changed),
  importAnswers: define<{ imported: number; skipped: number; rejected: { name: string; reason: string }[] }>()("answers.import", "导入答卷文件",
    "Import response files from exported fill pages. Count duplicates once, report invalid or unrelated files and record file as the source. Outside collection, only the local user can import files. Other callers receive form.closed without writes.", "local_write",
    importAnswersInput,
    object({ imported: { type: "integer", minimum: 0 }, skipped: { type: "integer", minimum: 0 }, rejected: array(object({ name: text, reason: text })) }), ["form:read", "form:submit"]),
  csv: define<{ filename: string; mime_type: "text/csv" | "application/json"; content: string; count: number }>()("results.csv", "导出答卷表格", "Export all responses with submission times and sources, one column per question. Use UTF-8 CSV by default or pass dataset=true for a JSON table.", "query",
    object({ id, dataset: { type: "boolean" } }, ["id"]), object({ filename: text, mime_type: { enum: ["text/csv", "application/json"] }, content: text, count: { type: "integer", minimum: 0 } })),
  fillPage: define<{ filename: string; mime_type: "text/html"; content: string }>()("fillpage", "导出填写页文件", "Export a standalone HTML form for offline use. Respondents return a response file. The page uploads nothing.", "query",
    object({ id }), object({ filename: text, mime_type: { const: "text/html" }, content: text })),
  /**
   * Where a form lives (specs/archive/work-placement): each partition keeps its own library, so placement carries a form across
   * (export here, put there, then remove here for a move); the platform rolls the carry back if a step fails.
   */
  placementExport: defineObjectExportAction("form.placement.export", ["form"], "问卷", read),
  placementPut: refreshMetadata(defineObjectPutAction("form.placement.put", ["form"], "问卷", write), afterWrite),
  placementRemove: refreshMetadata(defineObjectRemoveAction("form.placement.remove", ["form"], "问卷", write), afterWrite),
  searchEntries: formSearchActions.entries,
  directoryList: defineDirectoryListAction("form.directory.list", read),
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
    if (!fixed) throw formErrors.unavailable("Cannot pin a form without the fixed version service", { key: "form.error.fixed-unavailable" });
    await caller.beforeEffect();
    const form = read(store => store.get(id));
    const { version, created } = await fixed.fix({ object_kind: "form", object_id: id, source_revision: String(form.version),
      artifact_type_id: FORM_ARTIFACT_TYPE_ID, schema_version: FORM_ARTIFACT_SCHEMA_VERSION,
      title: form.title, content: { json: formContent(form) } });
    if (created) notify(ports, caller, id, ["self"]);
    return { form, artifact: { version_uuid: version.version_uuid }, ordinal: version.ordinal, recovered: !created };
  };
  const changedWrite = notifyingWrite(ports);
  const answerWrite = notifyingWrite(ports, ["self"]);
  const publishable = () => fixed ? { available: true as const } : { available: false as const, code: "form.unavailable", kind: "conflict" as const,
    reason: "Cannot pin a form without the fixed version service", text_key: "form.error.fixed-unavailable" };
  const answering = new Set<string>();
  const drafting = ports.complete ? createFormDrafting({ complete: ports.complete }) : null;
  return [
    bindArtifactPreview(formActions.artifactPreview, FORM_ARTIFACT_TYPE_ID, (_artifact, value) => ({
      media_type: "text/markdown", text: formMarkdown(readFixedForm(value)),
    }), kept),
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
    bindActionHandler(formActions.get, ({ id }) => ({ form: read(store => store.get(id)),
      fixed_ordinal: fixed?.latest("form", [id]).get(id)?.ordinal ?? 0 })),
    bindActionHandler(formActions.create, (input, caller) => write(caller, store => ({ form: store.create(input) }))),
    bindActionHandler(formActions.update, (input, caller) => changedWrite(caller, store => ({ form: store.update(input.id, input) }))),
    bindActionHandler(formActions.publish, (input, caller) => changedWrite(caller, store => ({ form: store.publish(input.id) }))),
    bindActionHandler(formActions.delete, (input, caller) => changedWrite(caller, store => { store.delete(input.id); return { ok: true }; })),
    bindActionHandler(formActions.generate, (input, caller) => write(caller, store => ({ form: store.generateQuestions(input.id, input.prompt) }))),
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
        const form = await changedWrite(caller, store => {
          const latest = store.get(input.id);
          return store.update(input.id, { questions: [...latest.questions, ...result.questions] });
        });
        drafting.forget(interactionId);
        return { status: "done" as const, form, ...result.raw, ...(result.truncated ? { truncated: true as const } : {}) };
      } catch (error) {
        if (interactionId && error instanceof ActionError && error.code === "actions.configuration_changed") drafting.refuse(interactionId, error);
        throw error;
      } finally {
        if (interactionId) answering.delete(interactionId);
      }
    }, { availability: caller => actionAvailabilityForCaller(caller, ports.modelAvailability()) }),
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
      if (!form.questions.length) throw formErrors.invalid("Cannot export a fill page without questions", { key: "form.error.fill-page-empty" });
      return { filename: formFillPageFilename(form.title || t.text("form.untitled")), mime_type: "text/html" as const, content: formFillPageHtml(form) };
    })),
    bindActionHandler(formActions.placementExport, input => read(store => store.exportRecord(input.subject.id))),
    bindActionHandler(formActions.placementPut, (input, caller) => {
      if (input.kind !== "form") throw formErrors.invalid("Placement expected a form", { key: "common.error.invalid" });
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
        throw formErrors.invalid("Continuing a form requires a fixed version", { key: "form.error.fixed-required" });
      const content = readFixedForm(value);
      return changedWrite(caller, store => {
        const copy = store.copyDraft(content, requestId, artifact.version_uuid);
        return { surface: FORM_PLUGIN_ID, id: copy.id, title: copy.title || t.text("form.untitled") };
      });
    }, kept),
    bindArtifactCompare(formActions.artifactCompare, FORM_ARTIFACT_TYPE_ID,
      id => objectOrMissing(() => read(store => formContent(store.get(id)))),
      (value, current) => sameArtifactFields(readFixedForm(value), current, ["title", "description", "questions"]), undefined, kept),
    bindDirectoryListHandler(formActions.directoryList, () => read(store => [{
      // The page keeps sub-second edits in order; the search listing rounds to seconds.
      rows: collectPagesSync(cursor => store.listPage({ cursor })).map(form => ({ id: form.id, title: form.title || t.text("form.untitled"), kind: "form" })),
    }])),
    ...createFormSearchHandlers(read),
  ];
}
