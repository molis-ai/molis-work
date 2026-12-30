import { localizeManifestActions } from "@molis-ai/molis-work-plugin-sdk";
import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { INBOX_PLUGIN_ID, INBOX_TEXT_PREFIX } from "./identity.js";
import { INBOX_UI_CONTRIBUTION_ID, inboxPresentation } from "./ui.js";
import { INBOX_ACTIONS, INBOX_ACTION_PERMISSIONS, inboxActions } from "./actions.js";
import { inboxCaptureActions, inboxContentActions, inboxDirectoryListAction, inboxPresentationActions, inboxSearchEntriesAction, inboxSubjectAction, inboxWorkEventsAction } from "./content-actions.js";
import { INBOX_DATABASE, inboxNextUse } from "./judgments.js";
export { INBOX_PLUGIN_ID } from "./identity.js";

const ACTION_TEXT = {
  "inbox.stage.read": ["inbox.actions.stage-read.title", "inbox.actions.stage-read.description"],
  "inbox.actions.prepare": ["inbox.actions.actions-prepare.title", "inbox.actions.actions-prepare.description"],
  "inbox.list": ["inbox.actions.list.title", "inbox.actions.list.description"],
  "inbox.entry.status": ["inbox.actions.entry-status.title", "inbox.actions.entry-status.description"],
  "inbox.entry.status.undo": ["inbox.actions.entry-status-undo.title", "inbox.actions.entry-status-undo.description"],
  "inbox.judgment.restore": ["inbox.actions.judgment-restore.title", "inbox.actions.judgment-restore.description"],
  "inbox.pages.results": ["inbox.actions.pages-results.title", "inbox.actions.pages-results.description"],
  "inbox.pages.generate": ["inbox.actions.pages-generate.title", "inbox.actions.pages-generate.description"],
  "inbox.judgment.read": ["inbox.actions.judgment-read.title", "inbox.actions.judgment-read.description"],
  "inbox.judgment.recommendations": ["inbox.actions.judgment-recommendations.title", "inbox.actions.judgment-recommendations.description"],
  "inbox.judgment.write": ["inbox.actions.judgment-write.title", "inbox.actions.judgment-write.description"],
  "inbox.judgment.slots": ["inbox.actions.judgment-slots.title", "inbox.actions.judgment-slots.description"],
  "inbox.judgment.slots.change": ["inbox.actions.judgment-slots-change.title", "inbox.actions.judgment-slots-change.description"],
  "inbox.judgment.evaluate": ["inbox.actions.judgment-evaluate.title", "inbox.actions.judgment-evaluate.description"],
  "inbox.presentation.values": ["inbox.actions.presentation-values.title", "inbox.actions.presentation-values.description"],
  "inbox.presentation.overview": ["inbox.actions.presentation-overview.title", "inbox.actions.presentation-overview.description"],
  "inbox.content.list": ["inbox.actions.content-list.title", "inbox.actions.content-list.description"],
  "inbox.content.read": ["inbox.actions.content-read.title", "inbox.actions.content-read.description"],
  "inbox.content.receive": ["inbox.actions.content-receive.title", "inbox.actions.content-receive.description"],
  "inbox.capture": ["inbox.actions.capture.title", "inbox.actions.capture.description"],
  "inbox.intake.offers": ["inbox.actions.intake-offers.title", "inbox.actions.intake-offers.description"],
  "inbox.subject.read": ["inbox.actions.subject-read.title", "inbox.actions.subject-read.description"],
  "inbox.search.entries": ["inbox.actions.search-entries.title", "inbox.actions.search-entries.description"],
  "inbox.events": ["inbox.actions.events.title", "inbox.actions.events.description"],
} as const;

/** What Inbox needs of the platform to run: its entries are Attention's, where it uses a judgment is its own, and Feed and Pages answer for their part. */
const PLATFORM_PERMISSIONS = [
  { permission: "attention:read", reason: "读取这个项目里的收件箱事项", reason_text: { key: "inbox.permission.attention-read.reason" } },
  { permission: "attention:write", reason: "更新这个项目里收件箱事项的处理状态", reason_text: { key: "inbox.permission.attention-write.reason" } },
  { permission: "judgments:use", reason: "用你选的判断规则推荐收件箱事项的下一步", reason_text: { key: "inbox.permission.judgments-use.reason" } },
  { permission: "judgments:read", reason: "读取收件箱的下一步判断记录", reason_text: { key: "inbox.permission.judgments-read.reason" } },
  { permission: "judgments:write", reason: "保存收件箱的下一步判断结果", reason_text: { key: "inbox.permission.judgments-write.reason" } },
  { permission: "journal:project", reason: "把判断结果记进事项的处理历史", reason_text: { key: "inbox.permission.journal-project.reason" } },
  { permission: "actions:delegate", reason: "按你的权限读取订阅消息、请「文档」生成文稿并读取判断规则", reason_text: { key: "inbox.permission.actions-delegate.reason" } },
  // Drafting a document from Inbox's own page reads the item's original from Feed, which checks the source's connected account
  // (`connections:use`); what Inbox's page sets off is Inbox's to hold, by the person's one agreement at install or enable (统筹 12-05).
  { permission: "connections:use", reason: "整理成文稿时，读取你连接的来源账号里的原文", reason_text: { key: "inbox.permission.connections-use.reason" } },
] as const;

/**
 * Declarative placement for this first-party Plugin.
 *
 * `native` rather than `app`: the shell derives navigation from these
 * declarations, while the Plugin itself is started and isolated by Plugin
 * Runtime (`createInboxPlugin`, one instance per project).
 */
export const inboxManifest: PluginManifest = {
  plugin_uuid: INBOX_PLUGIN_ID,
  name: "Inbox", name_text: { key: "inbox.directory.name" },
  summary: "Review items needing attention, update their status, suggest next steps and draft documents from selected items.", summary_text: { key: "inbox.directory.summary" },
  market: { category: "inform" },
  publisher: { publisher_id: "molis" },
  entrypoints: [{ deployment: "local", entrypoint: "./index.mjs" }],
  permissions: [...[...new Set([...INBOX_ACTION_PERMISSIONS, ...Object.values(inboxContentActions).flatMap(d => d.action.permissions)])]
    .filter(permission => !PLATFORM_PERMISSIONS.some(platform => platform.permission === permission))
    .map(permission => ({ permission, reason: "使用收件箱里对应的阅读与处理功能", reason_text: { key: "inbox.permission.action.reason" } })),
    { permission: "goals:read", reason: "可选：显示来自目标的待决定事项标题", reason_text: { key: "inbox.permission.goals-read.reason" } },
    { permission: "storage:private", reason: "保存这个项目里收件箱用哪条判断规则", reason_text: { key: "inbox.permission.storage-private.reason" } },
    ...PLATFORM_PERMISSIONS],
  presentation: inboxPresentation,
  home: { refresh: { revalidate_on_visible: true } },
  mainline: { refresh: { revalidate_on_visible: true } },
  actions: localizeManifestActions([...INBOX_ACTIONS, ...inboxPresentationActions, ...Object.values(inboxContentActions), ...Object.values(inboxCaptureActions), inboxSubjectAction, inboxSearchEntriesAction, inboxDirectoryListAction, inboxWorkEventsAction], ACTION_TEXT),
  judgment_uses: [inboxNextUse],
  // What another plugin's background task may be let read, one switch per group (specs/proactive-assistant/schedule-task-reads.md §3.2).
  read_groups: [{ group_id: "inbox", title: "来信", title_text: { key: "inbox.read-group.inbox.title" },
    description: "收件箱里待处理的事项与它们的内容", description_text: { key: "inbox.read-group.inbox.description" },
    actions: ["inbox.list", "inbox.subject.read", "inbox.search.entries", "inbox.events", "inbox.content.list", "inbox.content.read"] }],
  // The page's requests: each adapts one HTTP call to one of the plugin's own actions (`createInboxRouteHandlers`), under /api/plugins/<plugin_id>/.
  routes: [
    { route_id: "inbox.list", method: "GET", path: "/entries", permission: "inbox:read" },
    { route_id: "inbox.entry.status", method: "POST", path: "/entries/:entry_key/status", permission: "inbox:write" },
    { route_id: "inbox.pages.results", method: "GET", path: "/pages", permission: "inbox:read" },
    { route_id: "inbox.pages.generate", method: "POST", path: "/pages", permission: "inbox:write" },
    { route_id: "inbox.judgment.read", method: "GET", path: "/judgment", permission: "inbox:read" },
    { route_id: "inbox.judgment.write", method: "POST", path: "/judgment", permission: "inbox:write" },
    { route_id: "inbox.judgment.evaluate", method: "POST", path: "/judgment/evaluate", permission: "inbox:read" },
  ],
  databases: { partition: INBOX_DATABASE },
  capabilities: { provides: [] },
  artifacts: { produces: [], consumes: [] },
  ui: { locales: { default: "zh", available: ["zh", "en", "ja"], text_prefix: INBOX_TEXT_PREFIX },
    help: {
      default_topic: "page",
      topics: [{
        id: "page",
        title: { key: "inbox.help.title" },
        sections: [
          { id: "what", heading: { key: "common.help.section-what" }, body: { key: "inbox.help.what" } },
          { id: "examples", heading: { key: "common.help.section-examples" }, items: [{ key: "inbox.help.example-1" }, { key: "inbox.help.example-2" }] },
          { id: "scope", heading: { key: "common.help.section-scope" }, body: { key: "inbox.help.scope" } },
          { id: "advanced", heading: { key: "common.help.section-advanced" }, collapsible: true, summary: { key: "inbox.help.advanced-summary" }, body: { key: "inbox.help.advanced" } },
        ],
      }],
    },
    contributions: [INBOX_UI_CONTRIBUTION_ID],
    style_features: ["presentation-form", "detail-reading"],
    record_row: { selector: "[data-inbox-row][data-inbox-entry-key]", id_dataset: "inboxEntryKey" },
    views: [
      { view_id: "directory", slot: "navigator", title: "Inbox", title_text: { key: "inbox.directory.name" }, contribution_id: INBOX_UI_CONTRIBUTION_ID, icon: "inbox", order: 30, group: "advance", rail: "core", pinned_default: true, accepts_objects: true,
        stage_data: { action: inboxActions.stage.capability_id, frame_assets: {} }, refresh: { revalidate_on_visible: true } },
    ],
  },
};
