import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import {
  PPT_ARTIFACT_SCHEMA_VERSION,
  PPT_ARTIFACT_TYPE_ID,
  PPT_PLUGIN_ID,
  PPT_PROJECT_PLUGIN_ID,
} from "./contract.js";
import { PPT_UI_CONTRIBUTION_ID } from "./ui.js";
import { pptActions, PPT_ACTION_PERMISSIONS } from "./actions.js";
import { localizeManifestActions, localizeManifestPermissions } from "@molis-ai/molis-work-plugin-sdk";
import { ACTION_TEXT, PERMISSION_REASONS } from "./action-text.js";
import { pptContentActions } from "./content-actions.js";
import { pptSync } from "./replication.js";
import { PPT_DATABASE } from "./database.js";

export { PPT_PLUGIN_ID, PPT_PROJECT_PLUGIN_ID };

const PPT_BODY_BYTES = 1_000_000;

export const pptManifest: PluginManifest = {
  schema_version: /* @version manifest.schema */ 1,
  host_api_version: /* @version host.api */ 1,
  plugin_id: PPT_PLUGIN_ID,
  sync: pptSync,
  version: /* @version product.release */ "0.1.0",
  name: "PPT",
  summary: "写大纲，放映或导出 PowerPoint。", summary_text: { key: "ppt.directory.summary" },
  kind: "native",
  publisher: { publisher_id: "molis", signature: "official-ppt-binding" },
  entrypoints: [{ deployment: "local", entrypoint: "./index.js" }],
  actions: localizeManifestActions([...Object.values(pptActions), ...Object.values(pptContentActions)], ACTION_TEXT),
  databases: { partition: PPT_DATABASE },
  routes: [
    { route_id: "ppt.list", method: "GET", path: "/ppt" },
    { route_id: "ppt.outline_pages", method: "GET", path: "/ppt/outline-pages" },
    { route_id: "ppt.create", method: "POST", path: "/ppt", max_body_bytes: PPT_BODY_BYTES },
    { route_id: "ppt.get", method: "GET", path: "/ppt/:id" },
    { route_id: "ppt.update", method: "POST", path: "/ppt/:id", max_body_bytes: PPT_BODY_BYTES },
    { route_id: "ppt.delete", method: "POST", path: "/ppt/:id/delete", max_body_bytes: PPT_BODY_BYTES },
    { route_id: "ppt.export", method: "GET", path: "/ppt/:id/export" },
    { route_id: "ppt.pptx", method: "GET", path: "/ppt/:id/pptx" },
    { route_id: "ppt.promote", method: "POST", path: "/ppt/:id/promote", max_body_bytes: PPT_BODY_BYTES },
    { route_id: "ppt.outline", method: "POST", path: "/ppt/:id/outline", max_body_bytes: PPT_BODY_BYTES },
    { route_id: "ppt.outline_ai", method: "POST", path: "/ppt/:id/outline-ai", max_body_bytes: PPT_BODY_BYTES },
  ],
  permissions: localizeManifestPermissions([
    ...PPT_ACTION_PERMISSIONS.filter(permission => permission !== "artifact:write").map(permission => ({ permission, required: permission !== "model:invoke",
      reason: permission === "model:invoke" ? "让模型把文字整理成大纲（显式调用）" : "演示稿动作" })),
    { permission: "actions:delegate", required: true, reason: "从项目里已安装的文档插件读取文字来生成大纲" },
    { permission: "storage:private", required: true, reason: "本机演示稿库" },
    { permission: "artifact:write", required: true, reason: "把演示稿存为成果" },
    { permission: "artifact:read", required: true, reason: "给下一版编号、恢复没存完的固定版本时读回自己固定的演示稿" },
  ], PERMISSION_REASONS),
  capabilities: { provides: [], consumes: [] },
  artifacts: {
    produces: [{ artifact_type_id: PPT_ARTIFACT_TYPE_ID, schema_version: PPT_ARTIFACT_SCHEMA_VERSION, title: "演示稿", title_text: { key: "ppt.artifacts.type-title" }, searchable_fields: ["bullets"],
      preview: { capability_id: "ppt.artifacts.preview", version: /* @version action.ppt.artifacts.preview */ 1 }, pin: { capability_id: "ppt.artifacts.pin", version: /* @version action.ppt.artifacts.pin */ 1 },
      compare: { capability_id: "ppt.artifacts.compare", version: /* @version action.ppt.artifacts.compare */ 1 } }],
    consumes: [],
  },
  ui: { locales: { default: "zh", available: ["zh", "en", "ja"] },
    help: {
      default_topic: "page",
      topics: [{
        id: "page",
        title: { key: "ppt.help.title" },
        sections: [
          { id: "what", heading: { key: "common.help.section-what" }, body: { key: "ppt.help.what" } },
          { id: "examples", heading: { key: "common.help.section-examples" }, items: [{ key: "ppt.help.example-1" }, { key: "ppt.help.example-2" }] },
          { id: "scope", heading: { key: "common.help.section-scope" }, body: { key: "ppt.help.scope" } },
          { id: "advanced", heading: { key: "common.help.section-advanced" }, collapsible: true, summary: { key: "ppt.help.advanced-summary" }, body: { key: "ppt.help.advanced" } },
        ],
      }],
    },
    contributions: [PPT_UI_CONTRIBUTION_ID],
    views: [
      { view_id: "directory", slot: "navigator", title: "PPT", contribution_id: PPT_UI_CONTRIBUTION_ID, icon: "presentation", hue: "red", order: 59, group: "make" },
    ],
  },
};
