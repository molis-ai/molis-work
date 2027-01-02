import { builtinPluginUuid } from "./builtin-plugin-uuids.js";
import { subjectContextPage } from "@molis-ai/molis-work-plugin-sdk";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { withMolisWorkProjectCatalog as withCatalog } from "@molis-ai/molis-work-app-desktop";
import { MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { molisWorkHostProjectReference } from "@molis-ai/molis-work-app-local-host/testing";
import { ActionError, bindActionHandler, defineItemCreateAction, defineItemNextAction, defineItemRelatedAction, defineSubjectContextAction, type ActionDefinition, type ActionExecutionContext, type ActionSubject,
  type WorkItemNextStep } from "@molis-ai/molis-work-contracts/platform/actions";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import { definePresentationValuesAction, PRESENTATION_SUBJECTS_AT_ONCE, PRESENTATION_VALUES_INPUT_SCHEMA, type PresentationDeclaration } from "@molis-ai/molis-work-contracts/platform/presentation";
import type { PluginDefinition } from "@molis-ai/molis-work-contracts/platform/plugin";
import { type BackgroundPlugin } from "./home-background-plugin.js";
import { startProjectPlugins } from "./plugin-callers.js";

/*
 * A plugin the Host has never heard of that makes its notes work items (specs/work-mainline/contract-design.md §4): it declares `item`
 * on `note` with all three parts, the way an installed third-party plugin would, and keeps everything in memory so a test can see what
 * the mainline asked of it. `memo` is a kind it can be read by but declares no item source for. Nothing here names the mainline.
 */

export const NOTES_PLUGIN_ID = "a4d6e0e9-9848-4b54-a96d-de5cf5f1c1c9";
const READ = "notes:read", WRITE = "notes:write";

export interface Note { id: string; revision?: string; title: string; text?: string; status: "open" | "review" | "done"; due_at?: string; happened_at?: string }

export function notesPlugin() {
  const state = {
    notes: new Map<string, Note>(), memos: new Set<string>(),
    /** The request ids it was asked to make a note under, in order; a repeated id gives the same note. */
    creates: [] as Array<{ request_id: string; name: string; audience: string }>, made: new Map<string, string>(),
    related: new Map<string, ActionSubject[]>(), next: new Map<string, WorkItemNextStep | null>(), nextCalls: 0, valuesCalls: 0, /** Which notes each read of values asked for. */ valuesAsked: [] as string[][],
    /** Set to make the next 「建成」 fail after the note is made: a cancel or a lost answer on the way back. */
    failAfterCreate: false,
    /** Set while what notes hold cannot be read. */
    valuesUnread: false,
    /** Its reader says that a note opens on its own page. */
    opens: false,
    /** Its reader answers nobody for a while. */
    unreadable: false,
    /** Hold the reply after the source has written so another action can change the arrangement. */
    afterCreate: undefined as (() => Promise<void>) | undefined,
  };
  const reader = defineSubjectContextAction("notes.subject.read", "note", "笔记", [READ]);
  const memoReader = defineSubjectContextAction("notes.memo.read", "memo", "便签", [READ]);
  const reads = definePresentationValuesAction("notes.presentation.values", ["note"], "笔记显示字段", [READ]);
  // It refuses to answer for more at once than the platform asks for, as To-do and Pages do.
  const values: typeof reads = { ...reads, action: { ...reads.action, input_schema: { ...PRESENTATION_VALUES_INPUT_SCHEMA, properties: { ...PRESENTATION_VALUES_INPUT_SCHEMA.properties,
    subjects: { ...PRESENTATION_VALUES_INPUT_SCHEMA.properties.subjects, maxItems: PRESENTATION_SUBJECTS_AT_ONCE } } } } };
  const create = defineItemCreateAction("notes.items.create", { kind: "note", title: "建成笔记", description: "新建一条笔记。", permissions: [WRITE] });
  const related = defineItemRelatedAction("notes.items.related", { kind: "note", title: "笔记的相关", description: "读取和笔记相关的对象。", permissions: [READ] });
  const next = defineItemNextAction("notes.items.next", { kind: "note", title: "笔记的下一步", description: "读取笔记的下一步。", permissions: [READ] });
  const edit: ActionDefinition<{ id: string; title: string }, { id: string; revision: string }> = { capability_id: "notes.edit", operation: "command", action: { title: "改笔记", description: "改一条笔记的标题。", kind: "operation", effect: "local_write", scope: "project",
    audiences: ["user", "agent"], permissions: [WRITE], subject_kinds: ["note"], input_subject: { id: "id" }, result_subject: { id: "id", revision: "revision" },
    input_schema: { type: "object", properties: { id: { type: "string" }, title: { type: "string" } }, required: ["id", "title"] }, output_schema: { type: "object", properties: { id: { type: "string" }, revision: { type: "string" } }, required: ["id", "revision"] } } };
  const presentation = { objects: [{
    kind: "note",
    fields: [{ key: "title", role: "title" }, { key: "status", role: "status" }, { key: "due_at", role: "due_at" }, { key: "happened_at", role: "happened_at" }],
    status: { field: "status", map: { open: { ring: "running" }, review: { ring: "answer", attention: "needs_acceptance" }, done: { ring: "done" } } },
    forms: { chip: { fields: ["title"] }, row: { fields: ["title", "status"] } },
    item: { create: "notes.items.create", related: "notes.items.related", next: "notes.items.next" },
  }] } as const satisfies PresentationDeclaration;
  const definition: PluginDefinition = { manifest: { plugin_uuid: NOTES_PLUGIN_ID, name: "notes",
    publisher: { publisher_id: "example" }, entrypoints: [{ deployment: "local", entrypoint: "./entry.mjs" }],
    permissions: [{ permission: READ, reason: "读笔记" }, { permission: WRITE, reason: "写笔记" }],
    capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] },
    actions: [reader, memoReader, values, create, edit, related, next], presentation },
  async start() {
    const note = (id: string) => { const found = state.notes.get(id); if (!found) throw new ActionError("notes.missing", "没有这条笔记", { text_key: "", kind: "not_found" }); return found; };
    return { views: [], actions: [
      bindActionHandler(reader, (input, caller) => {
        if (state.unreadable) throw new ActionError("notes.busy", "稍后再读", { text_key: "", kind: "unavailable" });
        const found = note(input.subject_id);
        return subjectContextPage({ subject: { kind: "note", id: found.id }, revision: found.revision ?? "1", title: found.title, content: found.text ?? `正文：${found.title}`, ...(state.opens ? { open: { surface: NOTES_PLUGIN_ID, id: found.id } } : {}) }, input, caller);
      }),
      bindActionHandler(memoReader, (input, caller) => {
        const id = input.subject_id;
        if (!state.memos.has(id)) throw new ActionError("notes.missing", "没有这条便签", { text_key: "", kind: "not_found" });
        return subjectContextPage({ subject: { kind: "memo", id }, revision: "1", title: `便签 ${id}`, content: "" }, input, caller);
      }),
      { ...values, handle: (_caller: ActionExecutionContext, input: unknown) => {
        state.valuesCalls++;
        const { subjects, fields } = input as { subjects: ActionSubject[]; fields: string[] };
        state.valuesAsked.push(subjects.map(({ id }) => id));
        if (state.valuesUnread) throw new ActionError("notes.unread", "Notes cannot be read", { text_key: "", kind: "unavailable" });
        return { items: subjects.map(subject => {
          const found = state.notes.get(subject.id);
          if (!found) return { subject, revision: "0", state: "deleted" };
          return { subject, revision: "1", state: "ok", values: Object.fromEntries(Object.entries(found).filter(([key]) => fields.includes(key))) };
        }) };
      } },
      { ...create, handle: async (caller: ActionExecutionContext, input: unknown) => {
        const { name, request_id } = input as { name: string; request_id: string };
        state.creates.push({ request_id, name, audience: caller.audience });
        let id = state.made.get(request_id);
        if (!id) { id = `note-${state.made.size + 1}`; state.made.set(request_id, id); state.notes.set(id, { id, title: name, status: "open" }); }
        if (state.failAfterCreate) { state.failAfterCreate = false; throw new ActionError("notes.lost", "回答在路上丢了", { text_key: "", kind: "unavailable" }); }
        if (state.afterCreate) await state.afterCreate();
        return { subject: { kind: "note", id } };
      } },
      bindActionHandler(edit, input => { const found = note(input.id); found.title = input.title; found.revision = String(Number(found.revision ?? "1") + 1); return { id: found.id, revision: found.revision }; }),
      { ...related, handle: (_caller: ActionExecutionContext, input: unknown) => ({ subjects: state.related.get((input as { subject: ActionSubject }).subject.id) ?? [] }) },
      { ...next, handle: (_caller: ActionExecutionContext, input: unknown) => {
        state.nextCalls++;
        return { items: (input as { subjects: ActionSubject[] }).subjects.map(subject => ({ subject, next: state.next.get(subject.id) ?? null })) };
      } },
    ] };
  } };
  return { definition, state };
}

export type NotesPlugin = ReturnType<typeof notesPlugin>;

/** Projects under one Host with the notes plugin and, when given, the background-task plugin; every project opened. */
export async function mainlineRig(t: TestContext, plugins: { notes: NotesPlugin; background?: BackgroundPlugin }, names: readonly string[]) {
  const home = await mkdtemp(join(tmpdir(), "mainline-items-"));
  const references = new Map<string, LocalHostProjectReference>();
  for (const name of names) {
    const project = await withCatalog({ homeDirectory: home }, async projects => {
      const created = await projects.createProject({ display_name: name, actor_id: "user" });
      projects.addProjectPlugin({ project_id: created.project_id, plugin_id: builtinPluginUuid("goals"), actor_id: "user" });
      return created;
    });
    references.set(name, molisWorkHostProjectReference({ projectId: project.project_id, databasePath: project.database_path }));
  }
  const host = new MolisWorkLocalHost({ homeDirectory: home, completeText: null,
    pluginFixtures: { project: [plugins.notes.definition, ...(plugins.background ? [plugins.background.definition] : [])] } });
  host.configurePersonalPlanning(home, withCatalog);
  t.after(async () => { try { await host.close(); } finally { await rm(home, { recursive: true, force: true }); } });
  for (const reference of references.values()) await startProjectPlugins(host, reference);
  return { host, home, project: (name: string) => references.get(name)! };
}
