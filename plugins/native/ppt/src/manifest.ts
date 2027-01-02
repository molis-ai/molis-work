import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PromptDeclaration } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import type { PluginMethodDefinition } from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import { localizeManifestActions, localizeManifestPermissions, skillBodyPath } from "@molis-ai/molis-work-plugin-sdk";
import { methodBody } from "./native-markdown.js";
import {
  PPT_ARTIFACT_SCHEMA_VERSION,
  PPT_ARTIFACT_TYPE_ID,
  PPT_PLUGIN_ID,
  PPT_SUBJECT_KIND,
} from "./contract.js";
import { PPT_UI_CONTRIBUTION_ID } from "./ui.js";
import { pptActions, PPT_ACTION_PERMISSIONS, pptContentActions } from "./actions.js";
import { PPT_PICTURE_BODY_BYTES } from "./pictures.js";
import { PPT_DATABASE, pptSync } from "./store.js";

export { PPT_PLUGIN_ID };

const compose = "Create or revise an editable slide deck for a particular audience, using the supplied material, charts and speaker notes.";
export const pptMethods: readonly PluginMethodDefinition[] = [{
  skill_id: "ppt-compose", name: "Make a presentation", summary: compose, description: compose,
  when_to_use: "Turn a brief or document into slides, revise a presentation, prepare speaker notes, check a deck or export it to PowerPoint.",
  when_not_to_use: "For an ordinary document summary, a speech without slides or a standalone chart outside a deck, use the corresponding writing or analysis tools.",
  tools: ["find-capabilities", "read-capability", "change-capability", "ask-user"],
  applies_to: "assistant", body: methodBody("ppt-compose"),
}];

/** The outline generator's prompt is independent of the Assistant's deck-making method. */
export const pptPrompts: readonly PromptDeclaration[] = [
  // A slide outline drafted from text the person pasted. The text is the data.
  { prompt_id: "ppt.draft-outline", kind: "instruction", class: "editable", reply_language: "follow", person_words: false,
    title: { key: "ppt.agent-prompt.ppt-draft-outline.title" }, purpose: { key: "ppt.agent-prompt.ppt-draft-outline.purpose" },
    used_by: [{ key: "ppt.agent-prompt.ppt-draft-outline.used-by-1" }] },
];

const ACTION_TEXT = {
  "ppt.artifacts.preview": ["ppt.cap.artifacts-preview.title", "ppt.cap.artifacts-preview.description"],
  "ppt.artifacts.pin": ["ppt.cap.artifacts-pin.title", "ppt.cap.artifacts-pin.description"],
  "ppt.artifacts.compare": ["ppt.cap.artifacts-compare.title", "ppt.cap.artifacts-compare.description"],
  "ppt.artifacts.continue": ["ppt.cap.artifacts-continue.title", "ppt.cap.artifacts-continue.description"],
  "ppt.list": ["ppt.cap.list.title", "ppt.cap.list.description"],
  "ppt.get": ["ppt.cap.get.title", "ppt.cap.get.description"],
  "ppt.create": ["ppt.cap.create.title", "ppt.cap.create.description"],
  "ppt.update": ["ppt.cap.update.title", "ppt.cap.update.description"],
  "ppt.delete": ["ppt.cap.delete.title", "ppt.cap.delete.description"],
  "ppt.restore": ["ppt.cap.restore.title", "ppt.cap.restore.description"],
  "ppt.export": ["ppt.cap.export.title", "ppt.cap.export.description"],
  "ppt.pptx": ["ppt.cap.pptx.title", "ppt.cap.pptx.description"],
  "ppt.preview": ["ppt.cap.preview.title", "ppt.cap.preview.description"],
  "ppt.preview_ai": ["ppt.cap.preview-ai.title", "ppt.cap.preview-ai.description"],
  "ppt.outline": ["ppt.cap.outline.title", "ppt.cap.outline.description"],
  "ppt.outline_ai": ["ppt.cap.outline-ai.title", "ppt.cap.outline-ai.description"],
  "ppt.outline_pages": ["ppt.cap.outline-pages.title", "ppt.cap.outline-pages.description"],
  "ppt.images.sources": ["ppt.cap.images-sources.title", "ppt.cap.images-sources.description"],
  "ppt.images.document": ["ppt.cap.images-document.title", "ppt.cap.images-document.description"],
  "ppt.images.add": ["ppt.cap.images-add.title", "ppt.cap.images-add.description"],
  "ppt.images.read": ["ppt.cap.images-read.title", "ppt.cap.images-read.description"],
  "ppt.charts.tables": ["ppt.cap.charts-tables.title", "ppt.cap.charts-tables.description"],
  "ppt.charts.read": ["ppt.cap.charts-read.title", "ppt.cap.charts-read.description"],
  "ppt.charts.set": ["ppt.cap.charts-set.title", "ppt.cap.charts-set.description"],
  "ppt.charts.check": ["ppt.cap.charts-check.title", "ppt.cap.charts-check.description"],
  "ppt.charts.refresh": ["ppt.cap.charts-refresh.title", "ppt.cap.charts-refresh.description"],
  "ppt.placement.export": ["ppt.cap.placement-export.title", "ppt.cap.placement-export.description"],
  "ppt.placement.put": ["ppt.cap.placement-put.title", "ppt.cap.placement-put.description"],
  "ppt.placement.remove": ["ppt.cap.placement-remove.title", "ppt.cap.placement-remove.description"],
  "ppt.search.entries": ["ppt.cap.search-entries.title", "ppt.cap.search-entries.description"],
  "ppt.files.entries": ["ppt.cap.files-entries.title", "ppt.cap.files-entries.description"],
  "ppt.subject.read": ["ppt.cap.subject-read.title", "ppt.cap.subject-read.description"],
  "ppt.content.list": ["ppt.cap.content-list.title", "ppt.cap.content-list.description"],
  "ppt.content.read": ["ppt.cap.content-read.title", "ppt.cap.content-read.description"],
  "ppt.content.receive": ["ppt.cap.content-receive.title", "ppt.cap.content-receive.description"],
  "ppt.content.create": ["ppt.cap.content-create.title", "ppt.cap.content-create.description"],
} as const;

const PERMISSION_REASONS = {
  "ppt:read": { reason: "查看当前项目的演示稿、幻灯片与配色设置", key: "ppt.permission.ppt-read.reason" },
  "ppt:write": { reason: "新建、编辑、删除演示稿，以及按大纲生成或替换幻灯片", key: "ppt.permission.ppt-write.reason" },
  "model:invoke": { reason: "在你明确触发 AI 整理大纲时调用已配置的文字模型", key: "ppt.permission.model-invoke.reason" },
  "actions:delegate": { reason: "从项目里已安装的其他插件读取文字、图片和表格汇总，用来生成大纲和放进幻灯片", key: "ppt.permission.actions-delegate.reason" },
  "storage:private": { reason: "在这台电脑上保存当前项目的演示稿", key: "ppt.permission.storage-private.reason" },
  "artifact:write": { reason: "把演示稿保存为成果库里的固定版本", key: "ppt.permission.artifact-write.reason" },
} as const;

const PPT_BODY_BYTES = 1_000_000;

export const pptManifest: PluginManifest = {
  methods: pptMethods.map(({ body: _body, ...method }) => ({ ...method, tools: [...method.tools], body: skillBodyPath(method.skill_id) })),
  prompts: pptPrompts,
  plugin_uuid: PPT_PLUGIN_ID,
  sync: pptSync,
  name: "PPT", name_text: { key: "ppt.directory.name" },
  summary: "Write an outline, present slides, or export to PowerPoint.", summary_text: { key: "ppt.directory.summary" },
  market: { category: "write" },
  publisher: { publisher_id: "molis" },
  entrypoints: [{ deployment: "local", entrypoint: "./index.mjs" }],
  actions: localizeManifestActions([...Object.values(pptActions), ...Object.values(pptContentActions)], ACTION_TEXT),
  databases: { partition: PPT_DATABASE },
  routes: [
    { route_id: "ppt.list", method: "GET", path: "/ppt" },
    { route_id: "ppt.outline_pages", method: "GET", path: "/ppt/outline-pages" },
    { route_id: "ppt.images.sources", method: "GET", path: "/ppt/picture-documents" },
    { route_id: "ppt.images.document", method: "GET", path: "/ppt/document-pictures" },
    { route_id: "ppt.charts.tables", method: "GET", path: "/ppt/chart-tables" },
    { route_id: "ppt.charts.read", method: "GET", path: "/ppt/chart-figures" },
    { route_id: "ppt.create", method: "POST", path: "/ppt", max_body_bytes: PPT_BODY_BYTES },
    { route_id: "ppt.get", method: "GET", path: "/ppt/:id" },
    { route_id: "ppt.update", method: "POST", path: "/ppt/:id", max_body_bytes: PPT_BODY_BYTES },
    { route_id: "ppt.delete", method: "POST", path: "/ppt/:id/delete", max_body_bytes: PPT_BODY_BYTES },
    { route_id: "ppt.export", method: "GET", path: "/ppt/:id/export" },
    { route_id: "ppt.pptx", method: "GET", path: "/ppt/:id/pptx" },
    { route_id: "ppt.pin", method: "POST", path: "/ppt/:id/pin", max_body_bytes: PPT_BODY_BYTES },
    { route_id: "ppt.preview", method: "POST", path: "/ppt/:id/preview", max_body_bytes: PPT_BODY_BYTES },
    { route_id: "ppt.preview_ai", method: "POST", path: "/ppt/:id/preview-ai", max_body_bytes: PPT_BODY_BYTES },
    { route_id: "ppt.outline", method: "POST", path: "/ppt/:id/outline", max_body_bytes: PPT_BODY_BYTES },
    { route_id: "ppt.outline_ai", method: "POST", path: "/ppt/:id/outline-ai", max_body_bytes: PPT_BODY_BYTES },
    { route_id: "ppt.images.add", method: "POST", path: "/ppt/:id/images", max_body_bytes: PPT_PICTURE_BODY_BYTES },
    { route_id: "ppt.images.read", method: "GET", path: "/ppt/:id/images/:image" },
    { route_id: "ppt.charts.check", method: "GET", path: "/ppt/:id/charts" },
    { route_id: "ppt.charts.set", method: "POST", path: "/ppt/:id/charts", max_body_bytes: PPT_BODY_BYTES },
    { route_id: "ppt.charts.refresh", method: "POST", path: "/ppt/:id/charts/refresh", max_body_bytes: PPT_BODY_BYTES },
  ],
  permissions: localizeManifestPermissions([
    ...PPT_ACTION_PERMISSIONS.filter(permission => permission !== "artifact:write").map(permission => ({ permission,
      reason: permission === "model:invoke" ? "让模型把文字整理成大纲（显式调用）" : "演示稿动作" })),
    { permission: "actions:delegate", reason: "从项目里已安装的其他插件读取文字、图片和表格汇总，用来生成大纲和放进幻灯片" },
    { permission: "storage:private", reason: "本机演示稿库" },
    { permission: "artifact:write", reason: "把演示稿存为成果" },
  ], PERMISSION_REASONS),
  capabilities: { provides: [] },
  artifacts: {
    produces: [{ artifact_type_id: PPT_ARTIFACT_TYPE_ID, schema_version: PPT_ARTIFACT_SCHEMA_VERSION, title: "演示稿", title_text: { key: "ppt.artifacts.type-title" }, searchable_fields: ["bullets"],
      preview: { capability_id: "ppt.artifacts.preview" }, pin: { capability_id: "ppt.artifacts.pin" },
      compare: { capability_id: "ppt.artifacts.compare" } }],
    consumes: [],
  },
  push: { kinds: [{ kind: PPT_SUBJECT_KIND, pin_action: pptActions.artifactPin.capability_id,
    preview_action: pptActions.artifactPreview.capability_id, continue_action: pptActions.artifactContinue.capability_id }] },
  ui: { locales: { default: "zh", available: ["zh", "en", "ja"], text_prefix: "ppt" },
    help: {
      default_topic: "page",
      topics: [{
        id: "page",
        title: { key: "ppt.help.title" },
        sections: [
          { id: "what", heading: { key: "common.help.section-what" }, body: { key: "ppt.help.what" } },
          { id: "examples", heading: { key: "common.help.section-examples" }, items: [{ key: "ppt.help.example-1" }, { key: "ppt.help.example-2" }] },
          { id: "scope", heading: { key: "common.help.section-scope" }, body: { key: "ppt.help.scope" } },
          { id: "advanced", heading: { key: "common.help.section-advanced" }, collapsible: true, summary: { key: "ppt.help.advanced-summary" }, body: { key: "ppt.help.advanced" } },
        ],
      }],
    },
    contributions: [PPT_UI_CONTRIBUTION_ID],
    search_row: { selector: "[data-ppt-id]", id_dataset: "pptId" },
    views: [
      { view_id: "directory", slot: "navigator", refresh: { revalidate_on_visible: true }, title: "PPT", title_text: { key: "ppt.directory.name" }, contribution_id: PPT_UI_CONTRIBUTION_ID, icon: "presentation", order: 59, group: "make", accepts_objects: true },
    ],
  },
};
