import { createActionDefinition, defineArtifactPreviewAction, defineFileEntriesAction, defineSearchEntriesAction, defineSettingsActions, objectSchema, type ActionDefinition, type InferActionInput } from "@molis-ai/molis-work-plugin-sdk";

export const PROBE_PLUGIN_ID = "5e20f0a3-18e4-472d-bdea-d804c0e6c437";

export const PROBE_READ = "probe:read", PROBE_WRITE = "probe:write";
export const PROBE_SUBJECT_KIND = "probe_note";
export const PROBE_KEEP_JOB = "probe-keep";
export type ProbeNote = { id: string; title: string; created_at: string; updated_at: string };

const text = { type: "string" } as const, id = { ...text, minLength: 1, maxLength: 64 };
const note = objectSchema({ id, title: text, created_at: text, updated_at: text });
const list = objectSchema({}), create = objectSchema({ title: { ...text, minLength: 1, maxLength: 200 } }), remove = objectSchema({ id, creation_token: id });
const share = objectSchema({ id });
const base = { audiences: ["user", "agent", "workflow", "mcp", "plugin"] as const, subject_kinds: [PROBE_SUBJECT_KIND] };
const kinds = [{ kind: PROBE_SUBJECT_KIND, title: "Probe note", title_text: { key: "probe.search.note-kind" }, surface: PROBE_PLUGIN_ID }];

export const probeActions = {
  list: createActionDefinition<InferActionInput<typeof list>, { notes: ProbeNote[]; delivered: string | null; received: string | null; due: string[] }>("probe.notes.list", "query", {
    ...base, title: "List probe notes", description: "List the notes stored in this project.", permissions: [PROBE_READ], input_schema: list,
    output_schema: objectSchema({ notes: { type: "array", items: note }, delivered: { type: ["string", "null"] }, received: { type: ["string", "null"] }, due: { type: "array", items: text } }) }),
  create: createActionDefinition<InferActionInput<typeof create>, { note: ProbeNote; creation_token: string }>("probe.notes.create", "local_write", {
    ...base, title: "Add a probe note", description: "Create a note in this project. Keep the single-use creation_token to undo its creation while the note is unchanged.", permissions: [PROBE_WRITE], input_schema: create, output_schema: objectSchema({ note, creation_token: id }),
    result_subject: { id: "note.id", revision: "note.updated_at" },
    undo: { capability_id: "probe.notes.remove", input: { id: "note.id", creation_token: "creation_token" } }, invalidates: ["search"] }),
  remove: createActionDefinition<InferActionInput<typeof remove>, { ok: true }>("probe.notes.remove", "local_write", {
    ...base, title: "Undo note creation", description: "Undo creation of an unchanged note using the single-use creation_token returned by probe.notes.create.", permissions: [PROBE_WRITE], input_schema: remove,
    input_subject: { id: "id" }, removes_subject: true, result_subject: false, output_schema: objectSchema({ ok: { const: true } }), invalidates: ["search"] }),
  share: createActionDefinition<InferActionInput<typeof share>, { version_uuid: string; notified: boolean }>("probe.notes.share", "local_write", {
    ...base, scheduling: "concurrent", title: "Share a probe note", description: "Save a fixed version of a note and send a notification.", permissions: [PROBE_WRITE, "artifact:write", "attention:write", "notifications:write"],
    input_schema: share, input_subject: { id: "id" }, result_subject: false, output_schema: objectSchema({ version_uuid: id, notified: { type: "boolean" } }) }),
  preview: defineArtifactPreviewAction("probe.notes.preview", "Probe note", ["artifact:read"]),
  search: defineSearchEntriesAction("probe.search.entries", kinds, "Probe notes", [PROBE_READ]),
  files: defineFileEntriesAction("probe.files.entries", kinds, "Probe notes", [PROBE_READ]),
};
export const settings = defineSettingsActions({ scope: "project",
  read: { capability_id: "probe.settings.read", title: "Read note settings", description: "Read the default notebook setting.", permissions: [PROBE_READ] },
  write: { capability_id: "probe.settings.write", title: "Save note settings", description: "Choose the default notebook.", permissions: [PROBE_WRITE], effect: "local_write" } });
export const PROBE_ACTIONS: readonly ActionDefinition[] = [...Object.values(probeActions), settings.read, settings.write];
