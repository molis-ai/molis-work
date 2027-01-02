import type { PromptDeclaration } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { ATTENTION_TABLE_SQL, type PartitionPluginDatabaseDeclaration, type PluginManifest, type PluginPermissionDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin";
import { HOST_CONNECTION_CHANGED_EVENT, HOST_CONNECTIONS_OBSERVE_PERMISSION } from "@molis-ai/molis-work-contracts/platform/plugin-events";
import { PLUGIN_EVIDENCE_COLLECT_PERMISSION } from "@molis-ai/molis-work-contracts/platform/plugin-source-pull";
import { localizeManifestActions } from "@molis-ai/molis-work-plugin-sdk";
import { FEED_FILES_READ, FEED_FILES_WRITE, FEED_OWNER_FILES, feedAttachmentsJob } from "./attachments.js";
import { FEED_CAPTURE_ARTIFACT_TYPE_ID, FEED_CAPTURE_SCHEMA_VERSION, FEED_PLUGIN_ID, INBOX_PLUGIN_ID } from "./constants.js";
import { ACTION_TEXT } from "./manifest-action-text.js";
import { FEED_OUT_RULES_SCHEMA_SQL } from "./out-rules.js";
import { FEED_PAGE_INPUTS } from "./page-schema.js";
import { feedPresentation, rulePublication, sourcePublication } from "./platform-actions.js";
import { feedQueryActions } from "./query-actions.js";
import { feedSync } from "./replication.js";
import { FEED_ACTIONS } from "./runtime-actions.js";
import { feedReconcileJob } from "./runtime-reconcile.js";
import { feedCaptureUse } from "./judgments.js";
import { FEED_NEW_MAIL_SCHEMA_SQL, NEW_MAIL_CHANNEL_ID } from "./new-mail.js";
import { FEED_JUDGMENTS_WAITING_SCHEMA_SQL } from "./waiting-judgments.js";
import { FEED_ITEMS_SCHEMA_SQL } from "./store/items-model.js";
import { LISTENER_SCHEMA_SQL } from "./store/listener.js";
import { SIGNALS_SCHEMA_SQL } from "./store/signals.js";
import { SOURCES_SCHEMA_SQL } from "./store/sources.js";
import { FEED_UI_CONTRIBUTION_ID } from "./ui.js";

export { FEED_PLUGIN_ID } from "./constants.js";

/** Everything Feed tells a model, as its Manifest declares it. Each body is `prompts/<prompt_id>.md`. */
export const feedPrompts: readonly PromptDeclaration[] = [
  {
    prompt_id: "feed.information-plan", kind: "instruction", class: "editable", reply_language: "follow", person_words: true,
    title: { key: "feed.agent-prompt.feed-information-plan.title" },
    purpose: { key: "feed.agent-prompt.feed-information-plan.purpose" },
    used_by: [{ key: "feed.agent-prompt.feed-information-plan.used-by-1" }],
  },
];

/** Feed's own partition library (`<partition>/libraries/<plugin_uuid>.db`, 113-4). */
export const FEED_DATABASE: PartitionPluginDatabaseDeclaration = {
  deletion: { label: { key: "feed.project-deletion.data" }, order: 50 },
  version: 1,
  schema: [
    FEED_OUT_RULES_SCHEMA_SQL,
    FEED_JUDGMENTS_WAITING_SCHEMA_SQL,
    FEED_NEW_MAIL_SCHEMA_SQL,
    FEED_ITEMS_SCHEMA_SQL,
    SOURCES_SCHEMA_SQL,
    SIGNALS_SCHEMA_SQL,
    LISTENER_SCHEMA_SQL,
    ATTENTION_TABLE_SQL,
  ].join("\n"),
  read_permission: "storage:private",
  write_permission: "storage:private",
};

const FEED_PERMISSIONS: PluginPermissionDeclaration[] = [
  { permission: "feed:read", reason: "读取订阅里的来源、消息和捕捉规则", reason_text: { key: "feed.permission.feed-read.reason" } },
  { permission: "feed:write", reason: "管理订阅来源、捕捉规则和消息去向", reason_text: { key: "feed.permission.feed-write.reason" } },
  { permission: "feed:sources", reason: "看有哪些来源在自动拉取、多久一次，并能停下，看不到消息", reason_text: { key: "feed.permission.feed-sources.reason" } },
  { permission: "goals:read", reason: "可选：读取与目标关联的消息正文或把消息转为目标", reason_text: { key: "feed.permission.goals-read.reason" } },
  { permission: "goals:write", reason: "可选：把订阅消息转为项目目标", reason_text: { key: "feed.permission.goals-write.reason" } },
  { permission: "model:invoke", reason: "在筛选和整理订阅消息时调用模型", reason_text: { key: "feed.permission.model-invoke.reason" } },
  { permission: "inbox:read", reason: "读取这个项目里的收件箱事项", reason_text: { key: "feed.permission.inbox-read.reason" } },
  { permission: "inbox:write", reason: "把值得留意的消息加入或移出收件箱", reason_text: { key: "feed.permission.inbox-write.reason" } },
  { permission: "storage:private", reason: "保存这个项目的来源、消息和捕捉规则", reason_text: { key: "feed.permission.storage-private.reason" } },
  { permission: "attention:read", reason: "读取这个项目的收件箱事项状态", reason_text: { key: "feed.permission.attention-read.reason" } },
  { permission: "attention:write", reason: "把消息加入或移出这个项目的收件箱", reason_text: { key: "feed.permission.attention-write.reason" } },
  { permission: "context-ledger:read", reason: "读取消息与目标之间的关联记录", reason_text: { key: "feed.permission.context-ledger-read.reason" } },
  { permission: "context-ledger:write", reason: "记下消息与目标之间的关联", reason_text: { key: "feed.permission.context-ledger-write.reason" } },
  { permission: "artifact:write", reason: "把捕捉规则选中的消息存进成果库", reason_text: { key: "feed.permission.artifact-write.reason" } },
  { permission: "journal:project", reason: "把消息的处理变化记进项目历史", reason_text: { key: "feed.permission.journal-project.reason" } },
  { permission: "evidence:read", reason: "读取本地留存的消息原始正文", reason_text: { key: "feed.permission.evidence-read.reason" } },
  { permission: PLUGIN_EVIDENCE_COLLECT_PERMISSION, reason: "清理本机已没有任何项目引用的旧消息正文", reason_text: { key: "feed.permission.evidence-collect.reason" } },
  { permission: "plugins:read", reason: "核对哪些项目启用了订阅，避免误删仍在使用的留存正文", reason_text: { key: "feed.permission.plugins-read.reason" } },
  { permission: "sources:pull_public_feed", reason: "按公开订阅目录识别来源并拉取公开订阅源", reason_text: { key: "feed.permission.sources-pull-feed.reason" } },
  { permission: "sources:pull_query", reason: "拉取你设定的网页查询来源", reason_text: { key: "feed.permission.sources-pull-query.reason" } },
  { permission: "sources:read_repository", reason: "读取 GitHub 研究库里发布的内容", reason_text: { key: "feed.permission.sources-read-repository.reason" } },
  { permission: "judgments:use", reason: "用你选的判断规则筛选命中捕捉规则的消息", reason_text: { key: "feed.permission.judgments-use.reason" } },
  { permission: "judgments:read", reason: "读取捕捉规则的判断记录", reason_text: { key: "feed.permission.judgments-read.reason" } },
  { permission: "judgments:write", reason: "保存捕捉规则的判断结果", reason_text: { key: "feed.permission.judgments-write.reason" } },
  { permission: "functions:manage", reason: "可选：新建、修改、试跑判断规则，包括你在别处建的；改动保存后立即生效；不想让它改，可以停用这个插件", reason_text: { key: "feed.permission.functions-manage.reason" } },
  { permission: "functions:invoke", reason: "按你的权限，为新进入收件箱的订阅消息运行下一步判断规则", reason_text: { key: "feed.permission.functions-invoke.reason" } },
  { permission: "actions:delegate", reason: "按你的权限请收件箱和首页判断下一步，并读取判断规则", reason_text: { key: "feed.permission.actions-delegate.reason" } },
  { permission: "connections:use", reason: "检查你为账号来源选好的账号当前是否可用", reason_text: { key: "feed.permission.connections-use.reason" } },
  { permission: "sources:pull_connector", reason: "用你为账号来源选好的账号拉取新消息", reason_text: { key: "feed.permission.sources-pull-connector.reason" } },
  { permission: HOST_CONNECTIONS_OBSERVE_PERMISSION, reason: "在账号连接状态变化时及时同步账号来源状态", reason_text: { key: "feed.permission.connections-observe.reason" } },
  { permission: FEED_FILES_WRITE, reason: "把来信的附件原件存到这台电脑", reason_text: { key: "feed.permission.files-write.reason" } },
  { permission: FEED_FILES_READ, reason: "打开存在这台电脑上的来信附件", reason_text: { key: "feed.permission.files-read.reason" } },
  { permission: "materials:read", reason: "你问到某个附件时，读取它的文字", reason_text: { key: "feed.permission.materials-read.reason" } },
  { permission: "notifications:write", reason: "来源自动拉到新消息时告诉你", reason_text: { key: "feed.permission.notifications-write.reason" } },
];

export const feedManifest: PluginManifest = {
  prompts: feedPrompts,
  plugin_uuid: FEED_PLUGIN_ID,
  name: "Feed", name_text: { key: "feed.directory.name" },
  summary: "Follow sources, read updates, and save what matters.", summary_text: { key: "feed.directory.summary" },
  market: { category: "inform" },
  publisher: { publisher_id: "molis" },
  entrypoints: [{ deployment: "local", entrypoint: "./index.mjs" }],
  permissions: FEED_PERMISSIONS,
  capabilities: { provides: [] },
  presentation: feedPresentation,
  actions: localizeManifestActions(FEED_ACTIONS, ACTION_TEXT),
  push: { kinds: [sourcePublication.push, { ...rulePublication.push, local_refs: [{ path: "/links", on_push: "remap" }] }] },
  artifacts: { produces: [sourcePublication.produces, rulePublication.produces, { artifact_type_id: FEED_CAPTURE_ARTIFACT_TYPE_ID, schema_version: FEED_CAPTURE_SCHEMA_VERSION, title: "捕获的消息", title_text: { key: "feed.artifacts.type-title" }, searchable_fields: ["source_label", "tags"], preview: { capability_id: "feed.artifacts.preview" } }], consumes: [] },
  requires: [],
  dependencies: [{ plugin_uuid: INBOX_PLUGIN_ID, enable_with: true, reason: "订阅把值得处理的消息放进收件箱", reason_text: { key: "feed.dependency.inbox.reason" } }],
  sync: feedSync,
  databases: { partition: FEED_DATABASE },
  home: { refresh: { revalidate_on_visible: true } },
  mainline: { refresh: { revalidate_on_visible: true } },
  attention: {
    subjects: [
      { type: "feed_item", object_kind: "feed_item", reasons: [{ id: "manual" }, { id: "source_rule" }, { id: "artifact_out_failed", attention: "failed" }] },
      { type: "source_fault", object_kind: "source", reasons: [{ id: "source_fault", attention: "failed" }] },
    ],
    waiting: ["feed_item", "source_fault"],
    tells_of: ["feed:read"],
  },
  notifications: { channels: [
    { channel_id: NEW_MAIL_CHANNEL_ID, name: "新来信", name_text: { key: "feed.notification.new-mail" }, description: "订阅的来源自动拉到了新消息", description_text: { key: "feed.notification.new-mail-about" }, recommended: "gentle" },
  ] },
  connections: { slots: [{ binding: "per_record", service_kind: "source", reason: "Read the account you selected for this source", reason_text: { key: "feed.connection.slot-reason" } }] },
  judgment_uses: [feedCaptureUse],
  routes: [
    { route_id: "feed.snapshot", method: "GET", path: "/snapshot", permission: "feed:read" },
    { route_id: "feed.out-rules.judgments", method: "GET", path: "/out-rules/judgments", permission: "feed:read" },
    { route_id: "feed.out-rules.preview-judgment", method: "POST", path: "/out-rules/preview-judgment", permission: "feed:read" },
    { route_id: "feed.out-rules.list", method: "GET", path: "/out-rules", permission: "feed:read" },
    { route_id: "feed.out-rules.evaluate", method: "POST", path: "/out-rules/evaluate", permission: "feed:write" },
    { route_id: "feed.out-rules.preview", method: "POST", path: "/out-rules/preview", permission: "feed:read" },
    { route_id: "feed.out-rules.create", method: "POST", path: "/out-rules", permission: "feed:write" },
    { route_id: "feed.out-rules.update", method: "PATCH", path: "/out-rules/:rule_id", permission: "feed:write" },
    { route_id: "feed.out-rules.delete", method: "DELETE", path: "/out-rules/:rule_id", permission: "feed:write" },
    { route_id: "feed.sources.create", method: "POST", path: "/sources", permission: "feed:write" },
    { route_id: "feed.sources.add-account", method: "POST", path: "/sources/accounts", permission: "feed:write" },
    { route_id: "feed.sources.update", method: "PATCH", path: "/sources/:source_id", permission: "feed:write" },
    { route_id: "feed.sources.delete", method: "DELETE", path: "/sources/:source_id", permission: "feed:write" },
    { route_id: "feed.sources.schedule", method: "PUT", path: "/sources/:source_id/schedule", permission: "feed:write" },
    { route_id: "feed.sources.action", method: "POST", path: "/sources/:source_id/:action", permission: "feed:write" },
    { route_id: "feed.item.action", method: "POST", path: "/items/:item_id/:action", permission: "feed:write" },
  ],
  events: { publishes: [], subscribes: [{ event_type_id: HOST_CONNECTION_CHANGED_EVENT, type_version: 1 }] },
  background: { jobs: [feedReconcileJob, feedAttachmentsJob] },
  owner_files: FEED_OWNER_FILES,
  ui: {
    locales: { default: "zh", available: ["zh", "en", "ja"], text_prefix: "feed" },
    help: {
      default_topic: "page",
      topics: [{
        id: "page", title: { key: "feed.help.title" },
        sections: [
          { id: "what", heading: { key: "common.help.section-what" }, body: { key: "feed.help.what" } },
          { id: "examples", heading: { key: "common.help.section-examples" }, items: [{ key: "feed.help.example-1" }, { key: "feed.help.example-2" }] },
          { id: "scope", heading: { key: "common.help.section-scope" }, body: { key: "feed.help.scope" } },
          { id: "advanced", heading: { key: "common.help.section-advanced" }, collapsible: true, summary: { key: "feed.help.advanced-summary" }, body: { key: "feed.help.advanced" } },
        ],
      }],
    },
    style_features: ["keep-edits", "settings-document", "source-ladder"],
    search_row: { selector: "[data-feed-task-toggle]", id_dataset: "feedTaskToggle" },
    record_row: { selector: "[data-feed-entry-id]", id_dataset: "feedEntryId" },
    contributions: [FEED_UI_CONTRIBUTION_ID],
    views: [{
      view_id: "directory", slot: "navigator", title: "Feed", title_text: { key: "feed.directory.name" }, contribution_id: FEED_UI_CONTRIBUTION_ID, icon: "rss", order: 40, group: "advance", rail: "core", pinned_default: true, accepts_objects: true,
      deep_link_aliases: ["sources"], record_kinds: ["source"],
      refresh: { revalidate_on_visible: true, triggers: [HOST_CONNECTION_CHANGED_EVENT] },
      stage_data: {
        action: feedQueryActions.stage.capability_id, read_input: FEED_PAGE_INPUTS,
        frame_assets: { filter: JSON.stringify({ status: "all" }) }, object_action: feedQueryActions.reader.capability_id,
      },
      stage_surfaces: ["workbench", "source-workbench"],
    }],
    subject_context: [{ subject_kind: "goal", action: feedQueryActions.linkedContext.capability_id }],
  },
};
