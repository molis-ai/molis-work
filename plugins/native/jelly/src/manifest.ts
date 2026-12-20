import { jellyPublications } from "./publication.js";
import { jellySync } from "./replication.js";
import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { JELLY_PLUGIN_ID } from "./contract.js";
import { JELLY_UI_CONTRIBUTION_ID } from "./ui.js";
import { JELLY_ACTIONS, JELLY_ACTION_PERMISSIONS } from "./actions.js";
import { localizeManifestActions, localizeManifestPermissions } from "@molis-ai/molis-work-plugin-sdk";
import { ACTION_TEXT, PERMISSION_REASONS } from "./action-text.js";
import { JELLY_OVERVIEW } from "./overview.js";
import { JELLY_DATABASE } from "./database.js";
export const jellyManifest: PluginManifest = {
  summary: "Manage calendar events and tasks, weekly recurrences, categories and notes with or without a date.", summary_text: { key: "jelly.directory.summary" },
  market: { category: "plan" },
  plugin_uuid: JELLY_PLUGIN_ID, name: "Jelly", name_text: { key: "jelly.directory.name" },
  publisher: { publisher_id: "molis" },
  entrypoints: [{ deployment: "local", entrypoint: "./index.mjs" }],
  permissions: localizeManifestPermissions([
    { permission: "artifact:write", reason: "将所选内容固定为可发布的版本" },
    { permission: "storage:private", reason: "本机日程、分类和随手记" },
    ...JELLY_ACTION_PERMISSIONS.map(permission => ({ permission, reason: "按每项能力的授权读写个人日程和随手记" })),
  ], PERMISSION_REASONS),
  capabilities: { provides: [] }, artifacts: { produces: jellyPublications.map(p => p.produces), consumes: [] },
  push: { kinds: jellyPublications.map(p => p.push) },
  actions: localizeManifestActions([...JELLY_ACTIONS, ...jellyPublications.flatMap(p => p.actions)], ACTION_TEXT),
  // What another plugin's background task may be let read, one switch per group (specs/proactive-assistant/schedule-task-reads.md §3.2).
  // 日历 is the person's 日程 without the notes; 随手记 (full text, search) is a switch of its own.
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
  sync: jellySync,
  ui: { locales: { default: "zh", available: ["zh", "en", "ja"], text_prefix: "jelly" },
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
    }, search_row: { selector: "[data-jelly-id]", id_dataset: "jellyId" }, contributions: [JELLY_UI_CONTRIBUTION_ID], views: [{ view_id: "jelly", slot: "navigator", title: "Jelly", contribution_id: JELLY_UI_CONTRIBUTION_ID, icon: "calendar", hue: "mint", order: 34, group: "personal", accepts_objects: true, refresh: { revalidate_on_visible: true } }] },
};
