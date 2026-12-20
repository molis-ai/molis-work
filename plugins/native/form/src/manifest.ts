import { formPrompts } from "./prompts.js";
import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { formSync } from './replication.js';
import {
  FORM_ARTIFACT_SCHEMA_VERSION,
  FORM_ARTIFACT_TYPE_ID,
  FORM_PLUGIN_ID,
} from "./contract.js";
import { FORM_UI_CONTRIBUTION_ID } from "./ui.js";
import { formActions, FORM_ACTION_PERMISSIONS } from "./actions.js";
import { localizeManifestActions, localizeManifestPermissions } from "@molis-ai/molis-work-plugin-sdk";
import { ACTION_TEXT, PERMISSION_REASONS } from "./action-text.js";
import { formContentActions } from "./content-actions.js";
import { FORM_DATABASE } from "./database.js";


export { FORM_PLUGIN_ID };

/** What the page sends a route reads up to 1 MB (kept by B2 Q3). Titles, questions, answers and answer files have no bound of their
 * own; a request over this size is refused whole (`actions.input_too_large`) and never cut. Chunked upload waits for the platform primitive. */
const FORM_BODY_BYTES = 1_000_000;

export const formManifest: PluginManifest = {
  prompts: formPrompts,
  plugin_uuid: FORM_PLUGIN_ID,
  sync: formSync,
  name: "Forms", name_text: { key: "form.directory.name" },
  summary: "Create forms, collect responses, and summarize the answers to each question.", summary_text: { key: "form.directory.summary" },
  market: { category: "data" },
  publisher: { publisher_id: "molis" },
  entrypoints: [{ deployment: "local", entrypoint: "./index.mjs" }],
  permissions: localizeManifestPermissions([
    { permission: "storage:private", reason: "本机问卷库" },
    { permission: "artifact:write", reason: "把问卷存为成果" },
    ...FORM_ACTION_PERMISSIONS.filter(permission => permission !== "artifact:write").map(permission => ({ permission, reason: "问卷动作读取、编辑、填写或显式模型调用" })),
  ], PERMISSION_REASONS),
  actions: localizeManifestActions([...Object.values(formActions), ...Object.values(formContentActions)], ACTION_TEXT),
  capabilities: { provides: [] },
  // Served under /api/plugins/320281a5-951e-4d88-8059-982a0578e75e in the project (a route needs a path below the plugin's own); each one only maps
  // the request to its action (plugin.ts).
  databases: { partition: FORM_DATABASE },
  routes: [
    { route_id: "form.list", method: "GET", path: "/forms" },
    { route_id: "form.create", method: "POST", path: "/forms", max_body_bytes: FORM_BODY_BYTES },
    { route_id: "form.get", method: "GET", path: "/forms/:id" },
    { route_id: "form.update", method: "POST", path: "/forms/:id", max_body_bytes: FORM_BODY_BYTES },
    { route_id: "form.publish", method: "POST", path: "/forms/:id/publish", max_body_bytes: FORM_BODY_BYTES },
    { route_id: "form.promote", method: "POST", path: "/forms/:id/promote", max_body_bytes: FORM_BODY_BYTES },
    { route_id: "form.delete", method: "POST", path: "/forms/:id/delete", max_body_bytes: FORM_BODY_BYTES },
    { route_id: "form.generate", method: "POST", path: "/forms/:id/generate-questions", max_body_bytes: FORM_BODY_BYTES },
    { route_id: "form.draft", method: "POST", path: "/forms/:id/draft-questions", max_body_bytes: FORM_BODY_BYTES },
    { route_id: "form.submit", method: "POST", path: "/forms/:id/submit", max_body_bytes: FORM_BODY_BYTES },
    { route_id: "form.results", method: "GET", path: "/forms/:id/results" },
    { route_id: "form.close", method: "POST", path: "/forms/:id/close", max_body_bytes: FORM_BODY_BYTES },
    { route_id: "form.answers.import", method: "POST", path: "/forms/:id/answers", max_body_bytes: FORM_BODY_BYTES },
    { route_id: "form.csv", method: "GET", path: "/forms/:id/results.csv" },
    { route_id: "form.fillpage", method: "GET", path: "/forms/:id/fill-page" },
  ],
  artifacts: {
    produces: [{ artifact_type_id: FORM_ARTIFACT_TYPE_ID, schema_version: FORM_ARTIFACT_SCHEMA_VERSION, title: "问卷", title_text: { key: "form.artifacts.type-title" },
      preview: { capability_id: "form.artifacts.preview" }, pin: { capability_id: "form.artifacts.pin" },
      compare: { capability_id: "form.artifacts.compare" } }],
    consumes: [],
  },
  push: { kinds: [{ kind: "form", pin_action: formActions.artifactPin.capability_id,
    preview_action: formActions.artifactPreview.capability_id, continue_action: formActions.artifactContinue.capability_id }] },
  ui: { style_features: ["charts", "interaction"], locales: { default: "zh", available: ["zh", "en", "ja"], text_prefix: "form" },
    help: {
      default_topic: "page",
      topics: [{
        id: "page",
        title: { key: "form.help.title" },
        sections: [
          { id: "what", heading: { key: "common.help.section-what" }, body: { key: "form.help.what" } },
          { id: "examples", heading: { key: "common.help.section-examples" }, items: [{ key: "form.help.example-1" }, { key: "form.help.example-2" }] },
          { id: "scope", heading: { key: "common.help.section-scope" }, body: { key: "form.help.scope" } },
          { id: "advanced", heading: { key: "common.help.section-advanced" }, collapsible: true, summary: { key: "form.help.advanced-summary" }, body: { key: "form.help.advanced" } },
        ],
      }],
    },
    contributions: [FORM_UI_CONTRIBUTION_ID],
    search_row: { selector: "[data-form-id]", id_dataset: "formId" },
    views: [
      { view_id: "directory", slot: "navigator", refresh: { revalidate_on_visible: true }, title: "Forms", contribution_id: FORM_UI_CONTRIBUTION_ID, icon: "clipboard", hue: "orange", order: 55, group: "make", accepts_objects: true },
    ],
  },
};
