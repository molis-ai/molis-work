import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { localizeManifestActions, localizeManifestPermissions } from "@molis-ai/molis-work-plugin-sdk";
import { JELLY_ACTION_PERMISSIONS, JELLY_ACTIONS } from "./actions.js";
import { JELLY_PLUGIN_ID } from "./contract.js";
import { jellyPresentation } from "./presentation.js";
import { JELLY_DATABASE, JELLY_OVERVIEW, jellyPublications, jellySync } from "./store.js";
import { JELLY_UI_CONTRIBUTION_ID } from "./ui.js";

const ACTION_TEXT = {
  "jelly.note.pin": ["jelly.note.artifact.pin.title", "jelly.note.artifact.pin.description"],
  "jelly.note.preview": ["jelly.note.artifact.preview.title", "jelly.note.artifact.preview.description"],
  "jelly.note.compare": ["jelly.note.artifact.compare.title", "jelly.note.artifact.compare.description"],
  "jelly.note.continue": ["jelly.note.artifact.continue.title", "jelly.note.artifact.continue.description"],
  "jelly.item.pin": ["jelly.item.artifact.pin.title", "jelly.item.artifact.pin.description"],
  "jelly.item.preview": ["jelly.item.artifact.preview.title", "jelly.item.artifact.preview.description"],
  "jelly.item.compare": ["jelly.item.artifact.compare.title", "jelly.item.artifact.compare.description"],
  "jelly.item.continue": ["jelly.item.artifact.continue.title", "jelly.item.artifact.continue.description"],
  "jelly.calendar.list": ["jelly.cap.calendar-list.title", "jelly.cap.calendar-list.description"],
  "jelly.presentation.values": ["jelly.cap.presentation-values.title", "jelly.cap.presentation-values.description"],
  "jelly.events": ["jelly.cap.events.title", "jelly.cap.events.description"],
  "jelly.work-item.create": ["jelly.cap.work-item-create.title", "jelly.cap.work-item-create.description"],
  "jelly.item.get": ["jelly.cap.item-get.title", "jelly.cap.item-get.description"],
  "jelly.note.days": ["jelly.cap.note-days.title", "jelly.cap.note-days.description"],
  "jelly.note.list": ["jelly.cap.note-list.title", "jelly.cap.note-list.description"],
  "jelly.note.get": ["jelly.cap.note-get.title", "jelly.cap.note-get.description"],
  "jelly.item.create": ["jelly.cap.item-create.title", "jelly.cap.item-create.description"],
  "jelly.item.update": ["jelly.cap.item-update.title", "jelly.cap.item-update.description"],
  "jelly.item.discard": ["jelly.cap.item-discard.title", "jelly.cap.item-discard.description"],
  "jelly.item.delete": ["jelly.cap.item-delete.title", "jelly.cap.item-delete.description"],
  "jelly.item.repeat": ["jelly.cap.item-repeat.title", "jelly.cap.item-repeat.description"],
  "jelly.series.stop": ["jelly.cap.series-stop.title", "jelly.cap.series-stop.description"],
  "jelly.series.resume": ["jelly.cap.series-resume.title", "jelly.cap.series-resume.description"],
  "jelly.series.create": ["jelly.cap.series-create.title", "jelly.cap.series-create.description"],
  "jelly.series.update": ["jelly.cap.series-update.title", "jelly.cap.series-update.description"],
  "jelly.series.delete": ["jelly.cap.series-delete.title", "jelly.cap.series-delete.description"],
  "jelly.entries.delete": ["jelly.cap.entries-delete.title", "jelly.cap.entries-delete.description"],
  "jelly.entries.change": ["jelly.cap.entries-change.title", "jelly.cap.entries-change.description"],
  "jelly.category.save": ["jelly.cap.category-save.title", "jelly.cap.category-save.description"],
  "jelly.category.delete": ["jelly.cap.category-delete.title", "jelly.cap.category-delete.description"],
  "jelly.note.save": ["jelly.cap.note-save.title", "jelly.cap.note-save.description"],
  "jelly.note.create": ["jelly.cap.note-create.title", "jelly.cap.note-create.description"],
  "jelly.note.discard": ["jelly.cap.note-discard.title", "jelly.cap.note-discard.description"],
  "jelly.fragment.offers": ["jelly.cap.fragment-offers.title", "jelly.cap.fragment-offers.description"],
  "jelly.note.delete": ["jelly.cap.note-delete.title", "jelly.cap.note-delete.description"],
  "jelly.restore": ["jelly.cap.restore.title", "jelly.cap.restore.description"],
  "jelly.revert": ["jelly.cap.revert.title", "jelly.cap.revert.description"],
  "jelly.content.discard": ["jelly.cap.content-discard.title", "jelly.cap.content-discard.description"],
  "jelly.search.entries": ["jelly.cap.search-entries.title", "jelly.cap.search-entries.description"],
  "jelly.item.subject.read": ["jelly.cap.item-subject-read.title", "jelly.cap.item-subject-read.description"],
  "jelly.note.subject.read": ["jelly.cap.note-subject-read.title", "jelly.cap.note-subject-read.description"],
  "jelly.content.list": ["jelly.cap.content-list.title", "jelly.cap.content-list.description"],
  "jelly.content.read": ["jelly.cap.content-read.title", "jelly.cap.content-read.description"],
  "jelly.content.receive": ["jelly.cap.content-receive.title", "jelly.cap.content-receive.description"],
} as const;

const PERMISSION_REASONS = {
  "artifact:write": { reason: "将所选内容保存为可供发布的只读固定版本", key: "jelly.permission.artifact-write.reason" },
  "storage:private": { reason: "在本机保存你的 Jelly 日程、分类和随手记", key: "jelly.permission.storage-private.reason" },
  "jelly:read": { reason: "读取你的 Jelly 日程、分类和随手记", key: "jelly.permission.jelly-read.reason" },
  "jelly:write": { reason: "新建、编辑或删除你的 Jelly 日程、分类和随手记", key: "jelly.permission.jelly-write.reason" },
} as const;

export const jellyManifest: PluginManifest = {
  summary: "Manage calendar events and tasks, repeating events, categories and notes with or without a date.", summary_text: { key: "jelly.directory.summary" },
  market: { category: "plan" },
  plugin_uuid: JELLY_PLUGIN_ID, name: "Jelly", name_text: { key: "jelly.directory.name" },
  publisher: { publisher_id: "molis" },
  entrypoints: [{ deployment: "local", entrypoint: "./index.mjs" }],
  permissions: localizeManifestPermissions([
    { permission: "artifact:write", reason: "将所选内容保存为可供发布的只读固定版本" },
    { permission: "storage:private", reason: "本机日程、分类和随手记" },
    ...JELLY_ACTION_PERMISSIONS.map(permission => ({ permission, reason: "按每项能力的授权读写个人日程和随手记" })),
  ], PERMISSION_REASONS),
  capabilities: { provides: [] }, artifacts: { produces: jellyPublications.map(p => p.produces), consumes: [] },
  push: { kinds: jellyPublications.map(p => p.push) },
  actions: localizeManifestActions([...JELLY_ACTIONS, ...jellyPublications.flatMap(p => p.actions)], ACTION_TEXT),
  // What another plugin's background task may be let read, one switch per group (specs/proactive-assistant/schedule-task-reads.md §3.2).
  read_groups: [
    {
      group_id: "calendar",
      title: "日历",
      title_text: { key: "jelly.read-group.calendar.title" },
      description: "日程与分类",
      description_text: { key: "jelly.read-group.calendar.description" },
      actions: ["jelly.calendar.list", "jelly.item.get", "jelly.item.subject.read"],
    },
    {
      group_id: "notes",
      title: "随手记",
      title_text: { key: "jelly.read-group.notes.title" },
      description: "随手记全文与搜索",
      description_text: { key: "jelly.read-group.notes.description" },
      actions: ["jelly.note.days", "jelly.note.list", "jelly.note.get", "jelly.note.subject.read", "jelly.content.list", "jelly.content.read"],
    },
  ],
  // Each partition's own calendar and notes (specs/unified-partition-plugins §4.2, batch 108); its open entries are the overview's events.
  databases: { partition: JELLY_DATABASE },
  overview_projection: JELLY_OVERVIEW,
  presentation: jellyPresentation,
  mainline: { refresh: { interval_ms: 60_000, revalidate_on_visible: true } },
  sync: jellySync,
  ui: { style_features: ["list-stage", "recurrence-editor"], locales: { default: "zh", available: ["zh", "en", "ja"], text_prefix: "jelly" },
    help: {
      default_topic: "page",
      topics: [{
        id: "page",
        title: { key: "jelly.help.title" },
        sections: [
          { id: "what", heading: { key: "common.help.section-what" }, body: { key: "jelly.help.what" } },
          { id: "examples", heading: { key: "common.help.section-examples" }, items: [{ key: "jelly.help.example-1" }, { key: "jelly.help.example-2" }] },
          { id: "scope", heading: { key: "common.help.section-scope" }, body: { key: "jelly.help.scope" } },
        ],
      }],
    }, search_row: { selector: "[data-jelly-id]", id_dataset: "jellyId" }, contributions: [JELLY_UI_CONTRIBUTION_ID], views: [{ view_id: "jelly", slot: "navigator", title: "Jelly", title_text: { key: "jelly.directory.name" }, contribution_id: JELLY_UI_CONTRIBUTION_ID, icon: "calendar", order: 34, group: "personal", accepts_objects: true, refresh: { revalidate_on_visible: true } }] },
};
