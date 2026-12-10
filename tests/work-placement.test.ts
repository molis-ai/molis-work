import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { inflateRawSync } from "node:zlib";

import { ActionService } from "@molis-ai/molis-work-kernel";
import {
  ActionError, bindActionHandler, bindHomeObjectMoveHandler, bindObjectCopyHandler, bindObjectMoveHandler, bindWorkflowContentHandlers, defineObjectCopyAction, defineObjectMoveAction,
  defineSubjectContextAction, defineWorkflowContentActions, subjectContext, type ActionCallContext, type ActionReference,
} from "@molis-ai/molis-work-contracts/platform/actions";
import { bindSearchEntriesHandler, workflowStartPage, inspectActionDeclarations } from "@molis-ai/molis-work-plugin-sdk";
import { CONTEXT_RELATION_TYPES } from "@molis-ai/molis-work-contracts/modules/context-ledger";
import { createContextLedger, createContextLedgerSchema, type ContextLedgerDatabase } from "@molis-ai/molis-work-module-context-ledger";
import type { PlacedObject } from "@molis-ai/molis-work-contracts/services/placement";
import { PlacementService, PLACEMENT_LEDGER_ACCESS, placementRelationsFor } from "@molis-ai/molis-work-service-placement";
import { pagesManifest } from "@molis-ai/molis-work-plugin-pages";
import { pptManifest, buildPptx, slidesFromMarkdown } from "@molis-ai/molis-work-plugin-ppt";
import { openPagesStore, openPptStore } from "./fixtures/plugin-home-stores.js";
import { formManifest, formFillPageHtml, formResultsCsv, FORM_ANSWER_FORMAT, questionsFromText } from "@molis-ai/molis-work-plugin-form";
import { openFormStore } from "./fixtures/plugin-home-stores.js";
import { createDatasetContentHandlers, datasetContentActions, datasetManifest, DATASET_ACTION_PERMISSIONS, ownDatasetStores, parseCsv } from "@molis-ai/molis-work-plugin-dataset";
import { openDatasetStore } from "./fixtures/plugin-home-stores.js";
import { lingguangManifest } from "@molis-ai/molis-work-plugin-lingguang";
import { openLingguangStore } from "./fixtures/plugin-home-stores.js";
import { createGoalsInputActionHandlers, goalsInputActions } from "../plugins/native/goals/dist/input-actions.js";
import { createGoalsAttachActionHandlers, goalsActions } from "@molis-ai/molis-work-plugin-goals";

/**
 * Goals' 「挂到…」 parts over its input handlers, as Goals builds them over its own; Goals' directory and creation are not reached here (the
 * whole of Goals runs in the Host in tests/placement-attach-goals.test.ts).
 */
const goalsAttachActions = [goalsActions.attachList, goalsActions.attachBind, goalsActions.attachRelease, goalsActions.attachCandidates, goalsActions.attachCreate];
function goalsAttachHandlers(inputs: ReturnType<typeof createGoalsInputActionHandlers>) {
  return [...inputs, ...createGoalsAttachActionHandlers(inputs, () => [])];
}
import { SearchService } from "@molis-ai/molis-work-service-search";
import { openTextSearchIndex } from "@molis-ai/molis-work-storage";
import { defineSearchEntriesAction, isObjectCopier, isObjectExporter, isObjectMover, isObjectPutter, isObjectRemover, type PlacementExport, type PlacementRecord } from "@molis-ai/molis-work-contracts/platform/actions";
import { chinesePagePacks, pageTextForPacks } from "./fixtures/page-text-packs.js";
import { withPageText } from "./fixtures/page-text.js";

const placementText = pageTextForPacks("zh", chinesePagePacks());

/** Goals' input actions run their own windows; here they are the body itself, and the materials service is never asked. */
const windows = { read: <T>(body: () => T): T => body(), write: async <T>(_caller: unknown, body: () => T): Promise<T> => body(),
  readMaterial: async () => { throw new Error("no materials service in this test"); }, pinned: async () => ({ items: [] }) };

/** The entries of a zip in stored order, read from local file headers (what Office and fflate write). */
function unzipSync(bytes: Uint8Array): Record<string, Buffer> {
  const buffer = Buffer.from(bytes), files: Record<string, Buffer> = {};
  let offset = 0;
  while (buffer.readUInt32LE(offset) === 0x04034b50) {
    const method = buffer.readUInt16LE(offset + 8), size = buffer.readUInt32LE(offset + 18);
    const nameLength = buffer.readUInt16LE(offset + 26), extraLength = buffer.readUInt16LE(offset + 28);
    const name = buffer.toString("utf8", offset + 30, offset + 30 + nameLength);
    const start = offset + 30 + nameLength + extraLength, data = buffer.subarray(start, start + size);
    files[name] = method === 8 ? inflateRawSync(data) : Buffer.from(data);
    offset = start + size;
  }
  return files;
}
const strFromU8 = (value: Buffer) => value.toString("utf8");

/* ---------- A small plugin whose notes live in project partitions, like Pages or PPT ---------- */
interface Note { id: string; project: string; title: string; body: string; version: number; /** The audience of the call that made it by receive. */ by?: string }
const reader = defineSubjectContextAction("notes.subject.read", "note", "笔记", ["notes:read"]);
const mover = defineObjectMoveAction("notes.placement.move", ["note"], "笔记", ["notes:write"]);
const copier = defineObjectCopyAction("notes.placement.copy", ["note"], "笔记", ["notes:write"]);
const station = defineWorkflowContentActions({ id: "notes", title: "笔记", icon: "note", create: true, subject_kind: "note", read_permissions: ["notes:read"], write_permissions: ["notes:write"] });
const homeReader = defineSubjectContextAction("clips.subject.read", "clip", "剪藏", ["notes:read"], "home");

function notesPlugin(actions: ActionService, notes: Map<string, Note>, projects: readonly string[]) {
  const copies = new Map<string, string>();
  const get = (id: string, project: string | null) => {
    const note = notes.get(id);
    if (!note || note.project !== project) throw new ActionError("notes.not_found", "笔记不存在");
    return note;
  };
  for (const project of projects) {
    actions.registerProvider({ provider: { provider_id: "notes", plugin_id: "notes", title: "笔记", kind: "plugin", project_id: project },
      definitions: [reader, mover, copier, ...Object.values(station)],
      handlers: [
        { ...reader, handle: (caller, input) => { const note = get((input as { subject_id: string }).subject_id, caller.project_id);
          return subjectContext({ subject: { kind: "note", id: note.id }, revision: String(note.version), title: note.title, content: note.body, open: { surface: "notes", id: note.id } }); } },
        bindObjectMoveHandler(mover, input => { const note = get(input.subject.id, input.from_project_id); note.project = input.to_project_id; note.version += 1;
          return { subject: input.subject, project_id: note.project, revision: String(note.version) }; }),
        bindObjectCopyHandler(copier, input => {
          const prior = copies.get(input.request_id);
          if (!prior) { const source = get(input.subject.id, input.from_project_id); const id = "copy-" + (copies.size + 1);
            notes.set(id, { ...source, id, project: input.to_project_id, version: 1 }); copies.set(input.request_id, id); }
          const id = copies.get(input.request_id)!;
          return { subject: { kind: "note", id }, project_id: input.to_project_id, revision: "1" };
        }),
        ...bindWorkflowContentHandlers(station, {
          list: (request, caller) => workflowStartPage([...notes.values()].filter(note => note.project === caller.project_id).map(note => ({ item_id: note.id, title: note.title, caption: "", at: null })), request, 100, caller),
          read: ({ item_id }, caller) => { const note = get(item_id, caller.project_id); return { title: note.title, body: note.body }; },
          receive: ({ title, body, request_id }, caller) => { const id = "received-" + request_id; if (!notes.has(id)) notes.set(id, { id, project: caller.project_id!, title, body, version: 1, by: caller.audience });
            return { subject: { kind: "note", id }, title }; },
          create: ({ title }, caller) => { const id = "new-" + (notes.size + 1); notes.set(id, { id, project: caller.project_id!, title, body: "", version: 1 }); return { subject: { kind: "note", id }, title }; },
        }),
      ] });
  }
}

function ledgerDatabase(db: DatabaseSync): ContextLedgerDatabase {
  const run = <T>(operation: () => T): T => {
    if (db.isTransaction) return operation();
    db.exec("BEGIN IMMEDIATE");
    try { const value = operation(); db.exec("COMMIT"); return value; } catch (error) { db.exec("ROLLBACK"); throw error; }
  };
  return { exec: sql => db.exec(sql), prepare: sql => db.prepare(sql) as never, transaction: <T>(operation: () => T) => Object.assign(() => run(operation), { immediate: () => run(operation) }) };
}

const owner = (project_id: string | null): ActionCallContext => ({ actor_id: "web-user", project_id, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: ["notes:read", "notes:write", "goals:read", "goals:write", "context-ledger:write", "artifacts:read", "form:read", ...DATASET_ACTION_PERMISSIONS] });

function fixture(projects = ["personal", "q4", "interview"], hooks?: {
  beforeEffect?: () => void | Promise<void>;
  /** Throw from the nth ledger put of this service (1-based). */
  failPut?: number;
  /** Throw from the nth action invoke (1-based). */
  failInvoke?: number;
  /** Home actions are listed only at Home, as the Host's home client does. A project catalog does not see them. */
  homeCatalog?: boolean;
  /** Once the lease throws, opening a partition throws too, as the Host's call ports do. Undo uses `revert`, which does not. */
  deadLease?: boolean;
  surfaceSource?: PlacedObject;
}) {
  const actions = new ActionService();
  const notes = new Map<string, Note>();
  notesPlugin(actions, notes, projects);
  let clips = new Map<string, string>([["clip-1", "竞品定价表"]]);
  actions.registerProvider({ provider: { provider_id: "clips", plugin_id: "clips", title: "剪藏", kind: "plugin" }, definitions: [homeReader],
    handlers: [{ ...homeReader, handle: (_caller, input) => { const id = (input as { subject_id: string }).subject_id; const title = clips.get(id);
      if (!title) throw new ActionError("clips.not_found", "已删除"); return subjectContext({ subject: { kind: "clip", id }, revision: "1", title, content: title, open: { surface: "clips", id } }); } }] });
  const db = new DatabaseSync(":memory:");
  createContextLedgerSchema(ledgerDatabase(db));
  const ledger = createContextLedger(ledgerDatabase(db), { authorize: access => access.actor_id === PLACEMENT_LEDGER_ACCESS.actor_id });
  if (hooks?.failPut) {
    const put = ledger.commands.put.bind(ledger.commands);
    let puts = 0;
    ledger.commands.put = ((...args: Parameters<typeof put>) => {
      puts += 1;
      if (puts === hooks.failPut) throw new Error("位置边写不进去");
      return put(...args);
    }) as typeof ledger.commands.put;
  }
  if (hooks?.failInvoke) {
    const invoke = actions.invoke.bind(actions);
    let invokes = 0;
    actions.invoke = (async (...args: Parameters<typeof invoke>) => {
      invokes += 1;
      if (invokes === hooks.failInvoke) throw new Error("移不回去");
      return invoke(...args);
    }) as typeof actions.invoke;
  }
  const titles = new Map<string, string>();
  const removed = new Set<string>();
  let dead = false;
  const open = async (projectId: string | null) => {
    if (projectId && removed.has(projectId)) throw new ActionError("placement.project_missing", "找不到这个项目");
    const caller = owner(projectId);
    // The Host keeps Home actions on the home client. A project catalog must not be able to undo a todo move.
    const client = hooks?.homeCatalog && projectId !== null
      ? { discover: (context: ActionCallContext) => Promise.resolve(actions.discover(context)).then(views => views.filter(view => view.action.scope !== "home")),
        discoverOne: async (context: ActionCallContext, reference: ActionReference) => { const view = await actions.discoverOne(context, reference); return view?.action.scope !== "home" ? view : undefined; },
        invoke: actions.invoke.bind(actions) }
      : actions;
    return { client, caller };
  };
  const service = new PlacementService({
    ledger, surfaceSource: hooks?.surfaceSource,
    text: placementText,
    beforeEffect: async () => { try { await hooks?.beforeEffect?.(); } catch (error) { dead = true; throw error; } },
    spaces: async () => projects.filter(id => !removed.has(id)).map(id => ({ project_id: id, title: id === "personal" ? "个人空间" : id === "q4" ? "Q4 新版发布" : "客户访谈计划", kind: id === "personal" ? "personal" as const : "project" as const })),
    scope: async projectId => { if (hooks?.deadLease && dead) throw new Error("这一轮被取消"); return open(projectId); },
    ...(hooks?.deadLease ? { revert: (projectId: string | null) => open(projectId) } : {}),
    titles: { get: (kind, id) => titles.get(kind + ":" + id) ?? null, set: (kind, id, title) => { titles.set(kind + ":" + id, title); } },
  });
  return { actions, notes, service, ledger, titles, removeProject: (id: string) => removed.add(id), deleteClip: (id: string) => { clips = new Map([...clips].filter(([key]) => key !== id)); } };
}

test("placement protocol: shipped plugins declare their carry parts (export, put, remove) for the person only", () => {
  // Their objects are in each partition's own library (batch 107): placement carries them itself, with the plugin's three parts.
  for (const manifest of [pagesManifest, pptManifest, formManifest, datasetManifest, lingguangManifest]) {
    assert.deepEqual(inspectActionDeclarations(manifest.actions!, undefined), [], manifest.plugin_uuid);
    const placement = manifest.actions!.filter(definition => [isObjectExporter, isObjectPutter, isObjectRemover, isObjectMover, isObjectCopier].some(part => part(definition.action)));
    assert.deepEqual(placement.map(definition => [isObjectExporter, isObjectPutter, isObjectRemover].findIndex(part => part(definition.action))).sort(), [0, 1, 2], manifest.plugin_uuid);
    for (const definition of placement) assert.deepEqual(definition.action.audiences, ["user"]);
  }
  // Letting an agent move things would change who can read them without the person deciding.
  assert.match(inspectActionDeclarations([{ ...mover, action: { ...mover.action, audiences: ["user", "agent"] } }], undefined).join(), /放置协议/);
  // Copies stay in partitions; only a mover may be Home-scoped (for plugins that keep their objects at Home).
  assert.match(inspectActionDeclarations([{ ...copier, action: { ...copier.action, scope: "home" } }], undefined).join(), /放置协议/);
});

test("IUI-08: preparing a Home object for placement records neither its title nor its belonging", async () => {
  const clip = { kind: "clip", id: "clip-1", project_id: null };
  const protectedRead = fixture(undefined, { surfaceSource: clip });
  assert.equal((await protectedRead.service.describe(clip)).state, "ok");
  assert.equal(protectedRead.titles.size, 0);
  assert.equal(protectedRead.ledger.query.get(PLACEMENT_LEDGER_ACCESS, JSON.stringify(["belongs_to", clip.kind, clip.id])), null);
  const normal = fixture();
  assert.equal((await normal.service.describe(clip)).state, "ok");
  assert.equal(normal.titles.get("clip:clip-1"), "竞品定价表");
  assert.ok(normal.ledger.query.get(PLACEMENT_LEDGER_ACCESS, JSON.stringify(["belongs_to", clip.kind, clip.id])));
});

test("describe says where an object is and who can see it; deleted and unreadable stay different", async () => {
  const f = fixture();
  f.notes.set("n1", { id: "n1", project: "personal", title: "上线前检查清单", body: "回滚预案", version: 1 });
  const personal = await f.service.describe({ kind: "note", id: "n1", project_id: "personal" });
  assert.equal(personal.state, "ok");
  assert.deepEqual([personal.location?.title, personal.location?.access], ["个人空间", "private"]);
  assert.deepEqual(personal.can, { move: true, copy: true, use_in_project: true });
  assert.deepEqual(personal.open, { project_id: "personal", surface: "notes", id: "n1" });
  const home = await f.service.describe({ kind: "clip", id: "clip-1", project_id: null });
  // Home-level plugins answer any project granted them, so their content is not “only you”.
  assert.deepEqual([home.location?.title, home.location?.access, home.location?.access_label], ["个人空间", "home", "只有你和获授权的助理"]);
  assert.equal(home.can.move, false, "Home-level content is always personal");
  f.notes.delete("n1");
  const gone = await f.service.describe({ kind: "note", id: "n1", project_id: "personal" });
  assert.deepEqual([gone.state, gone.reason, gone.title], ["missing", "原对象已删除", "上线前检查清单"]);
  f.removeProject("q4");
  const closed = await f.service.describe({ kind: "note", id: "n2", project_id: "q4" });
  assert.equal(closed.state, "missing");
  assert.equal(closed.reason, "所在的项目已删除");
});

test("using a personal object in two projects is a relation, not a copy; removing one relation and deleting the original are both honest", async () => {
  const f = fixture();
  const clip = { kind: "clip", id: "clip-1", project_id: null };
  const a = await f.service.link(clip, "q4");
  await f.service.link(clip, "interview");
  await f.service.link(clip, "q4"); // repeating records nothing new
  assert.deepEqual((await f.service.related("q4")).map(item => [item.title, item.state, item.location?.title]), [["竞品定价表", "ok", "个人空间"]]);
  const described = await f.service.describe(clip);
  assert.deepEqual(described.associations.filter(link => link.type === "used_in").map(link => link.label).sort(), ["用于 项目「Q4 新版发布」", "用于 项目「客户访谈计划」"]);
  await assert.rejects(f.service.link(clip, "personal"), /找不到这个项目/);
  assert.deepEqual(await f.service.unlink(a.key), { removed: true });
  assert.equal((await f.service.related("q4")).length, 0);
  assert.equal((await f.service.related("interview")).length, 1, "the other project still uses it");
  f.deleteClip("clip-1");
  assert.deepEqual((await f.service.related("interview")).map(item => [item.title, item.state, item.reason]), [["竞品定价表", "missing", "原对象已删除"]]);
  await assert.rejects(f.service.unlink(JSON.stringify(["somebody-elses", "x"])), /插件自己管理/);
});

test("moving keeps the identity: old references find the new place, relations stay, the relation into the new project folds away", async () => {
  const f = fixture();
  f.notes.set("n1", { id: "n1", project: "personal", title: "检查清单", body: "灰度 5%", version: 1 });
  const old = { kind: "note", id: "n1", project_id: "personal" };
  await f.service.link(old, "q4");
  await f.service.link(old, "interview");
  const moved = await f.service.move(old, "q4");
  assert.deepEqual(moved.object, { kind: "note", id: "n1", project_id: "q4" });
  assert.equal(moved.location.title, "项目「Q4 新版发布」");
  assert.equal(f.notes.get("n1")!.project, "q4", "the owner moved its own row");
  const after = await f.service.describe(old);
  assert.equal(after.state, "ok");
  assert.equal(after.moved_from?.title, "个人空间");
  assert.deepEqual(after.associations.filter(link => link.type === "used_in").map(link => link.label), ["用于 项目「客户访谈计划」"]);
  assert.deepEqual(f.service.locate(old), { object: { kind: "note", id: "n1", project_id: "q4" }, moved: true });
  assert.deepEqual((await f.service.related("interview")).map(item => item.location?.title), ["项目「Q4 新版发布」"]);
  await assert.rejects(f.service.move(old, "q4"), /已经在这个位置/);
  await assert.rejects(f.service.move({ kind: "clip", id: "clip-1", project_id: null }, "q4"), /只放在个人空间/);
});

test("LOGIC-06 a cancelled move puts the note back and leaves no location edge", async () => {
  const f = fixture(undefined, { beforeEffect: () => { throw new Error("这一轮被取消"); }, deadLease: true });
  f.notes.set("n1", { id: "n1", project: "personal", title: "检查清单", body: "灰度", version: 1 });
  const old = { kind: "note", id: "n1", project_id: "personal" };
  await assert.rejects(f.service.move(old, "q4"), /这一轮被取消/);
  assert.equal(f.notes.get("n1")!.project, "personal");
  assert.deepEqual(f.service.locate(old), { object: old, moved: false });
});

test("LOGIC-06 a cancelled move of a Home-kept object is undone by the Home mover, which a project catalog does not list", async () => {
  // The first lease writes the title while reading. The next one is the move itself, after the plugin has changed where the todo belongs.
  let leased = 0;
  const f = fixture(undefined, { beforeEffect: () => { leased += 1; if (leased > 1) throw new Error("这一轮被取消"); }, homeCatalog: true, deadLease: true });
  const homeMover = defineObjectMoveAction("todos.placement.move", ["todo_item"], "待办", ["notes:write"], "home");
  const todoReader = defineSubjectContextAction("todos.subject.read", "todo_item", "待办", ["notes:read"], "home");
  const todos = new Map([["t1", { belongs: "personal" }]]);
  f.actions.registerProvider({ provider: { provider_id: "todos", plugin_id: "todos", title: "待办", kind: "plugin" }, definitions: [todoReader, homeMover],
    handlers: [{ ...todoReader, handle: (_caller, input) => { const id = (input as { subject_id: string }).subject_id; const todo = todos.get(id);
      if (!todo) throw new ActionError("todos.not_found", "待办不存在");
      return subjectContext({ subject: { kind: "todo_item", id }, revision: todo.belongs, title: "回访", content: "", open: { surface: "todo", id },
        project_id: todo.belongs === "personal" ? null : todo.belongs }); } },
      // The person's own Home call can move a todo wherever it belongs, as Todo's handler does.
      bindHomeObjectMoveHandler(homeMover, input => { const found = todos.get(input.subject.id)!; found.belongs = input.to_project_id;
        return { subject: input.subject, project_id: input.to_project_id, revision: input.to_project_id }; })] });
  const todo = { kind: "todo_item", id: "t1", project_id: null };
  await assert.rejects(f.service.move(todo, "q4"), /这一轮被取消/);
  assert.equal(todos.get("t1")!.belongs, "personal");
  assert.deepEqual(f.service.locate(todo), { object: todo, moved: false });
});

test("LOGIC-06 when the note cannot move back, a later lookup finds the place the plugin kept", async () => {
  const f = fixture(undefined, { failPut: 1, failInvoke: 2 });
  f.notes.set("n1", { id: "n1", project: "personal", title: "检查清单", body: "灰度", version: 1 });
  const old = { kind: "note", id: "n1", project_id: "personal" };
  await assert.rejects(f.service.move(old, "q4"), /位置边写不进去/);
  assert.equal(f.notes.get("n1")!.project, "q4", "the undo did not run, so the plugin still has it in the new project");
  assert.deepEqual(f.service.locate(old), { object: { kind: "note", id: "n1", project_id: "q4" }, moved: true });
});

test("RAC-129-PLACEMENT: copying makes an independent object that remembers its source; converting records it both ways", async () => {
  const f = fixture();
  f.notes.set("n1", { id: "n1", project: "q4", title: "访谈提纲", body: "问题一\n问题二", version: 1 });
  const source = { kind: "note", id: "n1", project_id: "q4" };
  const copy = await f.service.copy(source, "personal", "req-1");
  const again = await f.service.copy(source, "personal", "req-1");
  assert.deepEqual(again.object, copy.object, "the same request returns the same copy");
  const copied = await f.service.describe(copy.object);
  assert.deepEqual(copied.associations.map(link => link.label), ["复制自《访谈提纲》 · 项目「Q4 新版发布」"]);
  f.notes.get(copy.object.id)!.title = "访谈提纲（我的版本）";
  assert.equal(f.notes.get("n1")!.title, "访谈提纲", "the original is untouched");
  const converted = await f.service.convert({ source, to: { station: "notes" }, to_project_id: "q4", request_id: "c-1", payload: { title: "访谈要点", body: "要点" } });
  assert.equal(converted.object.kind, "note");
  // W4-6-06: the station is given `placement:<request id>`, so one request makes one object and another request makes another.
  assert.equal(converted.object.id, "received-placement:c-1");
  assert.equal((await f.service.convert({ source, to: { station: "notes" }, to_project_id: "q4", request_id: "c-1", payload: { title: "访谈要点", body: "要点" } })).object.id, converted.object.id);
  assert.deepEqual([...f.notes.keys()].filter(id => id.startsWith("received-")), ["received-placement:c-1"]);
  assert.notEqual((await f.service.convert({ source, to: { station: "notes" }, to_project_id: "q4", request_id: "c-2", payload: { title: "访谈要点", body: "要点" } })).object.id, converted.object.id);
  // W4-6-05: placement acts as the person, so the station sees a user audience, not a workflow with an invented instance and step.
  assert.equal(f.notes.get(converted.object.id)!.by, "user");
  assert.equal(converted.location.title, "项目「Q4 新版发布」");
  const from = await f.service.describe(converted.object);
  assert.ok(from.associations.some(link => link.type === "derived_from" && link.label === "来自《访谈提纲》 · 笔记 · 项目「Q4 新版发布」"));
  const into = await f.service.describe(source);
  // A conversion names what the other end is, so a document and a Goal made from one note read apart.
  assert.ok(into.associations.some(link => link.type === "derived_into" && link.label === "已转成《访谈要点》 · 笔记 · 项目「Q4 新版发布」"));
  const made = await f.service.create({ station: "notes", project_id: "personal", title: "空白笔记", request_id: "r" });
  assert.deepEqual([made.object.project_id, made.location.title, made.attached_key], ["personal", "个人空间", null]);

  // SCS-17: the composition read follows the same relation and current placement facts written by these real operations.
  assert.deepEqual(placementRelationsFor(f.ledger, "q4", [source, copy.object, converted.object]).map(edge =>
    [edge.source.id, edge.target.id, edge.type]), [[converted.object.id, source.id, CONTEXT_RELATION_TYPES.derived_from]]);
  await f.service.move(copy.object, "q4");
  assert.deepEqual(placementRelationsFor(f.ledger, "q4", [source, { ...copy.object, project_id: "q4" }]).map(edge =>
    [edge.source.id, edge.target.id, edge.type]), [[copy.object.id, source.id, CONTEXT_RELATION_TYPES.copied_from]]);
  await f.service.move(converted.object, "personal");
  assert.deepEqual(placementRelationsFor(f.ledger, "q4", [source, converted.object]), [], "the previous location no longer proves a relation in this project");
});

test("S-placement-conversion-source: caller URLs cannot bind a conversion to another form's dataset", async t => {
  const f = fixture();
  const home = await mkdtemp(join(tmpdir(), "placement-form-source-"));
  const datasets = openDatasetStore(home, "q4");
  t.after(async () => { datasets.close(); await rm(home, { recursive: true, force: true }); });
  const formRead = defineSubjectContextAction("form.subject.read", "form", "问卷", ["form:read"]);
  f.actions.registerProvider({
    provider: { provider_id: formManifest.plugin_uuid, plugin_id: formManifest.plugin_uuid, title: formManifest.name, kind: "plugin", project_id: "q4" },
    definitions: [formRead],
    handlers: [bindActionHandler(formRead, ({ subject_id: id }) => {
      if (id !== "form-A/问卷") throw new ActionError("form.not_found", "问卷不存在");
      return subjectContext({ subject: { kind: "form", id }, revision: "1", title: "问卷 A", content: "" });
    })],
  });
  f.actions.registerProvider({
    provider: { provider_id: datasetManifest.plugin_uuid, title: datasetManifest.name, kind: "plugin", project_id: "q4" },
    definitions: Object.values(datasetContentActions),
    handlers: createDatasetContentHandlers(ownDatasetStores(run => run(datasets))),
  });
  const formBUrl = "molis-source://form/form-B";
  const formB = datasets.receiveCsv("form-B", "问卷 B", "request_id,姓名\nanswer-B,乙", formBUrl);
  const convert = (source: PlacedObject, request_id: string, url?: string) => f.service.convert({
    source, request_id, to: { station: "dataset" }, to_project_id: "q4",
    payload: { title: "答卷", body: "request_id,姓名\nanswer-A,甲", url },
  });

  const source = { kind: "form", id: "form-A/问卷", project_id: "q4" };
  const first = await convert(source, "first-form", formBUrl);
  assert.notEqual(first.object.id, formB.id);
  assert.equal((await convert(source, "next-form")).object.id, first.object.id);
  assert.equal(datasets.receiveCsv("verified-form-A", "问卷 A", "request_id,姓名\nanswer-A,甲",
    "molis-source://form/form-A%2F%E9%97%AE%E5%8D%B7").id, first.object.id);
  const other = await convert({ kind: "clip", id: "clip-1", project_id: null }, "unrelated-source", "  " + formBUrl);
  assert.notEqual(other.object.id, formB.id);
  assert.deepEqual(datasets.get(formB.id), formB);
});

test("Goals keeps a Goal's materials: bind once, list both ways, release keeps history", async () => {
  const records: import("@molis-ai/molis-work-plugin-goals/contract").GoalInputBindingRecord[] = [];
  const inputs = { list: () => records, register: (record: typeof records[number]) => { records.push(record); },
    deactivate: (id: string) => { const row = records.find(item => item.binding_id === id); if (!row || row.state === "inactive") return false; (row as { state: string }).state = "inactive"; return true; } };
  const handlers = new Map(createGoalsInputActionHandlers("b", inputs, id => id === "g1", windows).map(handler => [handler.capability_id, handler]));
  const caller = { ...owner("q4"), actor_id: "web-user" } as never;
  const bound = await handlers.get(goalsInputActions.bind.capability_id)!.handle(caller, { goal_id: "g1", subject: { kind: "presentation", id: "d1" }, title: "Q4 发布评审" }) as { binding: { binding_id: string }; replayed: boolean };
  assert.equal(bound.replayed, false);
  const repeat = await handlers.get(goalsInputActions.bind.capability_id)!.handle(caller, { goal_id: "g1", subject: { kind: "presentation", id: "d1" }, title: "Q4 发布评审" }) as { replayed: boolean };
  assert.equal(repeat.replayed, true);
  await assert.rejects(async () => handlers.get(goalsInputActions.bind.capability_id)!.handle(caller, { goal_id: "missing", subject: { kind: "presentation", id: "d1" }, title: "x" }), /找不到这个目标/);
  const listed = await handlers.get(goalsInputActions.list.capability_id)!.handle(caller, { subject: { kind: "presentation", id: "d1" } }) as { items: unknown[] };
  assert.equal(listed.items.length, 1);
  assert.deepEqual(handlers.get(goalsInputActions.release.capability_id)!.handle(caller, { goal_id: "g1", binding_id: bound.binding.binding_id }), { released: true });
  assert.equal((await handlers.get(goalsInputActions.list.capability_id)!.handle(caller, {}) as { items: unknown[] }).items.length, 0);
  assert.equal(records.length, 1, "the receipt stays as history");
});

test("an object keeps showing the Goals it serves after it moves out of their project, and a Home item shows its Goal too", async () => {
  const f = fixture();
  const goalReader = defineSubjectContextAction("goals.subject.read", "goal", "目标", ["goals:read"]);
  const records = new Map<string, import("@molis-ai/molis-work-plugin-goals/contract").GoalInputBindingRecord[]>();
  for (const project of ["personal", "q4"]) {
    const rows: import("@molis-ai/molis-work-plugin-goals/contract").GoalInputBindingRecord[] = [];
    records.set(project, rows);
    const inputs = { list: () => rows, register: (record: typeof rows[number]) => { rows.push(record); },
      deactivate: (id: string) => { const row = rows.find(item => item.binding_id === id); if (!row || row.state === "inactive") return false; (row as { state: string }).state = "inactive"; return true; } };
    f.actions.registerProvider({ provider: { provider_id: "goals", plugin_id: "goals", title: "Goals", kind: "plugin", project_id: project },
      definitions: [...Object.values(goalsInputActions), ...goalsAttachActions, goalReader],
      handlers: [...goalsAttachHandlers(createGoalsInputActionHandlers(project, inputs, id => id === project + "-goal", windows)),
        { ...goalReader, handle: (_caller, input) => { const id = (input as { subject_id: string }).subject_id;
          if (id !== project + "-goal") throw new ActionError("goals.not_found", "目标不存在");
          return subjectContext({ subject: { kind: "goal", id }, revision: "1", title: project === "q4" ? "Q4 发布评审" : "整理访谈", content: "", attached_to: [{ kind: "goal", id }], open: { surface: "goals", id } }); } }] });
  }
  f.notes.set("n1", { id: "n1", project: "q4", title: "发布说明", body: "", version: 1 });
  await f.service.attach({ kind: "note", id: "n1", project_id: "q4" }, "q4", { kind: "goal", id: "q4-goal" });
  await f.service.attach({ kind: "note", id: "n1", project_id: "q4" }, "personal", { kind: "goal", id: "personal-goal" });
  await f.service.move({ kind: "note", id: "n1", project_id: "q4" }, "personal");
  const moved = await f.service.describe({ kind: "note", id: "n1", project_id: "q4" });
  const goals = moved.associations.filter(item => item.type === "attached");
  assert.deepEqual(goals.map(item => item.label).sort(), ["Goal「Q4 发布评审」 · 项目「Q4 新版发布」", "Goal「整理访谈」"]);
  assert.ok(goals.every(item => item.removable));
  // A Home item (like a Shelf file) is never in a project, yet the Goal it serves is still shown on it.
  await f.service.attach({ kind: "clip", id: "clip-1", project_id: null }, "q4", { kind: "goal", id: "q4-goal" });
  const clip = await f.service.describe({ kind: "clip", id: "clip-1", project_id: null });
  assert.deepEqual(clip.associations.map(item => item.type).sort(), ["attached", "used_in"]);
  // Releasing from the object side releases in the Goal's own project.
  const q4 = goals.find(item => item.label.includes("Q4"))!;
  assert.deepEqual(await f.service.unlink(q4.key!), { removed: true });
  const after = await f.service.describe({ kind: "note", id: "n1", project_id: "personal" });
  assert.deepEqual(after.associations.filter(item => item.type === "attached").map(item => item.label), ["Goal「整理访谈」"]);
  // A Goal is not a Goal's material of itself.
  const goal = await f.service.describe({ kind: "goal", id: "q4-goal", project_id: "q4" });
  assert.deepEqual([goal.state, goal.associations.filter(item => item.type === "attached").length, goal.open?.surface], ["ok", 0, "goals"]);
});

test("the Goals page reads fresh input bindings via declaredStageData without stale WebView caching", async () => {
  const { cachedMolisWorkWebView, declaredStageData } = await import("@molis-ai/molis-work-app-local-host");
  const binding = { binding_id: "b1", goal_id: "g1", input_name: "发布说明", source_type: "plugin_object", source_ref: '["pages_document","d1"]',
    snapshot_digest: null, state: "confirmed", reason: "", created_by: "web-user", created_at: "2026-09-28T00:00:00.000Z" };
  let bindings: typeof binding[] = [];
  const stage = () => ({ collection: { snapshot: { cursor: 7, board: { project_id: "b", title: "B", active_goal_id: null } }, active_goal_id: null, goals: [], archived_goals: [], trashed_goals: [],
    counts: {}, input_bindings: bindings, policy_bindings: [], events: [] } });
  const actions = { discover: async () => [], invoke: async (definition: { capability_id: string }) => {
    if (definition.capability_id === "goals.stage.read") return stage();
    throw new ActionError("actions.missing", "not here");
  } } as never;
  const cache = new Map();
  const options = { databasePath: "/tmp/placement-cache.db", projectId: "b" } as never;
  assert.equal("input_bindings" in cachedMolisWorkWebView(cache as never, options), false);
  assert.equal(((await declaredStageData(["goals"], () => actions)).goals as { collection: { input_bindings: unknown[] } }).collection.input_bindings.length, 0);
  bindings = [binding];
  // Same journal cursor: binding a material writes no Goal event, and declaredStageData reads it directly.
  assert.equal(((await declaredStageData(["goals"], () => actions)).goals as { collection: { input_bindings: unknown[] } }).collection.input_bindings.length, 1);
});

// Each plugin's library is its partition's own (U2): a move is the platform carrying the export into the target library under the same id,
// then letting the source go; a copy is a put without an id. `carry` plays the platform's part over two stores of one plugin.
interface CarriedStore<T> { exportRecord(id: string): PlacementExport; putRecord(record: PlacementRecord, requestId: string, targetId?: string): T; removeCarried(id: string, revision: string): boolean }
function carry<T>(from: CarriedStore<T>, to: CarriedStore<T>, id: string): T {
  const out = from.exportRecord(id);
  const put = to.putRecord(out.record, "move:" + id, id);
  assert.equal(from.removeCarried(id, out.revision), true);
  return put;
}

test("plugin stores move with the same id, copy independently and receive handed-over content once", async t => {
  const home = await mkdtemp(join(tmpdir(), "work-placement-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const pages = openPagesStore(home, "personal"), pagesQ4 = openPagesStore(home, "q4");
  const page = pages.create({ title: "上线前检查清单" });
  const moved = carry(pages, pagesQ4, page.id);
  // A move is not an edit: same id, same version and time, so work that recorded this version still matches.
  assert.deepEqual([moved.id, moved.version, moved.updated_at], [page.id, page.version, page.updated_at]);
  assert.throws(() => pages.get(page.id), /找不到/);
  const pageCopy = pages.putRecord(pagesQ4.exportRecord(page.id).record, "r1");
  assert.equal(pages.putRecord(pagesQ4.exportRecord(page.id).record, "r1").id, pageCopy.id);
  assert.notEqual(pageCopy.id, page.id);
  pages.close(); pagesQ4.close();

  const ppt = openPptStore(home, "personal"), pptQ4 = openPptStore(home, "q4");
  const deck = ppt.create({ title: "评审" });
  const movedDeck = carry(ppt, pptQ4, deck.id);
  assert.deepEqual([movedDeck.id, movedDeck.version], [deck.id, deck.version]);
  assert.deepEqual(ppt.list(), []);
  const deckCopy = ppt.putRecord(pptQ4.exportRecord(deck.id).record, "c1");
  assert.equal(ppt.putRecord(pptQ4.exportRecord(deck.id).record, "c1").id, deckCopy.id);
  const outline = slidesFromMarkdown("# Q4 新版发布评审\n\n## 做成了什么\n- 计费重构\n- 团队空间 Beta\n> 数字来自周报\n\n## 风险\n- 价格变化", "备用标题");
  assert.equal(outline.title, "Q4 新版发布评审");
  assert.deepEqual(outline.slides.map(slide => [slide.title, slide.bullets, slide.notes]), [["做成了什么", ["计费重构", "团队空间 Beta"], "数字来自周报"], ["风险", ["价格变化"], ""]]);
  const received = ppt.receive("delivery-1", outline.title, outline.slides);
  assert.equal(ppt.receive("delivery-1", outline.title, outline.slides).id, received.id, "one delivery makes one deck");
  ppt.close(); pptQ4.close();

  const datasets = openDatasetStore(home, "personal"), datasetsQ4 = openDatasetStore(home, "q4");
  const table = datasets.receiveCsv("d-1", "答卷", "提交时间,整体满意度\n2026-09-28,4\n2026-09-28,5");
  assert.deepEqual([table.columns.length, table.rows.length], [2, 2]);
  assert.equal(datasets.receiveCsv("d-1", "答卷", "x").id, table.id);
  const movedTable = carry(datasets, datasetsQ4, table.id);
  assert.deepEqual([movedTable.id, movedTable.version], [table.id, table.version]);
  datasets.close(); datasetsQ4.close();

  const sparks = openLingguangStore(home, "q4"), sparksPersonal = openLingguangStore(home, "personal");
  const alone = sparks.create({ title: "把发布说明做成演示" });
  const shared = sparks.create({ title: "另一个想法" });
  sparks.openConversation([alone.id, shared.id]);
  // A spark in a brainstorm with others is refused at the target before anything is written, and the source keeps it.
  assert.throws(() => carry(sparks, sparksPersonal, alone.id), /同一场头脑风暴/);
  assert.deepEqual(sparksPersonal.list(), []);
  assert.throws(() => sparks.removeCarried(alone.id, sparks.exportRecord(alone.id).revision), /同一场头脑风暴/);
  assert.equal(sparks.get(alone.id).id, alone.id);
  const single = sparks.create({ title: "独自一条" });
  sparks.openConversation([single.id]);
  const beforeMove = sparks.get(single.id);
  const movedSpark = carry(sparks, sparksPersonal, single.id);
  assert.deepEqual([movedSpark.id, movedSpark.updated_at], [single.id, beforeMove.updated_at], "a spark keeps its time: its revision is its content");
  sparks.close(); sparksPersonal.close();
});

test("a plugin that keeps its objects at Home moves them through its own Home-scoped mover", async () => {
  // A home mover is allowed; a home copier is not (copies stay in partitions).
  const homeMover = defineObjectMoveAction("todos.placement.move", ["todo_item"], "待办", ["notes:write"], "home");
  assert.deepEqual(inspectActionDeclarations([homeMover], undefined), []);
  assert.match(inspectActionDeclarations([{ ...copier, action: { ...copier.action, scope: "home" } }], undefined).join(), /放置协议/);
  const f = fixture();
  const todoReader = defineSubjectContextAction("todos.subject.read", "todo_item", "待办", ["notes:read"], "home");
  const todos = new Map([["t1", { title: "发布后回访五位用户", belongs: "personal" }]]);
  const calls: string[] = [];
  f.actions.registerProvider({ provider: { provider_id: "todos", plugin_id: "todos", title: "待办", kind: "plugin" }, definitions: [todoReader, homeMover],
    // Like Todo: a project's todos are not visible from outside that project.
    handlers: [{ ...todoReader, handle: (caller, input) => { const id = (input as { subject_id: string }).subject_id; const todo = todos.get(id);
      if (!todo || todo.belongs !== "personal" && caller.project_id !== todo.belongs) throw new ActionError("todos.not_found", "待办不存在");
      return subjectContext({ subject: { kind: "todo_item", id }, revision: todo.belongs, title: todo.title, content: "", open: { surface: "todo", id },
        project_id: todo.belongs === "personal" ? null : todo.belongs }); } },
      bindHomeObjectMoveHandler(homeMover, (input, caller) => { const found = todos.get(input.subject.id)!;
        if (found.belongs !== "personal" && caller.project_id !== found.belongs) throw new ActionError("todos.not_found", "待办不存在");
        calls.push(input.to_project_id); found.belongs = input.to_project_id;
        return { subject: input.subject, project_id: input.to_project_id, revision: input.to_project_id }; })] });
  const todo = { kind: "todo_item", id: "t1", project_id: null };
  const before = await f.service.describe(todo);
  assert.deepEqual([before.location?.title, before.can.move, before.can.copy], ["个人空间", true, false]);
  await f.service.link(todo, "q4");
  const moved = await f.service.move(todo, "q4");
  assert.deepEqual(calls, ["q4"], "the plugin changes where it belongs; the object stays at Home");
  assert.deepEqual([moved.object.project_id, moved.location.title, moved.location.access], [null, "项目「Q4 新版发布」", "home"]);
  const after = await f.service.describe(todo);
  assert.deepEqual(after.associations.filter(item => item.type === "used_in"), [], "used in the project it now belongs to says nothing more");
  // Its reader says where it belongs now; where it was is remembered.
  assert.deepEqual([after.location?.title, after.location?.access, after.moved_from?.title], ["项目「Q4 新版发布」", "home", "个人空间"]);
  assert.deepEqual(moved.open, { project_id: "q4", surface: "todo", id: "t1" }, "opened in the project it now belongs to");
  await assert.rejects(f.service.move(todo, "q4"), { code: "placement.same_location" });
  await assert.rejects(f.service.link(todo, "q4"), { code: "placement.already_here" });
  // Read and moved again from where it belongs now, although the plugin hides it outside that project.
  assert.equal(after.state, "ok");
  const back = await f.service.move(todo, "personal");
  assert.deepEqual([calls.at(-1), back.location.title, (await f.service.describe(todo)).moved_from?.title], ["personal", "个人空间", "项目「Q4 新版发布」"]);
  // Home content without a mover (a clip) still cannot be moved.
  await assert.rejects(f.service.move({ kind: "clip", id: "clip-1", project_id: null }, "q4"), { code: "placement.not_movable" });
});

test("the person finds what is in their personal space from any project; a project's agents do not", async t => {
  const home = await mkdtemp(join(tmpdir(), "placement-search-"));
  const index = openTextSearchIndex({ homeDirectory: home });
  const actions = new ActionService();
  const entries = defineSearchEntriesAction("notes.search.entries", [{ kind: "note", title: "笔记", surface: "notes" }], "笔记", ["notes:read"]);
  const notes = new Map([["n-personal", { project: "personal", title: "上线前检查清单", body: "回滚预案与值班表" }], ["n-q4", { project: "q4", title: "发布说明", body: "新版亮点" }]]);
  for (const project of ["personal", "q4"]) {
    actions.registerProvider({ provider: { provider_id: "notes", plugin_id: "notes", title: "笔记", kind: "plugin", project_id: project }, definitions: [entries, reader],
      handlers: [bindSearchEntriesHandler(entries, () => [...notes].filter(([, note]) => note.project === project).map(([id, note]) => ({ subject: { kind: "note", id }, revision: "1",
        title: note.title, summary: "", updated_at: null, content: "context" as const, open: { surface: "notes", id } }))),
        { ...reader, handle: (_caller, input) => { const id = (input as { subject_id: string }).subject_id; const note = notes.get(id);
          if (!note || note.project !== project) throw new ActionError("notes.not_found", "笔记不存在");
          return subjectContext({ subject: { kind: "note", id }, revision: "1", title: note.title, content: note.body, open: { surface: "notes", id } }); } }] });
  }
  const search = new SearchService({ index, budgetMs: 5_000, personalSpace: "personal", indexer: async project_id => ({ client: actions, caller: owner(project_id) }) });
  t.after(async () => { await search.close(); index.close(); await rm(home, { recursive: true, force: true }); });
  const person = { client: actions, caller: { ...owner("q4"), permissions: [...owner("q4").permissions, "search:read"] } };
  const found = await search.query(person, { query: "回滚预案", scope: "personal" });
  assert.deepEqual(found.hits.map(hit => [hit.title, hit.project_id]), [["上线前检查清单", "personal"]]);
  assert.deepEqual((await search.query(person, { query: "回滚预案", scope: "project" })).hits, [], "not part of this project");
  const opened = await search.open(person, { hit_id: found.hits[0]!.hit_id });
  assert.deepEqual([opened.state, opened.state === "ok" ? opened.open : null], ["ok", { surface: "notes", id: "n-personal" }]);
  // An agent working in the project stays inside it: the personal space is only you.
  const agent = { client: actions, caller: { ...person.caller, actor_id: "agent:q4", audience: "agent" as const } };
  assert.deepEqual((await search.query(agent, { query: "回滚预案" })).hits, []);
  assert.equal((await search.open(agent, { hit_id: found.hits[0]!.hit_id })).state, "unavailable");
  // Inside the personal space, its content is simply personal.
  const inside = { client: actions, caller: { ...person.caller, project_id: "personal" } };
  assert.deepEqual((await search.query(inside, { query: "回滚预案", scope: "personal" })).hits.map(hit => hit.title), ["上线前检查清单"]);
});

test("a CSV that a spreadsheet (or our own export) saved with a byte-order mark keeps its first column name", () => {
  assert.deepEqual(parseCsv("\ufeff名称,数量\r\n苹果,3\r\n").columns.map(column => column.name), ["名称", "数量"]);
});

test("a deck exports as a real PowerPoint package: one slide part per page, notes, colours, escaped text", () => {
  const bytes = buildPptx({ title: "Q4 <评审> & 决定", description: "", color_primary: "#5e6ad2", color_background: "#fcfcfb", color_text: "#292a2e", updated_at: "2026-09-28T12:00:00.000Z",
    slides: [{ id: "a", title: "做成了什么", bullets: ["计费重构 & 对账", "<移动端>"], notes: "数字来自周报", order: 1 }, { id: "b", title: "", bullets: [], notes: "", order: 2 }] });
  const files = unzipSync(bytes);
  const names = Object.keys(files);
  assert.equal(names[0], "[Content_Types].xml", "Office expects the content types first");
  assert.deepEqual(names.filter(name => /^ppt\/slides\/slide\d+\.xml$/u.test(name)).sort(), ["ppt/slides/slide1.xml", "ppt/slides/slide2.xml"]);
  const slide = strFromU8(files["ppt/slides/slide1.xml"]!);
  assert.match(slide, /计费重构 &amp; 对账/);
  assert.match(slide, /&lt;移动端&gt;/);
  assert.match(slide, /srgbClr val="5E6AD2"/);
  assert.match(strFromU8(files["ppt/notesSlides/notesSlide1.xml"]!), /数字来自周报/);
  assert.match(strFromU8(files["docProps/core.xml"]!), /Q4 &lt;评审&gt; &amp; 决定/);
  assert.deepEqual(buildPptx({ title: "t", description: "", color_primary: "#000000", color_background: "#ffffff", color_text: "#000000", updated_at: "2026-09-28T12:00:00.000Z", slides: [{ id: "a", title: "x", bullets: [], notes: "", order: 1 }] }),
    buildPptx({ title: "t", description: "", color_primary: "#000000", color_background: "#ffffff", color_text: "#000000", updated_at: "2026-09-28T12:00:00.000Z", slides: [{ id: "a", title: "x", bullets: [], notes: "", order: 1 }] }), "the same deck gives the same bytes");
});

test("a form collects on this computer and through answer files, honestly", async t => {
  const home = await mkdtemp(join(tmpdir(), "work-placement-form-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const forms = openFormStore(home, "personal"), formsQ4 = openFormStore(home, "q4");
  let form = forms.create({ title: "Beta </script> 满意度" });
  form = forms.update(form.id, { questions: questionsFromText("1. 最常用的功能\n- 最希望改进的地方"), read_version: form.version });
  assert.deepEqual(form.questions.map(question => question.title), ["最常用的功能", "最希望改进的地方"]);
  const handed = Array.from({ length: 500 }, (_, index) => `- 第 ${index + 1} 题${index === 499 ? "长".repeat(250) : ""}`).join("\n");
  assert.deepEqual(questionsFromText(handed).map(question => question.title), Array.from({ length: 500 }, (_, index) => `第 ${index + 1} 题${index === 499 ? "长".repeat(250) : ""}`),
    "B2: a handed-over list of 500 items, one of them past 200 characters, becomes 500 questions, every one whole");
  const [q1, q2] = form.questions;
  assert.throws(() => forms.submit(form.id, { [q1!.id]: "团队空间" }, { source: "fill" }), /还没有开始收集/);
  form = forms.publish(form.id);
  forms.submit(form.id, { [q1!.id]: "团队空间", [q2!.id]: "权限分级" }, { source: "fill", requestId: "fill-1" });
  const answer = (answerId: string, value: string) => JSON.stringify({ format: FORM_ANSWER_FORMAT, form_id: form.id, form_version: form.version, answer_id: answerId,
    submitted_at: "2026-09-29T05:01:13.389Z", questions: form.questions, answers: { [q1!.id]: value, [q2!.id]: "" } });
  const result = forms.importAnswers(form.id, [{ name: "王敏.json", content: answer("80286b63-0b52-4a4b-94c6-3f36410fbdbb", "移动端") },
    { name: "王敏(1).json", content: answer("80286b63-0b52-4a4b-94c6-3f36410fbdbb", "移动端") },
    { name: "别的问卷.json", content: answer("11111111-2222-3333-4444-555555555555", "x").replace(form.id, "another-form") },
    { name: "坏文件.json", content: "not json" }]);
  assert.deepEqual([result.imported, result.skipped], [1, 1]);
  assert.deepEqual(result.rejected.map(item => item.reason), ["这份答卷属于另一份问卷", "文件内容无法读取"]);
  form = forms.closeCollection(form.id);
  assert.equal(form.status, "closed");
  assert.throws(() => forms.submit(form.id, { [q1!.id]: "团队空间" }, { source: "fill" }), /已停止收集/);
  const submissions = forms.listSubmissions(form.id);
  assert.deepEqual(submissions.map(item => item.source).sort(), ["file", "fill"]);
  const csv = formResultsCsv(form, submissions);
  assert.ok(csv.startsWith("﻿request_id,提交时间,来源,最常用的功能,最希望改进的地方"));
  assert.match(csv, /答卷文件,移动端/);
  const page = withPageText("zh", ["form"], () => formFillPageHtml(form));
  assert.ok(!page.includes("Beta </script> 满意度\","), "the title cannot end the data script");
  assert.match(page, /\\u003c\/script>/u);
  assert.match(page, /这个页面不会上传任何内容/);
  const formBefore = forms.get(form.id);
  const moved = carry(forms, formsQ4, form.id);
  assert.equal(moved.version, formBefore.version, "a move is not an edit");
  assert.equal(formsQ4.listSubmissions(moved.id).length, 2, "answers go with the form");
  forms.close(); formsQ4.close();
});

test("F-hc2-17: closing MolisWorkLocalHost while placement carry settling is in flight drains cleanly with zero unhandled rejections", async t => {
  const { LOCAL_OWNER_PERMISSIONS, MolisWorkLocalHost } = await import("@molis-ai/molis-work-app-local-host");
  const { placementActions } = await import("@molis-ai/molis-work-contracts/services/placement");
  const home = await mkdtemp(join(tmpdir(), "placement-close-"));
  t.after(() => rm(home, { recursive: true, force: true }));

  const initHost = new MolisWorkLocalHost({ homeDirectory: home, completeText: null });
  await initHost.close();

  const db = new DatabaseSync(join(home, "home", "home.db"));
  try {
    const ledger = createContextLedger(ledgerDatabase(db), {
      authorize: access => access.actor_id === PLACEMENT_LEDGER_ACCESS.actor_id,
    });
    ledger.commands.put(PLACEMENT_LEDGER_ACCESS, {
      key: JSON.stringify(["carrying", "note", "pending-carry"]),
      source: { module: "plugins", object_type: "note", id: "pending-carry", version: null, scope: PLACEMENT_LEDGER_ACCESS.scope, project_id: null },
      target: { module: "projects", id: "dest-project", version: null, scope: PLACEMENT_LEDGER_ACCESS.scope, project_id: null },
      type: "placement.carrying",
      cause: "placement.carry:" + JSON.stringify(["src-project", "1"]),
    });
  } finally {
    db.close();
  }

  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const host = new MolisWorkLocalHost({ homeDirectory: home, completeText: null });
  host.configurePersonalPlanning(home, async (_options, run) => {
    entered.resolve();
    await release.promise;
    return run({ listPartitions: () => [] } as never);
  });

  const unhandled: unknown[] = [];
  const onUnhandled = (reason: unknown) => { unhandled.push(reason); };
  process.on("unhandledRejection", onUnhandled);
  try {
    await host.homeActionClient().invoke(
      { actor_id: "local-person", audience: "user", principal: { kind: "human", entry: "workbench" }, project_id: null, permissions: [...LOCAL_OWNER_PERMISSIONS] },
      placementActions.locate,
      { object: { kind: "note", id: "pending-carry", project_id: "src-project" } },
    );
    await entered.promise;
    const closing = host.close();
    release.resolve();
    await closing;
    await host.close();
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(unhandled, []);
  } finally {
    release.resolve();
    process.off("unhandledRejection", onUnhandled);
    await host.close();
  }
});
