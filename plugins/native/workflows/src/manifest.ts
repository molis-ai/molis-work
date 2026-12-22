import type { PromptDeclaration } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { WORKFLOWS_PLUGIN_ID, workflowPublication } from "./model.js";
import { WORKFLOWS_UI_CONTRIBUTION_ID } from "./ui.js";
import { WORKFLOWS_ACTIONS } from "./actions.js";
import { localizeManifestActions } from "@molis-ai/molis-work-plugin-sdk";
import { workflowsSync } from "./replication.js";
import { WORKFLOWS_DATABASE } from "./store.js";

/** Everything Workflows tells a model, as its Manifest declares it. Each body is `prompts/<prompt_id>.md`. */
export const workflowsPrompts: readonly PromptDeclaration[] = [
  // One AI handoff between two steps of a workflow. The steps, this link's requirements and the handed content are the data.
  { prompt_id: "workflows.ai-handoff", kind: "instruction", class: "editable", reply_language: "follow",
    title: { key: "workflows.agent-prompt.workflows-ai-handoff.title" }, purpose: { key: "workflows.agent-prompt.workflows-ai-handoff.purpose" },
    used_by: [{ key: "workflows.agent-prompt.workflows-ai-handoff.used-by-1" }] },
];

const ACTION_TEXT = {
  "workflows.definition.pin": ["workflows.definition.artifact.pin.title", "workflows.definition.artifact.pin.description"],
  "workflows.definition.preview": ["workflows.definition.artifact.preview.title", "workflows.definition.artifact.preview.description"],
  "workflows.definition.compare": ["workflows.definition.artifact.compare.title", "workflows.definition.artifact.compare.description"],
  "workflows.definition.continue": ["workflows.definition.artifact.continue.title", "workflows.definition.artifact.continue.description"],
  "workflows.list": ["workflows.actions.list.title", "workflows.actions.list.description"],
  "workflows.get": ["workflows.actions.get.title", "workflows.actions.get.description"],
  "workflows.instances.list": ["workflows.actions.instances-list.title", "workflows.actions.instances-list.description"],
  "workflows.create": ["workflows.actions.create.title", "workflows.actions.create.description"],
  "workflows.update": ["workflows.actions.update.title", "workflows.actions.update.description"],
  "workflows.delete": ["workflows.actions.delete.title", "workflows.actions.delete.description"],
  "workflows.stations.items": ["workflows.actions.stations-items.title", "workflows.actions.stations-items.description"],
  "workflows.instances.start": ["workflows.actions.instances-start.title", "workflows.actions.instances-start.description"],
  "workflows.instances.get": ["workflows.actions.instances-get.title", "workflows.actions.instances-get.description"],
  "workflows.instances.preview": ["workflows.actions.instances-preview.title", "workflows.actions.instances-preview.description"],
  "workflows.instances.continue": ["workflows.actions.instances-continue.title", "workflows.actions.instances-continue.description"],
  "workflows.steps.actions": ["workflows.actions.steps-actions.title", "workflows.actions.steps-actions.description"],
  "workflows.judgments.list": ["workflows.actions.judgments-list.title", "workflows.actions.judgments-list.description"],
  "workflows.usages": ["workflows.actions.usages.title", "workflows.actions.usages.description"],
  "workflows.instances.stop": ["workflows.actions.instances-stop.title", "workflows.actions.instances-stop.description"],
  "workflows.instances.retry": ["workflows.actions.instances-retry.title", "workflows.actions.instances-retry.description"],
  "workflows.runs.undo-step": ["workflows.actions.runs-undo-step.title", "workflows.actions.runs-undo-step.description"],
  "workflows.search.entries": ["workflows.actions.search-entries.title", "workflows.actions.search-entries.description"],
  "workflows.subject.read": ["workflows.actions.subject-read.title", "workflows.actions.subject-read.description"],
} as const;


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
      { view_id: "directory", slot: "navigator", title: "工作流程", title_text: { key: "workflows.directory.view-directory" }, contribution_id: WORKFLOWS_UI_CONTRIBUTION_ID, icon: "workflow", order: 24, group: "advance", accepts_objects: true },
    ],
  },
};
