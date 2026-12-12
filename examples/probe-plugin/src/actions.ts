import { ActionError, bindActionHandler, defineFileEntriesAction, defineSearchEntriesAction,
  type ActionCallContext, type ActionDefinition, type ActionExecutionContext, type ActionHandlerBinding, type InferActionInput } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginPrivateStorage } from "@molis-ai/molis-work-contracts/platform/plugin";
import { bindFileEntriesHandler, bindSearchEntriesHandler, createActionDefinition, objectSchema } from "@molis-ai/molis-work-plugin-sdk";

export const PROBE_READ = "probe:read", PROBE_WRITE = "probe:write";
export const PROBE_SUBJECT_KIND = "probe_note";
export const PROBE_KEEP_JOB = "probe-keep";
const SURFACE = "probe", NOTES_KEY = "notes";

export interface ProbeNote { id: string; title: string; created_at: string; updated_at: string }

const text = { type: "string" } as const, id = { type: "string", minLength: 1, maxLength: 64 } as const;
const note = objectSchema({ id, title: text, created_at: text, updated_at: text });
const base = { audiences: ["user", "agent", "workflow", "mcp", "plugin"] as const, subject_kinds: [PROBE_SUBJECT_KIND] };
const listInput = objectSchema({});
const createInput = objectSchema({ title: { type: "string", minLength: 1, maxLength: 200 } });
const removeInput = objectSchema({ id, expected_updated_at: text });

export const probeActions = {
  list: createActionDefinition<InferActionInput<typeof listInput>, { notes: ProbeNote[] }>("probe.notes.list", "query", { ...base,
    title: "读探针笔记", description: "列出这个项目里探针记下的笔记", permissions: [PROBE_READ],
    input_schema: listInput, output_schema: objectSchema({ notes: { type: "array", items: note } }) }),
  create: createActionDefinition<InferActionInput<typeof createInput>, { note: ProbeNote }>("probe.notes.create", "local_write", { ...base,
    title: "记一条探针笔记", description: "记下一条笔记；可以撤销", permissions: [PROBE_WRITE],
    input_schema: createInput, output_schema: objectSchema({ note }),
    undo: { capability_id: "probe.notes.remove", input: { id: "note.id", expected_updated_at: "note.updated_at" } } }),
  remove: createActionDefinition<InferActionInput<typeof removeInput>, { ok: true }>("probe.notes.remove", "local_write", { ...base,
    title: "删掉探针笔记", description: "删掉一条笔记；它在记下之后改过就不删", permissions: [PROBE_WRITE],
    input_schema: removeInput, output_schema: objectSchema({ ok: { const: true } }) }),
  search: defineSearchEntriesAction("probe.search.entries", [{ kind: PROBE_SUBJECT_KIND, title: "探针笔记", surface: SURFACE }], "探针笔记", [PROBE_READ]),
  files: defineFileEntriesAction("probe.files.entries", [{ kind: PROBE_SUBJECT_KIND, title: "探针笔记", surface: SURFACE }], "探针笔记", [PROBE_READ]),
};
export const PROBE_ACTIONS: readonly ActionDefinition[] = Object.values(probeActions) as ActionDefinition[];

/** The notes of one project, kept as one JSON value in the installation's private storage (each project has its own instance). */
export function probeActionHandlers(storage: PluginPrivateStorage): ActionHandlerBinding[] {
  const read = (): ProbeNote[] => JSON.parse(storage.get(NOTES_KEY) ?? "[]") as ProbeNote[];
  const write = async (caller: ActionExecutionContext, notes: ProbeNote[]) => { await caller.beforeEffect(); storage.set(NOTES_KEY, JSON.stringify(notes)); };
  const project = (caller: ActionCallContext) => { if (!caller.project_id) throw new ActionError("actions.project_required", "请选择项目"); return caller.project_id; };
  return [
    bindActionHandler(probeActions.list, (_input, caller) => { project(caller); return { notes: read() }; }),
    bindActionHandler(probeActions.create, async ({ title }, caller) => {
      project(caller);
      const now = new Date().toISOString(), created: ProbeNote = { id: crypto.randomUUID(), title, created_at: now, updated_at: now };
      await write(caller, [...read(), created]);
      return { note: created };
    }),
    bindActionHandler(probeActions.remove, async ({ id: noteId, expected_updated_at }, caller) => {
      project(caller);
      const notes = read();
      const found = notes.find(item => item.id === noteId);
      if (!found) throw new ActionError("actions.not_found", "这条笔记已不在");
      if (found.updated_at !== expected_updated_at) throw new ActionError("actions.conflict", "这条笔记记下之后改过");
      await write(caller, notes.filter(item => item.id !== noteId));
      return { ok: true as const };
    }),
    bindSearchEntriesHandler(probeActions.search, caller => { project(caller); return read().map(item => ({ subject: { kind: PROBE_SUBJECT_KIND, id: item.id },
      revision: item.updated_at, title: item.title, summary: "", updated_at: item.updated_at, content: "summary" as const, open: { surface: SURFACE, id: item.id } })); }),
    bindFileEntriesHandler(probeActions.files, caller => { project(caller); return read().map(item => ({ subject: { kind: PROBE_SUBJECT_KIND, id: item.id },
      revision: item.updated_at, title: `${item.title}.txt`, folder: [], media_type: "text/plain", size: null, updated_at: item.updated_at, open: { surface: SURFACE, id: item.id } })); }),
  ];
}
