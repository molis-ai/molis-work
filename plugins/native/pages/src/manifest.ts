import type { PromptDeclaration } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { PAGES_ARTIFACT_SCHEMA_VERSION, PAGES_ARTIFACT_TYPE_ID, PAGES_PLUGIN_ID } from "./contract.js";
import { methodBody } from "./native-markdown.js";
import type { PluginMethodDefinition } from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import { PAGES_ACTIONS, PAGES_ACTION_PERMISSIONS } from "./actions.js";
import { localizeManifestActions, localizeManifestPermissions, skillBodyPath } from "@molis-ai/molis-work-plugin-sdk";
import { pagesContentActions } from "./content-actions.js";
import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { IMPORTED_DOCUMENT_READ_TYPES } from "@molis-ai/molis-work-contracts/modules/artifacts";
import { PAGES_COMMENT_ICON, PAGES_UI_CONTRIBUTION_ID } from "./ui.js";
import { PAGES_DATABASE, PAGES_SUBJECT_KIND, pagesPresentation } from "./store-support.js";
import { pagesSyncDeclaration } from "./replication.js";

export const ACTION_TEXT = {
  "pages.comments.list": ["pages.cap.comments-list.title", "pages.cap.comments-list.description"],
  "pages.comments.append": ["pages.cap.comments-append.title", "pages.cap.comments-append.description"],
  "pages.comments.context": ["pages.cap.comments-context.title", "pages.cap.comments-context.description"],
  "pages.comments.reply": ["pages.cap.comments-reply.title", "pages.cap.comments-reply.description"],
  "pages.landing.link": ["pages.attach.link.verb", "pages.cap.landing-link.description"],
  "pages.landing.insert": ["pages.cap.landing-insert.title", "pages.cap.landing-insert.description"],
  "pages.landing.replace": ["pages.cap.landing-replace.title", "pages.cap.landing-replace.description"],
  "pages.landing.quote": ["pages.cap.landing-quote.title", "pages.cap.landing-quote.description"],
  "pages.landing.append": ["pages.cap.landing-append.title", "pages.cap.landing-append.description"],
  "pages.presentation.values": ["pages.cap.presentation-values.title", "pages.cap.presentation-values.description"],
  "pages.presentation.overview": ["pages.cap.presentation-overview.title", "pages.cap.presentation-overview.description"],
  "pages.subject.read": ["pages.cap.subject-read.title", "pages.cap.subject-read.description"],
  "pages.fragment.offers": ["pages.cap.fragment-offers.title", "pages.cap.fragment-offers.description"],
  "pages.file.offers": ["pages.cap.file-offers.title", "pages.cap.file-offers.description"],
  "pages.intake.offers": ["pages.cap.intake-offers.title", "pages.cap.intake-offers.description"],
  "pages.search.entries": ["pages.cap.search-entries.title", "pages.cap.search-entries.description"],
  "pages.files.entries": ["pages.cap.files-entries.title", "pages.cap.files-entries.description"],
  "pages.files.content": ["pages.cap.files-content.title", "pages.cap.files-content.description"],
  "pages.artifacts.preview": ["pages.cap.artifacts-preview.title", "pages.cap.artifacts-preview.description"],
  "pages.artifacts.pin": ["pages.cap.artifacts-pin.title", "pages.cap.artifacts-pin.description"],
  "pages.artifacts.compare": ["pages.cap.artifacts-compare.title", "pages.cap.artifacts-compare.description"],
  "pages.artifacts.diff": ["pages.cap.artifacts-diff.title", "pages.cap.artifacts-diff.description"],
  "pages.artifacts.continue": ["pages.cap.artifacts-continue.title", "pages.cap.artifacts-continue.description"],
  "pages.artifacts.referrers": ["pages.cap.artifacts-referrers.title", "pages.cap.artifacts-referrers.description"],
  "pages.placement.export": ["pages.cap.placement-export.title", "pages.cap.placement-export.description"],
  "pages.placement.put": ["pages.cap.placement-put.title", "pages.cap.placement-put.description"],
  "pages.placement.remove": ["pages.cap.placement-remove.title", "pages.cap.placement-remove.description"],
  "pages.folders.list": ["pages.cap.folders-list.title", "pages.cap.folders-list.description"],
  "pages.folders.get": ["pages.cap.folders-get.title", "pages.cap.folders-get.description"],
  "pages.generations.subject": ["pages.cap.generations-subject.title", "pages.cap.generations-subject.description"],
  "pages.versions.list": ["pages.cap.versions-list.title", "pages.cap.versions-list.description"],
  "pages.versions.get": ["pages.cap.versions-get.title", "pages.cap.versions-get.description"],
  "pages.versions.docx": ["pages.cap.versions-docx.title", "pages.cap.versions-docx.description"],
  "pages.list": ["pages.cap.list.title", "pages.cap.list.description"],
  "pages.templates": ["pages.cap.templates.title", "pages.cap.templates.description"],
  "pages.templates.save": ["pages.cap.templates-save.title", "pages.cap.templates-save.description"],
  "pages.templates.default": ["pages.cap.templates-default.title", "pages.cap.templates-default.description"],
  "pages.get": ["pages.cap.get.title", "pages.cap.get.description"],
  "pages.create": ["pages.cap.create.title", "pages.cap.create.description"],
  "pages.pictures.add": ["pages.cap.pictures-add.title", "pages.cap.pictures-add.description"],
  "pages.pictures.get": ["pages.cap.pictures-get.title", "pages.cap.pictures-get.description"],
  "pages.pictures.missing": ["pages.cap.pictures-missing.title", "pages.cap.pictures-missing.description"],
  "pages.discard": ["pages.cap.discard.title", "pages.cap.discard.description"],
  "pages.update": ["pages.cap.update.title", "pages.cap.update.description"],
  "pages.revert": ["pages.cap.revert.title", "pages.cap.revert.description"],
  "pages.changes.read": ["pages.cap.changes.title", "pages.cap.changes.description"],
  "pages.delete": ["pages.cap.delete.title", "pages.cap.delete.description"],
  "pages.restore": ["pages.cap.restore.title", "pages.cap.restore.description"],
  "pages.batch.revert": ["pages.cap.batch-revert.title", "pages.cap.batch-revert.description"],
  "pages.content.discard": ["pages.cap.content-discard.title", "pages.cap.content-discard.description"],
  "pages.folders.create": ["pages.cap.folders-create.title", "pages.cap.folders-create.description"],
  "pages.folders.update": ["pages.cap.folders-update.title", "pages.cap.folders-update.description"],
  "pages.folders.delete": ["pages.cap.folders-delete.title", "pages.cap.folders-delete.description"],
  "pages.folders.restore": ["pages.cap.folders-restore.title", "pages.cap.folders-restore.description"],
  "pages.import.preview": ["pages.cap.import-preview.title", "pages.cap.import-preview.description"],
  "pages.import": ["pages.cap.import.title", "pages.cap.import.description"],
  "pages.documents.import": ["pages.cap.documents-import.title", "pages.cap.documents-import.description"],
  "pages.documents.body_from_markdown": ["pages.cap.documents-body-from-markdown.title", "pages.cap.documents-body-from-markdown.description"],
  "pages.generations.list": ["pages.cap.generations-list.title", "pages.cap.generations-list.description"],
  "pages.generations.get": ["pages.cap.generations-get.title", "pages.cap.generations-get.description"],
  "pages.generate": ["pages.cap.generate.title", "pages.cap.generate.description"],
  "pages.ai": ["pages.cap.ai.title", "pages.cap.ai.description"],
  "pages.extract": ["pages.cap.extract.title", "pages.cap.extract.description"],
  "pages.onboarding.documents": ["pages.cap.onboarding-documents.title", "pages.cap.onboarding-documents.description"],
  "pages.content.list": ["pages.cap.content-list.title", "pages.cap.content-list.description"],
  "pages.content.read": ["pages.cap.content-read.title", "pages.cap.content-read.description"],
  "pages.content.pictures": ["pages.cap.content-pictures.title", "pages.cap.content-pictures.description"],
  "pages.content.receive": ["pages.cap.content-receive.title", "pages.cap.content-receive.description"],
  "pages.content.create": ["pages.cap.content-create.title", "pages.cap.content-create.description"],
} as const;

export const PERMISSION_REASONS = {
  "pages:read": { reason: "读取当前空间的文档与文件夹", key: "pages.permission.pages-read.reason" },
  "pages:write": { reason: "在当前空间新建、编辑、整理或删除文档与文件夹", key: "pages.permission.pages-write.reason" },
  "materials:read": { reason: "读取导入的文件与材料内容，用于预览、导入或基于固定版本新建文档", key: "pages.permission.materials-read.reason" },
  "model:invoke": { reason: "调用已配置的文字模型，生成写作建议或根据材料起草文档", key: "pages.permission.model-invoke.reason" },
  "storage:private": { reason: "在本机保存当前空间的文档、文件夹和编辑记录", key: "pages.permission.storage-private.reason" },
  "artifact:write": { reason: "将文档保存为成果库中的固定版本", key: "pages.permission.artifact-write.reason" },
  "artifact:read": { reason: "读取已保存的文档固定版本，用于版本编号、恢复或对比改动", key: "pages.permission.artifact-read.reason" },
  "goals:read": { reason: "项目启用「目标」时，读取目标列表以选择文档所属的目标", key: "pages.permission.goals-read.reason" },
} as const;

/** Everything Pages tells a model, as its Manifest declares it. Each body is `prompts/<prompt_id>.md`. */
export const pagesPrompts: readonly PromptDeclaration[] = [
  // Writing keeps the source language unless a translation supplies its own target.
  { prompt_id: "pages.writing-assistant", kind: "instruction", class: "editable", reply_language: "none",
    title: { key: "pages.agent-prompt.pages-writing-assistant.title" }, purpose: { key: "pages.agent-prompt.pages-writing-assistant.purpose" },
    used_by: [{ key: "pages.agent-prompt.pages-writing-assistant.used-by-1" }],
    skills: [{ source: { kind: "plugin", plugin_id: PAGES_PLUGIN_ID }, skill_id: "pages-writing" }] },
  // Translations without an explicit target follow the current reply language, including for calls without a page.
  { prompt_id: "pages.translate", kind: "instruction", class: "editable", reply_language: "follow",
    title: { key: "pages.agent-prompt.pages-translate.title" }, purpose: { key: "pages.agent-prompt.pages-translate.purpose" },
    used_by: [{ key: "pages.agent-prompt.pages-writing-assistant.used-by-1" }],
    skills: [{ source: { kind: "plugin", plugin_id: PAGES_PLUGIN_ID }, skill_id: "pages-writing" }] },
  // A document drafted from materials the person picked in Inbox. Title, their requirements and the materials are the data.
  { prompt_id: "pages.generate-from-materials", kind: "instruction", class: "editable", reply_language: "follow",
    title: { key: "pages.agent-prompt.pages-generate-from-materials.title" }, purpose: { key: "pages.agent-prompt.pages-generate-from-materials.purpose" },
    used_by: [{ key: "pages.agent-prompt.pages-generate-from-materials.used-by-1" }] },
];

/**
 * Methods Pages offers to other Agents (the Assistant, a Character) for business work. Each is declared in the
 * Manifest's `methods` with the same id, name, summary, tools, description, when_to_use, when_not_to_use and applies_to;
 * the Host registers the body from here. `applies_to` is "assistant": it works through the business tools Coding's roles lack.
 */
export const pagesSkills: readonly PluginMethodDefinition[] = [
  {
    skill_id: "meeting-notes",
    name: "Organize meeting notes",
    summary: "Use to turn raw meeting notes into actionable conclusions, tasks with owners and dates, and open questions, each grounded in the source. Create a document when requested.",
    tools: ["find-capabilities", "read-capability", "change-capability"],
    description: "Use to turn raw meeting notes into actionable conclusions, tasks with owners and dates, and open questions, each grounded in the source. Create a document when requested.",
    when_to_use: "Raw meeting notes, a transcript, or personal notes need to become conclusions, tasks, and open questions.",
    when_not_to_use: "Use the task organizer to add tasks directly to a list. Use this method only for meeting notes, never for general summaries.",
    applies_to: "assistant",
    body: methodBody("meeting-notes"),
  },
  {
    skill_id: "pages-writing",
    name: "Writing commands in a document",
    summary: "How to carry out each writing command on a passage: rewrite, translate, summarize, compare, merge, proofread, expand, reader, coach and counter.",
    tools: [],
    description: "Use when rewriting, translating, summarizing, comparing, merging, proofreading or commenting on a passage of a document, so each command does what its name says.",
    when_to_use: "A passage of a document is to be rewritten, translated, summarized, compared, merged, proofread, expanded or critiqued.",
    when_not_to_use: "Drafting a whole new document from materials; organizing meeting notes (use Organize meeting notes).",
    applies_to: "assistant",
    body: methodBody("pages-writing"),
  },
];

export { PAGES_PLUGIN_ID };

/** The template the person's new documents start from, by its `template_key`; it follows the person to every space and device. */
export const PAGES_DEFAULT_TEMPLATE = "default_template";

const PAGES_BODY_BYTES = 1_000_000;
/** L5-16. The larger document envelope covers UTF-8, block identities and edited_blocks, or base64 files for import. */
const PAGES_DOCUMENT_BYTES = 15_000_000;
/** L5-16. One picture (`MATERIAL_FILE_MAX_BYTES`) as Base64 in its JSON envelope. */
const PAGES_PICTURE_BYTES = 45_000_000;

export const pagesManifest: PluginManifest = {
  prompts: pagesPrompts,
  plugin_uuid: PAGES_PLUGIN_ID,
  sync: pagesSyncDeclaration,
  realtime: { rooms: true },
  presentation: pagesPresentation,
  name: "Pages", name_text: { key: "pages.directory.name" },
  summary: "Write and organize documents. Export to Word, Markdown or HTML, or save as PDF from the print dialog.", summary_text: { key: "pages.directory.summary" },
  market: { category: "write" },
  // Offered to other Agents for business work; bodies in ./skills.ts.
  methods: pagesSkills.map(({ body: _body, ...declared }) => ({ ...declared, tools: [...declared.tools], body: skillBodyPath(declared.skill_id) })),
  publisher: { publisher_id: "molis" },
  entrypoints: [{ deployment: "local", entrypoint: "./index.mjs" }],
  // Declaration order is match order: the fixed paths come before the ones that take a document id.
  databases: { partition: PAGES_DATABASE },
  person_settings: { keys: [{ key: PAGES_DEFAULT_TEMPLATE, kind: "preference", portable: true }] },
  routes: [
    { route_id: "pages.comments.list", method: "GET", path: "/pages/:id/comments" },
    { route_id: "pages.comments.append", method: "POST", path: "/pages/:id/comments", max_body_bytes: PAGES_BODY_BYTES },
    { route_id: "pages.list", method: "GET", path: "/pages" },
    { route_id: "pages.folders.list", method: "GET", path: "/pages/folders" },
    { route_id: "pages.folders.get", method: "GET", path: "/pages/folders/:id" },
    { route_id: "pages.templates", method: "GET", path: "/pages/templates" },
    { route_id: "pages.templates.default", method: "POST", path: "/pages/templates/default", max_body_bytes: PAGES_BODY_BYTES },
    { route_id: "pages.pictures.add", method: "POST", path: "/pages/pictures", max_body_bytes: PAGES_PICTURE_BYTES },
    { route_id: "pages.pictures.missing", method: "POST", path: "/pages/pictures/missing", max_body_bytes: PAGES_DOCUMENT_BYTES },
    { route_id: "pages.pictures.get", method: "GET", path: "/pages/pictures/:id" },
    { route_id: "pages.create", method: "POST", path: "/pages", max_body_bytes: PAGES_DOCUMENT_BYTES },
    { route_id: "pages.import.preview", method: "POST", path: "/pages/import/preview", max_body_bytes: PAGES_DOCUMENT_BYTES },
    { route_id: "pages.import", method: "POST", path: "/pages/import", max_body_bytes: PAGES_DOCUMENT_BYTES },
    { route_id: "pages.folders.create", method: "POST", path: "/pages/folders", max_body_bytes: PAGES_BODY_BYTES },
    { route_id: "pages.folders.update", method: "POST", path: "/pages/folders/:id", max_body_bytes: PAGES_BODY_BYTES },
    { route_id: "pages.folders.delete", method: "POST", path: "/pages/folders/:id/delete", max_body_bytes: PAGES_BODY_BYTES },
    { route_id: "pages.ai", method: "POST", path: "/pages/:id/ai", max_body_bytes: PAGES_BODY_BYTES },
    { route_id: "pages.pin", method: "POST", path: "/pages/:id/pin", max_body_bytes: PAGES_BODY_BYTES },
    { route_id: "pages.extract", method: "POST", path: "/pages/:id/extract", max_body_bytes: PAGES_BODY_BYTES },
    { route_id: "pages.templates.save", method: "POST", path: "/pages/:id/template", max_body_bytes: PAGES_BODY_BYTES },
    { route_id: "pages.versions.diff", method: "GET", path: "/pages/:id/versions/diff" },
    { route_id: "pages.versions.get", method: "GET", path: "/pages/:id/versions/content" },
    { route_id: "pages.versions.docx", method: "GET", path: "/pages/:id/versions/docx" },
    { route_id: "pages.versions.list", method: "GET", path: "/pages/:id/versions" },
    { route_id: "pages.get", method: "GET", path: "/pages/:id" },
    { route_id: "pages.update", method: "POST", path: "/pages/:id", max_body_bytes: PAGES_DOCUMENT_BYTES },
    { route_id: "pages.delete", method: "POST", path: "/pages/:id/delete", max_body_bytes: PAGES_BODY_BYTES },
    { route_id: "pages.discard", method: "POST", path: "/pages/:id/discard", max_body_bytes: PAGES_BODY_BYTES },
  ],
  permissions: localizeManifestPermissions([
    ...PAGES_ACTION_PERMISSIONS.filter(permission => permission !== "artifact:write" && permission !== "artifact:read").map(permission => ({ permission, reason: "读写交接内容" })),
    { permission: "storage:private", reason: "本机文档库" },
    { permission: "artifact:write", reason: "把文档存为成果" },
    { permission: "artifact:read", reason: "读取自己固定的文档以编号、恢复或对比版本" },
    { permission: "goals:read", reason: "项目启用 Goals 时选择文档所属的目标" },
  ], PERMISSION_REASONS),
  capabilities: { provides: [] },
  actions: localizeManifestActions([...PAGES_ACTIONS, ...Object.values(pagesContentActions)], ACTION_TEXT),
  artifacts: {
    produces: [{ artifact_type_id: PAGES_ARTIFACT_TYPE_ID, schema_version: PAGES_ARTIFACT_SCHEMA_VERSION, title: "文档", title_text: { key: "pages.artifacts.type-title" },
      preview: { capability_id: "pages.artifacts.preview" }, pin: { capability_id: "pages.artifacts.pin" },
      compare: { capability_id: "pages.artifacts.compare" } }],
    // Pages also continues from imported files it can read (artifact-positioning A3, A4b): its continue action's intake names them.
    consumes: [...IMPORTED_DOCUMENT_READ_TYPES],
  },
  // What a published document says is its title and body alone: its folder and Goal are left out when it is fixed (`fixedPagesContent`).
  push: { kinds: [{ kind: PAGES_SUBJECT_KIND, pin_action: "pages.artifacts.pin", preview_action: "pages.artifacts.preview", continue_action: "pages.artifacts.continue" }] },
  ui: { locales: { default: "zh", available: ["zh", "en", "ja"], text_prefix: "pages" },
    help: {
      default_topic: "page",
      topics: [{
        id: "page",
        title: { key: "pages.help.title" },
        sections: [
          { id: "what", heading: { key: "common.help.section-what" }, body: { key: "pages.help.what" } },
          { id: "examples", heading: { key: "common.help.section-examples" }, items: [{ key: "pages.help.example-1" }, { key: "pages.help.example-2" }] },
          { id: "scope", heading: { key: "common.help.section-scope" }, body: { key: "pages.help.scope" } },
          { id: "advanced", heading: { key: "common.help.section-advanced" }, collapsible: true, summary: { key: "pages.help.advanced-summary" }, body: { key: "pages.help.advanced" } },
        ],
      }],
    },
    contributions: [PAGES_UI_CONTRIBUTION_ID],
    style_features: ["context-toolbar", "heading-index", "list-stage"],
    search_row: { selector: "button[data-page-id]", id_dataset: "pageId" },
    views: [
      { view_id: "comments", slot: "side", context_binding: "focused-object", title: "评论与备注", title_text: { key: "pages.directory.view-comments" }, contribution_id: PAGES_UI_CONTRIBUTION_ID, icon: PAGES_COMMENT_ICON, refresh: { revalidate_on_visible: true } },
      { view_id: "directory", slot: "navigator", title: "Pages", title_text: { key: "pages.directory.name" }, contribution_id: PAGES_UI_CONTRIBUTION_ID, icon: "note", order: 54, group: "make", accepts_objects: true, refresh: { revalidate_on_visible: true, revalidate_on_focus: true } },
    ],
  },
};
