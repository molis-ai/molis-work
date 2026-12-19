import { workflowPublication } from "./publication.js";
import { workflowsPrompts } from "./prompts.js";
import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { WORKFLOWS_PLUGIN_ID } from "./model.js";
import { WORKFLOWS_UI_CONTRIBUTION_ID } from "./ui.js";
import { WORKFLOWS_ACTIONS } from "./actions.js";
import { localizeManifestActions } from "@molis-ai/molis-work-plugin-sdk";
import { ACTION_TEXT } from "./manifest-action-text.js";
import { workflowsSync } from "./replication.js";
import { WORKFLOWS_DATABASE } from "./database.js";


/** The largest body any Workflows route reads: the same 400 000 bytes the Host's own route gave them. */
const WORKFLOWS_BODY_BYTES = 400_000;

export const workflowsManifest: PluginManifest = {
  prompts: workflowsPrompts,
  plugin_uuid: WORKFLOWS_PLUGIN_ID,
  sync: workflowsSync,
  name: "工作流程",
  name_text: { key: "workflows.directory.name" },
  summary: "Connect plugins into a workflow and complete one step at a time.", summary_text: { key: "workflows.directory.summary" },
  market: { category: "automate" },
  publisher: { publisher_id: "molis" },
  entrypoints: [{ deployment: "local", entrypoint: "./index.mjs" }],
  permissions: [
    { permission: "artifact:write", reason: "将所选内容固定为可发布的版本", reason_text: { key: "workflows.permission.artifact-write.reason" } },
    { permission: "storage:private", reason: "在本机保存工作流程和每次运行的进度", reason_text: { key: "workflows.permission.storage-private.reason" } },
    { permission: "workflows:read", reason: "读取工作流程和每次运行的进度", reason_text: { key: "workflows.permission.workflows-read.reason" } },
    { permission: "workflows:write", reason: "编辑流程、开始运行并把内容交接到下一站", reason_text: { key: "workflows.permission.workflows-write.reason" } },
    { permission: "actions:delegate", reason: "按你的权限调用每一站的内容读写、动作步骤和判断规则", reason_text: { key: "workflows.permission.actions-delegate.reason" } },
    // Decision 87 A2 / U-01: Feed items may come from connected private external accounts, so reading Feed stations requires an explicit
    // `feed:read` declaration on any delegating plugin rather than passing via `scope_default`.
    { permission: "feed:read", reason: "工作流程以 Feed 作为起点时读取消息内容", reason_text: { key: "workflows.permission.feed-read.reason" } },
    { permission: "model:invoke", reason: "在流程交接时调用模型整理内容", reason_text: { key: "workflows.permission.model-invoke.reason" } },
  ],
  // Each handoff is reported to the work records as this installation (specs/observation-collection/design.md §4「工作流」).
  capabilities: { provides: [] },
  actions: localizeManifestActions(WORKFLOWS_ACTIONS, ACTION_TEXT),
  databases: { partition: WORKFLOWS_DATABASE },
  routes: [
    { route_id: "workflows.list", method: "GET", path: "/workflows" },
    { route_id: "workflows.create", method: "POST", path: "/workflows", max_body_bytes: WORKFLOWS_BODY_BYTES },
    { route_id: "workflows.judgments", method: "GET", path: "/workflows/judgments" },
    { route_id: "workflows.step_actions", method: "GET", path: "/workflows/steps/actions" },
    { route_id: "workflows.station_items", method: "GET", path: "/workflows/stations/:plugin/items" },
    { route_id: "workflows.instance_get", method: "GET", path: "/workflows/instances/:id" },
    { route_id: "workflows.instance_preview", method: "POST", path: "/workflows/instances/:id/preview", max_body_bytes: WORKFLOWS_BODY_BYTES },
    { route_id: "workflows.instance_continue", method: "POST", path: "/workflows/instances/:id/continue", max_body_bytes: WORKFLOWS_BODY_BYTES },
    { route_id: "workflows.instance_stop", method: "POST", path: "/workflows/instances/:id/stop", max_body_bytes: WORKFLOWS_BODY_BYTES },
    { route_id: "workflows.instance_retry", method: "POST", path: "/workflows/instances/:id/retry", max_body_bytes: WORKFLOWS_BODY_BYTES },
    { route_id: "workflows.instance_undo_step", method: "POST", path: "/workflows/instances/:id/undo-step", max_body_bytes: WORKFLOWS_BODY_BYTES },
    { route_id: "workflows.get", method: "GET", path: "/workflows/:id" },
    { route_id: "workflows.instances", method: "GET", path: "/workflows/:id/instances" },
    { route_id: "workflows.update", method: "POST", path: "/workflows/:id", max_body_bytes: WORKFLOWS_BODY_BYTES },
    { route_id: "workflows.delete", method: "POST", path: "/workflows/:id/delete", max_body_bytes: WORKFLOWS_BODY_BYTES },
    { route_id: "workflows.instance_start", method: "POST", path: "/workflows/:id/instances", max_body_bytes: WORKFLOWS_BODY_BYTES },
  ],
  artifacts: { produces: [workflowPublication.produces], consumes: [] },
  push: { kinds: [workflowPublication.push] },
  observation: {
    coverage: [
      { fact: `${WORKFLOWS_PLUGIN_ID}.step`, entries: ["plugin"], state: "complete", record_kind: "flow" },
    ],
  },
  ui: { locales: { default: "zh", available: ["zh", "en", "ja"], text_prefix: "workflows" },
    // A workflow's row in the list: ⌘/Ctrl-click or the middle button opens it in a tab of its own (UXP-17).
    record_row: { selector: "button[data-wf-open]", id_dataset: "wfOpen" },
    help: {
      default_topic: "page",
      topics: [{
        id: "page",
        title: { key: "workflows.help.title" },
        sections: [
          { id: "what", heading: { key: "common.help.section-what" }, body: { key: "workflows.help.what" } },
          { id: "examples", heading: { key: "common.help.section-examples" }, items: [{ key: "workflows.help.example-1" }, { key: "workflows.help.example-2" }] },
          { id: "scope", heading: { key: "common.help.section-scope" }, body: { key: "workflows.help.scope" } },
          { id: "advanced", heading: { key: "common.help.section-advanced" }, collapsible: true, summary: { key: "workflows.help.advanced-summary" }, body: { key: "workflows.help.advanced" } },
        ],
      }],
    },
    contributions: [WORKFLOWS_UI_CONTRIBUTION_ID],
    views: [
      { view_id: "directory", slot: "navigator", title: "工作流程", title_text: { key: "workflows.directory.view-directory" }, contribution_id: WORKFLOWS_UI_CONTRIBUTION_ID, icon: "workflow", hue: "orange", order: 24, group: "advance", accepts_objects: true },
    ],
  },
};
