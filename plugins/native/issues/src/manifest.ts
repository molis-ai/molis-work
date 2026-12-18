import { issuesPrompts } from "./prompts.js";
import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { ISSUES_PLUGIN_ID, ISSUES_ACTIONS } from "./actions.js";
import { localizeManifestActions, skillBodyPath } from "@molis-ai/molis-work-plugin-sdk";
import { ACTION_TEXT } from "./manifest-action-text.js";
import { issuesSkills } from "./skills.js";
import { ISSUES_DATABASE } from "./database.js";
import { ISSUE_BODY_BYTES } from "./images.js";
import { issuesSync } from './replication.js';

export { ISSUES_PLUGIN_ID };
export const ISSUES_UI_CONTRIBUTION_ID = "io.molis.work.native.issues.ui.v1";
export const issuesManifest: PluginManifest = {
  prompts: issuesPrompts,
  plugin_uuid: ISSUES_PLUGIN_ID, name: "Issue", name_text: { key: "issues.directory.name" }, summary: "Record, review, and organize the person’s own issues.", summary_text: { key: "issues.directory.summary" },
  market: { category: "plan" },
  publisher: { publisher_id: "molis" }, entrypoints: [{ deployment: "local", entrypoint: "./index.mjs" }],
  permissions: [
    { permission: "issues:read", reason: "查看你的个人问题记录", reason_text: { key: "issues.permission.issues-read.reason" } },
    { permission: "issues:write", reason: "记录、编辑和删除你的个人问题", reason_text: { key: "issues.permission.issues-write.reason" } },
    { permission: "storage:private", reason: "在本机个人空间里保存你的问题记录", reason_text: { key: "issues.permission.storage-private.reason" } },
    { permission: "model:invoke", reason: "在你触发时，帮录入或整理的问题起标题并判断类型", reason_text: { key: "issues.permission.model-invoke.reason" } },
  ],
  capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] }, actions: localizeManifestActions(ISSUES_ACTIONS, ACTION_TEXT),
  methods: issuesSkills.map(({ body: _body, ...method }) => ({ ...method, tools: [...method.tools], body: skillBodyPath(method.skill_id) })),
  // Each partition's own library (specs/unified-partition-plugins §4.2, batch 108): the personal space's, or a project's where it is enabled.
  databases: { partition: ISSUES_DATABASE },
  sync: issuesSync,
  routes: [
    { route_id: "issues.prepare", method: "POST", path: "/prepare", permission: "issues:write", max_body_bytes: ISSUE_BODY_BYTES },
    { route_id: "issues.cancel_capture", method: "POST", path: "/cancel-capture", permission: "issues:write" },
    { route_id: "issues.name_draft", method: "POST", path: "/name-draft", permission: "issues:write", max_body_bytes: ISSUE_BODY_BYTES },
    { route_id: "issues.suggest_name", method: "POST", path: "/suggest-name", permission: "issues:read", max_body_bytes: ISSUE_BODY_BYTES },
    { route_id: "issues.capture", method: "POST", path: "/capture", permission: "issues:write", max_body_bytes: ISSUE_BODY_BYTES },
    { route_id: "issues.discard", method: "POST", path: "/discard", permission: "issues:write" },
    { route_id: "issues.list", method: "GET", path: "/list", permission: "issues:read" },
    { route_id: "issues.read", method: "GET", path: "/read", permission: "issues:read" },
    { route_id: "issues.create", method: "POST", path: "/create", permission: "issues:write", max_body_bytes: ISSUE_BODY_BYTES },
    { route_id: "issues.update", method: "POST", path: "/update", permission: "issues:write", max_body_bytes: ISSUE_BODY_BYTES },
    { route_id: "issues.delete", method: "POST", path: "/delete", permission: "issues:write" },
  ],
  ui: { locales: { default: "zh", available: ["zh", "en", "ja"], text_prefix: "issues" },
    help: {
      default_topic: "page",
      topics: [{
        id: "page",
        title: { key: "issues.help.title" },
        sections: [
          { id: "what", heading: { key: "common.help.section-what" }, body: { key: "issues.help.what" } },
          { id: "examples", heading: { key: "common.help.section-examples" }, items: [{ key: "issues.help.example-1" }, { key: "issues.help.example-2" }] },
          { id: "scope", heading: { key: "common.help.section-scope" }, body: { key: "issues.help.scope" } },
          { id: "advanced", heading: { key: "common.help.section-advanced" }, collapsible: true, summary: { key: "issues.help.advanced-summary" }, body: { key: "issues.help.advanced" } },
        ],
      }],
    },
    // A saved record's row: a search hit lands on it, and ⌘/Ctrl- or middle-click opens it as its own tab. A capture still on its way
    // has a row too, but it is not a record yet and opens only in the page that holds it.
    search_row: { selector: "[data-issue-id][data-issue-saved]", id_dataset: "issueId" }, contributions: [ISSUES_UI_CONTRIBUTION_ID], views: [
    { view_id: "directory", slot: "navigator", title: "Issue", contribution_id: ISSUES_UI_CONTRIBUTION_ID, icon: "circle-alert", order: 56 },
    // One record opens in a tab of its own (`molis-work:select-item`, answered by the page's detail; PTG-06, UXP-17).
    { view_id: "issues", slot: "stage", title: "Issue", contribution_id: ISSUES_UI_CONTRIBUTION_ID, accepts_objects: true, refresh: { revalidate_on_visible: true } },
    { view_id: "capture", slot: "side", title: "Issue", contribution_id: ISSUES_UI_CONTRIBUTION_ID, icon: "circle-alert", keys: "Mod+Shift+I", refresh: { revalidate_on_visible: true } },
  ] },
};
