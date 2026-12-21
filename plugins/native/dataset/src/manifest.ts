import type { PromptDeclaration } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import type { PartitionPluginDatabaseDeclaration, PluginManifest, PluginSyncDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { SyncAggregateDefinition, SyncPortableRow } from "@molis-ai/molis-work-contracts/platform/plugin-sync";
import {
  DATASET_ARTIFACT_SCHEMA_VERSION,
  DATASET_ARTIFACT_TYPE_ID,
  DATASET_PLUGIN_ID,
  DATASET_BODY_BYTES,
  DATASET_TABLE_BODY_BYTES,
} from "./contract.js";
import { DATASET_UI_CONTRIBUTION_ID } from "./ui.js";
import { datasetActions, datasetContentActions, DATASET_ACTION_PERMISSIONS } from "./actions.js";
import { definePluginSyncErrors, localizeManifestActions, localizeManifestPermissions, syncAggregateDeclaration } from "@molis-ai/molis-work-plugin-sdk";

export { DATASET_PLUGIN_ID };

/** Everything Dataset tells a model, as its Manifest declares it. Each body is `prompts/<prompt_id>.md`. */
export const datasetPrompts: readonly PromptDeclaration[] = [
  // A column name proposed from the person's request. The request is the data.
  { prompt_id: "dataset.name-column", kind: "instruction", class: "editable", reply_language: "follow",
    title: { key: "dataset.agent-prompt.dataset-name-column.title" }, purpose: { key: "dataset.agent-prompt.dataset-name-column.purpose" },
    used_by: [{ key: "dataset.agent-prompt.dataset-name-column.used-by-1" }] },
];

/** The Dataset baseline defines the schema for new stores and the expected version and column order for existing stores. */
const DATASET_SCHEMA = `
  CREATE TABLE datasets (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    description TEXT NOT NULL,
    status TEXT NOT NULL,
    columns_json TEXT NOT NULL,
    rows_json TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    version INTEGER NOT NULL
  );
  CREATE TABLE dataset_versions (
    id TEXT PRIMARY KEY,
    dataset_id TEXT NOT NULL,
    note TEXT NOT NULL,
    snapshot_json TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE TABLE dataset_receipts (request_id TEXT PRIMARY KEY, dataset_id TEXT NOT NULL, version_uuid TEXT, created_at TEXT NOT NULL);
  CREATE TABLE dataset_source_bindings (
    source_key TEXT PRIMARY KEY,
    dataset_id TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
`;

/**
 * Each partition (the personal space or a project) has its own copy of this library (`<partition>/libraries/<plugin_uuid>.db`), so no row names
 * its project; deleting a project takes its whole library with every saved version. The platform keeps fixed versions separately.
 */
export const DATASET_DATABASE: PartitionPluginDatabaseDeclaration = { deletion: { label: { key: "dataset.project-deletion.data" }, order: 30 }, version: 1,
  read_permission: "dataset:read", write_permission: "dataset:write", schema: DATASET_SCHEMA };

const ACTION_TEXT = {
  "dataset.artifacts.preview": ["dataset.cap.artifacts-preview.title", "dataset.cap.artifacts-preview.description"],
  "dataset.artifacts.pin": ["dataset.cap.artifacts-pin.title", "dataset.cap.artifacts-pin.description"],
  "dataset.artifacts.compare": ["dataset.cap.artifacts-compare.title", "dataset.cap.artifacts-compare.description"],
  "dataset.artifacts.continue": ["dataset.cap.artifacts-continue.title", "dataset.cap.artifacts-continue.description"],
  "dataset.list": ["dataset.cap.list.title", "dataset.cap.list.description"],
  "dataset.get": ["dataset.cap.get.title", "dataset.cap.get.description"],
  "dataset.create": ["dataset.cap.create.title", "dataset.cap.create.description"],
  "dataset.update": ["dataset.cap.update.title", "dataset.cap.update.description"],
  "dataset.delete": ["dataset.cap.delete.title", "dataset.cap.delete.description"],
  "dataset.columns.add": ["dataset.cap.columns-add.title", "dataset.cap.columns-add.description"],
  "dataset.columns.ai": ["dataset.cap.columns-ai.title", "dataset.cap.columns-ai.description"],
  "dataset.import": ["dataset.cap.import.title", "dataset.cap.import.description"],
  "dataset.export": ["dataset.cap.export.title", "dataset.cap.export.description"],
  "dataset.versions": ["dataset.cap.versions.title", "dataset.cap.versions.description"],
  "dataset.snapshot": ["dataset.cap.snapshot.title", "dataset.cap.snapshot.description"],
  "dataset.rollback": ["dataset.cap.rollback.title", "dataset.cap.rollback.description"],
  "dataset.promote": ["dataset.cap.promote.title", "dataset.cap.promote.description"],
  "dataset.search.entries": ["dataset.cap.search-entries.title", "dataset.cap.search-entries.description"],
  "dataset.subject.read": ["dataset.cap.subject-read.title", "dataset.cap.subject-read.description"],
  "dataset.files.entries": ["dataset.cap.files-entries.title", "dataset.cap.files-entries.description"],
  "dataset.files.content": ["dataset.cap.files-content.title", "dataset.cap.files-content.description"],
  "dataset.placement.export": ["dataset.cap.placement-export.title", "dataset.cap.placement-export.description"],
  "dataset.placement.put": ["dataset.cap.placement-put.title", "dataset.cap.placement-put.description"],
  "dataset.placement.remove": ["dataset.cap.placement-remove.title", "dataset.cap.placement-remove.description"],
  "dataset.content.list": ["dataset.cap.content-list.title", "dataset.cap.content-list.description"],
  "dataset.content.read": ["dataset.cap.content-read.title", "dataset.cap.content-read.description"],
  "dataset.content.receive": ["dataset.cap.content-receive.title", "dataset.cap.content-receive.description"],
  "dataset.content.create": ["dataset.cap.content-create.title", "dataset.cap.content-create.description"],
} as const;

const PERMISSION_REASONS = {
  "storage:private": { reason: "在这台电脑上保存当前项目的数据表与历史版本", key: "dataset.permission.storage-private.reason" },
  "artifact:write": { reason: "把数据表保存为成果库里的固定版本", key: "dataset.permission.artifact-write.reason" },
  "dataset:read": { reason: "查看当前项目的数据表、列、行与历史版本", key: "dataset.permission.dataset-read.reason" },
  "dataset:write": { reason: "新建、编辑、导入、删除数据表，以及保存或恢复历史版本", key: "dataset.permission.dataset-write.reason" },
  "model:invoke": { reason: "在你明确触发 AI 拟列名时调用已配置的文字模型", key: "dataset.permission.model-invoke.reason" },
} as const;

const syncError = definePluginSyncErrors("dataset", {
  "dataset.error.sync_record_invalid": "dataset.error.sync-record-invalid",
} as const);

export const datasetAggregates: readonly SyncAggregateDefinition[] = [{
  kind: "dataset",
  copy: {
    kind: `${DATASET_PLUGIN_ID}:dataset`,
    rebase(value, identity) {
      for (const saved of value.children.dataset_versions!) {
        const snapshot = JSON.parse(String(saved.snapshot_json));
        snapshot.id = value.record.id;
        snapshot.project_id = identity.targetProjectId;
        saved.snapshot_json = JSON.stringify(snapshot);
      }
    },
  },
  table: "datasets",
  columns: ["id", "title", "description", "status", "columns_json", "rows_json", "created_at", "updated_at"],
  children: [{ table: "dataset_versions", parent: "dataset_id", columns: ["id", "dataset_id", "note", "snapshot_json", "created_at"], orderBy: "created_at,id" }],
  versionColumn: "version",
  validate({ record: r, children }) {
    checkBase(r);
    checkTable(JSON.parse(String(r.columns_json)), JSON.parse(String(r.rows_json)));
    for (const v of children.dataset_versions!) {
      check(typeof v.note === "string" && typeof v.created_at === "string" && Number.isFinite(Date.parse(v.created_at)) && typeof v.snapshot_json === "string");
      const s = JSON.parse(v.snapshot_json);
      check(s && typeof s === "object" && !Array.isArray(s));
      check(Object.keys(s).sort().join(",") === "columns,created_at,description,id,project_id,rows,status,title,updated_at,version");
      check(s.id === r.id && typeof s.project_id === "string" && Number.isSafeInteger(s.version) && s.version > 0);
      checkBase(s);
      checkTable(s.columns, s.rows);
    }
  },
}];

function checkBase(r: SyncPortableRow) {
  for (const k of ["id", "title", "description"]) check(typeof r[k] === "string");
  check(String(r.id).trim().length > 0 && ["draft", "ready"].includes(String(r.status)));
  for (const k of ["created_at", "updated_at"]) check(typeof r[k] === "string" && Number.isFinite(Date.parse(r[k])));
}

function checkTable(columns: unknown, rows: unknown) {
  check(Array.isArray(columns) && Array.isArray(rows));
  const ids = new Set<string>(), rowIds = new Set<string>();
  // The merge stamps (packages/plugin-sdk item-merge) ride on every column and row.
  const stamped = (item: Record<string, unknown>, keys: readonly string[]) =>
    Object.keys(item).every(k => [...keys, "added_at_version", "changed_at_version"].includes(k))
    && keys.every(k => k in item)
    && ["added_at_version", "changed_at_version"].every(k => item[k] === undefined || (Number.isSafeInteger(item[k]) && Number(item[k]) >= 0));
  columns.forEach((c, i) => {
    check(c && stamped(c, ["id", "name", "order", "type"]) && typeof c.id === "string" && c.id.trim().length > 0 && !ids.has(c.id) && typeof c.name === "string" && c.name.trim().length > 0 && c.order === i + 1 && ["text", "number", "date"].includes(c.type));
    ids.add(c.id);
  });
  for (const r of rows) {
    check(r && stamped(r, ["cells", "id"]) && typeof r.id === "string" && r.id.trim().length > 0 && !rowIds.has(r.id));
    rowIds.add(r.id);
    check(r.cells && typeof r.cells === "object" && !Array.isArray(r.cells) && Object.keys(r.cells).length === ids.size && Object.entries(r.cells).every(([k, v]) => ids.has(k) && typeof v === "string"));
  }
}

function check(value: unknown): asserts value {
  if (!value) throw syncError("invalid", "dataset.error.sync_record_invalid");
}

const datasetSync: PluginSyncDeclaration = {
  protocol_version: 1,
  collections: [{
    id: "datasets", title: "数据表与保存版本", schema_version: 1, requires: [],
    // R8 owner catalog. These keys, projections and conflict rules describe this collection.
    adapter: { projection: "owner", conflict: "keep-both", availability: "active", local_copy: true, location: { surface: DATASET_PLUGIN_ID, project: true, record: 2 } },
    aggregates: syncAggregateDeclaration(datasetAggregates),
  }],
};

export const datasetManifest: PluginManifest = {
  prompts: datasetPrompts,
  plugin_uuid: DATASET_PLUGIN_ID,
  sync: datasetSync,
  name: "Dataset", name_text: { key: "dataset.directory.name" },
  summary: "Work with tables, import CSV, and restore earlier versions.", summary_text: { key: "dataset.directory.summary" },
  market: { category: "data" },
  publisher: { publisher_id: "molis" },
  entrypoints: [{ deployment: "local", entrypoint: "./index.mjs" }],
  permissions: localizeManifestPermissions([
    { permission: "storage:private", reason: "本机数据表库" },
    { permission: "artifact:write", reason: "把数据表存为成果" },
    ...DATASET_ACTION_PERMISSIONS.filter(permission => permission !== "artifact:write")
      .map(permission => ({ permission, reason: "数据表动作使用的读取、编辑或显式模型调用" })),
  ], PERMISSION_REASONS),
  actions: localizeManifestActions([...Object.values(datasetActions), ...Object.values(datasetContentActions)], ACTION_TEXT),
  databases: { partition: DATASET_DATABASE },
  routes: [
    { route_id: "dataset.list", method: "GET", path: "/datasets" },
    { route_id: "dataset.create", method: "POST", path: "/datasets", max_body_bytes: DATASET_TABLE_BODY_BYTES },
    { route_id: "dataset.get", method: "GET", path: "/datasets/:id" },
    { route_id: "dataset.update", method: "POST", path: "/datasets/:id", max_body_bytes: DATASET_TABLE_BODY_BYTES },
    { route_id: "dataset.delete", method: "POST", path: "/datasets/:id/delete", max_body_bytes: DATASET_BODY_BYTES },
    { route_id: "dataset.promote", method: "POST", path: "/datasets/:id/promote", max_body_bytes: DATASET_BODY_BYTES },
    { route_id: "dataset.generate", method: "POST", path: "/datasets/:id/generate-column", max_body_bytes: DATASET_BODY_BYTES },
    { route_id: "dataset.generate-ai", method: "POST", path: "/datasets/:id/generate-ai-column", max_body_bytes: DATASET_BODY_BYTES },
    { route_id: "dataset.import", method: "POST", path: "/datasets/:id/import-csv", max_body_bytes: DATASET_TABLE_BODY_BYTES },
    { route_id: "dataset.export", method: "GET", path: "/datasets/:id/export" },
    { route_id: "dataset.versions", method: "GET", path: "/datasets/:id/versions" },
    { route_id: "dataset.snapshot", method: "POST", path: "/datasets/:id/versions", max_body_bytes: DATASET_BODY_BYTES },
    { route_id: "dataset.rollback", method: "POST", path: "/datasets/:id/rollback", max_body_bytes: DATASET_BODY_BYTES },
  ],
  capabilities: { provides: [] },
  artifacts: {
    produces: [{ artifact_type_id: DATASET_ARTIFACT_TYPE_ID, schema_version: DATASET_ARTIFACT_SCHEMA_VERSION, title: "数据表", title_text: { key: "dataset.artifacts.type-title" },
      preview: { capability_id: "dataset.artifacts.preview" }, pin: { capability_id: "dataset.artifacts.pin" },
      compare: { capability_id: "dataset.artifacts.compare" } }],
    consumes: [],
  },
  push: { kinds: [{ kind: "dataset", pin_action: datasetActions.artifactPin.capability_id,
    preview_action: datasetActions.artifactPreview.capability_id, continue_action: datasetActions.artifactContinue.capability_id }] },
  ui: { locales: { default: "zh", available: ["zh", "en", "ja"], text_prefix: "dataset" },
    help: {
      default_topic: "page",
      topics: [{
        id: "page",
        title: { key: "dataset.help.title" },
        sections: [
          { id: "what", heading: { key: "common.help.section-what" }, body: { key: "dataset.help.what" } },
          { id: "examples", heading: { key: "common.help.section-examples" }, items: [{ key: "dataset.help.example-1" }, { key: "dataset.help.example-2" }] },
          { id: "scope", heading: { key: "common.help.section-scope" }, body: { key: "dataset.help.scope" } },
          { id: "advanced", heading: { key: "common.help.section-advanced" }, collapsible: true, summary: { key: "dataset.help.advanced-summary" }, body: { key: "dataset.help.advanced" } },
        ],
      }],
    },
    contributions: [DATASET_UI_CONTRIBUTION_ID],
    search_row: { selector: "[data-dataset-id]", id_dataset: "datasetId" },
    views: [
      { view_id: "directory", refresh: {}, slot: "navigator", title: "Dataset", contribution_id: DATASET_UI_CONTRIBUTION_ID, icon: "database", order: 58, group: "make", accepts_objects: true },
    ],
  },
};
