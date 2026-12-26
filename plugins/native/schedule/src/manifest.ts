import { scheduleTracking } from "./replication.js";
import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";

import { ACTION_TEXT, SCHEDULE_UI_CONTRIBUTION_ID } from "./manifest-metadata.js";
import { SCHEDULE_ACTIONS, scheduleActions } from "./actions.js";
import { SCHEDULE_DATABASE } from "./database.js";
import { schedulePrompts, scheduleSentenceAction } from "./sentence.js";
import { SCHEDULE_RECONCILE_JOB, scheduleDirectoryAction } from "./action-schema.js";

import { localizeManifestActions } from "@molis-ai/molis-work-plugin-sdk";

export { SCHEDULE_PLUGIN_ID } from "./shared.js";
import { SCHEDULE_PLUGIN_ID } from "./shared.js";

export const scheduleManifest: PluginManifest = {
  plugin_uuid: SCHEDULE_PLUGIN_ID,
  prompts: schedulePrompts,
  name: "Schedule", name_text: { key: "schedule.directory.name" },
  summary: "Have the Assistant do something at a set time, once or repeating.", summary_text: { key: "schedule.directory.summary" },
  market: { category: "automate" },
  publisher: { publisher_id: "molis" },
  entrypoints: [{ deployment: "local", entrypoint: "./index.mjs" }],
  permissions: [
    { permission: "storage:private", reason: "保存这个项目里定好要办的事和每次的结果", reason_text: { key: "schedule.permission.storage-private.reason" } },
    { permission: "schedule:read", reason: "读取这个项目的定时", reason_text: { key: "schedule.permission.schedule-read.reason" } },
    { permission: "schedule:write", reason: "新建、修改、停用和删除定时", reason_text: { key: "schedule.permission.schedule-write.reason" } },
    { permission: "agent:run", reason: "到点请助理新开一段对话，按你写的原话办一次（只读）", reason_text: { key: "schedule.permission.agent-run.reason" } },
    { permission: "model:read", reason: "检查有没有选好能用的模型", reason_text: { key: "schedule.permission.model-read.reason" } },
    { permission: "model:invoke", reason: "把你写的一句话读成时间和要做的事", reason_text: { key: "schedule.permission.model-invoke.reason" } },
    { permission: "actions:delegate", reason: "按你的权限列出并停下别处会自己跑的事", reason_text: { key: "schedule.permission.actions-delegate.reason" } },
    { permission: "actions:invoke", reason: "到点时请助理办这件事", reason_text: { key: "schedule.permission.actions-invoke.reason" } },
    { permission: "notifications:write", reason: "告诉你定时办完了、没办成或错过了", reason_text: { key: "schedule.permission.notifications-write.reason" } },
  ],
  capabilities: {
    provides: [],
  },
  actions: localizeManifestActions([...SCHEDULE_ACTIONS, scheduleSentenceAction, scheduleDirectoryAction], ACTION_TEXT),
  // What another plugin's background task may be let read, one switch per group (specs/proactive-assistant/schedule-task-reads.md §3.2).
  read_groups: [
    { group_id: "tasks", title: "定时", title_text: { key: "schedule.read-group.tasks.title" },
      description: "本项目定好要办的事、写给助理的原话，以及每次办得怎样", description_text: { key: "schedule.read-group.tasks.description" },
      actions: [scheduleActions.list.capability_id, scheduleActions.get.capability_id, scheduleActions.entries.capability_id, scheduleActions.subject.capability_id] },
  ],
  background: { jobs: [{ job_id: SCHEDULE_RECONCILE_JOB, reason: "启动时核对上次中断的执行", permissions: ["storage:private", "schedule:read", "schedule:write", "notifications:write"] }] },
  artifacts: { produces: [], consumes: [] },
  // R8 owner catalog. The collection declares its keys, conflict rule and supported activation here.
  sync: { protocol_version: 1, collections: [{ id: "conversation_tasks",
      adapter: { projection: "owner", conflict: "keep-both", location: { surface: SCHEDULE_PLUGIN_ID, project: true, record: 2 } },
      tracking: scheduleTracking, title: "定时", schema_version: 1, requires: [] }] },
  databases: { partition: SCHEDULE_DATABASE },
  notifications: { channels: [
    { channel_id: "done", name: "跑完了", name_text: { key: "schedule.notification.kind-done" }, description: "定时办的事办完了", description_text: { key: "schedule.notification.kind-done-about" }, recommended: "gentle" },
    { channel_id: "failed", name: "没跑成", name_text: { key: "schedule.notification.kind-failed" }, description: "到点没办成，或者错过了时间", description_text: { key: "schedule.notification.kind-failed-about" }, recommended: "gentle" },
  ] },
  ui: { locales: { default: "zh", available: ["zh", "en", "ja"], text_prefix: "schedule" },
    help: {
      default_topic: "page",
      topics: [{
        id: "page",
        title: { key: "schedule.help.title" },
        sections: [
          { id: "what", heading: { key: "common.help.section-what" }, body: { key: "schedule.help.what" } },
          { id: "examples", heading: { key: "common.help.section-examples" }, items: [{ key: "schedule.help.example-1" }, { key: "schedule.help.example-2" }] },
          { id: "scope", heading: { key: "common.help.section-scope" }, body: { key: "schedule.help.scope" } },
          { id: "advanced", heading: { key: "common.help.section-advanced" }, collapsible: true, summary: { key: "schedule.help.advanced-summary" }, body: { key: "schedule.help.advanced" } },
        ],
      }],
    },
    search_row: { selector: "[data-schedule-row]", id_dataset: "scheduleRow" },
    contributions: [SCHEDULE_UI_CONTRIBUTION_ID],
    views: [
      { view_id: "directory", slot: "navigator", title: "Schedule", title_text: { key: "schedule.directory.name" }, contribution_id: SCHEDULE_UI_CONTRIBUTION_ID, icon: "timer", order: 35, group: "advance", stage_data: { action: scheduleActions.list.capability_id, read_input: ["cursor"] }, refresh: { revalidate_on_visible: true } },
    ],
  },
};
