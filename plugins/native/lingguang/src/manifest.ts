import { sparkPublication } from "./publication.js";
import { lingguangPrompts } from "./prompts.js";
import { LINGGUANG_ACTIONS, LINGGUANG_ACTION_PERMISSIONS } from "./actions.js";
import { localizeManifestActions, localizeManifestPermissions } from "@molis-ai/molis-work-plugin-sdk";
import { ACTION_TEXT, PERMISSION_REASONS } from "./action-text.js";
import { lingguangContentActions } from "./content-actions.js";
import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { LINGGUANG_PLUGIN_ID } from "./contract.js";
import { LINGGUANG_UI_CONTRIBUTION_ID } from "./ui.js";
import { lingguangSync } from './replication.js';
import { LINGGUANG_DATABASE } from "./database.js";

export { LINGGUANG_PLUGIN_ID };

const MATERIAL_BYTES = 36_000_000;
const BODY_BYTES = 1_000_000;
/** A spark's body has no length of its own (B2 L1): saving it takes as many bytes as reading a material can give it, so a long reading is kept, not refused after it was read. */
const SPARK_BYTES = MATERIAL_BYTES;

export const lingguangManifest: PluginManifest = {
  prompts: lingguangPrompts,
  plugin_uuid: LINGGUANG_PLUGIN_ID,
  sync: lingguangSync,
  name: "灵光",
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
      { view_id: "island", refresh: { revalidate_on_visible: true }, slot: "island", title: "灵光", title_text: { key: "lingguang.directory.view-island" }, contribution_id: LINGGUANG_UI_CONTRIBUTION_ID, icon: "idea", hue: "yellow", order: 10, group: "personal" },
      { view_id: "side", refresh: { revalidate_on_visible: true }, slot: "side", title: "灵光", title_text: { key: "lingguang.directory.view-side" }, contribution_id: LINGGUANG_UI_CONTRIBUTION_ID, icon: "idea", order: 10 },
    ],
  },
};
