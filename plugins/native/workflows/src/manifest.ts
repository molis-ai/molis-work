import type { PromptDeclaration } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { WORKFLOWS_PLUGIN_ID } from "./errors.js";
import { WORKFLOWS_UI_CONTRIBUTION_ID } from "./ui.js";
import { WORKFLOWS_ACTIONS, workflowPublication } from "./actions.js";
import { CARRIED_SCHEMA, CARRIED_TYPE } from "./carried.js";
import { localizeManifestActions } from "@molis-ai/molis-work-plugin-sdk";
import { workflowsPresentation } from "./presentation.js";
import { workflowsSync } from "./replication.js";
import { WORKFLOWS_DATABASE } from "./store.js";

/** Everything Workflows tells a model, as its Manifest declares it. Each body is `prompts/<prompt_id>.md`. */
export const workflowsPrompts: readonly PromptDeclaration[] = [
  // What an AI step of a workflow writes. The person's own request and what earlier steps handed on are the data.
  { prompt_id: "workflows.write", kind: "instruction", class: "editable", reply_language: "follow",
    title: { key: "workflows.agent-prompt.workflows-write.title" }, purpose: { key: "workflows.agent-prompt.workflows-write.purpose" },
    used_by: [{ key: "workflows.agent-prompt.workflows-write.used-by-1" }] },
];

const ACTION_TEXT = {
  "workflows.definition.pin": ["workflows.definition.artifact.pin.title", "workflows.definition.artifact.pin.description"],
  "workflows.definition.preview": ["workflows.definition.artifact.preview.title", "workflows.definition.artifact.preview.description"],
  "workflows.definition.compare": ["workflows.definition.artifact.compare.title", "workflows.definition.artifact.compare.description"],
  "workflows.definition.continue": ["workflows.definition.artifact.continue.title", "workflows.definition.artifact.continue.description"],
  "workflows.list": ["workflows.actions.list.title", "workflows.actions.list.description"],
  "workflows.get": ["workflows.actions.get.title", "workflows.actions.get.description"],
  "workflows.create": ["workflows.actions.create.title", "workflows.actions.create.description"],
  "workflows.update": ["workflows.actions.update.title", "workflows.actions.update.description"],
  "workflows.restore": ["workflows.actions.restore.title", "workflows.actions.restore.description"],
  "workflows.delete": ["workflows.actions.delete.title", "workflows.actions.delete.description"],
  "workflows.abilities.list": ["workflows.actions.abilities-list.title", "workflows.actions.abilities-list.description"],
  "workflows.objects.list": ["workflows.actions.objects-list.title", "workflows.actions.objects-list.description"],
  "workflows.judgments.list": ["workflows.actions.judgments-list.title", "workflows.actions.judgments-list.description"],
  "workflows.runs.list": ["workflows.actions.runs-list.title", "workflows.actions.runs-list.description"],
  "workflows.runs.get": ["workflows.actions.runs-get.title", "workflows.actions.runs-get.description"],
  "workflows.runs.start": ["workflows.actions.runs-start.title", "workflows.actions.runs-start.description"],
  "workflows.runs.answer": ["workflows.actions.runs-answer.title", "workflows.actions.runs-answer.description"],
  "workflows.runs.item": ["workflows.actions.runs-item.title", "workflows.actions.runs-item.description"],
  "workflows.runs.send": ["workflows.actions.runs-send.title", "workflows.actions.runs-send.description"],
  "workflows.runs.send-review": ["workflows.actions.runs-send-review.title", "workflows.actions.runs-send-review.description"],
  "workflows.runs.stop": ["workflows.actions.runs-stop.title", "workflows.actions.runs-stop.description"],
  "workflows.runs.undo-step": ["workflows.actions.runs-undo-step.title", "workflows.actions.runs-undo-step.description"],
  "workflows.auto.look": ["workflows.actions.auto-look.title", "workflows.actions.auto-look.description"],
  "workflows.auto.review": ["workflows.actions.auto-review.title", "workflows.actions.auto-review.description"],
  "workflows.auto.open": ["workflows.actions.auto-open.title", "workflows.actions.auto-open.description"],
  "workflows.auto.close": ["workflows.actions.auto-close.title", "workflows.actions.auto-close.description"],
  "workflows.auto.running": ["workflows.actions.auto-running.title", "workflows.actions.auto-running.description"],
  "workflows.auto.wake": ["workflows.actions.auto-wake.title", "workflows.actions.auto-wake.description"],
  "workflows.runs.begin": ["workflows.actions.runs-begin.title", "workflows.actions.runs-begin.description"],
  "workflows.runs.carry-on": ["workflows.actions.runs-carry-on.title", "workflows.actions.runs-carry-on.description"],
  "workflows.carried.offer": ["workflows.actions.carried-offer.title", "workflows.actions.carried-offer.description"],
  "workflows.carried.adopt": ["workflows.actions.carried-adopt.title", "workflows.actions.carried-adopt.description"],
  "workflows.carried.read": ["workflows.actions.carried-read.title", "workflows.actions.carried-read.description"],
  "workflows.carried.revert": ["workflows.actions.carried-revert.title", "workflows.actions.carried-revert.description"],
  "workflows.usages": ["workflows.actions.usages.title", "workflows.actions.usages.description"],
  "workflows.search.entries": ["workflows.actions.search-entries.title", "workflows.actions.search-entries.description"],
  "workflows.presentation.values": ["workflows.actions.presentation-values.title", "workflows.actions.presentation-values.description"],
  "workflows.subject.read": ["workflows.actions.subject-read.title", "workflows.actions.subject-read.description"],
} as const;


/** The largest body any Workflows route reads: the same 400 000 bytes the Host's own route gave them. */
const WORKFLOWS_BODY_BYTES = 400_000;

/** Looks after what is turned on, each time the plugin starts. */
export const WORKFLOWS_RECHECK_JOB = "workflows-recheck";

export const workflowsManifest: PluginManifest = {
  prompts: workflowsPrompts,
  plugin_uuid: WORKFLOWS_PLUGIN_ID,
  sync: workflowsSync,
  name: "工作流",
  name_text: { key: "workflows.directory.name" },
  summary: "Combine plugin actions, AI steps, and conditions. Run the workflow manually, on a schedule, or when a selected item changes.", summary_text: { key: "workflows.directory.summary" },
  market: { category: "automate" },
  publisher: { publisher_id: "molis" },
  entrypoints: [{ deployment: "local", entrypoint: "./index.mjs" }],
  permissions: [
    { permission: "artifact:write", reason: "将所选内容保存为「成果」中的固定版本", reason_text: { key: "workflows.permission.artifact-write.reason" } },
    { permission: "storage:private", reason: "在这台电脑上保存工作流及历次运行记录", reason_text: { key: "workflows.permission.storage-private.reason" } },
    { permission: "workflows:read", reason: "读取当前空间的工作流及运行进度", reason_text: { key: "workflows.permission.workflows-read.reason" } },
    { permission: "workflows:write", reason: "创建、修改或删除工作流，启动、继续或停止运行。", reason_text: { key: "workflows.permission.workflows-write.reason" } },
    { permission: "actions:delegate", reason: "使用本次运行获准的权限执行步骤和判断规则。自动运行只执行你已授权的操作。", reason_text: { key: "workflows.permission.actions-delegate.reason" } },
    // Decision 87 A2 / U-01: Feed items may come from connected private external accounts, so reading Feed stations requires an explicit
    // `feed:read` declaration on any delegating plugin rather than passing via `scope_default`.
    { permission: "feed:read", reason: "在工作流读取「订阅」内容时访问相关消息", reason_text: { key: "workflows.permission.feed-read.reason" } },
    { permission: "model:invoke", reason: "在 AI 处理步骤中调用已配置的文字模型生成内容", reason_text: { key: "workflows.permission.model-invoke.reason" } },
    { permission: "agent:run", reason: "让助理或所选角色在对话中使用工具执行步骤", reason_text: { key: "workflows.permission.agent-run.reason" } },
    { permission: "workspace:read", reason: "允许工作流步骤读取当前项目文件夹中的文件。", reason_text: { key: "workflows.permission.workspace-read.reason" } },
    { permission: "sessions:history", reason: "允许工作流步骤查阅来自其他 AI 工具、已归入当前项目的对话原文。", reason_text: { key: "workflows.permission.sessions-history.reason" } },
    { permission: "notifications:write", reason: "当自动运行的工作流等待处理、意外中断或自动运行关闭时发送通知", reason_text: { key: "workflows.permission.notifications-write.reason" } },
    { permission: "connections:use", reason: "读取你已连接账号中的内容（例如查找邮件）", reason_text: { key: "workflows.permission.connections-use.reason" } },
  ],
  // Each step is reported to the work records as this installation (specs/observation-collection/design.md §4「工作流」).
  capabilities: { provides: [] },
  actions: localizeManifestActions(WORKFLOWS_ACTIONS, ACTION_TEXT),
  // A workflow goes along with a saved setup, and comes in with one or with a scene package.
  adopts: [{ type: CARRIED_TYPE, title: { key: "workflows.directory.name" }, schema: CARRIED_SCHEMA, adopt: { capability_id: "workflows.carried.adopt" }, read: { capability_id: "workflows.carried.read" },
    revert: { capability_id: "workflows.carried.revert" }, offer: { capability_id: "workflows.carried.offer" } }],
  databases: { partition: WORKFLOWS_DATABASE },
  routes: [
    { route_id: "workflows.list", method: "GET", path: "/workflows" },
    { route_id: "workflows.create", method: "POST", path: "/workflows", max_body_bytes: WORKFLOWS_BODY_BYTES },
    { route_id: "workflows.judgments", method: "GET", path: "/workflows/judgments" },
    { route_id: "workflows.abilities", method: "GET", path: "/workflows/abilities" },
    { route_id: "workflows.objects", method: "POST", path: "/workflows/objects", max_body_bytes: WORKFLOWS_BODY_BYTES },
    { route_id: "workflows.run_get", method: "GET", path: "/workflows/runs/:id" },
    { route_id: "workflows.run_answer", method: "POST", path: "/workflows/runs/:id/answer", max_body_bytes: WORKFLOWS_BODY_BYTES },
    { route_id: "workflows.run_item", method: "POST", path: "/workflows/runs/:id/item", max_body_bytes: WORKFLOWS_BODY_BYTES },
    { route_id: "workflows.run_stop", method: "POST", path: "/workflows/runs/:id/stop", max_body_bytes: WORKFLOWS_BODY_BYTES },
    { route_id: "workflows.run_undo_step", method: "POST", path: "/workflows/runs/:id/undo-step", max_body_bytes: WORKFLOWS_BODY_BYTES },
    { route_id: "workflows.get", method: "GET", path: "/workflows/:id" },
    { route_id: "workflows.runs", method: "GET", path: "/workflows/:id/runs" },
    { route_id: "workflows.update", method: "POST", path: "/workflows/:id", max_body_bytes: WORKFLOWS_BODY_BYTES },
    { route_id: "workflows.delete", method: "POST", path: "/workflows/:id/delete", max_body_bytes: WORKFLOWS_BODY_BYTES },
    { route_id: "workflows.auto_look", method: "GET", path: "/workflows/:id/auto" },
    { route_id: "workflows.auto_close", method: "POST", path: "/workflows/:id/auto/close", max_body_bytes: WORKFLOWS_BODY_BYTES },
    { route_id: "workflows.run_start", method: "POST", path: "/workflows/:id/runs", max_body_bytes: WORKFLOWS_BODY_BYTES },
  ],
  artifacts: { produces: [workflowPublication.produces], consumes: [] },
  push: { kinds: [workflowPublication.push] },
  notifications: { channels: [
    { channel_id: "waits", name: "等待处理", name_text: { key: "workflows.auto.kind.waits" }, description: "自动运行的工作流已暂停，等待你确认或处理后继续", description_text: { key: "workflows.auto.kind.waits-about" }, recommended: "gentle" },
    { channel_id: "cut", name: "运行中断", name_text: { key: "workflows.auto.kind.cut" }, description: "自动运行的工作流在执行过程中意外中断", description_text: { key: "workflows.auto.kind.cut-about" }, recommended: "gentle" },
    { channel_id: "off", name: "自动运行已关闭", name_text: { key: "workflows.auto.kind.off" }, description: "工作流无法继续自动运行，系统已将其关闭", description_text: { key: "workflows.auto.kind.off-about" }, recommended: "gentle" },
  ] },
  presentation: workflowsPresentation,
  background: { jobs: [{ job_id: WORKFLOWS_RECHECK_JOB, reason: "启动时检查已开启自动运行的工作流和上次中断的运行", permissions: ["storage:private", "workflows:read", "workflows:write", "notifications:write"] }] },
  observation: {
    coverage: [
      { fact: `${WORKFLOWS_PLUGIN_ID}.step`, entries: ["plugin"], state: "complete", record_kind: "flow" },
    ],
  },
  ui: { style_features: ["recurrence-editor"], locales: { default: "zh", available: ["zh", "en", "ja"], text_prefix: "workflows" },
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
      { view_id: "directory", slot: "navigator", title: "工作流", title_text: { key: "workflows.directory.view-directory" }, contribution_id: WORKFLOWS_UI_CONTRIBUTION_ID, icon: "workflow", order: 24, group: "advance", accepts_objects: true },
    ],
  },
};
