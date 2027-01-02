import type { PluginManifest, PluginSyncDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PromptDeclaration } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import type { SyncAggregateDefinition } from "@molis-ai/molis-work-contracts/platform/plugin-sync";
import { definePluginSyncErrors, isIsoTimestamp, isRecord, localizeManifestActions, localizeManifestPermissions, syncAggregateDeclaration } from "@molis-ai/molis-work-plugin-sdk";
import { FORM_ARTIFACT_SCHEMA_VERSION, FORM_ARTIFACT_TYPE_ID, FORM_PLUGIN_ID } from "./contract.js";
import { isValidCalendarDate, QUESTION_TYPES, SUBMISSION_SOURCES, usesOptions } from "./pagination.js";
import { FORM_UI_CONTRIBUTION_ID } from "./ui.js";
import { formActions, FORM_ACTION_PERMISSIONS } from "./actions.js";
import { formContentActions } from "./content-actions.js";
import { FORM_DATABASE } from "./store.js";

export { FORM_PLUGIN_ID };

/** What the page sends a route reads up to 1 MB (kept by B2 Q3). Titles, questions, answers and answer files have no bound of their
 * own; a request over this size is refused whole (`actions.input_too_large`) and never cut. Chunked upload waits for the platform primitive. */
const FORM_BODY_BYTES = 1_000_000;

/** The kind of notification for answers that stopped going into their table, and the kept job that tells it. */
export const TABLE_STOPPED_CHANNEL = "table-stopped", FORM_TELL_JOB = "form-tell";

const ACTION_TEXT = {
  "form.artifacts.preview": ["form.cap.artifacts-preview.title", "form.cap.artifacts-preview.description"],
  "form.artifacts.pin": ["form.cap.artifacts-pin.title", "form.cap.artifacts-pin.description"],
  "form.artifacts.compare": ["form.cap.artifacts-compare.title", "form.cap.artifacts-compare.description"],
  "form.artifacts.continue": ["form.cap.artifacts-continue.title", "form.cap.artifacts-continue.description"],
  "form.list": ["form.cap.list.title", "form.cap.list.description"],
  "form.get": ["form.cap.get.title", "form.cap.get.description"],
  "form.create": ["form.cap.create.title", "form.cap.create.description"],
  "form.update": ["form.cap.update.title", "form.cap.update.description"],
  "form.publish": ["form.cap.publish.title", "form.cap.publish.description"],
  "form.revert": ["form.cap.revert.title", "form.cap.revert.description"],
  "form.discard": ["form.cap.discard.title", "form.cap.discard.description"],
  "form.delete": ["form.cap.delete.title", "form.cap.delete.description"],
  "form.questions.add": ["form.cap.questions-add.title", "form.cap.questions-add.description"],
  "form.questions.draft": ["form.cap.questions-draft.title", "form.cap.questions-draft.description"],
  "form.submit": ["form.cap.submit.title", "form.cap.submit.description"],
  "form.results": ["form.cap.results.title", "form.cap.results.description"],
  "form.close": ["form.cap.close.title", "form.cap.close.description"],
  "form.answers.import": ["form.cap.answers-import.title", "form.cap.answers-import.description"],
  "form.results.csv": ["form.cap.results-csv.title", "form.cap.results-csv.description"],
  "form.fillpage": ["form.cap.fillpage.title", "form.cap.fillpage.description"],
  "form.table.get": ["form.cap.table-get.title", "form.cap.table-get.description"],
  "form.table.link": ["form.cap.table-link.title", "form.cap.table-link.description"],
  "form.table.new": ["form.cap.table-new.title", "form.cap.table-new.description"],
  "form.table.fill": ["form.cap.table-fill.title", "form.cap.table-fill.description"],
  "form.placement.export": ["form.cap.placement-export.title", "form.cap.placement-export.description"],
  "form.placement.put": ["form.cap.placement-put.title", "form.cap.placement-put.description"],
  "form.placement.remove": ["form.cap.placement-remove.title", "form.cap.placement-remove.description"],
  "form.search.entries": ["form.cap.search-entries.title", "form.cap.search-entries.description"],
  "form.subject.read": ["form.cap.subject-read.title", "form.cap.subject-read.description"],
  "form.content.list": ["form.cap.content-list.title", "form.cap.content-list.description"],
  "form.content.read": ["form.cap.content-read.title", "form.cap.content-read.description"],
  "form.content.receive": ["form.cap.content-receive.title", "form.cap.content-receive.description"],
  "form.content.create": ["form.cap.content-create.title", "form.cap.content-create.description"],
} as const;

const PERMISSION_REASONS = {
  "storage:private": { reason: "在这台电脑上保存当前空间的问卷与答卷", key: "form.permission.storage-private.reason" },
  "artifact:write": { reason: "将问卷保存为「成果」中的固定版本", key: "form.permission.artifact-write.reason" },
  "form:read": { reason: "查看当前空间的问卷、题目设置与已收集的答卷", key: "form.permission.form-read.reason" },
  "form:write": { reason: "新建、编辑、删除问卷，以及开始或停止收集答卷", key: "form.permission.form-write.reason" },
  "model:invoke": { reason: "使用 AI 生成题目或根据工作流传入内容生成题目时，调用已配置的文字模型", key: "form.permission.model-invoke.reason" },
  "actions:delegate": { reason: "将答卷写入你选择的数据表（可来自当前空间内的其他插件）", key: "form.permission.actions-delegate.reason" },
  "notifications:write": { reason: "当新答卷未能自动写入你选择的数据表时通知你", key: "form.permission.notifications-write.reason" },
  "form:submit": { reason: "向当前空间的问卷提交答卷或导入答卷文件", key: "form.permission.form-submit.reason" },
} as const;

/** Everything Form tells a model, as its Manifest declares it. Each body is `prompts/<prompt_id>.md`. */
export const formPrompts: readonly PromptDeclaration[] = [
  // Several questions drafted from the person's request, or first the few things it needs to know (specs/ai-interaction-experience S1).
  { prompt_id: "form.draft-questions", kind: "instruction", class: "editable", reply_language: "follow", person_words: true,
    title: { key: "form.agent-prompt.form-draft-questions.title" }, purpose: { key: "form.agent-prompt.form-draft-questions.purpose" },
    used_by: [{ key: "form.agent-prompt.form-draft-questions.used-by-1" }] },
  // The questions and the description of a form drafted from what a workflow hands over, whole and as it was written.
  { prompt_id: "form.receive-questions", kind: "instruction", class: "editable", reply_language: "none", person_words: false,
    title: { key: "form.agent-prompt.form-receive-questions.title" }, purpose: { key: "form.agent-prompt.form-receive-questions.purpose" },
    used_by: [{ key: "form.cap.content-receive.title" }] },
];

const syncError = definePluginSyncErrors("form", {
  "form.error.sync_record_invalid": "form.error.sync-record-invalid",
} as const);

function check(value: unknown): asserts value {
  if (!value) throw syncError("invalid", "form.error.sync_record_invalid");
}

function validateSyncQuestions(value: unknown): string[] {
  check(Array.isArray(value));
  const ids = new Set<string>();
  const allowedKeys = ["id", "type", "title", "required", "order", "options", "added_at_version", "changed_at_version", "copy_of"];
  value.forEach((q, i) => {
    check(isRecord(q) && Object.keys(q).every(k => allowedKeys.includes(k)));
    for (const k of ["added_at_version", "changed_at_version"]) check(q[k] === undefined || (Number.isSafeInteger(q[k]) && (q[k] as number) >= 0));
    check(q.copy_of === undefined || (typeof q.copy_of === "string" && q.copy_of.length > 0));
    check(typeof q.id === "string" && q.id.length > 0 && !ids.has(q.id));
    ids.add(q.id);
    check(typeof q.type === "string" && (QUESTION_TYPES as readonly string[]).includes(q.type) && typeof q.title === "string" && q.title.trim().length > 0 && typeof q.required === "boolean" && q.order === i + 1);
    if (usesOptions(q.type)) {
      check(Array.isArray(q.options));
      const options = new Set<string>();
      for (const o of q.options) {
        check(isRecord(o) && Object.keys(o).sort().join(",") === "id,label" && typeof o.id === "string" && o.id.length > 0 && !options.has(o.id) && typeof o.label === "string");
        options.add(o.id);
      }
    } else check(q.options === undefined);
  });
  return [...ids];
}

export const formAggregates: readonly SyncAggregateDefinition[] = [{
  kind: "form", copy: { kind: `${FORM_PLUGIN_ID}:form`, rebase(value) { value.record.share_id = null; } }, table: "forms",
  columns: ["id", "title", "description", "source_text", "status", "share_id", "questions_json", "created_at", "updated_at"],
  children: [{ table: "submissions", parent: "form_id", columns: ["id", "form_id", "answers_json", "submitted_at", "form_version", "questions_json", "request_id", "source"], orderBy: "submitted_at,id" }], versionColumn: "version",
  validate({ record: r, children }) {
    for (const k of ["id", "title", "description", "questions_json"]) check(typeof r[k] === "string");
    check(r.source_text === null || typeof r.source_text === "string");
    check(["draft", "published", "closed"].includes(String(r.status)) && (r.share_id === null || typeof r.share_id === "string"));
    for (const k of ["created_at", "updated_at"]) check(isIsoTimestamp(r[k]));
    validateSyncQuestions(JSON.parse(String(r.questions_json)));
    const requests = new Set<string>();
    for (const s of children.submissions!) {
      check((SUBMISSION_SOURCES as readonly string[]).includes(String(s.source)));
      check(typeof s.answers_json === "string" && isIsoTimestamp(s.submitted_at));
      check(s.form_version === null || (Number.isSafeInteger(s.form_version) && Number(s.form_version) > 0));
      check(s.request_id === null || (typeof s.request_id === "string" && s.request_id.length > 0 && !requests.has(s.request_id)));
      if (s.request_id) requests.add(String(s.request_id));
      check(s.questions_json === null || typeof s.questions_json === "string");
      const answers: unknown = JSON.parse(s.answers_json);
      check(isRecord(answers) && Object.values(answers).every(v => typeof v === "string"));
      // Submissions without a captured question snapshot keep their original question IDs when no snapshot exists.
      if (s.questions_json !== null) {
        const captured = JSON.parse(String(s.questions_json)), qs = validateSyncQuestions(captured);
        check(Object.keys(answers).every(k => qs.includes(k)));
        const entries = new Map(Object.entries(answers));
        for (const q of captured) {
          const answer = entries.get(q.id) ?? "";
          check(typeof answer === "string");
          check(!q.required || answer.trim().length > 0);
          if (answer && usesOptions(q.type)) {
            const allowed = new Set(q.options.map((o: { label: string }) => o.label)), values = q.type === "multiChoice" ? answer.split("\n") : [answer];
            check(values.every((v: string) => allowed.has(v)) && new Set(values).size === values.length);
          }
          if (answer && q.type === "rating") check(/^[1-5]$/.test(answer));
          if (answer && q.type === "date") check(isValidCalendarDate(answer));
        }
      }
    }
  },
}];

const formSync: PluginSyncDeclaration = {
  protocol_version: 1,
  collections: [{
    id: "forms", title: "问卷与答卷", schema_version: 1, requires: [],
    // R8 owner catalog. These keys, projections and conflict rules describe this collection.
    adapter: { projection: "owner", conflict: "keep-both", availability: "active", local_copy: true, location: { surface: FORM_PLUGIN_ID, project: true, record: 2 } },
    aggregates: syncAggregateDeclaration(formAggregates),
    subjects: [{ kind: "form", table: "forms", id: "id", revision: "version", state: "status", parts: [{ table: "submissions", of: "form_id" }] }],
  }],
};

export const formManifest: PluginManifest = {
  prompts: formPrompts,
  plugin_uuid: FORM_PLUGIN_ID,
  sync: formSync,
  name: "Forms", name_text: { key: "form.directory.name" },
  summary: "Create forms, collect responses, view per-question summaries, and save to tables.", summary_text: { key: "form.directory.summary" },
  market: { category: "data" },
  publisher: { publisher_id: "molis" },
  entrypoints: [{ deployment: "local", entrypoint: "./index.mjs" }],
  permissions: localizeManifestPermissions([
    { permission: "storage:private", reason: "本机问卷库" },
    { permission: "artifact:write", reason: "把问卷存为成果" },
    { permission: "actions:delegate", reason: "把答卷存进其他插件的数据表" },
    { permission: "notifications:write", reason: "新答卷没能自动进表时告诉你" },
    ...FORM_ACTION_PERMISSIONS.filter(permission => permission !== "artifact:write").map(permission => ({ permission, reason: "问卷动作读取、编辑、填写或显式模型调用" })),
  ], PERMISSION_REASONS),
  actions: localizeManifestActions([...Object.values(formActions), ...Object.values(formContentActions)], ACTION_TEXT),
  capabilities: { provides: [] },
  // Served under /api/plugins/320281a5-951e-4d88-8059-982a0578e75e in the project; each route maps the request to its action (plugin.ts).
  databases: { partition: FORM_DATABASE },
  notifications: { channels: [
    { channel_id: TABLE_STOPPED_CHANNEL, name: "答卷没进表", name_text: { key: "form.notification.kind-table-stopped" }, description: "开着自动追加，新答卷却放不进数据表", description_text: { key: "form.notification.kind-table-stopped-about" }, recommended: "gentle" },
  ] },
  background: { jobs: [{ job_id: FORM_TELL_JOB, reason: "新答卷没能自动进表时告诉你", permissions: ["notifications:write"] }] },
  routes: [
    { route_id: "form.list", method: "GET", path: "/forms" },
    { route_id: "form.create", method: "POST", path: "/forms", max_body_bytes: FORM_BODY_BYTES },
    { route_id: "form.get", method: "GET", path: "/forms/:id" },
    { route_id: "form.update", method: "POST", path: "/forms/:id", max_body_bytes: FORM_BODY_BYTES },
    { route_id: "form.publish", method: "POST", path: "/forms/:id/publish", max_body_bytes: FORM_BODY_BYTES },
    { route_id: "form.pin", method: "POST", path: "/forms/:id/pin", max_body_bytes: FORM_BODY_BYTES },
    { route_id: "form.delete", method: "POST", path: "/forms/:id/delete", max_body_bytes: FORM_BODY_BYTES },
    { route_id: "form.generate", method: "POST", path: "/forms/:id/generate-questions", max_body_bytes: FORM_BODY_BYTES },
    { route_id: "form.draft", method: "POST", path: "/forms/:id/draft-questions", max_body_bytes: FORM_BODY_BYTES },
    { route_id: "form.submit", method: "POST", path: "/forms/:id/submit", max_body_bytes: FORM_BODY_BYTES },
    { route_id: "form.results", method: "GET", path: "/forms/:id/results" },
    { route_id: "form.close", method: "POST", path: "/forms/:id/close", max_body_bytes: FORM_BODY_BYTES },
    { route_id: "form.answers.import", method: "POST", path: "/forms/:id/answers", max_body_bytes: FORM_BODY_BYTES },
    { route_id: "form.csv", method: "GET", path: "/forms/:id/results.csv" },
    { route_id: "form.table", method: "GET", path: "/forms/:id/table" },
    { route_id: "form.table.link", method: "POST", path: "/forms/:id/table", max_body_bytes: FORM_BODY_BYTES },
    { route_id: "form.table.new", method: "POST", path: "/forms/:id/table/new", max_body_bytes: FORM_BODY_BYTES },
    { route_id: "form.table.fill", method: "POST", path: "/forms/:id/table/fill", max_body_bytes: FORM_BODY_BYTES },
    { route_id: "form.fillpage", method: "GET", path: "/forms/:id/fill-page" },
  ],
  artifacts: {
    produces: [{ artifact_type_id: FORM_ARTIFACT_TYPE_ID, schema_version: FORM_ARTIFACT_SCHEMA_VERSION, title: "问卷", title_text: { key: "form.artifacts.type-title" },
      preview: { capability_id: "form.artifacts.preview" }, pin: { capability_id: "form.artifacts.pin" },
      compare: { capability_id: "form.artifacts.compare" } }],
    consumes: [],
  },
  push: { kinds: [{ kind: "form", pin_action: formActions.artifactPin.capability_id,
    preview_action: formActions.artifactPreview.capability_id, continue_action: formActions.artifactContinue.capability_id }] },
  ui: { style_features: ["charts", "interaction"], locales: { default: "zh", available: ["zh", "en", "ja"], text_prefix: "form" },
    help: {
      default_topic: "page",
      topics: [{
        id: "page",
        title: { key: "form.help.title" },
        sections: [
          { id: "what", heading: { key: "common.help.section-what" }, body: { key: "form.help.what" } },
          { id: "examples", heading: { key: "common.help.section-examples" }, items: [{ key: "form.help.example-1" }, { key: "form.help.example-2" }] },
          { id: "scope", heading: { key: "common.help.section-scope" }, body: { key: "form.help.scope" } },
          { id: "advanced", heading: { key: "common.help.section-advanced" }, collapsible: true, summary: { key: "form.help.advanced-summary" }, body: { key: "form.help.advanced" } },
        ],
      }],
    },
    contributions: [FORM_UI_CONTRIBUTION_ID],
    search_row: { selector: "[data-form-id]", id_dataset: "formId" },
    views: [
      { view_id: "directory", slot: "navigator", refresh: { revalidate_on_visible: true }, title: "Forms", title_text: { key: "form.directory.name" }, contribution_id: FORM_UI_CONTRIBUTION_ID, icon: "clipboard", order: 55, group: "make", accepts_objects: true },
    ],
  },
};
