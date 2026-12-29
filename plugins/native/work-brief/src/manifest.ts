import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { localizeManifestActions } from "@molis-ai/molis-work-plugin-sdk";
import { briefPublication } from "./briefs.js";
import { BRIEF_KIND, WORK_BRIEF_NAME, WORK_BRIEF_PLUGIN_ID, WORK_BRIEF_VIEW_ID } from "./model.js";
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
  "work-brief.briefs.refresh": ["work-brief.actions.briefs-refresh.title", "work-brief.actions.briefs-refresh.description"],
  "work-brief.briefs.edit": ["work-brief.actions.briefs-edit.title", "work-brief.actions.briefs-edit.description"],
  "work-brief.proposals.resolve": ["work-brief.actions.proposals-resolve.title", "work-brief.actions.proposals-resolve.description"],
  "work-brief.versions.fix": ["work-brief.actions.versions-fix.title", "work-brief.actions.versions-fix.description"],
  "work-brief.next.run": ["work-brief.actions.next-run.title", "work-brief.actions.next-run.description"],
  "work-brief.next.set": ["work-brief.actions.next-set.title", "work-brief.actions.next-set.description"],
  "work-brief.presentation.values": ["work-brief.actions.presentation-values.title", "work-brief.actions.presentation-values.description"],
  "work-brief.presentation.overview": ["work-brief.actions.presentation-overview.title", "work-brief.actions.presentation-overview.description"],
  "work-brief.search.entries": ["work-brief.actions.search-entries.title", "work-brief.actions.search-entries.description"],
  "work-brief.subject.read": ["work-brief.actions.subject-read.title", "work-brief.actions.subject-read.description"],
  "io.molis.work.work-brief.brief.preview": ["work-brief.actions.artifacts-preview.title", "work-brief.actions.artifacts-preview.description"],
} as const;

const PROJECT_ACTIONS = [...Object.values(workBriefActions), ...workBriefPresentationActions, ...briefPublication.actions];

/**
 * Work Brief: a partition's brief (how each source stands, sentences with what they stand on, what waits for the person, next steps), its
 * versions and revisions. One instance per partition it is enabled in, the personal space as well as each project, each with its own library
 * (`databases.partition`); the partition's own brief keeps a `brief` row in the platform's overview table, which is how the personal space
 * sees every partition's brief (`overview.read@1`). It names no other plugin: sources are whatever the action directory offers the caller (a
 * home overview, an object reader), so a partition without Goals is complete.
 */
export const workBriefManifest: PluginManifest = {
  plugin_uuid: WORK_BRIEF_PLUGIN_ID,
  name: WORK_BRIEF_NAME, name_text: { key: "work-brief.directory.name" },
  summary: "Review project status, the evidence or gaps behind each claim, items needing attention and possible next steps.", summary_text: { key: "work-brief.directory.summary" },
  market: { category: "inform" },
  publisher: { publisher_id: "molis" },
  entrypoints: [{ deployment: "local", entrypoint: "./index.mjs" }],
  permissions: [
    { permission: "work-brief:read", reason: "读取简报、历史版本与引用依据", reason_text: { key: "work-brief.permission.work-brief-read.reason" } },
    { permission: "work-brief:write", reason: "保存、刷新、修改和固定简报", reason_text: { key: "work-brief.permission.work-brief-write.reason" } },
    { permission: "storage:private", reason: "保存简报正文、历史版本、人工修改与下一步处理记录", reason_text: { key: "work-brief.permission.storage-private.reason" } },
    { permission: "actions:delegate", reason: "按你的权限读取各来源概况与依据，并在你点击下一步时执行对应操作", reason_text: { key: "work-brief.permission.actions-delegate.reason" } },
    { permission: "artifact:write", reason: "把固定下来的简报版本存为成果", reason_text: { key: "work-brief.permission.artifact-write.reason" } },
  ],
  presentation: workBriefPresentation,
  actions: localizeManifestActions(PROJECT_ACTIONS, ACTION_TEXT),
  read_groups: [{ group_id: "work-brief", title: "简报", title_text: { key: "work-brief.read-group.work-brief.title" },
    description: "项目的简报、它的版本与依据", description_text: { key: "work-brief.read-group.work-brief.description" },
    actions: [workBriefActions.list.capability_id, workBriefActions.get.capability_id, workBriefActions.versions.capability_id, "work-brief.subject.read", WORK_BRIEF_SEARCH_ENTRIES] }],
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
  ui: { style_features: ["heading-index"], locales: { default: "zh", available: ["zh", "en", "ja"], text_prefix: "work-brief" },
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
