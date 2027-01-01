import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { localizeManifestActions } from "@molis-ai/molis-work-plugin-sdk";
import { briefPublication } from "./briefs.js";
import { ISSUE_ACTIONS, issueActions } from "./issue-actions.js";
import { BRIEF_KIND, WORK_BRIEF_PLUGIN_ID, WORK_BRIEF_VIEW_ID, WORK_BRIEF_NAME } from "./model.js";
import { WORK_BRIEF_SEARCH_ENTRIES, workBriefPresentation, workBriefPresentationActions } from "./presentation.js";
import { WORK_BRIEF_DATABASE, workBriefActions, workBriefSync } from "./store.js";
import { WORK_BRIEF_UI_CONTRIBUTION_ID } from "./ui.js";

const ACTION_TEXT = {
  "io.molis.work.work-brief.brief.pin": ["work-brief.artifacts.pin.title", "work-brief.artifacts.pin.description"],
  "io.molis.work.work-brief.brief.compare": ["work-brief.artifacts.compare.title", "work-brief.artifacts.compare.description"],
  "io.molis.work.work-brief.brief.continue": ["work-brief.artifacts.continue.title", "work-brief.artifacts.continue.description"],
  "work-brief.briefs.list": ["work-brief.actions.briefs-list.title", "work-brief.actions.briefs-list.description"],
  "work-brief.versions.list": ["work-brief.actions.versions-list.title", "work-brief.actions.versions-list.description"],
  "work-brief.briefs.get": ["work-brief.actions.briefs-get.title", "work-brief.actions.briefs-get.description"],
  "work-brief.briefs.save": ["work-brief.actions.briefs-save.title", "work-brief.actions.briefs-save.description"],
  "work-brief.briefs.revert": ["work-brief.actions.briefs-revert.title", "work-brief.actions.briefs-revert.description"],
  "work-brief.briefs.refresh": ["work-brief.actions.briefs-refresh.title", "work-brief.actions.briefs-refresh.description"],
  "work-brief.briefs.edit": ["work-brief.actions.briefs-edit.title", "work-brief.actions.briefs-edit.description"],
  "work-brief.proposals.resolve": ["work-brief.actions.proposals-resolve.title", "work-brief.actions.proposals-resolve.description"],
  "work-brief.versions.fix": ["work-brief.actions.versions-fix.title", "work-brief.actions.versions-fix.description"],
  "work-brief.next.run": ["work-brief.actions.next-run.title", "work-brief.actions.next-run.description"],
  "work-brief.next.set": ["work-brief.actions.next-set.title", "work-brief.actions.next-set.description"],
  "work-brief.presentation.values": ["work-brief.actions.presentation-values.title", "work-brief.actions.presentation-values.description"],
  "work-brief.presentation.overview": ["work-brief.actions.presentation-overview.title", "work-brief.actions.presentation-overview.description"],
  "work-brief.search.entries": ["work-brief.actions.search-entries.title", "work-brief.actions.search-entries.description"],
  "work-brief.issues.list": ["work-brief.actions.issues-list.title", "work-brief.actions.issues-list.description"],
  "work-brief.rhythms.save": ["work-brief.actions.rhythms-save.title", "work-brief.actions.rhythms-save.description"],
  "work-brief.rhythms.enabled": ["work-brief.actions.rhythms-enabled.title", "work-brief.actions.rhythms-enabled.description"],
  "work-brief.reads.save": ["work-brief.actions.reads-save.title", "work-brief.actions.reads-save.description"],
  "work-brief.rhythms.delete": ["work-brief.actions.rhythms-delete.title", "work-brief.actions.rhythms-delete.description"],
  "work-brief.rhythms.restore": ["work-brief.actions.rhythms-restore.title", "work-brief.actions.rhythms-restore.description"],
  "work-brief.rhythms.running": ["work-brief.actions.rhythms-running.title", "work-brief.actions.rhythms-running.description"],
  "work-brief.issues.write": ["work-brief.actions.issues-write.title", "work-brief.actions.issues-write.description"],
  "work-brief.issues.stop": ["work-brief.actions.issues-stop.title", "work-brief.actions.issues-stop.description"],
  "work-brief.issues.hand-in": ["work-brief.actions.issues-hand-in.title", "work-brief.actions.issues-hand-in.description"],
  "work-brief.times.tell": ["work-brief.actions.times-tell.title", "work-brief.actions.times-tell.description"],
  "work-brief.times.wake": ["work-brief.actions.times-wake.title", "work-brief.actions.times-wake.description"],
  "work-brief.subject.read": ["work-brief.actions.subject-read.title", "work-brief.actions.subject-read.description"],
  "io.molis.work.work-brief.brief.preview": ["work-brief.actions.artifacts-preview.title", "work-brief.actions.artifacts-preview.description"],
} as const;

const PROJECT_ACTIONS = [...Object.values(workBriefActions), ...workBriefPresentationActions, ...briefPublication.actions, ...ISSUE_ACTIONS];

/** Put right what a stop left behind, once each time the plugin starts. */
export const ISSUES_RECONCILE_JOB = "issues-reconcile";

/**
 * Work Brief: a partition's brief (how each source stands, sentences with what they stand on, what waits for the person, next steps), its
 * versions and revisions. One instance per partition it is enabled in, the personal space as well as each project, each with its own library
 * (`databases.partition`); the partition's own brief keeps a `brief` row in the platform's overview table, which is how the personal space
 * sees every partition's brief (`overview.read@1`). Briefs written at the times the person set (`issues.ts`) are each a brief of their own. It names no other plugin: sources are whatever the action directory offers the caller (a
 * home overview, an object reader), so a partition without Goals is complete.
 */
export const workBriefManifest: PluginManifest = {
  plugin_uuid: WORK_BRIEF_PLUGIN_ID,
  name: WORK_BRIEF_NAME, name_text: { key: "work-brief.directory.name" },
  summary: "Review progress in this space, evidence or gaps for each claim, items needing your attention, and suggested next steps.", summary_text: { key: "work-brief.directory.summary" },
  market: { category: "inform" },
  publisher: { publisher_id: "molis" },
  entrypoints: [{ deployment: "local", entrypoint: "./index.mjs" }],
  permissions: [
    { permission: "work-brief:read", reason: "读取简报、历史版本与引用依据", reason_text: { key: "work-brief.permission.work-brief-read.reason" } },
    { permission: "work-brief:write", reason: "保存、刷新、编辑和固定简报版本", reason_text: { key: "work-brief.permission.work-brief-write.reason" } },
    { permission: "storage:private", reason: "保存简报正文、历史版本、人工修改与下一步处理记录", reason_text: { key: "work-brief.permission.storage-private.reason" } },
    { permission: "actions:delegate", reason: "按你的权限读取各来源的概况和依据，并在你点击「执行」时运行相应操作", reason_text: { key: "work-brief.permission.actions-delegate.reason" } },
    { permission: "agent:run", reason: "到达预定时间时请助理在新对话中生成简报（只读）", reason_text: { key: "work-brief.permission.agent-run.reason" } },
    { permission: "actions:invoke", reason: "到达预定时间时触发助理生成定时简报", reason_text: { key: "work-brief.permission.actions-invoke.reason" } },
    { permission: "feed:read", reason: "生成定时简报时读取你的订阅和邮件", reason_text: { key: "work-brief.permission.feed-read.reason" } },
    { permission: "sessions:history", reason: "生成定时简报时参考归入本项目的其他 AI 工具对话", reason_text: { key: "work-brief.permission.sessions-history.reason" } },
    { permission: "work-records:read", reason: "生成定时简报时参考本项目的工作记录", reason_text: { key: "work-brief.permission.work-records-read.reason" } },
    { permission: "workspace:read", reason: "生成定时简报时读取本项目文件夹中的文件", reason_text: { key: "work-brief.permission.workspace-read.reason" } },
    { permission: "connections:use", reason: "生成定时简报时读取你已连接账号中的内容", reason_text: { key: "work-brief.permission.connections-use.reason" } },
    { permission: "notifications:write", reason: "在定时简报生成完成、未能生成或错过时间时通知你", reason_text: { key: "work-brief.permission.notifications-write.reason" } },
    { permission: "artifact:write", reason: "将简报的固定版本保存到成果", reason_text: { key: "work-brief.permission.artifact-write.reason" } },
  ],
  presentation: workBriefPresentation,
  actions: localizeManifestActions(PROJECT_ACTIONS, ACTION_TEXT),
  read_groups: [{ group_id: "work-brief", title: "简报", title_text: { key: "work-brief.read-group.work-brief.title" },
    description: "项目的简报、它的版本与依据", description_text: { key: "work-brief.read-group.work-brief.description" },
    actions: [workBriefActions.list.capability_id, workBriefActions.get.capability_id, workBriefActions.versions.capability_id, issueActions.read.capability_id, "work-brief.subject.read", WORK_BRIEF_SEARCH_ENTRIES] }],
  background: { jobs: [{ job_id: ISSUES_RECONCILE_JOB, reason: "启动时核对中断的和错过的定时简报", permissions: ["work-brief:read", "work-brief:write"] }] },
  notifications: { channels: [
    { channel_id: "ready", name: "定时简报已生成", name_text: { key: "work-brief.notification.kind-ready" }, description: "到点自动生成的简报已可查看", description_text: { key: "work-brief.notification.kind-ready-about" }, recommended: "off" },
    { channel_id: "failed", name: "定时简报未生成", name_text: { key: "work-brief.notification.kind-failed" }, description: "到点未能生成，或错过预定时间", description_text: { key: "work-brief.notification.kind-failed-about" }, recommended: "gentle" },
  ] },
  databases: { partition: WORK_BRIEF_DATABASE },
  // The partition's own brief, as the personal space's overview shows it across partitions (§6.1).
  overview_projection: { kinds: ["brief"], refresh: {} },
  home: { refresh: {} },
  sync: workBriefSync,
  capabilities: { provides: [] },
  push: { kinds: [briefPublication.push] },
  artifacts: {
    produces: [briefPublication.produces],
    consumes: [],
  },
  ui: { style_features: ["heading-index", "recurrence-editor"], locales: { default: "zh", available: ["zh", "en", "ja"], text_prefix: "work-brief" },
    help: {
      default_topic: "page",
      topics: [{
        id: "page",
        title: { key: "work-brief.help.title" },
        sections: [
          { id: "what", heading: { key: "common.help.section-what" }, body: { key: "work-brief.help.what" } },
          { id: "examples", heading: { key: "common.help.section-examples" }, items: [{ key: "work-brief.help.example-1" }, { key: "work-brief.help.example-2" }] },
          { id: "scope", heading: { key: "common.help.section-scope" }, body: { key: "work-brief.help.scope" } },
          { id: "advanced", heading: { key: "common.help.section-advanced" }, collapsible: true, summary: { key: "work-brief.help.advanced-summary" }, body: { key: "work-brief.help.advanced" } },
        ],
      }],
    },
    contributions: [WORK_BRIEF_UI_CONTRIBUTION_ID],
    views: [
      // The project's brief: its versions and its editing. The home draws the brief's opening sentences itself (the overview's `lede`).
      { view_id: WORK_BRIEF_VIEW_ID, slot: "navigator", title: "简报", title_text: { key: "work-brief.view.brief" }, contribution_id: WORK_BRIEF_UI_CONTRIBUTION_ID,
        icon: "activity", order: 3, accepts_objects: true, record_kinds: [BRIEF_KIND], refresh: { revalidate_on_visible: true } },
    ],
  },
};
