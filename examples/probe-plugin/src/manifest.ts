import { ATTENTION_SYNC_COLLECTION, ATTENTION_TABLE_SQL } from "@molis-ai/molis-work-contracts/platform/plugin";
import { localizeManifestActions, localizeManifestPermissions, type PluginManifest } from "@molis-ai/molis-work-plugin-sdk";
import { PROBE_PLUGIN_ID, PROBE_ACTIONS, PROBE_KEEP_JOB, PROBE_READ, PROBE_SUBJECT_KIND, PROBE_WRITE, probeActions, settings } from "./actions.js";
import { readNotes, service } from "./service.js";
import { probeMethods, probePrompt } from "./methods.js";

export { PROBE_PLUGIN_ID };
export const PAGE = PROBE_PLUGIN_ID + ".notes";
export const CREATED = { event_type_id: PROBE_PLUGIN_ID + ".created", type_version: 1 };
export const NOTE_TYPE = { artifact_type_id: "26793f64-d1a0-409f-b944-899415a9fc08", schema_version: 1 };
export const attention = { subjects: [{ type: PROBE_SUBJECT_KIND, object_kind: PROBE_SUBJECT_KIND, reasons: [{ id: "shared" }] }] };

const actionKeys = Object.fromEntries(PROBE_ACTIONS.map(({ capability_id: id }) => [id, [id, `${id}.description`] as const]));

export const probeManifest: PluginManifest = {
  plugin_uuid: PROBE_PLUGIN_ID,
  name: "Probe",
  name_text: { key: "probe.name" },
  summary: "Capture, search, and share notes in a project.",
  summary_text: { key: "probe.summary" },
  publisher: { publisher_id: "molis" },
  entrypoints: [{ deployment: "local", entrypoint: "./index.mjs" }],
  market: { category: "write" },
  permissions: localizeManifestPermissions([
    { permission: "connections:use", reason: "Read notes, documents, and mail from the selected account" },
    { permission: "materials:fetch", reason: "Fetch public note content" },
    { permission: "sources:pull_public_feed", reason: "Read the public notes you choose" },
    { permission: "storage:private", reason: "Save notes and settings" },
    { permission: PROBE_READ, reason: "Read notes" },
    { permission: PROBE_WRITE, reason: "Create or delete notes" },
    { permission: "artifact:read", reason: "Preview notes" },
    { permission: "artifact:write", reason: "Save a fixed version of a note" },
    { permission: "attention:write", reason: "Mark shared notes" },
    { permission: "notifications:write", reason: "Notify you about shared notes" },
  ], {
    "connections:use": { reason: "Read notes, documents, and mail from the selected account", key: "probe.permission.connections-use" },
    "materials:fetch": { reason: "Fetch public note content", key: "probe.permission.materials-fetch" },
    "sources:pull_public_feed": { reason: "Read the public notes you choose", key: "probe.permission.sources-public-feed" },
    "storage:private": { reason: "Save notes and settings", key: "probe.permission.storage-private" },
    [PROBE_READ]: { reason: "Read notes", key: "probe.permission.probe-read" },
    [PROBE_WRITE]: { reason: "Create or delete notes", key: "probe.permission.probe-write" },
    "artifact:read": { reason: "Preview notes", key: "probe.permission.artifact-read" },
    "artifact:write": { reason: "Save a fixed version of a note", key: "probe.permission.artifact-write" },
    "attention:write": { reason: "Mark shared notes", key: "probe.permission.attention-write" },
    "notifications:write": { reason: "Notify you about shared notes", key: "probe.permission.notifications-write" },
  }),
  notifications: { channels: [{ channel_id: "shared", name: "Note shared", name_text: { key: "probe.notification.shared" },
    description: "A note was shared", description_text: { key: "probe.notification.shared-about" }, recommended: "gentle" }] },
  ...service,
  actions: [readNotes.definition, ...localizeManifestActions(PROBE_ACTIONS, actionKeys)],
  artifacts: { produces: [{ ...NOTE_TYPE, title: "探针笔记", title_text: { key: "probe.artifact.note" }, preview: { capability_id: probeActions.preview.capability_id } }], consumes: [NOTE_TYPE] },
  ports: { outputs: [{ port: "shared", ...NOTE_TYPE }], inputs: [{ port: "received", ...NOTE_TYPE }] },
  events: { publishes: [CREATED], subscribes: [{ ...CREATED, from_plugin_ids: [PROBE_PLUGIN_ID] }] },
  routes: [
    { route_id: probeActions.list.capability_id, method: "GET", path: "/notes" },
    { route_id: probeActions.create.capability_id, method: "POST", path: "/notes", max_body_bytes: 16_384 },
  ],
  background: { jobs: [{ job_id: PROBE_KEEP_JOB, reason: "Wait for note updates", permissions: ["storage:private", PROBE_READ] }] },
  databases: { partition: { version: 1, read_permission: "storage:private", write_permission: "storage:private",
    schema: "CREATE TABLE IF NOT EXISTS notes (id TEXT PRIMARY KEY, title TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);\n"
      + "CREATE TABLE probe_creations (token TEXT PRIMARY KEY, note_id TEXT NOT NULL, created_version INTEGER NOT NULL, created_at TEXT NOT NULL);\n" + ATTENTION_TABLE_SQL } },
  sync: { protocol_version: 1, collections: [{ id: "notes", title: "Probe notes", schema_version: 1, requires: [],
    adapter: { projection: "declared", conflict: "keep-both" },
    aggregates: [{ kind: PROBE_SUBJECT_KIND, table: "notes", columns: ["id", "title", "created_at", "updated_at"], children: [] }] }, ATTENTION_SYNC_COLLECTION] },
  attention,
  methods: probeMethods.map(({ body: _body, ...method }) => ({ ...method, body: `skills/${method.skill_id}/SKILL.md` })),
  agent: { roles: [{ role_id: "reader", name: "Note reader", prompts: [probePrompt.prompt_id] }] },
  prompts: [probePrompt],
  settings_entries: {
    entries: [{ key: "notebook", title: { key: "probe.notebook" }, layers: ["project", "personal"], schema: { type: "string" } }],
    read: { capability_id: settings.read.capability_id }, write: { capability_id: settings.write.capability_id },
  },
  ui: { contributions: [PAGE], locales: { default: "zh", available: ["zh", "en", "ja"], text_prefix: "probe" }, views: [
    { view_id: "directory", slot: "navigator", contribution_id: PAGE, title: "Probe", icon: "book" },
    { view_id: "notes", slot: "stage", stage_data: { action: probeActions.list.capability_id }, contribution_id: PAGE, title: "Probe" },
    { view_id: "aside", slot: "side", contribution_id: PAGE, title: "Probe" },
  ] },
};
