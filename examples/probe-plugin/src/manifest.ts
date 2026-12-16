import { ATTENTION_SYNC_COLLECTION, ATTENTION_TABLE_SQL, type PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { localizeManifestActions } from "@molis-ai/molis-work-plugin-sdk";
import { PROBE_PLUGIN_ID, PROBE_ACTIONS, PROBE_KEEP_JOB, PROBE_READ, PROBE_SUBJECT_KIND, PROBE_WRITE, probeActions, settings } from "./actions.js";
import { readNotes, service } from "./service.js";
import { probeMethods, probePrompt } from "./methods.js";

export { PROBE_PLUGIN_ID };
export const PAGE = PROBE_PLUGIN_ID + ".notes";
export const CREATED = { event_type_id: PROBE_PLUGIN_ID + ".created", type_version: 1 };
export const NOTE_TYPE = { artifact_type_id: "26793f64-d1a0-409f-b944-899415a9fc08", schema_version: 1 };
export const attention = { subjects: [{ type: PROBE_SUBJECT_KIND, object_kind: PROBE_SUBJECT_KIND, reasons: [{ id: "shared" }] }] };

export const probeManifest: PluginManifest = {
  plugin_uuid: PROBE_PLUGIN_ID,
  name: "Probe",
  name_text: { key: "probe.name" },
  summary: "在项目里记下、搜索和分享笔记。",
  publisher: { publisher_id: "molis" },
  entrypoints: [{ deployment: "local", entrypoint: "./index.mjs" }],
  market: { category: "write" },
  permissions: [
    { permission: "connections:use", reason: "读取所选账号的笔记、文档和邮件", reason_text: { key: "probe.read" } },
    { permission: "materials:fetch", reason: "读取公开笔记正文", reason_text: { key: "probe.read" } },
    { permission: "sources:pull_public_feed", reason: "读取你选择的公开笔记", reason_text: { key: "probe.read" } },
    { permission: "storage:private", reason: "保存笔记和设置" },
    { permission: PROBE_READ, reason: "读取笔记" },
    { permission: PROBE_WRITE, reason: "记下或删掉笔记" },
    { permission: "artifact:read", reason: "预览笔记" },
    { permission: "artifact:write", reason: "固定一版笔记" },
    { permission: "attention:write", reason: "标记分享的笔记" },
    { permission: "notifications:write", reason: "通知你查看笔记" },
  ],
  ...service,
  capabilities: { provides: [] },
  actions: [readNotes.definition, ...localizeManifestActions(PROBE_ACTIONS, Object.fromEntries(PROBE_ACTIONS.map(({ capability_id: id }) => [id, [id, id]])))],
  artifacts: { produces: [{ ...NOTE_TYPE, title: "探针笔记", preview: { capability_id: probeActions.preview.capability_id } }], consumes: [NOTE_TYPE] },
  ports: { outputs: [{ port: "shared", ...NOTE_TYPE }], inputs: [{ port: "received", ...NOTE_TYPE }] },
  events: { publishes: [CREATED], subscribes: [{ ...CREATED, from_plugin_ids: [PROBE_PLUGIN_ID] }] },
  routes: [
    { route_id: probeActions.list.capability_id, method: "GET", path: "/notes" },
    { route_id: probeActions.create.capability_id, method: "POST", path: "/notes", max_body_bytes: 16_384 },
  ],
  background: { jobs: [{ job_id: PROBE_KEEP_JOB, reason: "等待笔记更新", permissions: ["storage:private", PROBE_READ] }] },
  databases: { partition: { version: 1, read_permission: "storage:private", write_permission: "storage:private",
    schema: "CREATE TABLE IF NOT EXISTS notes (id TEXT PRIMARY KEY, title TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);\n" + ATTENTION_TABLE_SQL } },
  sync: { protocol_version: 1, collections: [{ id: "notes", title: "探针笔记", schema_version: 1, requires: [],
    adapter: { projection: "declared", conflict: "keep-both" },
    aggregates: [{ kind: PROBE_SUBJECT_KIND, table: "notes", columns: ["id", "title", "created_at", "updated_at"], children: [] }] }, ATTENTION_SYNC_COLLECTION] },
  attention,
  methods: probeMethods.map(({ body: _body, ...method }) => ({ ...method, body: `skills/${method.skill_id}/SKILL.md` })),
  agent: { roles: [{ role_id: "reader", name: "读笔记", workspace: "none", prompts: [probePrompt.prompt_id] }] },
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
