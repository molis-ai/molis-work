import { testPluginUuid } from "./fixtures/plugin-uuids.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { inflateRawSync } from "node:zlib";

import { ActionService } from "@molis-ai/molis-work-kernel";
import {
  ActionError, bindActionHandler, bindObjectCopyHandler, bindObjectMoveHandler, bindWorkflowContentHandlers, defineObjectCopyAction, defineObjectExportAction, defineObjectMoveAction, defineObjectPutAction,
  defineSubjectContextAction, defineWorkflowContentActions, sameCarriedRecord, subjectContext, type ActionCallContext,
} from "@molis-ai/molis-work-contracts/platform/actions";
import { bindSearchEntriesHandler, workflowStartPage, inspectActionDeclarations, ownPartitionStores } from "@molis-ai/molis-work-plugin-sdk";
import { CONTEXT_RELATION_TYPES } from "@molis-ai/molis-work-contracts/modules/context-ledger";
import { createContextLedger, createContextLedgerSchema, type ContextLedgerDatabase } from "@molis-ai/molis-work-module-context-ledger";
import type { PlacedObject } from "@molis-ai/molis-work-contracts/services/placement";
import { PlacementService, PLACEMENT_LEDGER_ACCESS, placementRelationsFor } from "@molis-ai/molis-work-service-placement";
import { pagesManifest } from "@molis-ai/molis-work-plugin-pages";
import { pptManifest, buildPptx, slidesFromMarkdown } from "@molis-ai/molis-work-plugin-ppt";
import { openPagesStore, openPptStore } from "./fixtures/plugin-home-stores.js";
import { formManifest, formFillPageHtml, formResultsCsv, FORM_ANSWER_FORMAT } from "@molis-ai/molis-work-plugin-form";
import { openFormStore } from "./fixtures/plugin-home-stores.js";
import { createDatasetContentHandlers, datasetContentActions, datasetManifest, DATASET_ACTION_PERMISSIONS, parseCsv } from "@molis-ai/molis-work-plugin-dataset";
import { openDatasetStore } from "./fixtures/plugin-home-stores.js";
import { lingguangManifest } from "@molis-ai/molis-work-plugin-lingguang";
import { openLingguangStore } from "./fixtures/plugin-home-stores.js";
import { createGoalsInputActionHandlers, goalsInputActions } from "../plugins/native/goals/dist/input-actions.js";
import { createGoalsAttachActionHandlers, goalsActions } from "@molis-ai/molis-work-plugin-goals";

/**
 * Goals' 「挂到…」 parts over its input handlers, as Goals builds them over its own; Goals' directory and creation are not reached here (the
 * whole of Goals runs in the Host in tests/placement-attach-goals.test.ts).
 */
const NOTES_PLUGIN_ID = testPluginUuid("notes");
const CLIPS_PLUGIN_ID = testPluginUuid("clips");
const goalsAttachActions = [goalsActions.attachList, goalsActions.attachBind, goalsActions.attachRelease, goalsActions.attachCandidates, goalsActions.attachCreate];
function goalsAttachHandlers(inputs: ReturnType<typeof createGoalsInputActionHandlers>) {
  return [...inputs, ...createGoalsAttachActionHandlers(inputs, () => [])];
}
import { SearchService, openTextSearchIndex } from "@molis-ai/molis-work-service-search";
import { defineSearchEntriesAction, isObjectCopier, isObjectExporter, isObjectMover, isObjectPutter, isObjectRemover, type PlacementExport, type PlacementRecord } from "@molis-ai/molis-work-contracts/platform/actions";
import { chinesePagePacks, pageTextForPacks } from "./fixtures/page-text-packs.js";
import { pageText, withPageText } from "./fixtures/page-text.js";
import { declarationManifest, manifestProblems } from "./fixtures/declaration-manifest.js";
import { withoutUndo } from "./fixtures/without-undo.js";

const placementText = pageTextForPacks("zh", chinesePagePacks());
const workbenchTitle = placementText("workbench.chooser.personal-space");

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
/** Clips live in the personal space only and have no mover, like content a plugin keeps for the person alone. */
const clipReader = defineSubjectContextAction("clips.subject.read", "clip", "剪藏", ["notes:read"]);
const CLIP = { kind: "clip", id: "clip-1", project_id: "personal" };

function notesPlugin(actions: ActionService, notes: Map<string, Note>, projects: readonly string[]) {
  const copies = new Map<string, string>();
  const get = (id: string, project: string | null) => {
    const note = notes.get(id);
    if (!note || note.project !== project) throw new ActionError("notes.not_found", "笔记不存在", { text_key: "" });
    return note;
  };
  for (const project of projects) {
    actions.registerProvider({ provider: { provider_id: NOTES_PLUGIN_ID, plugin_id: NOTES_PLUGIN_ID, title: "笔记", kind: "plugin", project_id: project },
      definitions: [reader, mover, copier, ...Object.values(station)],
      handlers: [
        { ...reader, handle: (caller, input) => { const note = get((input as { subject_id: string }).subject_id, caller.project_id);
          return subjectContext({ subject: { kind: "note", id: note.id }, revision: String(note.version), title: note.title, content: note.body, open: { surface: NOTES_PLUGIN_ID, id: note.id } }); } },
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
  /** Once the lease throws, opening a partition throws too, as the Host's call ports do. Undo uses `revert`, which does not. */
  deadLease?: boolean;
  surfaceSource?: PlacedObject; publishes?(kind: string): boolean;
  beforeRead?: () => Promise<void>;
}) {
  const actions = new ActionService();
  const notes = new Map<string, Note>();
  notesPlugin(actions, notes, projects);
  let clips = new Map<string, string>([["clip-1", "竞品定价表"]]);
  actions.registerProvider({ provider: { provider_id: CLIPS_PLUGIN_ID, plugin_id: CLIPS_PLUGIN_ID, title: "剪藏", kind: "plugin", project_id: "personal" }, definitions: [clipReader],
    handlers: [{ ...clipReader, handle: (_caller, input) => { const id = (input as { subject_id: string }).subject_id; const title = clips.get(id);
      if (!title) throw new ActionError("clips.not_found", "已删除", { text_key: "" }); return subjectContext({ subject: { kind: "clip", id }, revision: "1", title, content: title, open: { surface: CLIPS_PLUGIN_ID, id } }); } }] });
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
  const open = async (projectId: string) => {
    await hooks?.beforeRead?.();
    if (removed.has(projectId)) throw new ActionError("placement.project_missing", "找不到这个项目", { text_key: "" });
    return { client: actions, caller: owner(projectId) };
  };
  const service = new PlacementService({
    ledger, surfaceSource: hooks?.surfaceSource, publishes: hooks?.publishes,
    text: placementText,
    beforeEffect: async () => { try { await hooks?.beforeEffect?.(); } catch (error) { dead = true; throw error; } },
    spaces: async () => projects.filter(id => !removed.has(id)).map(id => ({ project_id: id, title: id === "personal" ? workbenchTitle : id === "q4" ? "Q4 新版发布" : "客户访谈计划", kind: id === "personal" ? "personal" as const : "project" as const })),
    scope: async projectId => { if (hooks?.deadLease && dead) throw new Error("这一轮被取消"); return open(projectId); },
    ...(hooks?.deadLease ? { revert: (projectId: string) => open(projectId) } : {}),
    titles: { get: (kind, id) => titles.get(kind + ":" + id) ?? null, set: (kind, id, title) => { titles.set(kind + ":" + id, title); } },
  });
  return { actions, notes, service, ledger, db, titles, removeProject: (id: string) => removed.add(id), deleteClip: (id: string) => { clips = new Map([...clips].filter(([key]) => key !== id)); } };
}

test("placement recognizes only the placement input and output types for carried records", () => {
  for (const [role, definition, matches] of [
    ["export", defineObjectExportAction("notes.export", ["note"], "Note", []), isObjectExporter],
    ["put", defineObjectPutAction("notes.put", ["note"], "Note", []), isObjectPutter],
  ] as const) {
    const { action } = definition;
    assert.equal(action.input_type, `molis.placement.${role}.input.v1`);
    assert.equal(action.output_type, `molis.placement.${role}.output.v1`);
    assert.ok(matches(action));
    assert.equal(manifestProblems(declarationManifest({ actions: [definition] })), "");
    for (const change of [{ input_type: "notes.other.v1" }, { output_type: "notes.other.v1" }]) assert.equal(matches({ ...action, ...change }), false);
  }
});

test("placement protocol: shipped plugins declare their carry parts (export, put, remove) for the person only", () => {
  // Their objects are in each partition's own library (batch 107): placement carries them itself, with the plugin's three parts.
  for (const manifest of [pagesManifest, pptManifest, formManifest, datasetManifest, lingguangManifest]) {
    assert.deepEqual(inspectActionDeclarations(manifest.actions!, undefined), [], manifest.plugin_uuid);
    const placement = manifest.actions!.filter(definition => [isObjectExporter, isObjectPutter, isObjectRemover, isObjectMover, isObjectCopier].some(part => part(definition.action)));
    assert.deepEqual(placement.map(definition => [isObjectExporter, isObjectPutter, isObjectRemover].findIndex(part => part(definition.action))).sort(), [0, 1, 2], manifest.plugin_uuid);
    for (const definition of placement) assert.deepEqual(definition.action.audiences, ["user"]);
  }
  // Letting an agent move things would change who can read them without the person deciding.
  assert.match(inspectActionDeclarations([{ ...mover, action: { ...mover.action, audiences: ["user", "agent"] } }], undefined).join(), /placement protocol/);
  // Placed objects live in partitions only, so neither carry part may be Home-scoped.
  assert.match(inspectActionDeclarations([{ ...copier, action: { ...copier.action, scope: "home" } }], undefined).join(), /placement protocol/);
  assert.match(inspectActionDeclarations([{ ...mover, action: { ...mover.action, scope: "home" } }], undefined).join(), /placement protocol/);
});

test("IUI-08: preparing a surface's own object for placement does not record its title", async () => {
  const protectedRead = fixture(undefined, { surfaceSource: CLIP });
  assert.equal((await protectedRead.service.describe(CLIP)).state, "ok");
  assert.equal(protectedRead.titles.size, 0);
  const normal = fixture();
  assert.equal((await normal.service.describe(CLIP)).state, "ok");
  assert.equal(normal.titles.get("clip:clip-1"), "竞品定价表");
});

test("describe says where an object is and who can see it; deleted and unreadable stay different", async () => {
  const f = fixture();
  f.notes.set("n1", { id: "n1", project: "personal", title: "上线前检查清单", body: "回滚预案", version: 1 });
  const personal = await f.service.describe({ kind: "note", id: "n1", project_id: "personal" });
  assert.equal(personal.state, "ok");
  assert.deepEqual([personal.location?.title, personal.location?.access], [workbenchTitle, "private"]);
  assert.deepEqual(personal.can, { move: true, copy: false, use_in_project: false }, "it is published to a project, or moves there");
  assert.deepEqual(personal.open, { project_id: "personal", surface: NOTES_PLUGIN_ID, id: "n1" });
  const clip = await f.service.describe(CLIP);
  assert.deepEqual([clip.location?.title, clip.location?.access], [workbenchTitle, "private"]);
  assert.equal(clip.can.move, false, "a kind without a mover stays where it is");
  const published = await fixture(undefined, { publishes: kind => kind === "clip" }).service.describe(CLIP);
  assert.deepEqual([clip.can.use_in_project, published.can.use_in_project], [true, false], "what its plugin publishes goes to a project as a version, whether or not it can move");
  f.notes.delete("n1");
  const gone = await f.service.describe({ kind: "note", id: "n1", project_id: "personal" });
  assert.deepEqual([gone.state, gone.reason, gone.title], ["missing", "原对象已删除", "上线前检查清单"]);
  await assert.rejects(f.service.link({ kind: "note", id: "n1", project_id: "personal" }, "q4"), {
    code: "placement.missing", text_key: "workbench.subject-reader.the-original-was-deleted",
  });
  f.removeProject("q4");
  const closed = await f.service.describe({ kind: "note", id: "n2", project_id: "q4" });
  assert.equal(closed.state, "missing");
  assert.equal(closed.reason, "所在的项目已删除");
});

test("using a personal object in two projects is a relation, not a copy; removing one relation and deleting the original are both honest", async () => {
  const f = fixture();
  const clip = CLIP;
  const a = await f.service.link(clip, "q4");
  await f.service.link(clip, "interview");
  await f.service.link(clip, "q4"); // repeating records nothing new
  assert.deepEqual((await f.service.related("q4")).map(item => [item.title, item.state, item.location?.title]), [["竞品定价表", "ok", workbenchTitle]]);
  const described = await f.service.describe(clip);
  assert.deepEqual(described.associations.filter(link => link.type === "used_in").map(link => link.label).sort(), ["用于项目「Q4 新版发布」", "用于项目「客户访谈计划」"]);
  await assert.rejects(f.service.link(clip, "personal"), { code: "placement.project_missing", text_key: "workbench.index.project-not-found" });
  assert.deepEqual(await f.service.unlink(a.key), { removed: true });
  assert.equal((await f.service.related("q4")).length, 0);
  assert.equal((await f.service.related("interview")).length, 1, "the other project still uses it");
  f.deleteClip("clip-1");
  assert.deepEqual((await f.service.related("interview")).map(item => [item.title, item.state, item.reason]), [["竞品定价表", "missing", "原对象已删除"]]);
  await assert.rejects(f.service.unlink(JSON.stringify(["somebody-elses", "x"])), {
    code: "placement.not_removable", text_key: "workbench.index.link-managed-plugin-change-there",
  });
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
  assert.equal(after.moved_from?.title, workbenchTitle);
  assert.deepEqual(after.associations.filter(link => link.type === "used_in").map(link => link.label), ["用于项目「客户访谈计划」"]);
  assert.deepEqual(f.service.locate(old), { object: { kind: "note", id: "n1", project_id: "q4" }, moved: true });
  assert.deepEqual((await f.service.related("interview")).map(item => item.location?.title), ["项目「Q4 新版发布」"]);
  await assert.rejects(f.service.move(old, "q4"), { code: "placement.same_location", text_key: "workbench.index.s-already-here" });
  await assert.rejects(f.service.move(CLIP, "q4"), { code: "placement.not_movable" });
});

test("LOGIC-06 a cancelled move puts the note back and leaves no location edge", async () => {
  const f = fixture(undefined, { beforeEffect: () => { throw new Error("这一轮被取消"); }, deadLease: true });
  f.notes.set("n1", { id: "n1", project: "personal", title: "检查清单", body: "灰度", version: 1 });
  const old = { kind: "note", id: "n1", project_id: "personal" };
  await assert.rejects(f.service.move(old, "q4"), /这一轮被取消/);
  assert.equal(f.notes.get("n1")!.project, "personal");
  assert.deepEqual(f.service.locate(old), { object: old, moved: false });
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
  assert.deepEqual(copied.associations.map(link => link.label), ["复制自「访谈提纲」 · 项目「Q4 新版发布」"]);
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
  assert.ok(from.associations.some(link => link.type === "derived_from" && link.label === "来自「访谈提纲」 · 笔记 · 项目「Q4 新版发布」"));
  const into = await f.service.describe(source);
  // A conversion names what the other end is, so a document and a Goal made from one note read apart.
  assert.ok(into.associations.some(link => link.type === "derived_into" && link.label === "已转换为「访谈要点」 · 笔记 · 项目「Q4 新版发布」"));
  const made = await f.service.create({ station: "notes", project_id: "personal", title: "空白笔记", request_id: "r" });
  assert.deepEqual([made.object.project_id, made.location.title, made.attached_key], ["personal", workbenchTitle, null]);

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
      if (id !== "form-A/问卷") throw new ActionError("form.not_found", "问卷不存在", { text_key: "" });
      return subjectContext({ subject: { kind: "form", id }, revision: "1", title: "问卷 A", content: "" });
    })],
  });
  f.actions.registerProvider({
    provider: { provider_id: datasetManifest.plugin_uuid, title: datasetManifest.name, kind: "plugin", project_id: "q4" },
    definitions: Object.values(datasetContentActions).map(withoutUndo),
    handlers: createDatasetContentHandlers(ownPartitionStores(run => run(datasets))),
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
  const other = await convert(CLIP, "unrelated-source", "  " + formBUrl);
  assert.notEqual(other.object.id, formB.id);
  assert.deepEqual(datasets.get(formB.id), formB);

  // HR-P1-04 / S4-3A-04: any owner-verified source kind (not only "form") gets a trusted `molis-source://<kind>/<id>` binding.
  const surveyRead = defineSubjectContextAction("survey.subject.read", "survey", "第三方调研", ["notes:read"]);
  f.actions.registerProvider({
    provider: { provider_id: "third-party-survey", plugin_id: "third-party-survey", title: "第三方调研", kind: "plugin", project_id: "q4" },
    definitions: [surveyRead],
    handlers: [bindActionHandler(surveyRead, ({ subject_id: id }) => {
      if (id !== "survey-1") throw new ActionError("survey.not_found", "调研不存在", { text_key: "" });
      return subjectContext({ subject: { kind: "survey", id }, revision: "1", title: "调研 1", content: "" });
    })],
  });
  const keyedBody = JSON.stringify({ format: "molis.keyed-table.v1", keys: ["request_id", "q1"], header: ["request_id", "评分"], rows: [["r1", "5"]] });
  const surveySource = { kind: "survey", id: "survey-1", project_id: "q4" };
  const firstSurvey = await f.service.convert({ source: surveySource, request_id: "survey-convert-1", to: { station: "dataset" }, to_project_id: "q4",
    payload: { title: "调研结果", body: keyedBody, url: formBUrl } });
  assert.notEqual(firstSurvey.object.id, formB.id);
  const secondSurvey = await f.service.convert({ source: surveySource, request_id: "survey-convert-2", to: { station: "dataset" }, to_project_id: "q4",
    payload: { title: "调研结果", body: JSON.stringify({ format: "molis.keyed-table.v1", keys: ["request_id", "q1"], header: ["request_id", "评分"], rows: [["r2", "4"]] }) } });
  assert.equal(secondSurvey.object.id, firstSurvey.object.id, "non-form owner-verified sources reuse the same dataset binding");
  assert.equal(datasets.get(firstSurvey.object.id).rows.length, 2);
});

test("a message or a note is never read as a table: only content handed over by whoever has a table reaches a station of tables", async t => {
  const f = fixture();
  const home = await mkdtemp(join(tmpdir(), "placement-prose-"));
  const datasets = openDatasetStore(home, "q4");
  t.after(async () => { datasets.close(); await rm(home, { recursive: true, force: true }); });
  f.actions.registerProvider({
    provider: { provider_id: datasetManifest.plugin_uuid, title: datasetManifest.name, kind: "plugin", project_id: "q4" },
    definitions: Object.values(datasetContentActions).map(withoutUndo), handlers: createDatasetContentHandlers(ownPartitionStores(run => run(datasets))),
  });
  f.notes.set("letter", { id: "letter", project: "q4", title: "放映合作", body: "你好\n手上有折叠椅、幕布，还有音响。", version: 1 });
  const source = { kind: "note", id: "letter", project_id: "q4" };
  const convert = (request_id: string, payload?: { title: string; body: string }) => f.service.convert({ source, request_id, to: { station: "dataset" }, to_project_id: "q4", ...(payload ? { payload } : {}) });
  await assert.rejects(convert("prose"), { code: "placement.target_unavailable" });
  assert.deepEqual(datasets.list(), []);
  assert.deepEqual((await f.service.describe(source)).associations, []);
  const table = await convert("table", { title: "器材", body: "名称,数量\n折叠椅,200" });
  assert.deepEqual(datasets.get(table.object.id).columns.map(column => column.name), ["名称", "数量"]);
});

test("Goals keeps a Goal's materials: bind once, list both ways, release keeps history", async () => {
  const records: import("@molis-ai/molis-work-plugin-goals/contract").GoalInputBindingRecord[] = [];
  const inputs = { list: () => records, accept: (id: string, by: string) => { const row = records.find(item => item.binding_id === id); if (row?.state !== "proposed") return false; Object.assign(row, { state: "confirmed", created_by: by }); return true; }, register: (record: typeof records[number]) => { records.push(record); },
    deactivate: (id: string) => { const row = records.find(item => item.binding_id === id); if (!row || row.state === "inactive") return false; (row as { state: string }).state = "inactive"; return true; } };
  const handlers = new Map(createGoalsInputActionHandlers("b", inputs, id => id === "g1", windows).map(handler => [handler.capability_id, handler]));
  const caller = { ...owner("q4"), actor_id: "web-user" } as never;
  const bound = await handlers.get(goalsInputActions.bind.capability_id)!.handle(caller, { goal_id: "g1", subject: { kind: "presentation", id: "d1" }, title: "Q4 发布评审" }) as { binding: { binding_id: string }; replayed: boolean };
  assert.equal(bound.replayed, false);
  const repeat = await handlers.get(goalsInputActions.bind.capability_id)!.handle(caller, { goal_id: "g1", subject: { kind: "presentation", id: "d1" }, title: "Q4 发布评审" }) as { replayed: boolean };
  assert.equal(repeat.replayed, true);
  await assert.rejects(async () => handlers.get(goalsInputActions.bind.capability_id)!.handle(caller, { goal_id: "missing", subject: { kind: "presentation", id: "d1" }, title: "x" }),
    { code: "goals.not_found", text_key: "goals.error.not-found" });
  const listed = await handlers.get(goalsInputActions.list.capability_id)!.handle(caller, { subject: { kind: "presentation", id: "d1" } }) as { items: unknown[] };
  assert.equal(listed.items.length, 1);
  assert.deepEqual(handlers.get(goalsInputActions.release.capability_id)!.handle(caller, { goal_id: "g1", binding_id: bound.binding.binding_id }), { released: true, ended: { goal_id: "g1", binding_id: bound.binding.binding_id, state: "confirmed" } });
  assert.equal((await handlers.get(goalsInputActions.list.capability_id)!.handle(caller, {}) as { items: unknown[] }).items.length, 0);
  assert.equal(records.length, 1, "the receipt stays as history");
});

test("an object keeps showing the Goals it serves after it moves out of their project, and a personal item shows a project Goal too", async () => {
  const f = fixture();
  const goalReader = defineSubjectContextAction("goals.subject.read", "goal", "目标", ["goals:read"]);
  const records = new Map<string, import("@molis-ai/molis-work-plugin-goals/contract").GoalInputBindingRecord[]>();
  for (const project of ["personal", "q4"]) {
    const rows: import("@molis-ai/molis-work-plugin-goals/contract").GoalInputBindingRecord[] = [];
    records.set(project, rows);
    const inputs = { list: () => rows, accept: (id: string, by: string) => { const row = rows.find(item => item.binding_id === id); if (row?.state !== "proposed") return false; Object.assign(row, { state: "confirmed", created_by: by }); return true; }, register: (record: typeof rows[number]) => { rows.push(record); },
      deactivate: (id: string) => { const row = rows.find(item => item.binding_id === id); if (!row || row.state === "inactive") return false; (row as { state: string }).state = "inactive"; return true; } };
    f.actions.registerProvider({ provider: { provider_id: builtinPluginUuid("goals"), plugin_id: builtinPluginUuid("goals"), title: "Goals", kind: "plugin", project_id: project },
      definitions: [...[...Object.values(goalsInputActions), ...goalsAttachActions].map(withoutUndo), goalReader],
      handlers: [...goalsAttachHandlers(createGoalsInputActionHandlers(project, inputs, id => id === project + "-goal", windows)),
        { ...goalReader, handle: (_caller, input) => { const id = (input as { subject_id: string }).subject_id;
          if (id !== project + "-goal") throw new ActionError("goals.not_found", "目标不存在", { text_key: "" });
          return subjectContext({ subject: { kind: "goal", id }, revision: "1", title: project === "q4" ? "Q4 发布评审" : "整理访谈", content: "", attached_to: [{ kind: "goal", id }], open: { surface: builtinPluginUuid("goals"), id } }); } }] });
  }
  f.notes.set("n1", { id: "n1", project: "q4", title: "发布说明", body: "", version: 1 });
  await f.service.attach({ kind: "note", id: "n1", project_id: "q4" }, "q4", { kind: "goal", id: "q4-goal" });
  await f.service.attach({ kind: "note", id: "n1", project_id: "q4" }, "personal", { kind: "goal", id: "personal-goal" });
  await f.service.move({ kind: "note", id: "n1", project_id: "q4" }, "personal");
  const moved = await f.service.describe({ kind: "note", id: "n1", project_id: "q4" });
  const goals = moved.associations.filter(item => item.type === "attached");
  assert.deepEqual(goals.map(item => item.label).sort(), ["Goal「Q4 发布评审」 · 项目「Q4 新版发布」", "Goal「整理访谈」"]);
  assert.ok(goals.every(item => item.removable));
  // A personal item serving a project's Goal shows that Goal and its use in the project.
  await f.service.attach(CLIP, "q4", { kind: "goal", id: "q4-goal" });
  const clip = await f.service.describe(CLIP);
  assert.deepEqual(clip.associations.map(item => item.type).sort(), ["attached", "used_in"]);
  // Releasing from the object side releases in the Goal's own project.
  const q4 = goals.find(item => item.label.includes("Q4"))!;
  assert.deepEqual(await f.service.unlink(q4.key!), { removed: true });
  const after = await f.service.describe({ kind: "note", id: "n1", project_id: "personal" });
  assert.deepEqual(after.associations.filter(item => item.type === "attached").map(item => item.label), ["Goal「整理访谈」"]);
  // A Goal is not a Goal's material of itself.
  const goal = await f.service.describe({ kind: "goal", id: "q4-goal", project_id: "q4" });
  assert.deepEqual([goal.state, goal.associations.filter(item => item.type === "attached").length, goal.open?.surface], ["ok", 0, builtinPluginUuid("goals")]);
});

// Each plugin's library is its partition's own (U2): a move is the platform carrying the export into the target library under the same id,
// then letting the source go; a copy is a put without an id. `carry` plays the platform's part over two stores of one plugin.
interface CarriedStore<T> { exportRecord(id: string): PlacementExport; putRecord(record: PlacementRecord, requestId: string, targetId?: string): T; removeCarried(id: string, revision: string): boolean }
function carry<T>(from: CarriedStore<T>, to: CarriedStore<T>, id: string): T {
  const out = from.exportRecord(id);
  const put = to.putRecord(out.record, "move:" + id, id);
  assert.deepEqual(to.putRecord(out.record, "move:" + id, id), put, "an unchanged record replays in its new partition");
  assert.equal(from.removeCarried(id, out.revision), true);
  return put;
}

test("S-35: moving a spark twice compares the exact words even when the body looks like JSON", async t => {
  const home = await mkdtemp(join(tmpdir(), "placement-words-"));
  const from = openLingguangStore(home, "personal"), to = openLingguangStore(home, "q4");
  t.after(async () => { from.close(); to.close(); await rm(home, { recursive: true, force: true }); });
  const body = '{"a": 1, "b": 2}', changed = '{"b":2,"a":1}';
  const item = from.create({ title: "Example", body });
  const original = from.exportRecord(item.id).record;
  const put = (record: PlacementRecord) => to.putRecord(record, "move-retry", item.id);
  assert.equal(put(original).body, body);
  assert.equal(put(original).id, item.id);
  assert.throws(() => put({ ...original, body: changed }), { code: "lingguang.conflict" });
  assert.equal(to.get(item.id).body, body);
});

test("S-35: only owner-declared JSON fields and unordered rows admit a change of encoding on replay", () => {
  const format = { json: ["slides_json"], rows: { versions: ["snapshot_json"] } };
  const one = '{"a": 1, "b": 2}', two = '{"b":2,"a":1}';
  const row = (snapshot_json: string, note: string) => JSON.stringify({ snapshot_json, note });
  const original = { slides_json: one, versions: [row(one, one), row(two, two)] };
  assert.ok(sameCarriedRecord(original, { slides_json: two, versions: [row(one, two), row(two, one)] }, format));
  assert.equal(sameCarriedRecord(original, { ...original, versions: [row(one, one), row(one, one)] }, format), false);
  assert.equal(sameCarriedRecord({ slides_json: JSON.stringify([{ text: one }]) }, { slides_json: JSON.stringify([{ text: two }]) }, format), false);
  assert.equal(sameCarriedRecord({ parts: ["a", "b"] }, { parts: ["b", "a"] }), false);
  assert.equal(sameCarriedRecord({ body: one }, { body: two }), false);
});

test("plugin stores move with the same id, copy independently and receive handed-over content once", async t => {
  const home = await mkdtemp(join(tmpdir(), "work-placement-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const pages = openPagesStore(home, "personal"), pagesQ4 = openPagesStore(home, "q4");
  const page = pages.create({ title: "上线前检查清单" });
  const moved = carry(pages, pagesQ4, page.id);
  // A move is not an edit: same id, same version and time, so work that recorded this version still matches.
  assert.deepEqual([moved.id, moved.version, moved.updated_at], [page.id, page.version, page.updated_at]);
  assert.throws(() => pages.get(page.id), { code: "pages.not_found", text_key: "pages.error.not-found" });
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
  const csv = "提交时间,整体满意度\n2026-09-28,4\n2026-09-28,5", table = datasets.receiveCsv("d-1", "答卷", csv);
  assert.deepEqual([table.columns.length, table.rows.length], [2, 2]);
  assert.equal(datasets.receiveCsv("d-1", "答卷", csv).id, table.id);
  assert.throws(() => datasets.receiveCsv("d-1", "答卷", "x"), { code: "actions.request_reused" });
  const movedTable = carry(datasets, datasetsQ4, table.id);
  assert.deepEqual([movedTable.id, movedTable.version], [table.id, table.version]);
  datasets.close(); datasetsQ4.close();

  const sparks = openLingguangStore(home, "q4"), sparksPersonal = openLingguangStore(home, "personal");
  const alone = sparks.create({ title: "把发布说明做成演示" });
  const shared = sparks.create({ title: "另一个想法" });
  sparks.openConversation([alone.id, shared.id]);
  // A spark in a brainstorm with others is refused at the target before anything is written, and the source keeps it.
  const sharedMove = { code: "lingguang.invalid", text_key: "lingguang.error.shared-move" };
  assert.throws(() => carry(sparks, sparksPersonal, alone.id), sharedMove);
  assert.deepEqual(sparksPersonal.list(), []);
  assert.throws(() => sparks.removeCarried(alone.id, sparks.exportRecord(alone.id).revision), sharedMove);
  assert.equal(sparks.get(alone.id).id, alone.id);
  const single = sparks.create({ title: "独自一条" });
  sparks.openConversation([single.id]);
  const beforeMove = sparks.get(single.id);
  const movedSpark = carry(sparks, sparksPersonal, single.id);
  assert.deepEqual([movedSpark.id, movedSpark.updated_at], [single.id, beforeMove.updated_at], "a spark keeps its time: its revision is its content");
  sparks.close(); sparksPersonal.close();
});

test("the person finds what is in their personal space from any project; a project's agents do not", async t => {
  const home = await mkdtemp(join(tmpdir(), "placement-search-"));
  const index = openTextSearchIndex({ homeDirectory: home });
  const actions = new ActionService();
  const entries = defineSearchEntriesAction("notes.search.entries", [{ kind: "note", title: "笔记", surface: NOTES_PLUGIN_ID }], "笔记", ["notes:read"]);
  const notes = new Map([["n-personal", { project: "personal", title: "上线前检查清单", body: "回滚预案与值班表" }], ["n-q4", { project: "q4", title: "发布说明", body: "新版亮点" }]]);
  for (const project of ["personal", "q4"]) {
    actions.registerProvider({ provider: { provider_id: NOTES_PLUGIN_ID, plugin_id: NOTES_PLUGIN_ID, title: "笔记", kind: "plugin", project_id: project }, definitions: [entries, reader],
      handlers: [bindSearchEntriesHandler(entries, () => [...notes].filter(([, note]) => note.project === project).map(([id, note]) => ({ subject: { kind: "note", id }, revision: "1",
        title: note.title, summary: "", updated_at: null, content: "context" as const, open: { surface: NOTES_PLUGIN_ID, id } }))),
        { ...reader, handle: (_caller, input) => { const id = (input as { subject_id: string }).subject_id; const note = notes.get(id);
          if (!note || note.project !== project) throw new ActionError("notes.not_found", "笔记不存在", { text_key: "" });
          return subjectContext({ subject: { kind: "note", id }, revision: "1", title: note.title, content: note.body, open: { surface: NOTES_PLUGIN_ID, id } }); } }] });
  }
  const search = new SearchService({ index, budgetMs: 5_000, personalSpace: "personal", indexer: async project_id => ({ client: actions, caller: owner(project_id) }) });
  t.after(async () => { await search.close(); index.close(); await rm(home, { recursive: true, force: true }); });
  const person = { client: actions, caller: { ...owner("q4"), permissions: [...owner("q4").permissions, "search:read"] } };
  const found = await search.query(person, { query: "回滚预案", scope: "personal" });
  assert.deepEqual(found.hits.map(hit => [hit.title, hit.project_id]), [["上线前检查清单", "personal"]]);
  assert.deepEqual((await search.query(person, { query: "回滚预案", scope: "project" })).hits, [], "not part of this project");
  const opened = await search.open(person, { hit_id: found.hits[0]!.hit_id });
  assert.deepEqual([opened.state, opened.state === "ok" ? opened.open : null], ["ok", { surface: NOTES_PLUGIN_ID, id: "n-personal" }]);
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
  form = forms.update(form.id, { questions: ["最常用的功能", "最希望改进的地方"].map(title => ({ title })), read_version: form.version });
  assert.deepEqual(form.questions.map(question => question.title), ["最常用的功能", "最希望改进的地方"]);
  const [q1, q2] = form.questions;
  assert.throws(() => forms.submit(form.id, { [q1!.id]: "团队空间" }, { source: "fill" }), { code: "form.closed", text_key: "form.error.fill-not-started" });
  form = forms.publish(form.id);
  forms.submit(form.id, { [q1!.id]: "团队空间", [q2!.id]: "权限分级" }, { source: "fill", requestId: "fill-1" });
  const answer = (answerId: string, value: string) => JSON.stringify({ format: FORM_ANSWER_FORMAT, form_id: form.id, form_version: form.version, answer_id: answerId,
    submitted_at: "2026-09-29T05:01:13.389Z", questions: form.questions, answers: { [q1!.id]: value, [q2!.id]: "" } });
  const result = withPageText("zh", ["form"], () => forms.importAnswers(form.id, [{ name: "王敏.json", content: answer("80286b63-0b52-4a4b-94c6-3f36410fbdbb", "移动端") },
    { name: "王敏(1).json", content: answer("80286b63-0b52-4a4b-94c6-3f36410fbdbb", "移动端") },
    { name: "别的问卷.json", content: answer("11111111-2222-3333-4444-555555555555", "x").replace(form.id, "another-form") },
    { name: "坏文件.json", content: "not json" }]));
  assert.deepEqual([result.imported, result.skipped], [1, 1]);
  const words = pageText("zh", "form");
  assert.deepEqual(result.rejected.map(item => item.reason), [words("form.error.file-wrong-form"), words("form.error.file-unreadable")]);
  form = forms.closeCollection(form.id);
  assert.equal(form.status, "closed");
  assert.throws(() => forms.submit(form.id, { [q1!.id]: "团队空间" }, { source: "fill" }), { code: "form.closed", text_key: "form.error.fill-stopped" });
  const submissions = forms.listSubmissions(form.id);
  assert.deepEqual(submissions.map(item => item.source).sort(), ["file", "fill"]);
  const csv = formResultsCsv(form, submissions);
  assert.ok(csv.startsWith("﻿request_id,提交时间,来源,最常用的功能,最希望改进的地方"));
  assert.match(csv, /答卷文件,移动端/);
  const page = withPageText("zh", ["form"], () => formFillPageHtml(form));
  assert.ok(!page.includes("Beta </script> 满意度\","), "the title cannot end the data script");
  assert.match(page, /\\u003c\/script\\u003e/u);
  assert.match(page, /这个页面不会上传任何内容/);
  const formBefore = forms.get(form.id);
  const moved = carry(forms, formsQ4, form.id);
  assert.equal(moved.version, formBefore.version, "a move is not an edit");
  assert.equal(formsQ4.listSubmissions(moved.id).length, 2, "answers go with the form");
  forms.close(); formsQ4.close();
});

test("F-hc2-17: closing MolisWorkLocalHost while placement carry settling is in flight drains cleanly with zero unhandled rejections", async t => {
  const { MolisWorkLocalHost } = await import("@molis-ai/molis-work-app-local-host");
  const { LOCAL_OWNER_PERMISSIONS } = await import("@molis-ai/molis-work-app-local-host/testing");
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

test("related limits outstanding reads and preserves code-unit time order and ledger order for equal times", async t => {
  let pause = false;
  const gates: Array<() => void> = [];
  const f = fixture(undefined, { beforeRead: async () => {
    if (pause) await new Promise<void>(release => { gates.push(release); });
  } });
  t.after(() => f.db.close());
  const ids = ["a", "b", "c", "d", "e", "f"];
  for (const id of ids) {
    f.notes.set(id, { id, project: "personal", title: id, body: "", version: 1 });
    await f.service.link({ kind: "note", id, project_id: "personal" }, "q4");
  }
  // Lowercase t sorts after uppercase T by code unit. The remaining five have precisely equal times.
  f.db.prepare("UPDATE context_edges SET recorded_at = CASE json_extract(source_json,'$.id') WHEN 'f' THEN ? ELSE ? END WHERE relation_type = 'placement.used_in'")
    .run("2026-09-01t00:00:00Z", "2026-09-01T00:00:00Z");
  pause = true;
  const turn = () => new Promise<void>(resolve => setImmediate(resolve));
  const result = f.service.related("q4");
  await turn();
  assert.equal(gates.length, 4, "four reads start while every one is held");
  gates[3]!(); await turn();
  assert.equal(gates.length, 5, "one completed read admits one more");
  gates[4]!(); await turn();
  assert.equal(gates.length, 6);
  for (const index of [5, 2, 1, 0]) gates[index]!();
  assert.deepEqual((await result).map(item => item.object.id), ["f", "a", "b", "c", "d", "e"]);
});

test("move refuses to erase a new answer, saved version or conversation added after transfer", async t => {
  const home = await mkdtemp(join(tmpdir(), "placement-late-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const check = <T>(from: CarriedStore<T>, to: CarriedStore<T>, id: string, append: () => string) => {
    const out = from.exportRecord(id);
    to.putRecord(out.record, "move-late", id);
    assert.equal(to.exportRecord(id).revision, out.revision, "unchanged target can be compensated");
    const child = append();
    assert.throws(() => from.removeCarried(id, out.revision), error => error instanceof ActionError && error.code.endsWith(".conflict"));
    assert.ok(JSON.stringify(from.exportRecord(id).record).includes(child));
    return child;
  };
  const forms = openFormStore(home, "one"), otherForms = openFormStore(home, "two");
  const datasets = openDatasetStore(home, "one"), otherDatasets = openDatasetStore(home, "two");
  const sparks = openLingguangStore(home, "one"), otherSparks = openLingguangStore(home, "two");
  const form = forms.publish(forms.receive("new", "Survey", [{ type: "text", title: "Question", required: false }]).id);
  const table = datasets.create({ title: "Table" }), spark = sparks.create({ title: "Idea", body: "text" });
  const conversation = sparks.openConversation([spark.id]).conversation.id;
  const answer = check(forms, otherForms, form.id, () => forms.submit(form.id, { [form.questions[0]!.id]: "late" }, { source: "fill", requestId: "late" }).id);
  const version = check(datasets, otherDatasets, table.id, () => datasets.saveVersion(table.id, "late").id);
  const message = check(sparks, otherSparks, spark.id, () => sparks.addReply(conversation, "late", "reply").messages.at(-1)!.id);
  for (const store of [forms, otherForms, datasets, otherDatasets, sparks, otherSparks]) store.close();
  const reopened = [openFormStore(home, "one"), openDatasetStore(home, "one"), openLingguangStore(home, "one")];
  try {
    for (const [i, [id, child]] of [[form.id, answer], [table.id, version], [spark.id, message]].entries()) {
      assert.ok(JSON.stringify(reopened[i]!.exportRecord(id!).record).includes(child!));
    }
  } finally { for (const store of reopened) store.close(); }
});

test("handlePlacementHttp scopes convert-stop by (home, projectId, requestId), rejects empty request_id, handles readBody race and duplicate keys", async t => {
  const { EventEmitter } = await import("node:events");
  const { PassThrough } = await import("node:stream");
  const { handlePlacementHttp } = await import("../apps/local-host/dist/placement-actions.js");
  const { releaseHomeTables } = await import("@molis-ai/molis-work-host-base");
  const homeA = await mkdtemp(join(tmpdir(), "placement-stop-a-")), homeB = await mkdtemp(join(tmpdir(), "placement-stop-b-"));
  t.after(async () => {
    releaseHomeTables(homeA); releaseHomeTables(homeB);
    await rm(homeA, { recursive: true, force: true }); await rm(homeB, { recursive: true, force: true });
  });

  const makeResponse = () => {
    const out = { status: 0, body: "", headers: {} as Record<string, string | number | string[]> };
    const response = Object.assign(new EventEmitter(), {
      writableEnded: false,
      writeHead(code: number, headers?: Record<string, string | number | string[]>) { out.status = code; if (headers) Object.assign(out.headers, headers); return response; },
      end(chunk?: string | Buffer) { if (chunk !== undefined) out.body += String(chunk); response.writableEnded = true; },
    });
    return { out, response };
  };
  const makeRequest = (body?: string) => {
    const stream = Object.assign(new PassThrough(), { method: "POST", headers: { "content-type": "application/json" } });
    if (body !== undefined) stream.end(body);
    return stream;
  };
  const urlFor = (route: string) => new URL(`http://127.0.0.1/api/placement/${route}`);

  // 1. Empty / missing request_id is rejected for both convert-stop and convert.
  const idleClient = () => ({ discover: async () => [], invoke: async () => { throw new Error("should not invoke"); } }) as never;
  for (const [route, payload] of [["convert-stop", {}], ["convert-stop", { request_id: "" }], ["convert-stop", { request_id: "   " }], ["convert", { request_id: "" }]] as const) {
    const res = makeResponse();
    await handlePlacementHttp(makeRequest(JSON.stringify(payload)) as never, res.response as never, urlFor(route), idleClient, { homeDirectory: homeA, projectId: "p1" });
    assert.equal(res.out.status, 400, `${route} ${JSON.stringify(payload)}`);
  }

  // 2. readBody race: convert-stop arrives before convert finishes streaming its body -> convert is cancelled before invoking placementActions.convert.
  let invoked = 0;
  const slowConvertReq = makeRequest();
  const slowConvertRes = makeResponse();
  const slowConvertDone = handlePlacementHttp(slowConvertReq as never, slowConvertRes.response as never, urlFor("convert"),
    () => ({ discover: async () => [], invoke: async () => { invoked += 1; return {}; } }) as never, { homeDirectory: homeA, projectId: "p1" });
  const earlyStopRes = makeResponse();
  await handlePlacementHttp(makeRequest(JSON.stringify({ request_id: "race-1" })) as never, earlyStopRes.response as never, urlFor("convert-stop"), idleClient, { homeDirectory: homeA, projectId: "p1" });
  assert.equal(earlyStopRes.out.status, 200);
  slowConvertReq.end(JSON.stringify({ request_id: "race-1" }));
  await slowConvertDone;
  assert.equal(invoked, 0, "early convert-stop prevented conversion from starting");
  assert.equal(slowConvertRes.out.status, 499);
  assert.equal(JSON.parse(slowConvertRes.out.body).code, "actions.cancelled");

  // 3. Isolation across projectId and homeDirectory, plus duplicate key aborting prior controller.
  const signals: Array<{ id: string; signal: AbortSignal; release: () => void }> = [];
  const startConvert = (homeDirectory: string, projectId: string, request_id: string, id: string) => {
    const entered = Promise.withResolvers<void>(), gate = Promise.withResolvers<void>(), res = makeResponse();
    const done = handlePlacementHttp(makeRequest(JSON.stringify({ request_id })) as never, res.response as never, urlFor("convert"),
      () => ({ discover: async () => [], invoke: async (_action: unknown, _input: unknown, control?: { signal?: AbortSignal }) => {
        signals.push({ id, signal: control!.signal!, release: () => gate.resolve() });
        entered.resolve();
        await gate.promise;
        control?.signal?.throwIfAborted();
        return { ok: id };
      } }) as never, { homeDirectory, projectId });
    return { entered: entered.promise, release: () => gate.resolve(), done, res };
  };
  const a1 = startConvert(homeA, "p1", "shared-id", "a1");
  const a2 = startConvert(homeA, "p2", "shared-id", "a2");
  const b1 = startConvert(homeB, "p1", "shared-id", "b1");
  await Promise.all([a1.entered, a2.entered, b1.entered]);
  const sig = (id: string) => signals.find(entry => entry.id === id)!.signal;

  // Duplicate key in (homeA, p1) aborts a1 without disturbing a2 or b1.
  const a1Dup = startConvert(homeA, "p1", "shared-id", "a1-dup");
  await a1Dup.entered;
  assert.equal(sig("a1").aborted, true, "duplicate key aborted prior controller");
  assert.equal(sig("a2").aborted, false, "other project untouched");
  assert.equal(sig("b1").aborted, false, "other home untouched");

  // Stopping (homeA, p2) does not abort (homeA, p1) duplicate or (homeB, p1).
  const stopP2 = makeResponse();
  await handlePlacementHttp(makeRequest(JSON.stringify({ request_id: "shared-id" })) as never, stopP2.response as never, urlFor("convert-stop"), idleClient, { homeDirectory: homeA, projectId: "p2" });
  assert.equal(stopP2.out.status, 200);
  assert.equal(sig("a2").aborted, true);
  assert.equal(sig("a1-dup").aborted, false);
  assert.equal(sig("b1").aborted, false);

  // Stopping (homeA, p1) still reaches a1-dup even after a1 finishes and cleans up.
  a1.release();
  await a1.done;
  const stopP1 = makeResponse();
  await handlePlacementHttp(makeRequest(JSON.stringify({ request_id: "shared-id" })) as never, stopP1.response as never, urlFor("convert-stop"), idleClient, { homeDirectory: homeA, projectId: "p1" });
  assert.equal(sig("a1-dup").aborted, true, "new controller stayed registered after prior finished");
  assert.equal(sig("b1").aborted, false, "other home still untouched");

  a2.release(); a1Dup.release(); b1.release();
  await Promise.all([a2.done, a1Dup.done, b1.done]);
  assert.equal(b1.res.out.status, 200);
});
