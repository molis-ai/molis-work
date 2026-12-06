import { cogniaSearchSource } from "./search.js";
import { COGNIA_ACTIONS, COGNIA_ACTION_PERMISSIONS } from "./actions.js";
import { localizeManifestActions, localizeManifestPermissions } from "@molis-ai/molis-work-plugin-sdk";
import { ACTION_TEXT, PERMISSION_REASONS } from "./action-text.js";
import type { PluginManifest, PluginRouteDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin";
import { COGNIA_PLUGIN_ID } from "./types.js";
import { COGNIA_UI_CONTRIBUTION_ID } from "./ui.js";
import { cogniaSync } from "./replication.js";
import { COGNIA_DATABASE } from "./database.js";
const routes: PluginRouteDeclaration[] = [
  { route_id: "cognia.workspace", method: "GET", path: "/library", permission: "cognia:read" },
  { route_id: "cognia.material.read", method: "GET", path: "/library/materials/:id", permission: "cognia:read" },
  { route_id: "cognia.download", method: "GET", path: "/library/materials/:id/download", permission: "cognia:read" },
  { route_id: "cognia.drafts", method: "GET", path: "/library/drafts", permission: "cognia:read" },
  { route_id: "cognia.draft.read", method: "GET", path: "/library/drafts/:id", permission: "cognia:read" },
  ...[
    ["domain.create", "/domains"], ["domain.update", "/domains/:id/update"], ["domain.delete", "/domains/:id/delete"],
    ["source.update", "/sources/:id/update"], ["source.delete", "/sources/:id/delete"],
    ["material.create", "/materials"], ["material.update", "/materials/:id/update"], ["material.delete", "/materials/:id/delete"],
    ["commit", "/import/commit"], ["cancel", "/import/cancel"], ["ai", "/ai"], ["draft.save", "/drafts/:id/save"], ["draft.archive", "/drafts/:id/delete"],
  ].map(([name, path]): PluginRouteDeclaration => ({ route_id: `cognia.${name}`, method: "POST", path: `/library${path}`, permission: "cognia:write" })),
  { route_id: "cognia.preview", method: "POST", path: "/library/import/preview", permission: "cognia:write", max_body_bytes: 45_000_000 },
];
export const cogniaManifest: PluginManifest = { search: { sources: [cogniaSearchSource] }, sync:cogniaSync, plugin_uuid: COGNIA_PLUGIN_ID, version: "0.1.0", name: "Cognia", summary: "导入本地知识，带来源检索问答。", summary_text: { key: "cognia.directory.summary" }, kind: "native", publisher: { publisher_id: "molis", signature: "official-cognia-binding" }, entrypoints: [{ deployment: "local", entrypoint: "./index.js" }], actions: localizeManifestActions(COGNIA_ACTIONS, ACTION_TEXT), permissions: localizeManifestPermissions([...COGNIA_ACTION_PERMISSIONS.map(permission => ({ permission, reason: "使用 Cognia 知识库能力" })), { permission: "storage:private", reason: "在本地保存你的 Cognia 知识库、导入记录与待审草稿" }], PERMISSION_REASONS), capabilities: { provides: [], consumes: [] }, artifacts: { produces: [], consumes: [] }, databases: { partition: COGNIA_DATABASE }, routes, ui: { locales: { default: "zh", available: ["zh", "en", "ja"], text_prefix: "cognia" },
    help: {
      default_topic: "page",
      topics: [{
        id: "page",
        title: { key: "cognia.help.title" },
        sections: [
          { id: "what", heading: { key: "common.help.section-what" }, body: { key: "cognia.help.what" } },
          { id: "examples", heading: { key: "common.help.section-examples" }, items: [{ key: "cognia.help.example-1" }, { key: "cognia.help.example-2" }] },
          { id: "scope", heading: { key: "common.help.section-scope" }, body: { key: "cognia.help.scope" } },
          { id: "advanced", heading: { key: "common.help.section-advanced" }, collapsible: true, summary: { key: "cognia.help.advanced-summary" }, body: { key: "cognia.help.advanced" } },
        ],
      }],
    }, contributions: [COGNIA_UI_CONTRIBUTION_ID], views: [{ view_id: "cognia", slot: "navigator", title: "Cognia", contribution_id: COGNIA_UI_CONTRIBUTION_ID, icon: "book", hue: "blue", order: 36, group: "personal" }] } };
