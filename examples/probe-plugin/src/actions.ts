import { defineFileEntriesAction, defineSearchEntriesAction, type ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import { createActionDefinition, defineArtifactPreviewAction, defineSettingsActions, objectSchema, type InferActionInput } from "@molis-ai/molis-work-plugin-sdk";

export const PROBE_PLUGIN_ID = "5e20f0a3-18e4-472d-bdea-d804c0e6c437";

export const PROBE_READ = "probe:read", PROBE_WRITE = "probe:write";
export const PROBE_SUBJECT_KIND = "probe_note";
export const PROBE_KEEP_JOB = "probe-keep";
export type ProbeNote = { id: string; title: string; created_at: string; updated_at: string };

const text = { type: "string" } as const, id = { ...text, minLength: 1, maxLength: 64 };
const note = objectSchema({ id, title: text, created_at: text, updated_at: text });
const list = objectSchema({}), create = objectSchema({ title: { ...text, minLength: 1, maxLength: 200 } }), remove = objectSchema({ id, expected_updated_at: text });
const share = objectSchema({ id });
const base = { audiences: ["user", "agent", "workflow", "mcp", "plugin"] as const, subject_kinds: [PROBE_SUBJECT_KIND] };
const kinds = [{ kind: PROBE_SUBJECT_KIND, title: "探针笔记", surface: PROBE_PLUGIN_ID }];

export const probeActions = {
  list: createActionDefinition<InferActionInput<typeof list>, { notes: ProbeNote[]; delivered: string | null; received: string | null; due: string[] }>("probe.notes.list", "query", {
    ...base, title: "读探针笔记", description: "列出这个项目的笔记", permissions: [PROBE_READ], input_schema: list,
    output_schema: objectSchema({ notes: { type: "array", items: note }, delivered: { type: ["string", "null"] }, received: { type: ["string", "null"] }, due: { type: "array", items: text } }) }),
  create: createActionDefinition<InferActionInput<typeof create>, { note: ProbeNote }>("probe.notes.create", "local_write", {
    ...base, title: "记一条笔记", description: "记下一条可撤销的笔记", permissions: [PROBE_WRITE], input_schema: create, output_schema: objectSchema({ note }),
    undo: { capability_id: "probe.notes.remove", input: { id: "note.id", expected_updated_at: "note.updated_at" } }, invalidates: ["search"] }),
  remove: createActionDefinition<InferActionInput<typeof remove>, { ok: true }>("probe.notes.remove", "local_write", {
    ...base, title: "删掉笔记", description: "撤销未改动的笔记", permissions: [PROBE_WRITE], input_schema: remove,
    output_schema: objectSchema({ ok: { const: true } }), invalidates: ["search"] }),
  share: createActionDefinition<InferActionInput<typeof share>, { version_uuid: string; notified: boolean }>("probe.notes.share", "local_write", {
    ...base, scheduling: "concurrent", title: "分享笔记", description: "固定一版笔记并发送通知", permissions: [PROBE_WRITE, "artifact:write", "attention:write", "notifications:write"],
    input_schema: share, output_schema: objectSchema({ version_uuid: id, notified: { type: "boolean" } }) }),
  preview: defineArtifactPreviewAction("probe.notes.preview", "探针笔记", ["artifact:read"]),
  search: defineSearchEntriesAction("probe.search.entries", kinds, "探针笔记", [PROBE_READ]),
  files: defineFileEntriesAction("probe.files.entries", kinds, "探针笔记", [PROBE_READ]),
};
export const settings = defineSettingsActions({ scope: "project",
  read: { capability_id: "probe.settings.read", title: "读取笔记设置", description: "查看默认笔记本", permissions: [PROBE_READ] },
  write: { capability_id: "probe.settings.write", title: "保存笔记设置", description: "选择默认笔记本", permissions: [PROBE_WRITE], effect: "local_write" } });
export const PROBE_ACTIONS: readonly ActionDefinition[] = [...Object.values(probeActions), settings.read, settings.write];
