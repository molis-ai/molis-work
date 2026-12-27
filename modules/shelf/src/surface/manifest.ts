import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { SHELF_PLUGIN_ID } from "../contract.js";
import { SHELF_ACTIONS, SHELF_PROJECT_ACTIONS } from "./actions.js";
import { shelfPreferences, shelfSettings } from "./device-preferences.js";
import { SHELF_DOCUMENT_PATH, SHELF_OWNER_FILES } from "./owner-files.js";
import { shelfPrompts } from "./prompts.js";
import { SHELF_HOME_ROUTES } from "./routes.js";
import { SHELF_RUNTIME_ACTIONS } from "./runtime-actions.js";
import { SHELF_SETTINGS_UI_CONTRIBUTION_ID } from "./settings-ui.js";
import { SHELF_UI_CONTRIBUTION_ID } from "./ui.js";

export { SHELF_PLUGIN_ID };

/** The platform part the Host mounts once (`ShelfPart`), never installed or switched off; it holds every permission it declares. */
export const shelfManifest: PluginManifest = {
  prompts: shelfPrompts,
  plugin_uuid: SHELF_PLUGIN_ID,
  name: "Shelf", name_text: { key: "shelf.directory.name" },
  summary: "Work on copies of your files and keep the originals intact.", summary_text: { key: "shelf.directory.summary" },
  publisher: { publisher_id: "molis" },
  entrypoints: [{ deployment: "local", entrypoint: "./index.js" }],
  permissions: [
    { permission: "storage:private", reason: "Store local Shelf files and notes", reason_text: { key: "shelf.permission.storage-private.reason" } },
    { permission: "artifact:read", reason: "Read project artifacts explicitly selected to copy in", reason_text: { key: "shelf.permission.artifact-read.reason" } },
    { permission: "shelf:read", reason: "Read Shelf copies and processing status", reason_text: { key: "shelf.permission.shelf-read.reason" } },
    { permission: "shelf:write", reason: "Add and manage Shelf copies", reason_text: { key: "shelf.permission.shelf-write.reason" } },
    { permission: "materials:read", reason: "Parse selected materials", reason_text: { key: "shelf.permission.materials-read.reason" } },
    { permission: "materials:fetch", reason: "Fetch selected web pages", reason_text: { key: "shelf.permission.materials-fetch.reason" } },
    { permission: "materials:fetch_local", reason: "Fetch selected local web pages", reason_text: { key: "shelf.permission.materials-fetch-local.reason" } },
    { permission: "materials:original", reason: "Check whether original files changed before processing", reason_text: { key: "shelf.permission.materials-original.reason" } },
    { permission: "model:invoke", reason: "Process materials using the selected quick action", reason_text: { key: "shelf.permission.model-invoke.reason" } },
    { permission: "artifacts:read", reason: "Read project artifacts", reason_text: { key: "shelf.permission.artifacts-read.reason" } },
    { permission: "artifacts:write", reason: "Save copies to project artifacts", reason_text: { key: "shelf.permission.artifacts-write.reason" } },
    { permission: "projects:exist", reason: "Mark copies as from a deleted project when their source project is removed", reason_text: { key: "shelf.permission.projects-exist.reason" } },
    { permission: "actions:invoke", reason: "Invoke authorized artifact and material actions", reason_text: { key: "shelf.permission.actions-invoke.reason" } },
    { permission: "model:read", reason: "Read available models", reason_text: { key: "shelf.permission.model-read.reason" } },
  ],
  capabilities: { provides: [] },
  runtime: { scope: "home" },
  owner_files: SHELF_OWNER_FILES,
  settings_entries: shelfSettings,
  actions: [shelfPreferences.read, shelfPreferences.write, ...SHELF_ACTIONS, ...SHELF_PROJECT_ACTIONS, ...SHELF_RUNTIME_ACTIONS],
  sync: {
    protocol_version: 1,
    collections: [{
      id: "copies", owner_document: SHELF_DOCUMENT_PATH, title: "Materials, results and finished jobs", schema_version: 1, requires: [],
      adapter: { projection: "owner", conflict: "keep-both" },
    }],
  },
  artifacts: { produces: [], consumes: [] },
  routes: [
    ...SHELF_HOME_ROUTES,
    { route_id: "shelf.project-results", method: "GET", path: "/project-results" },
    { route_id: "shelf.project-result-preview", method: "GET", path: "/project-result" },
    { route_id: "shelf.project-result-receive", method: "POST", path: "/project-result" },
  ],
  ui: {
    locales: { default: "zh", available: ["zh", "en", "ja"], text_prefix: "shelf" },
    help: {
      default_topic: "page",
      topics: [{
        id: "page",
        title: { key: "shelf.help.title" },
        sections: [
          { id: "what", heading: { key: "common.help.section-what" }, body: { key: "shelf.help.what" } },
          { id: "examples", heading: { key: "common.help.section-examples" }, items: [{ key: "shelf.help.example-1" }, { key: "shelf.help.example-2" }] },
          { id: "scope", heading: { key: "common.help.section-scope" }, body: { key: "shelf.help.scope" } },
          { id: "advanced", heading: { key: "common.help.section-advanced" }, collapsible: true, summary: { key: "shelf.help.advanced-summary" }, body: { key: "shelf.help.advanced" } },
        ],
      }],
    },
    contributions: [SHELF_UI_CONTRIBUTION_ID, SHELF_SETTINGS_UI_CONTRIBUTION_ID],
    record_row: { selector: "[data-shelf-item][data-shelf-entry]", id_dataset: "shelfItem" },
    style_features: ["settings-document"],
    views: [
      { view_id: "side", slot: "side", title: "Shelf", title_text: { key: "shelf.directory.name" }, contribution_id: SHELF_UI_CONTRIBUTION_ID, icon: "library", order: 0 },
      { view_id: "settings", slot: "settings", title: "Shelf", title_text: { key: "shelf.directory.name" }, contribution_id: SHELF_SETTINGS_UI_CONTRIBUTION_ID, icon: "library", settings_data: { action: "shelf.snapshot" } },
    ],
  },
};
