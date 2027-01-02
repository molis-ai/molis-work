import { definePluginSyncErrors, isIsoTimestamp, isRecord, localizeManifestActions, localizeManifestPermissions, parseJson, syncAggregateDeclaration } from "@molis-ai/molis-work-plugin-sdk";
import { exceedsCharacters } from "@molis-ai/molis-work-plugin-sdk/whole-units";
import type { PromptDeclaration } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import type { PluginManifest, PluginSyncDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { SyncAggregateDefinition, SyncPortableRow } from "@molis-ai/molis-work-contracts/platform/plugin-sync";
import { LINGGUANG_ACTIONS, LINGGUANG_ACTION_PERMISSIONS, lingguangContentActions, sparkPublication } from "./actions.js";
import { LINGGUANG_PLUGIN_ID } from "./contract.js";
import { LINGGUANG_DATABASE } from "./store.js";
import { LINGGUANG_UI_CONTRIBUTION_ID } from "./ui.js";

export { LINGGUANG_PLUGIN_ID };

const ACTION_TEXT = {
  "lingguang.spark.pin": ["lingguang.spark.artifact.pin.title", "lingguang.spark.artifact.pin.description"],
  "lingguang.spark.preview": ["lingguang.spark.artifact.preview.title", "lingguang.spark.artifact.preview.description"],
  "lingguang.spark.compare": ["lingguang.spark.artifact.compare.title", "lingguang.spark.artifact.compare.description"],
  "lingguang.spark.continue": ["lingguang.spark.artifact.continue.title", "lingguang.spark.artifact.continue.description"],
  "lingguang.list": ["lingguang.cap.list.title", "lingguang.cap.list.description"],
  "lingguang.get": ["lingguang.cap.get.title", "lingguang.cap.get.description"],
  "lingguang.create": ["lingguang.cap.create.title", "lingguang.cap.create.description"],
  "lingguang.update": ["lingguang.cap.update.title", "lingguang.cap.update.description"],
  "lingguang.discard": ["lingguang.cap.discard.title", "lingguang.cap.discard.description"],
  "lingguang.restore": ["lingguang.cap.restore.title", "lingguang.cap.restore.description"],
  "lingguang.update.revert": ["lingguang.cap.update-revert.title", "lingguang.cap.update-revert.description"],
  "lingguang.revert": ["lingguang.cap.revert.title", "lingguang.cap.revert.description"],
  "lingguang.conversation.open": ["lingguang.cap.conversation-open.title", "lingguang.cap.conversation-open.description"],
  "lingguang.conversation.get": ["lingguang.cap.conversation-get.title", "lingguang.cap.conversation-get.description"],
  "lingguang.conversation.message": ["lingguang.cap.conversation-message.title", "lingguang.cap.conversation-message.description"],
  "lingguang.search.entries": ["lingguang.cap.search-entries.title", "lingguang.cap.search-entries.description"],
  "lingguang.subject.read": ["lingguang.cap.subject-read.title", "lingguang.cap.subject-read.description"],
  "lingguang.placement.export": ["lingguang.cap.placement-export.title", "lingguang.cap.placement-export.description"],
  "lingguang.placement.put": ["lingguang.cap.placement-put.title", "lingguang.cap.placement-put.description"],
  "lingguang.placement.remove": ["lingguang.cap.placement-remove.title", "lingguang.cap.placement-remove.description"],
  "lingguang.material.read": ["lingguang.cap.material-read.title", "lingguang.cap.material-read.description"],
  "lingguang.source.read": ["lingguang.cap.source-read.title", "lingguang.cap.source-read.description"],
  "lingguang.fragment.offers": ["lingguang.cap.fragment-offers.title", "lingguang.cap.fragment-offers.description"],
  "lingguang.content.list": ["lingguang.cap.content-list.title", "lingguang.cap.content-list.description"],
  "lingguang.content.read": ["lingguang.cap.content-read.title", "lingguang.cap.content-read.description"],
  "lingguang.content.receive": ["lingguang.cap.content-receive.title", "lingguang.cap.content-receive.description"],
  "lingguang.content.create": ["lingguang.cap.content-create.title", "lingguang.cap.content-create.description"],
} as const;

const PERMISSION_REASONS = {
  "artifact:write": { reason: "将所选内容保存为可供发布的只读固定版本", key: "lingguang.permission.artifact-write.reason" },
  "lingguang:read": { reason: "读取当前空间的灵光想法、关联信息与对话历史", key: "lingguang.permission.lingguang-read.reason" },
  "lingguang:write": { reason: "在当前空间新建、编辑、移动、复制或移出想法，并保存对话记录", key: "lingguang.permission.lingguang-write.reason" },
  "model:invoke": { reason: "调用已配置的文字模型，围绕所选想法生成对话回复", key: "lingguang.permission.model-invoke.reason" },
  "materials:read": { reason: "从你上传的文件或图片中提取文字内容", key: "lingguang.permission.materials-read.reason" },
  "materials:fetch": { reason: "读取你提供的网页、文档或视频字幕中的文字", key: "lingguang.permission.materials-fetch.reason" },
  "storage:private": { reason: "在本机保存你的灵光想法与对话历史", key: "lingguang.permission.storage-private.reason" },
} as const;

const syncError = definePluginSyncErrors("lingguang", {
  "lingguang.error.sync_conversation_conflict": "lingguang.error.sync-conversation-conflict",
  "lingguang.error.sync_reader_unavailable": "lingguang.error.sync-reader-unavailable",
  "lingguang.error.sync_record_invalid": "lingguang.error.sync-record-invalid",
  "lingguang.error.sync_spark_pending": "lingguang.error.sync-spark-pending",
} as const);

const SPARK_COPY_KIND = `${LINGGUANG_PLUGIN_ID}:spark`;
const CONVERSATION_COPY_KIND = `${LINGGUANG_PLUGIN_ID}:conversation`;

export const lingguangAggregates: readonly SyncAggregateDefinition[] = [
  {
    kind: "spark",
    copy: { kind: SPARK_COPY_KIND },
    table: "sparks",
    columns: ["id", "title", "body", "source_kind", "source_json", "status", "created_at", "updated_at"],
    timestampVersionColumn: "updated_at",
    children: [{ table: "spark_requests", parent: "spark_id", columns: ["request_id", "spark_id"], orderBy: "request_id", identityColumns: ["request_id"] }],
    validate({ record: r, children }) {
      base(r);
      check(typeof r.title === "string" && typeof r.body === "string" && r.source_kind === "manual"
        && (r.source_json === null || validSourceJson(r.source_json)) && ["inbox", "discarded"].includes(String(r.status)));
      for (const row of children.spark_requests!) check(typeof row.request_id === "string" && row.request_id.length > 0);
    },
  },
  {
    kind: "conversation",
    copy: {
      kind: CONVERSATION_COPY_KIND,
      references: (value, projectId) => sparkIds(value.record).map(id => ({ kind: SPARK_COPY_KIND, id, projectId })),
      rebase(value, identity) {
        const ids = sparkIds(value.record).map(id => identity.id(SPARK_COPY_KIND, id)).sort();
        value.record.spark_key = ids.join(",");
        value.record.spark_ids_json = JSON.stringify(ids);
      },
    },
    table: "conversations",
    columns: ["id", "spark_key", "spark_ids_json", "created_at", "updated_at"],
    timestampVersionColumn: "updated_at",
    children: [{ table: "messages", parent: "conversation_id", columns: ["id", "conversation_id", "role", "body", "truncated", "created_at"], orderBy: "rowid" }],
    validate({ record: r, children }) {
      base(r);
      const ids = sparkIds(r);
      check(ids.join(",") === r.spark_key && [...ids].sort().join(",") === r.spark_key);
      for (const m of children.messages!) {
        check(["user", "assistant"].includes(String(m.role)) && typeof m.body === "string"
          && (m.truncated === 0 || (m.truncated === 1 && m.role === "assistant"))
          && isIsoTimestamp(m.created_at));
      }
    },
    // The library is one partition's, so every spark here is that partition's.
    dependencies({ record: r }, _context, _projectId, db) {
      if (!db) throw syncError("unavailable", "lingguang.error.sync_reader_unavailable");
      for (const id of sparkIds(r)) {
        if (!db.prepare("SELECT 1 FROM sparks WHERE id=?").get(id)) throw syncError("dependencies", "lingguang.error.sync_spark_pending");
      }
      const prior = db.prepare("SELECT id FROM conversations WHERE spark_key=?").get(r.spark_key);
      if (prior && prior.id !== r.id) throw syncError("conflict", "lingguang.error.sync_conversation_conflict");
    },
  },
];

function base(r: SyncPortableRow) {
  check(typeof r.id === "string" && r.id.trim().length > 0);
  for (const k of ["created_at", "updated_at"]) check(isIsoTimestamp(r[k]));
}

function sparkIds(r: SyncPortableRow): string[] {
  check(typeof r.spark_ids_json === "string");
  const ids: unknown = JSON.parse(r.spark_ids_json);
  check(Array.isArray(ids) && ids.length > 0 && ids.length <= 1000
    && ids.every(id => typeof id === "string" && id.trim().length > 0 && !exceedsCharacters(id, 80))
    && new Set(ids).size === ids.length);
  return ids;
}

function validSourceJson(value: unknown): boolean {
  const parsed = parseJson<unknown>(value, null);
  if (!isRecord(parsed)) return false;
  return typeof parsed.kind === "string" && parsed.kind.trim().length > 0
    && typeof parsed.id === "string" && parsed.id.trim().length > 0
    && (parsed.title === undefined || typeof parsed.title === "string");
}

function check(value: unknown): asserts value {
  if (!value) throw syncError("invalid", "lingguang.error.sync_record_invalid");
}

const lingguangSync: PluginSyncDeclaration = {
  protocol_version: 1,
  collections: [{
    id: "ideas", title: "灵光与对话", schema_version: 1, requires: [],
    // R8 owner catalog. These keys, projections and conflict rules describe this collection.
    adapter: { projection: "owner", conflict: "keep-both", availability: "active", local_copy: true, location: { surface: LINGGUANG_PLUGIN_ID, project: true, record: 2 } },
    aggregates: syncAggregateDeclaration(lingguangAggregates),
    subjects: [{ kind: "lingguang_spark", table: "sparks", id: "id", revision: "updated_at", gone: { column: "status", is: ["discarded"] } }],
  }],
};

/** Everything Lingguang tells a model, as its Manifest declares it. Each body is `prompts/<prompt_id>.md`. */
export const lingguangPrompts: readonly PromptDeclaration[] = [
  // A conversation around the sparks the person picked. The sparks, the history and their message are the data.
  { prompt_id: "lingguang.conversation", kind: "instruction", class: "editable", reply_language: "follow", person_words: true,
    title: { key: "lingguang.agent-prompt.lingguang-conversation.title" }, purpose: { key: "lingguang.agent-prompt.lingguang-conversation.purpose" },
    used_by: [{ key: "lingguang.agent-prompt.lingguang-conversation.used-by-1" }] },
];

const MATERIAL_BYTES = 36_000_000;
const BODY_BYTES = 1_000_000;
/** A spark's body has no length of its own (B2 L1): saving it takes as many bytes as reading a material can give it, so a long reading is kept, not refused after it was read. */
const SPARK_BYTES = MATERIAL_BYTES;

export const lingguangManifest: PluginManifest = {
  prompts: lingguangPrompts,
  plugin_uuid: LINGGUANG_PLUGIN_ID,
  sync: lingguangSync,
  name: "Lingguang",
  name_text: { key: "lingguang.directory.name" },
  summary: "Capture ideas and discuss the selected ones before deciding which to keep.", summary_text: { key: "lingguang.directory.summary" },
  market: { category: "knowledge" },
  publisher: { publisher_id: "molis" },
  entrypoints: [{ deployment: "local", entrypoint: "./index.mjs" }],
  permissions: localizeManifestPermissions([
    ...[...new Set([...LINGGUANG_ACTION_PERMISSIONS, ...Object.values(lingguangContentActions).flatMap(d => d.action.permissions)])].map(permission => ({ permission, reason: "读写交接内容" })),
    { permission: "storage:private", reason: "本机灵光库" },
  ], PERMISSION_REASONS),
  capabilities: { provides: [] },
  actions: localizeManifestActions([...LINGGUANG_ACTIONS, ...Object.values(lingguangContentActions)], ACTION_TEXT),
  databases: { partition: LINGGUANG_DATABASE },
  routes: [
    { route_id: "lingguang.list", method: "GET", path: "/sparks" },
    { route_id: "lingguang.create", method: "POST", path: "/sparks", max_body_bytes: SPARK_BYTES },
    { route_id: "lingguang.discard_many", method: "POST", path: "/sparks/discard", max_body_bytes: BODY_BYTES },
    { route_id: "lingguang.material_read", method: "POST", path: "/sparks/material", max_body_bytes: MATERIAL_BYTES, stream: "ndjson" },
    { route_id: "lingguang.source_read", method: "POST", path: "/sparks/source", max_body_bytes: BODY_BYTES, stream: "ndjson" },
    { route_id: "lingguang.conversation_get", method: "GET", path: "/sparks/conversations/:id" },
    { route_id: "lingguang.conversation_open", method: "POST", path: "/sparks/conversations", max_body_bytes: BODY_BYTES },
    { route_id: "lingguang.conversation_message", method: "POST", path: "/sparks/conversations/:id/messages", max_body_bytes: BODY_BYTES, stream: "ndjson" },
    { route_id: "lingguang.get", method: "GET", path: "/sparks/:id" },
    { route_id: "lingguang.update", method: "POST", path: "/sparks/:id", max_body_bytes: SPARK_BYTES },
    { route_id: "lingguang.discard", method: "POST", path: "/sparks/:id/discard", max_body_bytes: BODY_BYTES },
  ],
  artifacts: { produces: [sparkPublication.produces], consumes: [] },
  push: { kinds: [sparkPublication.push] },
  ui: { style_features: ["list-stage"], locales: { default: "zh", available: ["zh", "en", "ja"], text_prefix: "lingguang" },
    help: {
      default_topic: "page",
      topics: [{
        id: "page",
        title: { key: "lingguang.help.title" },
        sections: [
          { id: "what", heading: { key: "common.help.section-what" }, body: { key: "lingguang.help.what" } },
          { id: "examples", heading: { key: "common.help.section-examples" }, items: [{ key: "lingguang.help.example-1" }, { key: "lingguang.help.example-2" }] },
          { id: "scope", heading: { key: "common.help.section-scope" }, body: { key: "lingguang.help.scope" } },
          { id: "advanced", heading: { key: "common.help.section-advanced" }, collapsible: true, summary: { key: "lingguang.help.advanced-summary" }, body: { key: "lingguang.help.advanced" } },
        ],
      }],
    },
    contributions: [LINGGUANG_UI_CONTRIBUTION_ID],
    search_row: { selector: "[data-lingguang-id]", id_dataset: "lingguangId" },
    views: [
      { view_id: "workbench", refresh: { revalidate_on_visible: true }, slot: "stage", title: "灵光", title_text: { key: "lingguang.directory.view-workbench" }, contribution_id: LINGGUANG_UI_CONTRIBUTION_ID, icon: "idea", order: 10, accepts_objects: true },
      { view_id: "island", refresh: { revalidate_on_visible: true }, slot: "island", title: "灵光", title_text: { key: "lingguang.directory.view-island" }, contribution_id: LINGGUANG_UI_CONTRIBUTION_ID, icon: "idea", order: 10, group: "personal" },
      { view_id: "side", refresh: { revalidate_on_visible: true }, slot: "side", title: "灵光", title_text: { key: "lingguang.directory.view-side" }, contribution_id: LINGGUANG_UI_CONTRIBUTION_ID, icon: "idea", order: 10 },
    ],
  },
};
