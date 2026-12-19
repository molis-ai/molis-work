import { datasetPrompts } from "./prompts.js";
import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { datasetSync } from './replication.js';
import {
  DATASET_ARTIFACT_SCHEMA_VERSION,
  DATASET_ARTIFACT_TYPE_ID,
  DATASET_PLUGIN_ID,
  DATASET_BODY_BYTES,
  DATASET_TABLE_BODY_BYTES,
} from "./contract.js";
import { DATASET_UI_CONTRIBUTION_ID } from "./ui.js";
import { datasetActions, datasetContentActions, DATASET_ACTION_PERMISSIONS } from "./actions.js";
import { localizeManifestActions, localizeManifestPermissions } from "@molis-ai/molis-work-plugin-sdk";
import { ACTION_TEXT, PERMISSION_REASONS } from "./action-text.js";
import { DATASET_DATABASE } from "./database.js";

export { DATASET_PLUGIN_ID };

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
      { view_id: "directory", refresh: {}, slot: "navigator", title: "Dataset", contribution_id: DATASET_UI_CONTRIBUTION_ID, icon: "database", hue: "green", order: 58, group: "make", accepts_objects: true },
    ],
  },
};
