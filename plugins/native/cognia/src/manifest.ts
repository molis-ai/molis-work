import type { PromptDeclaration } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import type { PluginManifest, PluginRouteDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin";
import { localizeManifestActions, localizeManifestPermissions } from "@molis-ai/molis-work-plugin-sdk";
import { COGNIA_ACTIONS, COGNIA_ACTION_PERMISSIONS, cogniaPublications } from "./actions.js";
import { COGNIA_DATABASE } from "./store.js";
import { cogniaSync } from "./sync-validation.js";
import { COGNIA_PLUGIN_ID } from "./types.js";
import { COGNIA_UI_CONTRIBUTION_ID } from "./ui.js";

/** Everything Cognia tells a model, as its Manifest declares it. Each body is `prompts/<prompt_id>.md`. */
export const cogniaPrompts: readonly PromptDeclaration[] = [
  // A knowledge answer or synthesis from fixed material versions: the task, then the materials fenced under the fixed notice.
  { prompt_id: "cognia.answer", kind: "instruction", class: "editable", reply_language: "follow", person_words: true,
    title: { key: "cognia.agent-prompt.cognia-answer.title" }, purpose: { key: "cognia.agent-prompt.cognia-answer.purpose" },
    used_by: [{ key: "cognia.agent-prompt.cognia-answer.used-by-1" }, { key: "cognia.agent-prompt.cognia-answer.used-by-2" }] },
  // A question's materials, chosen by the model from the catalog (decision 90: relevance is the model's judgment, not a word list).
  { prompt_id: "cognia.pick", kind: "instruction", class: "editable", reply_language: "none", person_words: true,
    title: { key: "cognia.agent-prompt.cognia-pick.title" }, purpose: { key: "cognia.agent-prompt.cognia-pick.purpose" },
    used_by: [{ key: "cognia.agent-prompt.cognia-pick.used-by-1" }] },
  // Shared by selection and drafting. The main instruction determines the reply language.
  { prompt_id: "cognia-evidence", kind: "instruction", class: "editable", reply_language: "none", person_words: false,
    title: { key: "cognia.agent-prompt.cognia-evidence.title" }, purpose: { key: "cognia.agent-prompt.cognia-evidence.purpose" },
    used_by: [{ key: "cognia.agent-prompt.cognia-evidence.used-by-1" }, { key: "cognia.agent-prompt.cognia-evidence.used-by-2" }] },
];

const ACTION_TEXT = {
  "cognia.source.pin": ["cognia.source.artifact.pin.title", "cognia.source.artifact.pin.description"],
  "cognia.source.preview": ["cognia.source.artifact.preview.title", "cognia.source.artifact.preview.description"],
  "cognia.source.compare": ["cognia.source.artifact.compare.title", "cognia.source.artifact.compare.description"],
  "cognia.source.continue": ["cognia.source.artifact.continue.title", "cognia.source.artifact.continue.description"],
  "cognia.material.pin": ["cognia.material.artifact.pin.title", "cognia.material.artifact.pin.description"],
  "cognia.material.preview": ["cognia.material.artifact.preview.title", "cognia.material.artifact.preview.description"],
  "cognia.material.compare": ["cognia.material.artifact.compare.title", "cognia.material.artifact.compare.description"],
  "cognia.material.continue": ["cognia.material.artifact.continue.title", "cognia.material.artifact.continue.description"],
  "cognia.domain.pin": ["cognia.domain.artifact.pin.title", "cognia.domain.artifact.pin.description"],
  "cognia.domain.preview": ["cognia.domain.artifact.preview.title", "cognia.domain.artifact.preview.description"],
  "cognia.domain.compare": ["cognia.domain.artifact.compare.title", "cognia.domain.artifact.compare.description"],
  "cognia.domain.continue": ["cognia.domain.artifact.continue.title", "cognia.domain.artifact.continue.description"],
  "cognia.workspace.get": ["cognia.cap.workspace-get.title", "cognia.cap.workspace-get.description"],
  "cognia.material.search": ["cognia.cap.material-search.title", "cognia.cap.material-search.description"],
  "cognia.material.get": ["cognia.cap.material-get.title", "cognia.cap.material-get.description"],
  "cognia.material.download": ["cognia.cap.material-download.title", "cognia.cap.material-download.description"],
  "cognia.domain.create": ["cognia.cap.domain-create.title", "cognia.cap.domain-create.description"],
  "cognia.domain.update": ["cognia.cap.domain-update.title", "cognia.cap.domain-update.description"],
  "cognia.domain.delete": ["cognia.cap.domain-delete.title", "cognia.cap.domain-delete.description"],
  "cognia.source.update": ["cognia.cap.source-update.title", "cognia.cap.source-update.description"],
  "cognia.source.delete": ["cognia.cap.source-delete.title", "cognia.cap.source-delete.description"],
  "cognia.material.create": ["cognia.cap.material-create.title", "cognia.cap.material-create.description"],
  "cognia.material.update": ["cognia.cap.material-update.title", "cognia.cap.material-update.description"],
  "cognia.material.delete": ["cognia.cap.material-delete.title", "cognia.cap.material-delete.description"],
  "cognia.import.preview": ["cognia.cap.import-preview.title", "cognia.cap.import-preview.description"],
  "cognia.directory.scan": ["cognia.cap.directory-scan.title", "cognia.cap.directory-scan.description"],
  "cognia.import.directory_preview": ["cognia.cap.import-directory-preview.title", "cognia.cap.import-directory-preview.description"],
  "cognia.import.commit": ["cognia.cap.import-commit.title", "cognia.cap.import-commit.description"],
  "cognia.import.cancel": ["cognia.cap.import-cancel.title", "cognia.cap.import-cancel.description"],
  "cognia.knowledge.synthesize": ["cognia.cap.knowledge-synthesize.title", "cognia.cap.knowledge-synthesize.description"],
  "cognia.knowledge.query": ["cognia.cap.knowledge-query.title", "cognia.cap.knowledge-query.description"],
  "cognia.draft.get": ["cognia.cap.draft-get.title", "cognia.cap.draft-get.description"],
  "cognia.draft.save": ["cognia.cap.draft-save.title", "cognia.cap.draft-save.description"],
  "cognia.draft.archive": ["cognia.cap.draft-archive.title", "cognia.cap.draft-archive.description"],
  "cognia.restore": ["cognia.cap.restore.title", "cognia.cap.restore.description"],
  "cognia.recheck.list": ["cognia.cap.recheck-list.title", "cognia.cap.recheck-list.description"],
  "cognia.recheck.settle": ["cognia.cap.recheck-settle.title", "cognia.cap.recheck-settle.description"],
  "cognia.search.entries": ["cognia.cap.search-entries.title", "cognia.cap.search-entries.description"],
  "cognia.subject.read": ["cognia.cap.subject-read.title", "cognia.cap.subject-read.description"],
  "cognia.files.entries": ["cognia.cap.files-entries.title", "cognia.cap.files-entries.description"],
} as const;

const PERMISSION_REASONS = {
  "artifact:write": { reason: "将所选内容保存为可供发布的只读固定版本", key: "cognia.permission.artifact-write.reason" },
  "cognia:read": { reason: "读取和搜索 Cognia 资料库中的资料、已保存版本和审阅草稿", key: "cognia.permission.cognia-read.reason" },
  "cognia:write": { reason: "导入、新建、编辑或删除 Cognia 资料库中的领域、来源、资料和草稿", key: "cognia.permission.cognia-write.reason" },
  "directory:read": { reason: "只读扫描你明确授权的本地文件夹，用于预览和导入资料", key: "cognia.permission.directory-read.reason" },
  "model:invoke": { reason: "调用文字模型整理资料或回答问题。提问时发送问题和允许 AI 读取的文本资料目录（标题、路径、标签和别名），整理或回答时发送所选资料的正文", key: "cognia.permission.model-invoke.reason" },
  "storage:private": { reason: "在本机保存你的 Cognia 资料库、固定版本和审阅草稿", key: "cognia.permission.storage-private.reason" },
} as const;

const routes: PluginRouteDeclaration[] = [
  { route_id: "cognia.workspace", method: "GET", path: "/library", permission: "cognia:read" },
  { route_id: "cognia.material.read", method: "GET", path: "/library/materials/:id", permission: "cognia:read" },
  { route_id: "cognia.download", method: "GET", path: "/library/materials/:id/download", permission: "cognia:read" },
  { route_id: "cognia.draft.read", method: "GET", path: "/library/drafts/:id", permission: "cognia:read" },
  { route_id: "cognia.rechecks", method: "GET", path: "/library/rechecks", permission: "cognia:read" },
  ...[
    ["domain.create", "/domains"], ["domain.update", "/domains/:id/update"], ["domain.delete", "/domains/:id/delete"],
    ["source.update", "/sources/:id/update"], ["source.delete", "/sources/:id/delete"],
    ["material.create", "/materials"], ["material.update", "/materials/:id/update"], ["material.delete", "/materials/:id/delete"],
    ["commit", "/import/commit"], ["cancel", "/import/cancel"], ["ai", "/ai"], ["draft.save", "/drafts/:id/save"], ["draft.archive", "/drafts/:id/delete"], ["recheck.settle", "/rechecks/:id/settle"],
  ].map(([name, path]): PluginRouteDeclaration => ({ route_id: `cognia.${name}`, method: "POST", path: `/library${path}`, permission: "cognia:write" })),
  { route_id: "cognia.preview", method: "POST", path: "/library/import/preview", permission: "cognia:write", max_body_bytes: 45_000_000 },
];

export const cogniaManifest: PluginManifest = {
  prompts: cogniaPrompts, sync: cogniaSync, plugin_uuid: COGNIA_PLUGIN_ID, name: "Cognia", name_text: { key: "cognia.directory.name" }, summary: "Import and search local materials, ask questions and review any cited sources.", summary_text: { key: "cognia.directory.summary" }, publisher: { publisher_id: "molis" }, entrypoints: [{ deployment: "local", entrypoint: "./index.mjs" }], actions: localizeManifestActions(COGNIA_ACTIONS, ACTION_TEXT), permissions: localizeManifestPermissions([...COGNIA_ACTION_PERMISSIONS.map(permission => ({ permission, reason: "使用 Cognia 知识库能力" })), { permission: "storage:private", reason: "在本地保存你的 Cognia 知识库、导入记录与待审草稿" }], PERMISSION_REASONS), capabilities: { provides: [] }, artifacts: { produces: cogniaPublications.map(p => p.produces), consumes: [] },
  market: { category: "knowledge" },
  push: { kinds: cogniaPublications.map(p => p.push) },
  databases: { partition: COGNIA_DATABASE }, routes, ui: { style_features: ["list-stage"], locales: { default: "zh", available: ["zh", "en", "ja"], text_prefix: "cognia" },
    help: {
      default_topic: "page",
      topics: [{
        id: "page",
        title: { key: "cognia.help.title" },
        sections: [
          { id: "what", heading: { key: "common.help.section-what" }, body: { key: "cognia.help.what" } },
          { id: "examples", heading: { key: "common.help.section-examples" }, items: [{ key: "cognia.help.example-1" }, { key: "cognia.help.example-2" }] },
          { id: "scope", heading: { key: "common.help.section-scope" }, body: { key: "cognia.help.scope" } },
          { id: "advanced", heading: { key: "common.help.section-advanced" }, collapsible: true, summary: { key: "cognia.help.advanced-summary" }, body: { key: "cognia.help.advanced" } },
        ],
      }],
    }, search_row: { selector: "[data-cognia-id]", id_dataset: "cogniaId" }, contributions: [COGNIA_UI_CONTRIBUTION_ID], views: [{ view_id: "cognia", refresh: {}, slot: "navigator", title: "Cognia", title_text: { key: "cognia.directory.name" }, contribution_id: COGNIA_UI_CONTRIBUTION_ID, icon: "book", order: 36, group: "personal", accepts_objects: true }] } };
