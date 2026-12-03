import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { datasetSync } from './replication.js';
import {
  DATASET_ARTIFACT_SCHEMA_VERSION,
  DATASET_ARTIFACT_TYPE_ID,
  DATASET_PLUGIN_ID,
  DATASET_PROJECT_PLUGIN_ID,
} from "./contract.js";
import { DATASET_UI_CONTRIBUTION_ID } from "./ui.js";
import { datasetActions, datasetContentActions, DATASET_ACTION_PERMISSIONS } from "./actions.js";
import { localizeManifestActions, localizeManifestPermissions } from "@molis-ai/molis-work-plugin-sdk";
import { ACTION_TEXT, PERMISSION_REASONS } from "./action-text.js";
import { DATASET_DATABASE } from "./database.js";

export { DATASET_PLUGIN_ID, DATASET_PROJECT_PLUGIN_ID };

/**
 * The Host's HTTP body bounds for Dataset's project routes (B2 Q3: the 1 MB and 8 MB caps stay). Rows, columns and text have no bound
 * of their own; a request over these bytes is refused whole with the Host's too-large error, never cut. The routes that carry a whole
 * table (create and save) take the import's bound so most imported tables save as they are; a saved table is keyed JSON, so a file
 * of very narrow cells can grow past 8 MB after import and its save is then refused whole. The rest carry ids and a few words.
 * Chunked upload waits for the platform's binary primitive.
 */
const DATASET_BODY_BYTES = 1_000_000;
const DATASET_IMPORT_BODY_BYTES = 8_000_000;
const DATASET_TABLE_BODY_BYTES = DATASET_IMPORT_BODY_BYTES;

export const datasetManifest: PluginManifest = {
  plugin_uuid: DATASET_PLUGIN_ID,
  sync: datasetSync,
  version: "0.1.0",
  name: "Dataset",
  summary: "做表格，导入 CSV，可回到旧版。", summary_text: { key: "dataset.directory.summary" },
  kind: "native",
  publisher: { publisher_id: "molis", signature: "official-dataset-binding" },
  entrypoints: [{ deployment: "local", entrypoint: "./index.js" }],
  permissions: localizeManifestPermissions([
    { permission: "storage:private", reason: "本机数据表库" },
    { permission: "artifact:write", reason: "把数据表存为成果" },
    { permission: "artifact:read", reason: "给下一版编号、恢复没存完的固定版本时读回自己固定的数据表" },
    ...DATASET_ACTION_PERMISSIONS.filter(permission => permission !== "artifact:write" && permission !== "artifact:read")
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
    { route_id: "dataset.import", method: "POST", path: "/datasets/:id/import-csv", max_body_bytes: DATASET_IMPORT_BODY_BYTES },
    { route_id: "dataset.export", method: "GET", path: "/datasets/:id/export" },
    { route_id: "dataset.versions", method: "GET", path: "/datasets/:id/versions" },
    { route_id: "dataset.snapshot", method: "POST", path: "/datasets/:id/versions", max_body_bytes: DATASET_BODY_BYTES },
    { route_id: "dataset.rollback", method: "POST", path: "/datasets/:id/rollback", max_body_bytes: DATASET_BODY_BYTES },
  ],
  capabilities: { provides: [], consumes: [] },
  artifacts: {
    produces: [{ artifact_type_id: DATASET_ARTIFACT_TYPE_ID, schema_version: DATASET_ARTIFACT_SCHEMA_VERSION, title: "数据表", title_text: { key: "dataset.artifacts.type-title" },
      preview: { capability_id: "dataset.artifacts.preview", version: 1 }, pin: { capability_id: "dataset.artifacts.pin", version: 1 },
      compare: { capability_id: "dataset.artifacts.compare", version: 1 } }],
    consumes: [],
  },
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
    views: [
      { view_id: "directory", slot: "navigator", title: "Dataset", contribution_id: DATASET_UI_CONTRIBUTION_ID, icon: "database", hue: "green", order: 58, group: "make" },
    ],
  },
};
