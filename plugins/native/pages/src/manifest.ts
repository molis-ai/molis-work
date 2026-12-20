import { pagesPrompts } from "./prompts.js";
import { PAGES_ACTIONS, PAGES_ACTION_PERMISSIONS } from "./actions.js";
import { localizeManifestActions, localizeManifestPermissions, skillBodyPath } from "@molis-ai/molis-work-plugin-sdk";
import { ACTION_TEXT, PERMISSION_REASONS } from "./action-text.js";
import { pagesContentActions } from "./content-actions.js";
import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { IMPORTED_DOCUMENT_READ_TYPES } from "@molis-ai/molis-work-contracts/modules/artifacts";
import { PAGES_PLUGIN_ID, PAGES_ARTIFACT_TYPE_ID, PAGES_ARTIFACT_SCHEMA_VERSION } from "./contract.js";
import { PAGES_COMMENT_ICON, PAGES_UI_CONTRIBUTION_ID } from "./ui.js";
import { pagesSkills } from "./skills.js";
import { PAGES_DATABASE } from "./database.js";
import { pagesSyncDeclaration } from './sync-declaration.js';
import { PAGES_SUBJECT_KIND, pagesPresentation } from "./presentation.js";

export { PAGES_PLUGIN_ID };

const PAGES_BODY_BYTES = 1_000_000;
/** L5-16. The larger document envelope covers UTF-8, block identities and edited_blocks, or base64 files for import. */
const PAGES_DOCUMENT_BYTES = 15_000_000;

export const pagesManifest: PluginManifest = {
  prompts: pagesPrompts,
  plugin_uuid: PAGES_PLUGIN_ID,
  sync: pagesSyncDeclaration,
  realtime: { rooms: true },
  presentation: pagesPresentation,
  name: "Pages", name_text: { key: "pages.directory.name" },
  summary: "Write documents and export them to Markdown or PDF.", summary_text: { key: "pages.directory.summary" },
  market: { category: "write" },
  // Offered to other Agents for business work; bodies in ./skills.ts.
  methods: pagesSkills.map(({ body: _body, ...declared }) => ({ ...declared, tools: [...declared.tools], body: skillBodyPath(declared.skill_id) })),
  publisher: { publisher_id: "molis" },
  entrypoints: [{ deployment: "local", entrypoint: "./index.mjs" }],
  // Declaration order is match order: the fixed paths come before the ones that take a document id.
  databases: { partition: PAGES_DATABASE },
  routes: [
    { route_id: "pages.comments.list", method: "GET", path: "/pages/:id/comments" },
    { route_id: "pages.comments.append", method: "POST", path: "/pages/:id/comments", max_body_bytes: PAGES_BODY_BYTES },
    { route_id: "pages.list", method: "GET", path: "/pages" },
    { route_id: "pages.folders.list", method: "GET", path: "/pages/folders" },
    { route_id: "pages.folders.get", method: "GET", path: "/pages/folders/:id" },
    { route_id: "pages.templates", method: "GET", path: "/pages/templates" },
    { route_id: "pages.create", method: "POST", path: "/pages", max_body_bytes: PAGES_DOCUMENT_BYTES },
    { route_id: "pages.import.preview", method: "POST", path: "/pages/import/preview", max_body_bytes: PAGES_DOCUMENT_BYTES },
    { route_id: "pages.import", method: "POST", path: "/pages/import", max_body_bytes: PAGES_DOCUMENT_BYTES },
    { route_id: "pages.folders.create", method: "POST", path: "/pages/folders", max_body_bytes: PAGES_BODY_BYTES },
    { route_id: "pages.folders.update", method: "POST", path: "/pages/folders/:id", max_body_bytes: PAGES_BODY_BYTES },
    { route_id: "pages.folders.delete", method: "POST", path: "/pages/folders/:id/delete", max_body_bytes: PAGES_BODY_BYTES },
    { route_id: "pages.ai", method: "POST", path: "/pages/:id/ai", max_body_bytes: PAGES_BODY_BYTES },
    { route_id: "pages.promote", method: "POST", path: "/pages/:id/promote", max_body_bytes: PAGES_BODY_BYTES },
    { route_id: "pages.extract", method: "POST", path: "/pages/:id/extract", max_body_bytes: PAGES_BODY_BYTES },
    { route_id: "pages.versions.diff", method: "GET", path: "/pages/:id/versions/diff" },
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
  // What a published document says is its title and body alone: its folder and Goal are left out when it is fixed (`promote.ts`).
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
    style_features: ["context-toolbar", "list-stage"],
    search_row: { selector: "button[data-page-id]", id_dataset: "pageId" },
    views: [
      { view_id: "comments", slot: "side", context_binding: "focused-object", title: "评论与备注", title_text: { key: "pages.directory.view-comments" }, contribution_id: PAGES_UI_CONTRIBUTION_ID, icon: PAGES_COMMENT_ICON, refresh: { revalidate_on_visible: true } },
      { view_id: "directory", slot: "navigator", title: "Pages", contribution_id: PAGES_UI_CONTRIBUTION_ID, icon: "note", order: 54, group: "make", accepts_objects: true, refresh: { revalidate_on_visible: true, revalidate_on_focus: true } },
    ],
  },
};
