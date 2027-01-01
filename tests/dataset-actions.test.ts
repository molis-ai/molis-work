// QEA-26: Dataset public actions, availability and actual stored data after migration to the shared binder.
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import vm from "node:vm";
import { MiniElement } from "./fixtures/mini-element.js";
import { untilPasses } from "./fixtures/until-passes.js";
import { pageClientScript } from "./fixtures/page-client-script.js";
import { ActionError, bindActionClient, LOCAL_PERSON_ACTOR_ID, type ActionCallContext, type ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import { holdPageRequest, pageRequest } from "./fixtures/page-request.js";
import { type DatasetActionPorts, createDatasetActionHandlers, datasetActions as actions, datasetManifest, DATASET_ACTION_PERMISSIONS, parseCsv, toCsv, DATASET_PLUGIN_ID } from "@molis-ai/molis-work-plugin-dataset";
import { ownerLineId } from "@molis-ai/molis-work-module-artifacts";
import { openAssetBlobStore } from "@molis-ai/molis-work-storage";
import { datasetContent, type DatasetEdit, type DatasetRow, type DatasetRowsPage, type DatasetTable } from "@molis-ai/molis-work-plugin-dataset/contract";
import { openDatasetStore, openPartitionLibraryDatabase } from "./fixtures/plugin-home-stores.js";
import type { HostCompleteText } from "@molis-ai/molis-work-service-models";
import { installHostUiText } from "@molis-ai/molis-work-app-local-host";
import { withConnectorConnections } from "@molis-ai/molis-work-service-connectors";
import { runWithLocale } from "@molis-ai/molis-work-host-base";
import { currentPluginAction } from "@molis-ai/molis-work-plugin-runtime";
import { chinesePagePacks, pageTextForPacks, pageTextScriptForPacks, shippedPagePack, withPagePacks } from "./fixtures/page-text-packs.js";

import { datasetDisplayTitle } from "../plugins/native/dataset/dist/display-title.js";
import { organizedCard } from "./fixtures/knowledge-organize.js";
import { openTestHome } from "./fixtures/test-home.js";
import { recordingTextModel, truncatedReply } from "./fixtures/recording-text-model.js";
import { partitionInstallation } from "./fixtures/home-runtime.js";
import { setServiceSwitch } from "./fixtures/runtime-grants.js";
import { cogniaScriptedResponse } from "./fixtures/cognia-model-response.js";
import { typedActionClient } from "./fixtures/typed-actions.js";

async function fixture(t: test.TestContext, completeText: HostCompleteText | null = null) {
  const { home, host, createProject } = await openTestHome(t, { host: {
    completeText: completeText && (async (data, options) => options?.structured?.name === "knowledge_card" ? organizedCard : completeText(data, options)),
  }, catalogPolicy: true });
  const { reference: ref } = await createProject("Dataset actions", [DATASET_PLUGIN_ID]);
  const caller: ActionCallContext = { actor_id: "owner", project_id: ref.project_id, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: DATASET_ACTION_PERMISSIONS };
  const client = typedActionClient(host.actionClient(ref)), bound = bindActionClient(client, () => caller);
  const invoke = (key: keyof typeof actions, args: object = {}): Promise<any> => bound.invoke(actions[key] as never, args as never);
  return { home, host, ref, caller, client, bound, invoke };
}

async function openLocalTableStore(t: test.TestContext) {
  const home = await mkdtemp(join(tmpdir(), "dataset-"));
  const store = openDatasetStore(home, "a");
  t.after(async () => { store.close(); await rm(home, { recursive: true, force: true }); });
  return { home, store };
}

test("untitled tables keep their identity across pages and take their display name from the open UI", async t => {
  const { store } = await openLocalTableStore(t);
  const named = store.create({ title: "未命名数据表" });
  const blank = store.create({});
  const cleared = store.update(named.id, { title: " " });
  const first = store.listPage({ page_size: 1 });
  const next = store.listPage({ cursor: first.next_cursor, page_size: 1 });
  assert.deepEqual(new Set([...first.items, ...next.items].map(item => item.id)), new Set([blank.id, cleared.id]));
  for (const record of [blank, cleared]) {
    assert.equal(store.get(record.id).title, "");
    for (const locale of ["ja", "en"]) {
      const packs = [shippedPagePack("dataset", locale)];
      assert.equal(withPagePacks(locale, packs, () => datasetDisplayTitle(record)), pageTextForPacks(locale, packs)("dataset.table.untitled"));
      assert.equal(withPagePacks(locale, packs, () => datasetDisplayTitle(named)), named.title);
    }
  }
});

test("a project with no table yet has a home: the overview says there is none and still has a revision", async t => {
  const { invoke } = await fixture(t);
  const empty = await invoke("overview");
  assert.deepEqual([empty.items, empty.summary.key], [[], "dataset.presentation.summary-none"]);
  assert.notEqual(empty.revision, "");
  await invoke("create", { title: "报名" });
  const one = await invoke("overview");
  assert.equal(one.items.length, 1);
  assert.notEqual(one.revision, empty.revision);
});

test("BCDR-02 Dataset cursors survive a removed anchor and a newer table; every snapshot can be restored", async t => {
  const { home, store } = await openLocalTableStore(t);
  const ids = ["A", "a", "B", "C"].map(title => store.create({ title }).id);
  const db = openPartitionLibraryDatabase(home, "a", DATASET_PLUGIN_ID);
  try { db.prepare("UPDATE datasets SET updated_at = ?").run("2026-01-01T12:00:00.000Z"); } finally { db.close(); }
  const first = store.listPage({ page_size: 2 });
  assert.deepEqual(first.items.map(row => row.id), ids.slice(0, 2).sort());
  assert.ok(first.next_cursor);
  store.delete(first.items[1]!.id);
  store.create({ title: "Inserted before the cursor" });
  const last = store.listPage({ cursor: first.next_cursor, page_size: 2 });
  assert.deepEqual(last.items.map(row => row.id), ids.slice(2));
  assert.equal(last.next_cursor, null);
  const id = ids[2]!;
  for (const title of ["Version A", "Version B", "Version C"]) {
    store.update(id, { title });
    store.saveVersion(id, title);
  }
  const newest = store.versionPage(id, { page_size: 2 });
  assert.ok(newest.next_cursor);
  const oldest = store.versionPage(id, { page_size: 2, cursor: newest.next_cursor });
  assert.equal(oldest.next_cursor, null);
  assert.deepEqual([...newest.items, ...oldest.items].map(v => v.note).sort(), ["Version A", "Version B", "Version C"]);
  const snapshot = oldest.items[0]!;
  assert.equal(store.rollback(id, snapshot.id).title, snapshot.note);
  assert.throws(() => store.listPage({ cursor: "bad" }), { code: "dataset.invalid", text_key: "common.error.invalid" });
  assert.throws(() => store.rollback(id, "missing"), { code: "dataset.not_found", text_key: "dataset.error.version-not-found" });
});

test("Dataset CSV restoration is explicit, validates the flag and keeps the replaced text for rollback", async t => {
  const { bound } = await fixture(t);
  const { id } = (await bound.invoke(actions.create, {})).dataset;
  const csv = "=Total,'=Total\n@team,'@team";
  const guarded = "'=Total,''=Total\n'@team,''@team";
  const first = await bound.invoke(actions.import, { id, csv });
  assert.equal(toCsv(first.dataset), csv);
  assert.equal((await bound.invoke(actions.export, { id })).csv, guarded);
  await assert.rejects(bound.invoke(actions.import, { id, csv: guarded, restore_export_quotes: "true" } as never), { code: "actions.input_invalid" });
  assert.equal((await bound.invoke(actions.get, { id })).dataset.version, first.dataset.version);
  assert.equal(toCsv((await bound.invoke(actions.import, { id, csv: guarded, restore_export_quotes: false })).dataset), guarded);
  const restored = await bound.invoke(actions.import, { id, csv: guarded, restore_export_quotes: true });
  assert.equal(toCsv(restored.dataset), csv);
  assert.ok(restored.replaced_version_id);
  assert.equal(toCsv((await bound.invoke(actions.rollback, { id, version_id: restored.replaced_version_id })).dataset), guarded);
});

test("Dataset Undo applies only to the replacement still in effect, while history always restores explicitly", async t => {
  const { invoke } = await fixture(t);
  const { id } = (await invoke("create")).dataset;
  await invoke("import", { id, csv: "Name\nFirst" });
  const written = await invoke("import", { id, csv: "Name\nSecond" });
  const version_id = written.replaced_version_id;
  assert.ok(version_id);
  await invoke("append", { id, rows: [{ cells: { Name: "Later" } }] });
  const current = (await invoke("get", { id })).dataset;
  const history = await invoke("versions", { id });
  for (const undo_of of [written.dataset.version, current.version]) {
    const result = await invoke("rollback", { id, version_id, undo_of });
    assert.deepEqual(result.dataset, current, "neither the stale receipt nor a later read can erase the new row");
    assert.equal(result.undo_skipped, true);
    assert.equal(result.revision, undefined);
    assert.deepEqual(await invoke("versions", { id }), history);
  }
  await assert.rejects(invoke("rollback", { id, version_id, undo_of: 0 }), { code: "actions.input_invalid" });
  await assert.rejects(invoke("rollback", { id, version_id: "missing", undo_of: current.version }), { code: "dataset.not_found" });
  const other = (await invoke("create")).dataset;
  await assert.rejects(invoke("rollback", { id: other.id, version_id, undo_of: current.version }), { code: "dataset.not_found" });
  const restore = await invoke("rollback", { id, version_id });
  assert.equal(toCsv(restore.dataset), "Name\nFirst");
  const undo = { id, version_id: restore.replaced_version_id, undo_of: restore.dataset.version };
  const back = await invoke("rollback", undo);
  assert.equal(toCsv(back.dataset), "Name\nSecond\nLater");
  assert.equal(back.revision, back.dataset.version);
  assert.equal((await invoke("rollback", undo)).undo_skipped, true, "Undo is effective only once");
  assert.deepEqual((await invoke("get", { id })).dataset, back.dataset);
});

test("W5-01-DATASET-01: Dataset registers all business actions; snapshots and CSV follow the table, fixed versions stay independent", async t => {
  const f = await fixture(t);
  const { invoke } = f;
  const catalog = await f.bound.discover();
  for (const action of Object.values(actions)) assert.ok(catalog.some(item => item.capability_id === action.capability_id));
  assert.equal(catalog.find(item => item.capability_id === actions.generateAi.capability_id)!.availability.available, false);
  const { dataset } = await invoke("create", { title: "Original" });
  assert.equal((await invoke("list")).items[0].id, dataset.id);
  await assert.rejects(f.client.invoke({ ...f.caller, project_id: "b" }, actions.list, {}), { code: "actions.scope_mismatch" });
  await assert.rejects(f.client.invoke({ ...f.caller, permissions: ["dataset:read"] }, actions.create, {}), { code: "actions.forbidden" });
  // A project named in the input is dropped before the handler: the dataset is made in the caller's own project.
  const claimed = (await f.bound.invoke(actions.create, { project_id: "b" } as never)).dataset;
  assert.equal((await invoke("get", { id: claimed.id })).dataset.id, claimed.id);
  await f.bound.invoke(actions.delete, { id: claimed.id, discard_version: claimed.version });
  await assert.rejects(f.bound.invoke(actions.get, { id: claimed.id }), { code: "dataset.not_found" });
  await assert.rejects(f.bound.invoke(actions.update, { id: dataset.id, columns: ["bad"] } as never), { code: "actions.input_invalid" });
  await invoke("update", { id: dataset.id, title: "Edited", read_version: dataset.version });
  await assert.rejects(f.bound.invoke(actions.delete, { id: dataset.id, discard_version: dataset.version }), { code: "dataset.conflict" });
  assert.equal((await invoke("get", { id: dataset.id })).dataset.title, "Edited");
  await invoke("generate", { id: dataset.id, prompt: "Local column" });
  const csv = '姓名,说明,日期\r\n一骏,"a,b\nline ""quoted""",2026-09-25\r\n小陈,"",2026-09-26';
  const imported = (await invoke("import", { id: dataset.id, csv })).dataset;
  assert.equal(imported.rows.length, 2); assert.equal(imported.rows[0].cells[imported.columns[1].id], 'a,b\nline "quoted"');
  assert.equal(imported.columns[2].type, "date");
  const exported = await invoke("export", { id: dataset.id });
  assert.deepEqual(parseCsv(exported.csv).rows.map(r => r.cells), imported.rows.map((r: any) => r.cells));
  assert.equal(exported.csv, toCsv(imported));
  for (const [csv, text_key] of [
    ["", "dataset.error.csv-header-required"],
    ["col\na,b", "dataset.error.csv-extra-columns"],
    ['col\na"b', "dataset.error.csv-invalid-quote"],
    ['col\n"broken', "dataset.error.csv-unclosed-quote"],
  ] as const) await assert.rejects(f.bound.invoke(actions.import, { id: dataset.id, csv }), { code: "dataset.invalid", text_key });
  assert.deepEqual((await invoke("get", { id: dataset.id })).dataset, imported);
  const snapshot = (await invoke("snapshot", { id: dataset.id, note: "Original snapshot" })).version;
  const atSnapshot = (await f.bound.invoke(actions.get, { id: dataset.id })).dataset;
  await assert.rejects(f.bound.invoke(actions.delete, { id: dataset.id, discard_version: atSnapshot.version }), { code: "dataset.conflict" });
  assert.equal((await invoke("versions", { id: dataset.id })).items[0].id, snapshot.id);
  // A write that takes rows away keeps the table as it was, and says which version that is: emptied here, then put back.
  const emptied = await invoke("update", { id: dataset.id, rows: [] });
  const rolledBack = await invoke("rollback", { id: dataset.id, version_id: snapshot.id }), restored = rolledBack.dataset;
  assert.equal(restored.rows.length, 2);
  const keptRows = async (id: string) => (await invoke("versions", { id: dataset.id })).items.find((item: { id: string }) => item.id === id).snapshot.rows.length;
  assert.deepEqual([await keptRows(emptied.replaced_version_id), await keptRows(rolledBack.replaced_version_id)], [2, 0]);
  assert.equal((await invoke("update", { id: dataset.id, title: dataset.title })).replaced_version_id, undefined, "nothing was taken away, so nothing is kept");
  const again = (await invoke("get", { id: dataset.id })).dataset;
  const pinnedNow = await invoke("artifactPin", { subject_id: dataset.id });
  assert.equal(pinnedNow.ordinal, 1);
  assert.deepEqual((await f.bound.invoke(actions.get, { id: dataset.id })).dataset, again, "pinning leaves the editable table unchanged");
  assert.equal((await invoke("list")).items.find((item: { id: string }) => item.id === dataset.id).fixed_ordinal, 1);
  await f.host.withProject(f.ref, runtime => {
    const artifact = runtime.artifacts.query.getArtifactVersion(f.ref.project_id, pinnedNow.artifact)!;
    // A pinned dataset belongs to the Home's person; the actor who pinned it is its producer.
    assert.equal(artifact.owner_actor_id, LOCAL_PERSON_ACTOR_ID); assert.equal(artifact.created_by, "owner");
    assert.deepEqual([artifact.content_kind, artifact.content_ref, artifact.payload], ["reference", pinnedNow.artifact.version_uuid, null]);
  });
  const store = openDatasetStore(f.home, f.ref.project_id), elsewhere = openDatasetStore(f.home, "b"); let foreign: string;
  try { foreign = elsewhere.create({ title: "Private" }).id; assert.deepEqual(store.get(dataset.id), again); } finally { store.close(); elsewhere.close(); }
  for (const definition of [actions.get, actions.versions, actions.export, actions.delete]) await assert.rejects(f.bound.invoke(definition as never, { id: foreign } as never),
    { code: "dataset.not_found", text_key: "dataset.error.not-found" });
  const another = await fixture(t);
  assert.deepEqual((await another.bound.invoke(actions.list, {})).items, []);
  await f.host.closeProject(f.ref);
  assert.ok((await invoke("versions", { id: dataset.id })).items.some((item: { id: string }) => item.id === snapshot.id));
  await invoke("delete", { id: dataset.id }); assert.deepEqual((await invoke("list")).items, []);
});

test("决定 70: a save that read an earlier version merges cell by cell: another writer's cells, rows and columns stay; a cell both changed is the person's", async t => {
  const f = await fixture(t);
  const { invoke } = f;
  const { dataset: created } = await invoke("create", { title: "合并" });
  const read = (await invoke("import", { id: created.id, csv: "名称,数量\r\n苹果,1\r\n梨,2" })).dataset;
  const [name, count] = read.columns.map((column: { id: string }) => column.id), [apple, pear] = read.rows.map((row: { id: string }) => row.id);
  // Another writer, after this page read: changes 苹果's count and 梨's name, adds a row and a column.
  const other = (await invoke("update", {
    id: read.id, read_version: read.version, edited: ["row-other", "col-other"],
    edited_cells: [{ row_id: apple, column_id: count }, { row_id: pear, column_id: name }],
    columns: [...read.columns, { id: "col-other", name: "产地", type: "text", order: 3 }],
    rows: [{ id: apple, cells: { [name]: "苹果", [count]: "10", "col-other": "" } }, { id: pear, cells: { [name]: "香梨", [count]: "2", "col-other": "" } },
      { id: "row-other", cells: { [name]: "桃", [count]: "3", "col-other": "山东" } }],
  })).dataset;
  assert.ok(other.version > read.version);
  // This page, saving what it read with 苹果's name and count and 梨's count typed in: it has not seen the other writer's row or column.
  const merged = (await invoke("update", {
    id: read.id, read_version: read.version, edited: [],
    edited_cells: [{ row_id: apple, column_id: name }, { row_id: apple, column_id: count }, { row_id: pear, column_id: count }],
    columns: read.columns, rows: [{ id: apple, cells: { [name]: "红苹果", [count]: "5" } }, { id: pear, cells: { [name]: "梨", [count]: "20" } }],
  })).dataset;
  assert.deepEqual(merged.columns.map((column: { id: string; order: number }) => [column.id, column.order]), [[name, 1], [count, 2], ["col-other", 3]]);
  assert.deepEqual(merged.rows.map((row: { id: string; cells: Record<string, string> }) => [row.id, row.cells[name], row.cells[count], row.cells["col-other"] ?? ""]), [
    [apple, "红苹果", "5", ""], // both changed 苹果's count: the person's
    [pear, "香梨", "20", ""], // the other writer's name, this page's count
    ["row-other", "桃", "3", "山东"], // added elsewhere after the read: kept
  ]);
  // A save that did not say what it read takes the table as written.
  const written = (await invoke("update", { id: read.id, columns: read.columns, rows: [{ id: apple, cells: { [name]: "只此一行", [count]: "1" } }] })).dataset;
  assert.deepEqual(written.rows.map((row: { id: string }) => row.id), [apple]);
  assert.deepEqual(written.columns.map((column: { id: string }) => column.id), [name, count]);
  // A rollback is stamped like a save: a page that read before it and saves one cell keeps the rows the rollback put back.
  const snapshot = (await invoke("snapshot", { id: read.id })).version;
  const beforeRollback = (await invoke("update", { id: read.id, rows: [] })).dataset;
  const rolledBack = (await invoke("rollback", { id: read.id, version_id: snapshot.id })).dataset;
  assert.deepEqual(rolledBack.rows.map((row: { id: string }) => row.id), [apple]);
  const late = (await invoke("update", { id: read.id, read_version: beforeRollback.version, edited: ["row-late"], columns: beforeRollback.columns,
    rows: [{ id: "row-late", cells: { [name]: "新行", [count]: "7" } }] })).dataset;
  assert.deepEqual(late.rows.map((row: { id: string; cells: Record<string, string> }) => [row.id, row.cells[name]]), [[apple, "只此一行"], ["row-late", "新行"]]);
  // The stamps are the store's: an export, a snapshot and a pinned version hold the content only.
  assert.ok(late.rows.every((row: { changed_at_version?: number }) => Number.isSafeInteger(row.changed_at_version)));
  assert.deepEqual((await invoke("export", { id: read.id })).dataset, datasetContent(late));
  assert.deepEqual((await invoke("versions", { id: read.id })).items.find((item: { id: string }) => item.id === snapshot.id).snapshot.rows, datasetContent(written).rows);
  const pinned = await invoke("artifactPin", { subject_id: read.id });
  const bytes = openAssetBlobStore(f.home).bytesSync(pinned.artifact.version_uuid);
  assert.deepEqual(JSON.parse(new TextDecoder().decode(bytes)), {
    title: "合并", description: "", columns: [{ name: "名称", type: "text" }, { name: "数量", type: "number" }],
    rows: [["只此一行", "1"], ["新行", "7"]],
  });
});

test("BSH-03 Dataset refuses a failed version write and the next pin uses the edited draft", async t => {
  const { bound, home, host, ref } = await fixture(t);
  const { dataset } = await bound.invoke(actions.create, { title: "Initial draft" });
  const id = dataset.id, sentinel = (await bound.invoke(actions.create, { title: "Constraint fixture" })).dataset;
  await bound.invoke(actions.artifactPin, { subject_id: sentinel.id });
  const db = openPartitionLibraryDatabase(home, ref.project_id, DATASET_PLUGIN_ID);
  try {
    db.exec("CREATE UNIQUE INDEX fail_publication ON molis_fixed_versions ((1))");
    await assert.rejects(bound.invoke(actions.artifactPin, { subject_id: id }), /UNIQUE constraint failed/u);
    assert.deepEqual((await bound.invoke(actions.get, { id })).dataset, dataset);
    assert.equal(await host.withProject(ref, ({ artifacts }) => artifacts.query.latestArtifactVersion(ref.project_id, ownerLineId(DATASET_PLUGIN_ID, "dataset", id))), null);
    db.exec("DROP INDEX fail_publication");
  } finally { db.close(); }
  await bound.invoke(actions.update, { id, title: "Later edit" });
  await host.closeProject(ref);
  const pinned = await bound.invoke(actions.artifactPin, { subject_id: id });
  assert.equal(pinned.recovered, false);
  assert.equal(pinned.ordinal, 1);
  const first = await host.withProject(ref, ({ artifacts }) => artifacts.query.getArtifactVersion(ref.project_id, pinned.artifact));
  assert.equal(first?.title, "Later edit");
  assert.deepEqual(await bound.invoke(actions.artifactPin, { subject_id: id }), { artifact: pinned.artifact, ordinal: 1, recovered: true });
});

test("Dataset deletion rolls version removal back when the SQL boundary refuses an undeclared trigger", async t => {
  const { bound, home, ref } = await fixture(t);
  const { dataset } = await bound.invoke(actions.create, {});
  const saved = await bound.invoke(actions.snapshot, { id: dataset.id });
  const db = openPartitionLibraryDatabase(home, ref.project_id, DATASET_PLUGIN_ID);
  try {
    db.exec("CREATE TRIGGER fail_delete BEFORE DELETE ON datasets BEGIN SELECT RAISE(ABORT, 'fixture delete failure'); END");
    await assert.rejects(bound.invoke(actions.delete, { id: dataset.id }), /not authorized/);
    assert.equal((await bound.invoke(actions.get, { id: dataset.id })).dataset.id, dataset.id);
    assert.equal((await bound.invoke(actions.versions, { id: dataset.id })).items[0]!.id, saved.version.id);
  } finally { db.close(); }
});

function emptyColumnName(error: unknown) {
  assert.ok(error instanceof ActionError);
  assert.equal(error.code, "dataset.invalid");
  assert.equal(error.text_key, "dataset.ai.invalid-reply");
  assert.equal(error.details, undefined, "a structured answer with a blank name has no invalid reply to display");
  return true;
}

function modelRequestFailed(error: unknown) {
  assert.ok(error instanceof ActionError);
  assert.equal(error.code, "plugin.model_failed");
  assert.equal(error.kind, "upstream");
  assert.equal(error.details, undefined);
  assert.ok(!error.message.includes("Fixture failure"));
  return true;
}

for (const mode of ["missing", "failure", "cancel", "edit", "delete", "success"] as const) test(`Dataset explicit AI ${mode} preserves current data and permissions`, async t => {
  const entered = Promise.withResolvers<void>(), released = Promise.withResolvers<void>(); let calls = 0;
  const f = await fixture(t, mode === "missing" ? null : async (prompt, options) => {
    calls++;
    assert.equal(options?.structured?.name, "column_name");
    assert.equal(prompt, "计划截止日期");
    assert.equal(options?.text_materials, undefined);
    if (mode === "failure") throw new Error("Fixture failure");
    if (mode === "success") return JSON.stringify({ name: calls === 1 ? "🟢".repeat(81) : " " });
    entered.resolve();
    await released.promise;
    return JSON.stringify({ name: "截止日期" });
  });
  const { dataset } = await f.bound.invoke(actions.create, {});
  await f.bound.invoke(actions.generate, { id: dataset.id, prompt: "原列" }); assert.equal(calls, 0);
  await assert.rejects(f.client.invoke({ ...f.caller, permissions: ["dataset:read", "dataset:write"] }, actions.generateAi, { id: dataset.id, prompt: "计划截止日期" }), { code: "actions.forbidden" });
  assert.equal(calls, 0, "a local add or denied AI request must leave the model idle");
  const abort = new AbortController();
  const pending = f.client.invoke({ ...f.caller, signal: abort.signal }, actions.generateAi, { id: dataset.id, prompt: "计划截止日期" });
  if (mode === "success") {
    const added = (await pending).dataset;
    assert.deepEqual(added.columns.map(column => column.name), ["原列", "🟢".repeat(81)], "add the full name once");
    assert.equal(calls, 1);
    await assert.rejects(f.bound.invoke(actions.generateAi, { id: dataset.id, prompt: "计划截止日期" }), emptyColumnName);
    assert.equal(calls, 2);
    assert.deepEqual((await f.bound.invoke(actions.get, { id: dataset.id })).dataset, added);
    return;
  }
  const rejection = mode === "edit" ? Promise.resolve() : assert.rejects(pending, mode === "missing" ? { code: "actions.model_required", recovery: "open_model_settings" }
    : mode === "failure" ? modelRequestFailed
    : mode === "cancel" ? { name: "AbortError" } : { code: "dataset.not_found", text_key: "dataset.error.not-found" });
  if (mode === "edit") {
    // B-D1: the column name is paid for; a table edited while the model answered still gets it, on its latest version.
    await entered.promise;
    const edited = (await f.bound.invoke(actions.update, { id: dataset.id, title: "Concurrent edit" })).dataset;
    released.resolve();
    const { dataset: done } = await pending;
    assert.deepEqual([done.title, done.columns.length, done.columns.at(-1)!.name, done.version], ["Concurrent edit", 2, "截止日期", edited.version + 1]);
    return;
  }
  if (["cancel", "delete"].includes(mode)) {
    await entered.promise;
    if (mode === "cancel") abort.abort();
    else await f.bound.invoke(actions.delete, { id: dataset.id });
    released.resolve();
  }
  await rejection;
  if (mode !== "delete") assert.equal((await f.bound.invoke(actions.get, { id: dataset.id })).dataset.columns.length, 1);
});


test("Dataset AI availability follows all required grants and the caller capability allowlist", async t => {
  const f = await fixture(t, async () => "列名");
  const listed = (await f.client.discover(f.caller)).find((view: ActionView) => view.capability_id === actions.list.capability_id)!;
  for (const caller of [
    { ...f.caller, permissions: ["dataset:read", "model:invoke"] },
    { ...f.caller, allowed_actions: [{ capability_id: listed.capability_id, provider_id: listed.provider.provider_id }] },
  ]) {
    // The reason is the dictionary words of the refusal's key in the page's language; with no language in scope it is only a diagnostic.
    installHostUiText();
    const result = await runWithLocale("zh", () => f.client.invoke(caller, actions.list, {}));
    assert.equal(result.ai_available, false);
    assert.equal(result.ai_unavailable_reason, pageTextForPacks("zh", chinesePagePacks())("common.error.forbidden"));
    await assert.rejects(f.client.invoke(caller, actions.generateAi, { id: "irrelevant", prompt: "日期" }), { code: "actions.forbidden" });
  }
  assert.equal((await f.bound.invoke(actions.list, {})).ai_available, true);
});

test("B-D2: Dataset keeps a title, column name, description and note whole, and tables past 40 columns and 2000 rows", async t => {
  const f = await fixture(t), wide = (count: number) => "🟢".repeat(count);
  const { dataset } = await f.bound.invoke(actions.create, { title: wide(81) });
  assert.equal(dataset.title, wide(81));
  const added = (await f.bound.invoke(actions.generate, { id: dataset.id, prompt: wide(81) })).dataset;
  assert.equal(added.columns.at(-1)!.name, wide(81));
  const columns = Array.from({ length: 41 }, (_, index) => ({ id: `c${index}`, name: `列 ${index}`, type: "text" as const }));
  const rows = Array.from({ length: 2001 }, (_, index) => ({ id: `r${index}`, cells: { c0: String(index) } }));
  const big = (await f.bound.invoke(actions.update, { id: dataset.id, description: wide(2001), columns, rows })).dataset;
  assert.deepEqual([big.description, big.columns.length, big.rows.length, big.rows.at(-1)!.cells.c0], [wide(2001), 41, 2001, "2000"]);
  const { version } = await f.bound.invoke(actions.snapshot, { id: dataset.id, note: wide(81) });
  assert.equal(version.note, wide(81));
  const exported = await f.bound.invoke(actions.export, { id: dataset.id });
  assert.equal(exported.csv.split("\n").length, 2002, "the whole table exports");
});

async function modelTable(t: test.TestContext, answer: Parameters<typeof recordingTextModel>[2]) {
  const env = await openTestHome(t, { host: { completeText: undefined } });
  const { requests } = await recordingTextModel(t, env.home, answer, env.withCatalog);
  const { reference, project_id } = await env.createProject("Dataset columns", [DATASET_PLUGIN_ID]);
  const caller: ActionCallContext = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id, audience: "user",
    principal: { kind: "human", entry: "workbench" }, permissions: DATASET_ACTION_PERMISSIONS };
  const client = env.host.actionClient(reference), bound = bindActionClient(client, () => caller);
  const { dataset } = await bound.invoke(actions.create, { title: "Project" });
  return { bound, client, caller, requests, dataset, home: env.home, host: env.host, space: { reference, project_id } };
}

for (const stop of ["max_tokens", "end_turn"] as const) test(`Dataset keeps an invalid column reply on ${stop} without adding a column or retrying`, async t => {
  const raw = '  {"name":"予定  日\n<未完> 🟢\n';
  const { bound, requests, dataset } = await modelTable(t, () => stop === "max_tokens" ? truncatedReply(raw) : raw);
  await assert.rejects(bound.invoke(actions.generateAi, { id: dataset.id, prompt: "Project deadline" }), (error: unknown) => {
    assert.ok(error instanceof ActionError);
    assert.equal(error.code, "dataset.invalid");
    assert.deepEqual(error.details, stop === "max_tokens" ? { json_invalid: true, truncated: true, text: raw } : { json_invalid: true, text: raw });
    assert.equal(error.text_key, stop === "max_tokens" ? "common.error.model-output-truncated" : "dataset.ai.invalid-reply");
    return true;
  });
  assert.deepEqual((await bound.invoke(actions.get, { id: dataset.id })).dataset, dataset);
  assert.equal(requests.length, 1);
});

// Call the column handler directly so we can tell whether the model result was checked inside the write.
async function columnHandler(t: test.TestContext, complete: DatasetActionPorts["complete"]) {
  const { store } = await openLocalTableStore(t);
  const dataset = store.create({ title: "Project" });
  let writing = false, writes = 0;
  const handler = createDatasetActionHandlers({
    read: run => run(store),
    write: async run => {
      writing = true;
      writes++;
      try { return run(store); } finally { writing = false; }
    },
    modelAvailability: () => ({ available: true }),
    complete,
  }).find(binding => binding.capability_id === actions.generateAi.capability_id)!;
  const generate = async () => handler.handle({
    actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "a", audience: "user", principal: { kind: "human", entry: "workbench" },
    permissions: DATASET_ACTION_PERMISSIONS, beforeEffect: async () => {},
  }, { id: dataset.id, prompt: "Project deadline" });
  return { generate, dataset, read: () => store.get(dataset.id), writing: () => writing, writes: () => writes };
}

test("P1-91: Dataset refuses a truncated but valid JSON answer before any write", async t => {
  const value = { name: "截止" }, text = JSON.stringify(value);
  const f = await columnHandler(t, async () => ({ text, value, truncated: true }));
  await assert.rejects(f.generate(), error => {
    assert.ok(error instanceof ActionError);
    assert.equal(error.code, "dataset.invalid");
    assert.equal(error.text_key, "common.error.model-output-truncated");
    assert.deepEqual(error.details, { truncated: true, text });
    return true;
  });
  assert.equal(f.writes(), 0);
  assert.deepEqual(f.read(), f.dataset);
});

test("PR-41 / P0-31: Dataset generateAi invokes reply.validateResult inside write before adding a column", async t => {
  let validated = 0, stale = true;
  const f = await columnHandler(t, async () => ({
    value: { name: "NewCol" }, text: "",
    validateResult: () => {
      assert.ok(f.writing(), "check inside write");
      validated++;
      if (stale) throw new ActionError("actions.configuration_changed", "model changed", { text_key: "common.error.conflict" });
    },
  }));
  await assert.rejects(f.generate(), { code: "actions.configuration_changed" });
  assert.equal(validated, 1);
  assert.deepEqual(f.read(), f.dataset);
  stale = false;
  await f.generate();
  assert.equal(validated, 2);
  assert.deepEqual(f.read().columns.map(column => column.name), ["NewCol"]);
});

for (const mode of ["cancel", "revoke", "stop"] as const) test(`Dataset ${mode} during inference prevents a late column write`, { timeout: 30_000 }, async t => {
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const { home, host, space, client, caller, requests, dataset } = await modelTable(t, async () => {
    entered.resolve();
    await release.promise;
    return cogniaScriptedResponse({ name: "submit_answer", input: { name: "Deadline" } });
  });
  const controller = new AbortController();
  const pending = client.invoke({ ...caller, signal: controller.signal }, actions.generateAi, { id: dataset.id, prompt: "Project deadline" });
  const refused = assert.rejects(pending, mode === "cancel" ? { name: "AbortError" }
    : { code: mode === "revoke" ? "plugin.grant_denied" : "extension_host.plugin_stopped" });
  try {
    await Promise.race([entered.promise, refused.then(() => assert.fail("refused before dispatch"))]);
    if (mode === "cancel") controller.abort();
    else if (mode === "revoke") await setServiceSwitch(host.permissions!.service, DATASET_PLUGIN_ID, space.project_id, "model:invoke", false);
    else {
      const { platform, install } = await partitionInstallation(host, space, DATASET_PLUGIN_ID);
      await platform.runtime.stop(install.install_id);
    }
  } finally { release.resolve(); }
  await refused;
  const reopened = openDatasetStore(home, space.project_id);
  try { assert.deepEqual(reopened.get(dataset.id), dataset); } finally { reopened.close(); }
  assert.equal(requests.length, 1);
});

async function columnAtCommit(t: test.TestContext) {
  const { home, bound, requests, dataset } = await modelTable(t,
    () => cogniaScriptedResponse({ name: "submit_answer", input: { name: "Deadline" } }));
  const { id } = dataset;
  const { dataset: original } = await bound.invoke(actions.update, { id,
    columns: [{ id: "task", name: "Task", type: "text" }], rows: [{ id: "one", cells: { task: "Plan" } }] });
  const ready = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  // The model's delivery checks leave checked.passed false. The column action passes its own
  // beforeEffect after decoding the name, then the database asks again before BEGIN.
  const pending = bound.invoke(actions.generateAi, { id, prompt: "Project deadline" }, {
    async beforeEffect() {
      if (!currentPluginAction()?.checked?.passed) return;
      ready.resolve();
      await release.promise;
    },
  });
  await Promise.race([ready.promise, pending.then(() => assert.fail("Column committed before the edit window"))]);
  return { home, bound, requests, original, pending, resume: release.resolve };
}

test("104-1b T1 Dataset keeps a renamed column and a new row saved after the AI answer", { timeout: 30_000 }, async t => {
  const { bound, requests, original, pending, resume } = await columnAtCommit(t);
  const { id } = original;
  try {
    assert.equal(requests.length, 1);
    const { dataset: edited } = await bound.invoke(actions.update, { id, read_version: original.version,
      columns: [{ id: "task", name: "Milestone", type: "text" }],
      rows: [...original.rows, { id: "two", cells: { task: "Ship" } }] });
    assert.equal(edited.version, original.version + 1);
    assert.deepEqual(edited.columns.map(column => column.name), ["Milestone"]);
    assert.equal(edited.rows[1]!.cells.task, "Ship");
  } finally { resume(); }
  const result = await pending;
  const { dataset: saved } = await bound.invoke(actions.get, { id });
  assert.deepEqual(result.dataset, saved);
  assert.equal(saved.version, original.version + 2);
  assert.deepEqual(saved.columns.map(column => column.name), ["Milestone", "Deadline"]);
  const deadline = saved.columns[1]!.id;
  assert.deepEqual(saved.rows.map(row => [row.id, row.cells]), [
    ["one", { task: "Plan", [deadline]: "" }], ["two", { task: "Ship", [deadline]: "" }],
  ]);
  assert.equal(requests.length, 1);
});

test("104-1b T3 Dataset refuses the column even when the model connection is restored before commit", { timeout: 30_000 }, async t => {
  const { home, bound, requests, original, pending, resume } = await columnAtCommit(t);
  try {
    assert.equal(requests.length, 1);
    withConnectorConnections(home, store => {
      const connection = store.list("model-api")[0]!;
      store.setEnabled(connection.connection_id, false);
      store.setEnabled(connection.connection_id, true);
    });
  } finally { resume(); }
  await assert.rejects(pending, { code: "actions.configuration_changed" });
  assert.equal((await bound.invoke(actions.list, {})).ai_available, true);
  assert.deepEqual((await bound.invoke(actions.get, { id: original.id })).dataset, original);
  assert.equal(requests.length, 1);
});

test("B5 (Q7): the AI column name comes only from the structured answer; prose is shown whole and adds no column", async t => {
  let reply = "", asked: unknown;
  const f = await fixture(t, async (_prompt, options) => { asked = options?.structured; return reply; });
  const { dataset } = await f.bound.invoke(actions.create, {});
  reply = JSON.stringify({ name: "截止日期" });
  const namedResult = await f.bound.invoke(actions.generateAi, { id: dataset.id, prompt: "计划截止日期" });
  assert.equal(namedResult.dataset.columns.at(-1)!.name, "截止日期");
  assert.equal((asked as { name?: string } | undefined)?.name, "column_name", "the model is asked for the structure, not for formatted text");
  // P1-20 / #3135: A model that writes prose outside the structure adds no column and preserves the paid raw text via typed ActionError details.
  reply = "截止日期\n这个列名概括了请求里的计划截止时间。";
  await assert.rejects(f.bound.invoke(actions.generateAi, { id: dataset.id, prompt: "计划截止日期" }), (error: unknown) => {
    assert.ok(error instanceof ActionError);
    assert.equal(error.code, "dataset.invalid");
    assert.equal(error.kind, "invalid");
    assert.equal(error.text_key, "dataset.ai.invalid-reply");
    assert.deepEqual(error.details, { json_invalid: true, text: reply });
    assert.ok(!error.message.includes(reply));
    return true;
  });
  const kept = (await f.bound.invoke(actions.get, { id: dataset.id })).dataset;
  assert.deepEqual(kept.columns.map(column => column.name), [...dataset.columns.map(column => column.name), "截止日期"]);
  // The person moves to a Japanese table: the structured name is added as the model gave it.
  reply = JSON.stringify({ name: "締切日" });
  const jaResult = await f.bound.invoke(actions.generateAi, { id: dataset.id, prompt: "予定の締め切り日" });
  assert.equal(jaResult.dataset.columns.at(-1)!.name, "締切日");
});

test("B-D2: a table received from a workflow keeps its whole title", async t => {
  const { store } = await openLocalTableStore(t);
  const received = store.receiveCsv("b-d2", "表" + "🟢".repeat(80), "列\n值");
  assert.equal(received.title, "表" + "🟢".repeat(80));
});

test("F-plugins-rest-w2-08 / B2-G5-M1: import and replace large CSVs over HTTP, then save one cell", async t => {
  const importRoute = datasetManifest.routes?.find(route => route.route_id === "dataset.import");
  assert.ok((importRoute?.max_body_bytes ?? 0) >= 4_000_000, "dataset.import max_body_bytes covers 2M-char CSV JSON bodies");
  const { createProject, web } = await openTestHome(t, { host: { completeText: null }, catalogPolicy: true });
  const project = await createProject("Dataset large import", [DATASET_PLUGIN_ID]);
  const base = `/projects/${encodeURIComponent(project.project_id)}/api/plugins/${DATASET_PLUGIN_ID}/datasets`;
  const { dataset } = await web.post<{ dataset: { id: string } }>(base, { title: "大表" });
  const path = base + "/" + encodeURIComponent(dataset.id);
  const first = "col\n" + Array(1_400).fill("a".repeat(1_000)).join("\n");
  assert.ok(Buffer.byteLength(first) > 1_000_000 && Buffer.byteLength(first) < 2_000_000);
  const imported = await web.post<{ dataset: { rows: unknown[] } }>(path + "/import-csv", { csv: first });
  assert.equal(imported.dataset.rows.length, 1_400);
  // B2-G5-M1: the replacement fits as CSV, but with IDs the table is larger than one edit request.
  const cell = "x".repeat(10);
  const csv = "a,b,c,d,e\n" + Array.from({ length: 60_000 }, () => [cell, cell, cell, cell, cell].join(",")).join("\n");
  assert.ok(Buffer.byteLength(csv) > 3_000_000 && Buffer.byteLength(csv) < 4_000_000);
  await web.post(path + "/import-csv", { csv });
  const last = await web.get<DatasetRowsPage & { dataset: DatasetTable }>(path + "/rows?last=true&page_size=50");
  assert.deepEqual([last.start, last.row_count, last.items.length, last.next_cursor], [59_950, 60_000, 50, null]);
  const row = last.items.at(-1)!, column = last.dataset.columns[4]!.id;
  const saved = await web.post<{ dataset: DatasetTable; rows: DatasetRow[] }>(path, { read_version: last.dataset.version, edited_cells: [{ row_id: row.id, column_id: column }], rows: [{ id: row.id, cells: { [column]: "改" } }] });
  assert.deepEqual([saved.dataset.row_count, saved.dataset.version, saved.rows.map(item => item.cells[column])], [60_000, last.dataset.version + 1, ["改"]]);
});

// --- Non-Chrome harness for the shipped Dataset module (F-plugins-rest-w2-13, W2-18-DATASET-01/02) ---

async function mountDatasetClient(
  t: test.TestContext,
  options: {
    intercept?: (url: string, init: Record<string, unknown>, next: () => Promise<unknown>) => Promise<unknown>;
    modelAnswer?: Parameters<typeof recordingTextModel>[2];
    acceptLanguage?: string;
  } = {},
) {
  const testHome = await openTestHome(t, { host: { completeText: options.modelAnswer ? undefined : null }, catalogPolicy: true });
  if (options.modelAnswer) await recordingTextModel(t, testHome.home, options.modelAnswer, testHome.withCatalog);
  const project = await testHome.createProject("Dataset client state", [DATASET_PLUGIN_ID]);
  const store = openDatasetStore(testHome.home, project.project_id);
  const a = store.importCsv(store.create({ title: "表 A" }).id, "名称\nA 原内容");
  const b = store.importCsv(store.create({ title: "表 B" }).id, "名称\nB 原内容");
  store.close();
  const elsewhere = <T,>(use: (db: typeof store) => T): T => {
    const db = openDatasetStore(testHome.home, project.project_id);
    try { return use(db); } finally { db.close(); }
  };
  const readStored = (id: string) => elsewhere(db => db.get(id));
  const removeElsewhere = (table: typeof a, target: { row: number } | { column: number }) => {
    const cut = "row" in target ? { removed_rows: [table.rows[target.row]!.id] } : { columns: table.columns.filter((_, i) => i !== target.column) };
    const { removed, dataset } = elsewhere(db => db.edit(table.id, { read_version: table.version, keep_removed: true, ...cut }));
    return () => elsewhere(db => db.edit(table.id, { read_version: dataset.version, restore: removed }));
  };

  const body = new MiniElement("body");
  const bench = new MiniElement("section");
  body.append(bench);

  const target = () => {
    const el = new MiniElement("#TARGET");
    return { addEventListener: el.addEventListener.bind(el), dispatchEvent: el.dispatchEvent.bind(el) };
  };
  const winTarget = target(), docTarget = target();

  const life = new AbortController();
  let alive = true;
  const cleanups: Array<() => void> = [];
  t.after(() => { alive = false; life.abort(); for (const c of cleanups.splice(0)) c(); });

  const locale = options.acceptLanguage ?? "zh";
  const packs = locale === "zh" ? chinesePagePacks("dataset")
    : [...chinesePagePacks("dataset"), shippedPagePack("workbench", locale), shippedPagePack("dataset", locale)];
  const readText = pageTextForPacks(locale, packs);
  const authedFetch = (url: string, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    headers.delete("x-molis-work-page-session");
    headers.set("origin", testHome.origin);
    headers.set("x-molis-work-control-token", testHome.controlToken);
    if (options.acceptLanguage) headers.set("accept-language", options.acceptLanguage);
    return fetch(url, { ...init, headers });
  };
  const uiRequest = pageRequest({
    fetch: (url, init) => authedFetch(url, init as RequestInit),
    origin: testHome.origin,
    token: () => testHome.controlToken,
    newKey: () => `k-${Date.now()}-${Math.random()}`,
    readText,
  }, tag => new MiniElement(tag), {
    documentElement: body,
    addEventListener: (type, listener) => body.addEventListener(type, event => listener({ target: event.target })),
  });
  const molisWorkRequest = Object.assign(
    async (url: string, init: Record<string, unknown> = {}) => {
      const run = () => uiRequest(url, init as never);
      return options.intercept ? options.intercept(url, init, run) : run();
    },
    uiRequest,
  );

  const fakeDocument = {
    body, documentElement: { lang: locale }, activeElement: null,
    createElement: (tag: string) => new MiniElement(tag),
    createTextNode: (text: string) => Object.assign(new MiniElement("#TEXT"), { textContent: text }),
    querySelector: (sel: string) => body.querySelector(sel),
    querySelectorAll: (sel: string) => body.querySelectorAll(sel),
    ...docTarget,
  };
  let saving: Promise<void> | undefined;
  const fakeWindow: Record<string, unknown> = {
    document: fakeDocument,
    HTMLInputElement: class {},
    // Geometry, focus and redraw events are exercised in the real plugin frame.
    ResizeObserver: class { observe() {} disconnect() {} },
    MutationObserver: class { observe() {} disconnect() {} },
    ...winTarget,
    molisWorkRequest,
    // The platform's save line, without its timers: it says what the page's own write came to.
    molisAutosave: (_line: unknown, save: () => Promise<unknown>, { onStateChange }: { onStateChange(state: string): void }) => ({
      markDirty: () => onStateChange("dirty"),
      dispose() {},
      flush: () => saving = save().then(() => onStateChange("saved"), () => onStateChange("error")),
    }),
    CustomEvent: class { constructor(public type: string, init?: { detail?: unknown }) { this.detail = init?.detail; } detail: unknown; },
    Event: class { constructor(public type: string) {} },
    CSS: { escape: (v: string) => v },
    Option: class extends MiniElement { constructor(text = "", value = text) { super("option"); this.textContent = text; this.value = value; } },
    URL, URLSearchParams, AbortController, AbortSignal, DOMException, TextEncoder, Blob, crypto: globalThis.crypto,
    Promise, Map, Set, JSON, Error, Object, Array, String, Number, Boolean, Math, Date,
    setTimeout: (fn: () => void, ms = 0) => setTimeout(fn, Math.min(ms, 10)), clearTimeout,
    queueMicrotask, TextDecoder,
  };
  fakeWindow.window = fakeWindow;
  fakeWindow.globalThis = fakeWindow;
  const ctx = vm.createContext(fakeWindow);
  vm.runInContext(pageTextScriptForPacks(locale, packs), ctx);
  const toasts: Array<{ text: string; undo?: () => void }> = [];
  const drafts = new Map<string, string>();
  let refresh: (context: { signal: AbortSignal }) => Promise<void>;
  const factory = vm.runInContext(pageClientScript("dataset"), ctx) as (host: unknown) => void;
  const api = `/projects/${encodeURIComponent(project.project_id)}/api`;
  let pageId: string | undefined;
  factory({
    root: bench,
    pluginId: DATASET_PLUGIN_ID,
    placeKey: "table-view",
    drafts: {
      read: async (key: string) => drafts.get(key) ?? null,
      compareAndSwap: async (key: string, expected: string | null, value: string | null) => {
        if ((drafts.get(key) ?? null) !== expected) return false;
        if (value === null) drafts.delete(key); else drafts.set(key, value);
        return true;
      },
    },
    projectId: () => project.project_id,
    pluginRoute: (path: string) => api + "/plugins/" + DATASET_PLUGIN_ID + path,
    invokeAction: async (reference: object, input: object) => {
      pageId ??= (await testHome.web.post<{ page_id: string }>(api + "/host/plugin-pages", { plugin_id: DATASET_PLUGIN_ID })).page_id;
      return molisWorkRequest(api + "/host/plugin-page-actions", { method: "POST", headers: { "x-molis-plugin-page": pageId }, body: { reference, input } });
    },
    route: (path: string) => path,
    readRefusal: () => null,
    showToast: (text: string, options?: { undo?: () => void }) => { toasts.push({ text, ...(options?.undo ? { undo: options.undo } : {}) }); },
    // The platform's box, without its looks: the answer is how it closes, after the work that goes with OK.
    confirmBox: (dialog: MiniElement, ok: MiniElement, run?: () => Promise<unknown>) => new Promise<boolean>((resolve, reject) => {
      const closed = () => { dialog.removeEventListener("close", closed); const yes = dialog.returnValue === (ok.getAttribute("value") ?? "ok"); if (!yes) return resolve(false); Promise.resolve(run?.()).then(() => resolve(true), reject); };
      dialog.returnValue = "cancel";
      dialog.addEventListener("close", closed);
      dialog.showModal();
    }),
    download: async () => true,
    onRefresh: (read: typeof refresh) => { refresh = read; return () => undefined; },
    mountPluginClient: () => ({
      get alive() { return alive; },
      signal: life.signal,
      fetch: (url: string, init?: RequestInit) => authedFetch(url, init),
      assertCurrent(sig?: AbortSignal) { if (!alive || sig?.aborted) throw new DOMException("Aborted", "AbortError"); },
      own(fn: () => void) { cleanups.push(fn); return fn; },
    }),
  });

  const wait = (predicate: () => boolean, what: string) =>
    untilPasses(() => assert.ok(predicate(), what), { timeout: 4000, interval: 10 });
  const receipts: unknown[] = [];
  winTarget.addEventListener("molis:placement-result", event => receipts.push(event.detail));
  const find = (name: string) => bench.querySelector(`[data-dataset-${name}]`)!;
  const ready = () => bench.getAttribute("aria-busy") === "false";
  const saved = () => find("editor-status").dataset.mwState === "saved";
  const rows = () => bench.querySelectorAll("[data-dataset-row]");
  const cells = (row?: number) => (row === undefined ? bench : rows()[row]!).querySelectorAll("[data-cell]");
  const columns = () => bench.querySelectorAll("[data-column-name]");
  const check = () => find("editor-status").querySelector("[data-save-retry]");
  const entry = (id: string) => bench.querySelector(`[data-dataset-id="${id}"]`);
  const open = (table = a, shown = () => ready() && find("title").value === table.title) => {
    entry(table.id)!.click();
    return wait(shown, "open " + table.title);
  };

  const grid = bench.querySelector(".dataset-table-wrap")!;
  Object.assign(grid, { scrollTo: ({ top }: { top: number }) => { grid.scrollTop = top; } });
  const columnForm = bench.querySelector(".dataset-column-editor")!;
  Object.assign(columnForm, { showPopover() {}, hidePopover() {} });
  const nameColumn = (index: number, value: string) => {
    (columns()[index] ?? find("add-column")).click();
    typeValue(columnForm.querySelector("[data-column-draft]")!, value);
    columnForm.dispatchEvent({ type: "submit" });
  };
  const removeColumn = (index: number) => {
    columns()[index]!.click();
    columnForm.querySelector("[data-column-remove]")!.click();
  };
  const history = async () => {
    bench.querySelector("[data-open-history]")!.click();
    await wait(() => ready() && find("stage-workspace").dataset.panel === "history", "history open");
  };
  const openImport = async () => {
    find("paste-open").click();
    await wait(() => ready() && find("stage-workspace").dataset.panel === "csv", "open import");
  };
  const preview = async (source: string, file = false) => {
    await openImport();
    if (file) pickFile()(source);
    else typeValue(find("csv"), source);
    await wait(() => find("csv").value === source && !bench.querySelector(".dataset-preview")!.hidden, "preview CSV");
  };
  const pickFile = () => {
    find("import-file").click();
    return finishFile;
  };
  const finishFile = (source: string | (() => Promise<Uint8Array>)) => {
    const input = find("import-input");
    const bytes = typeof source === "string" ? Buffer.from(source) : source;
    input.files = [{ size: typeof bytes === "function" ? 1 : bytes.byteLength,
      arrayBuffer: async () => Uint8Array.from(typeof bytes === "function" ? await bytes() : bytes).buffer }];
    input.dispatchEvent({ type: "change" });
  };
  const move = () => winTarget.dispatchEvent({ type: "molis:placement-changed",
    detail: { mode: "move", from: { kind: "dataset", id: a.id }, to: { kind: "dataset" } } });
  await wait(() => !!entry(a.id), "initial dataset list");
  return { bench, a, b, readStored, elsewhere, removeElsewhere, wait, receipts, toasts, find, ready, saved, rows, cells, columns, check,
    entry, open, move, nameColumn, removeColumn, openImport, preview, pickFile, history, refresh: () => refresh({ signal: life.signal }), file: (source: Parameters<typeof finishFile>[0]) => pickFile()(source), words: readText, saving: () => saving };
}

function typeValue(field: MiniElement, value: string) {
  field.value = value;
  field.dispatchEvent({ type: "input" });
}

/** Interrupt the first matching read after each real write, never the retry. */
async function interruptRefresh(t: test.TestContext, write: string, read: string | string[], callId: string, delay?: ReturnType<typeof holdPageRequest>) {
  const writes: unknown[] = [];
  const reads = [read].flat();
  let failures = 0, refused = "";
  const page = await mountDatasetClient(t, { intercept: async (url, init, next) => {
    const path = new URL(url, "http://localhost").pathname;
    if (init.method === "POST" && path.endsWith(write)) {
      if (refused) throw Object.assign(new Error("write failed"), { callId: refused });
      const reply = await next();
      writes.push(reply);
      if (delay) await delay.wait();
      return reply;
    }
    const target = reads[failures];
    if (target && writes.length > failures && init.method !== "POST" && path.endsWith(target)) {
      failures++;
      throw Object.assign(new Error("read failed"), { callId });
    }
    return next();
  } });
  return { ...page, writes, failed: () => failures > 0 && page.ready(), refuse(id: string) { refused = id; } };
}

test("P1-68: save failure does not trap the user on back, switch, new or delete", { timeout: 45_000 }, async t => {
  let saves = 0, creates = 0, deletes = 0;
  const f = await mountDatasetClient(t, { intercept: async (url, init, next) => {
    if (init.method === "POST") {
      const path = new URL(url, "http://localhost").pathname;
      if (path.endsWith("/datasets")) creates++;
      if (path.endsWith("/delete")) deletes++;
      if (path.endsWith("/datasets/" + f.a.id)) {
        saves++;
        const message = f.words("dataset.error.too-large"), code = "actions.input_too_large", callId = "dataset-save-413";
        throw Object.assign(new Error(message), { code, status: 413, callId, body: { code, error: message, call_id: callId } });
      }
    }
    return next();
  } });
  const { find, ready, wait } = f;
  const title = find("title"), workspace = find("stage-workspace"), dialog = find("confirm");
  const answer = async (message: string, choice: "ok" | "cancel") => {
    await wait(() => dialog.open, message);
    assert.equal(dialog.querySelector("[data-confirm-text]")!.textContent, message);
    dialog.close(choice);
    await wait(ready, "dialog settled");
  };
  const discard = f.words("dataset.dialog.discard-confirm");
  for (const action of ["back", "switch", "new"]) {
    await f.open();
    const draft = "未保存标题 " + action;
    saves = 0;
    typeValue(title, draft);
    await wait(() => find("editor-status").dataset.mwState === "failed", "save failed");
    const leave = () => (action === "switch" ? f.entry(f.b.id)! : find(action)).click();
    leave();
    await answer(discard, "cancel");
    assert.deepEqual([workspace.hidden, title.value, saves, creates], [false, draft, 1, 0], "cancel " + action);
    leave();
    await answer(discard, "ok");
    assert.equal(saves, 1, action + " must not retry a failed save");
    assert.equal(workspace.hidden, action === "back");
    if (action !== "back") assert.equal(title.value, action === "switch" ? f.b.title : "");
    assert.equal(creates, action === "new" ? 1 : 0);
  }

  // Back itself triggers the first save. Cancelling leaves the failed draft available to delete.
  await f.open();
  saves = 0;
  const draft = "立即返回触发 413";
  typeValue(title, draft);
  find("back").click();
  await answer(discard, "cancel");
  assert.equal(saves, 1);
  assert.ok(find("note").querySelector('[data-molis-call-id="dataset-save-413"]'));
  find("delete").click();
  await answer(f.words("dataset.dialog.delete-confirm", { title: draft }), "ok");
  assert.deepEqual([saves, deletes, workspace.hidden, f.entry(f.a.id)], [1, 1, true, null]);
});

test("a CSV export reports the title and row count of the download when the table has changed elsewhere", { timeout: 45_000 }, async t => {
  const f = await mountDatasetClient(t);
  const { receipts } = f;
  await f.open();
  f.elsewhere(db => {
    db.update(f.a.id, { title: "报价表" });
    db.append(f.a.id, { rows: [{ cells: { 名称: "新内容" } }] });
  });
  f.find("export-csv").click();
  await f.wait(() => receipts.length === 1, "export receipt");
  assert.deepEqual(structuredClone(receipts[0]), { verb: "exported", title: "报价表", file: { name: "报价表.csv", format: f.words("dataset.export.csv-format", { count: 2 }) } });
});

test("unsubmitted CSV, column requests and version notes follow their table, including a late model reply", { timeout: 45_000 }, async t => {
  const replyHeld = holdPageRequest(t);
  const f = await mountDatasetClient(t, {
    modelAnswer: () => cogniaScriptedResponse({ name: "submit_answer", input: { name: "付款日期" } }),
    intercept: async (url, _init, next) => {
      const reply = await next();
      if (url.includes("/generate-ai-column")) await replyHeld.wait();
      return reply;
    },
  });
  const { find: field } = f;
  const fields = [field("csv"), field("ai-prompt"), field("version-note")];
  const values = () => fields.map(input => input.value);
  const type = (text: string[]) => fields.forEach((input, i) => typeValue(input, text[i]!));
  await f.open();
  type(["甲\n1", "付款时间", "甲的备注"]);
  field("generate-ai").click();
  await f.wait(replyHeld.waiting, "column generated");
  await f.open(f.b, () => field("title").value === f.b.title);
  assert.deepEqual(values(), ["", "", ""]);
  const draftB = ["乙\n2", "付款时间", "乙的备注"];
  type(draftB);
  replyHeld.release();
  await f.wait(f.ready, "AI response settled");
  assert.deepEqual(values(), draftB);
  await f.open();
  assert.deepEqual(values(), ["甲\n1", "", "甲的备注"]);
  assert.equal(f.readStored(f.a.id).columns.at(-1)!.name, "付款日期");
  field("back").click();
  await f.wait(() => field("stage-workspace").hidden, "back to list");
  await f.open(f.b);
  assert.deepEqual(values(), draftB);
  assert.deepEqual(f.readStored(f.b.id), f.b);
});

test("DPRV-04 a version note and a column queued during a save keep the words at each press", async t => {
  const f = await holdSave(t, "confirmed");
  await f.open();
  await f.history();
  typeValue(f.find("title"), "送货清单");
  await f.wait(f.first.waiting, "saving the title");
  const note = f.find("version-note"), name = f.find("ai-prompt");
  typeValue(note, "待发货");
  f.find("snapshot").click();
  typeValue(note, "下一版");
  typeValue(name, "送达日");
  f.find("generate").click();
  typeValue(name, "经办人");
  f.first.release();
  await f.wait(() => f.ready() && f.columns().length === 2, "column after snapshot");
  assert.deepEqual([f.bench.querySelector(".dataset-version-note")?.textContent, f.readStored(f.a.id).columns[1]?.name], ["待发货", "送达日"]);
  assert.deepEqual([note.value, name.value], ["下一版", "经办人"]);
});

test("DPRV-04 a version stays saved when its history refresh fails, and the next note stays in the editor", async t => {
  const snapshot = holdPageRequest(t);
  const f = await interruptRefresh(t, "/versions", "/versions", "history-read", snapshot);
  const { find, ready } = f;
  await f.open();
  await f.history();
  const input = find("version-note");
  typeValue(input, "初稿");
  find("snapshot").click();
  await f.wait(snapshot.waiting, "snapshot request");
  typeValue(input, "下一稿");
  snapshot.release();
  await f.wait(f.failed, "history read failed");
  assert.equal(input.value, "下一稿");
  assert.ok(find("note").querySelector('[data-molis-call-id="history-read"]'));
  assert.ok(find("note").textContent.startsWith(f.words("dataset.version.refresh-failed")));
  find("reload").click();
  await f.wait(ready, "reload");
  await f.history();
  assert.deepEqual(f.bench.querySelectorAll(".dataset-version-note").map(node => node.textContent), ["初稿"]);
  assert.equal(f.writes.length, 1);
  assert.equal(input.value, "下一稿");
  f.refuse("snapshot-write");
  find("snapshot").click();
  await f.wait(() => ready() && !!find("note").querySelector('[data-molis-call-id="snapshot-write"]'), "snapshot refused");
  assert.ok(!find("note").textContent.includes(f.words("dataset.version.refresh-failed")));
  assert.equal(input.value, "下一稿");
});

for (const failedRead of ["/datasets", "/rows", "/versions"]) {
  test("DPRV-04 creating a table survives a failure refreshing " + failedRead, async t => {
    const f = await interruptRefresh(t, "/datasets", failedRead, "new-table-read");
    f.find("new").click();
    await f.wait(f.failed, "new table refresh failed");
    const { dataset: { id } } = f.writes[0] as { dataset: DatasetTable };
    const created = f.receipts;
    assert.equal(f.readStored(id).title, "");
    assert.equal((created[0] as { object?: { id?: string } })?.object?.id, id);
    assert.equal(created.length, 1);
    assert.ok(f.bench.querySelector('[data-molis-call-id="new-table-read"]'));
    if (failedRead === "/datasets") {
      assert.equal(f.find("stage-workspace").hidden, false);
      assert.ok(f.find("note").hidden);
      f.bench.querySelector("[data-dataset-rows] .mw-empty > button")!.click();
      await f.wait(() => !!f.entry(id), "directory read again");
    } else {
      const message = f.bench.querySelector(failedRead === "/rows" ? "[data-dataset-open-error]" : "[data-dataset-note]")!;
      assert.ok(message.textContent.startsWith(f.words("dataset.create.refresh-failed")));
    }
    if (failedRead === "/rows") {
      f.entry(id)!.click();
      await f.wait(() => f.ready() && !f.find("stage-workspace").hidden, "open existing table");
    }
    assert.ok(f.bench.querySelector(`[data-dataset-id="${id}"][aria-selected="true"]`));
    assert.equal(f.writes.length, 1);
    assert.deepEqual(f.readStored(f.a.id), f.a);
  });
}

test("DPRV-04 checking a lost column receipt offline never repeats the committed addition", async t => {
  let writes = 0, checked = false;
  const f = await mountDatasetClient(t, { intercept: async (url, _init, next) => {
    const path = new URL(url, "http://localhost").pathname;
    if (path.endsWith("/generate-column") && ++writes === 1) {
      await next();
      throw Object.assign(new Error("no answer"), { recovery: "check_result" });
    }
    if (writes === 1 && path.endsWith("/rows")) {
      checked = true;
      throw new Error("offline");
    }
    return next();
  } });
  await f.open();
  const input = f.find("ai-prompt");
  input.value = "交货日期";
  f.find("generate").click();
  await f.wait(() => f.ready() && writes === 1, "lost column answer");
  const check = f.find("note").querySelector('[data-molis-failure-step="check_result"]');
  assert.ok(check, f.find("note").textContent);
  check.click();
  await f.wait(() => f.ready() && checked, "failed check");
  assert.equal(input.value, "交货日期");
  f.find("generate").click();
  await f.wait(() => f.ready() && writes === 2, "retry confirmed");
  assert.deepEqual(f.readStored(f.a.id).columns.map(column => column.name), ["名称", "交货日期"]);
  assert.deepEqual(f.columns().map(col => col.value), ["名称", "交货日期"]);
  assert.equal(input.value, "交货日期", "a read never clears unconfirmed text");
  f.find("generate").click();
  await f.wait(() => f.ready() && writes === 3, "new request after seeing the table");
  assert.equal(f.readStored(f.a.id).columns.length, 3);
  assert.equal(f.columns().length, 3);
});

test("DPRV-04 a confirmed column survives a failed read and a later directory failure stays in the list", async t => {
  const f = await interruptRefresh(t, "/generate-column", ["/rows", "/datasets"], "column-read");
  const { find, ready } = f;
  await f.open();
  const input = find("ai-prompt");
  input.value = "日期";
  find("generate").click();
  await f.wait(f.failed, "failed row read");
  assert.ok(find("note").textContent.startsWith(f.words("dataset.column.refresh-failed")));
  assert.ok(find("note").querySelector('[data-molis-call-id="column-read"]'));
  assert.equal(input.value, "");
  find("reload").click();
  await f.wait(() => ready() && f.columns().length === 2, "column visible");
  input.value = "负责人";
  find("generate").click();
  await f.wait(() => ready() && f.writes.length === 2, "column committed");
  assert.deepEqual(f.readStored(f.a.id).columns.map(column => column.name), ["名称", "日期", "负责人"]);
  assert.ok(find("note").hidden);
  assert.ok(find("rows").querySelector('[data-molis-call-id="column-read"]'));
});

test("DPRV-04 a restored row stays restored when the next read fails", async t => {
  let restores = 0, failed = false;
  const f = await mountDatasetClient(t, { intercept: async (url, init, next) => {
    if (init.method === "POST" && (init.body as { restore?: unknown }).restore) restores++;
    if (restores && !failed && new URL(url, "http://localhost").pathname.endsWith("/rows")) {
      failed = true;
      throw Object.assign(new Error("read failed"), { callId: "undo-read" });
    }
    return next();
  } });
  const { find } = f;
  await f.open();
  f.bench.querySelector("[data-row-remove]")!.click();
  await f.wait(() => f.saved() && !f.readStored(f.a.id).rows.length, "removed");
  f.toasts.at(-1)!.undo!();
  await f.wait(() => !!find("note").querySelector('[data-molis-call-id="undo-read"]'), "read failed");
  assert.ok(find("note").textContent.startsWith(f.words("dataset.undo.refresh-failed")));
  assert.deepEqual(toCsv(f.readStored(f.a.id)), toCsv(f.a));
  find("reload").click();
  await f.wait(() => f.ready() && f.bench.querySelector("[data-cell]")?.value === "A 原内容", "restored row visible");
  assert.equal(restores, 1);
});

test("DPRV-04 the directory can be read again after a successful pin or delete, without repeating either write", async t => {
  const writes: string[] = [];
  let readsFailed = 0;
  const f = await mountDatasetClient(t, { intercept: async (url, init, next) => {
    const path = new URL(url, "http://localhost").pathname;
    if (init.method === "POST") writes.push(path.split("/").at(-1)!);
    if (writes.length > readsFailed && path.endsWith("/datasets")) {
      readsFailed++;
      throw Object.assign(new Error("read failed"), { callId: "list-" + readsFailed });
    }
    return next();
  } });
  const { find, ready, receipts } = f;
  const retryList = async (n: number) => {
    await f.wait(() => ready() && readsFailed === n, "directory read failed");
    assert.ok(find("note").hidden && find("open-error").hidden);
    assert.ok(find("rows").querySelector(`[data-molis-call-id="list-${n}"]`));
    find("rows").querySelector(".mw-empty > button")!.click();
    await f.wait(() => !!find("rows").querySelector(`[data-dataset-id="${f.b.id}"]`), "directory read again");
  };
  await f.open();
  find("artifact").click();
  await retryList(1);
  assert.equal((receipts[0] as { verb: string }).verb, "versioned");
  assert.ok(find("rows").hasAttribute("data-has-fixed"));
  find("delete").click();
  await f.wait(() => find("confirm").open, "confirm delete");
  find("confirm").close("ok");
  await retryList(2);
  assert.ok(find("stage-workspace").hidden);
  assert.equal(find("rows").querySelector(`[data-dataset-id="${f.a.id}"]`), null);
  assert.throws(() => f.readStored(f.a.id), { code: "dataset.not_found" });
  assert.deepEqual(writes, ["pin", "delete"]);
});

test("creating a table keeps edits made while its first page loads", { timeout: 45_000 }, async t => {
  const page = holdPageRequest(t);
  let delay = false;
  const f = await mountDatasetClient(t, { intercept: async (url, _init, next) => {
    const reply = await next();
    if (delay && url.includes("/rows?")) { delay = false; await page.wait(); }
    return reply;
  } });
  const title = f.find("title");
  await f.open();
  delay = true;
  f.find("new").click();
  await f.wait(page.waiting, "first page loaded");
  typeValue(title, "表 A 的新标题");
  page.release();
  await f.wait(() => title.value === "" && f.ready(), "opened new table");
  assert.equal(f.readStored(f.a.id).title, "表 A 的新标题");
});

test("P1-91: Dataset client renders truncated AI reply via showFailure with its diagnostic callId", { timeout: 45_000 }, async t => {
  const raw = JSON.stringify({ name: "截止" });
  const f = await mountDatasetClient(t, { modelAnswer: () => truncatedReply(raw) });
  await f.open();
  const button = f.find("generate-ai"), note = f.find("note");
  assert.equal(button.disabled, false, "AI button is enabled when model service is configured");
  typeValue(f.find("ai-prompt"), "Project deadline");
  button.click();
  await f.wait(() => f.ready() && !note.hidden, "truncated AI error note");
  assert.ok(note.textContent.startsWith(f.words("common.error.model-output-truncated")), "uses platform truncated error text");
  assert.ok(note.querySelector("[data-molis-call-id]"), "preserves diagnostic callId button via showFailure");
  assert.equal(note.querySelector(".dataset-ai-reply")?.textContent, raw, "keeps full raw model reply visible");
  assert.deepEqual(f.readStored(f.a.id).columns, f.a.columns, "truncated reply adds no column");
});

test("F-plugins-rest-w2-13: a delayed autosave response after placement move does not resurrect the moved dataset", { timeout: 45_000 }, async t => {
  const f = await holdSave(t, "confirmed");
  await f.open();
  typeValue(f.find("title"), "移走前编辑");
  await f.wait(f.first.waiting, "save response in flight");
  const saving = f.saving(), workspace = f.find("stage-workspace");
  assert.ok(saving);
  f.move();
  assert.equal(workspace.hidden, true);
  f.first.release();
  await saving;
  assert.equal(workspace.hidden, true, "delayed autosave response must not reopen the moved dataset");
  assert.ok(!f.entry(f.a.id)?.classList.contains("is-selected"));
  await f.open(f.b);
  assert.equal(f.find("title").value, "表 B");
});

test("Dataset reads snapshots on demand, refreshes visible history and retries without showing the previous table", { timeout: 45_000 }, async t => {
  let attempts = 0;
  const f = await mountDatasetClient(t, { intercept: async (url, _init, next) => {
    if (url.includes("/versions") && ++attempts === 2) throw new Error("versions unavailable");
    return next();
  } });
  f.elsewhere(db => {
    db.saveVersion(f.a.id, "A 快照");
    db.saveVersion(f.b.id, "B 快照");
  });
  const idle = () => f.bench.getAttribute("aria-busy") === "false";
  const version = () => f.bench.querySelector(".dataset-version-note")?.textContent;
  const open = async (table: typeof f.a) => {
    f.bench.querySelector(`[data-dataset-id="${table.id}"]`)!.click();
    await f.wait(() => idle() && f.bench.querySelector("[data-dataset-title]")!.value === table.title, table.title);
    assert.equal(version(), undefined);
  };
  const history = () => f.bench.querySelector("[data-open-history]")!.click();
  await open(f.a);
  await f.refresh();
  assert.equal(attempts, 0);
  history();
  await f.wait(() => idle() && version() === "A 快照", "A has a snapshot");
  f.bench.querySelector("[data-panel-back]")!.click();
  await open(f.b);
  assert.equal(attempts, 1);
  history();
  await f.wait(() => idle() && attempts === 2, "B history unavailable");
  assert.equal(f.bench.querySelector("[data-version-preview]"), null);
  assert.equal(f.bench.querySelector("[data-dataset-note]")!.hidden, false);
  f.bench.querySelector("[data-panel-back]")!.click();
  history();
  await f.wait(() => idle() && version() === "B 快照", "opening again reads B's history");
  assert.equal(f.bench.querySelectorAll("[data-version-preview]").length, 1);
  f.elsewhere(db => db.saveVersion(f.b.id, "B 新快照"));
  await f.refresh();
  assert.equal(f.bench.querySelectorAll("[data-version-preview]").length, 2);
  assert.equal(version(), "B 新快照");
});

test("Dataset previews spreadsheet escapes exactly as imported, and restores a columnless draft with its title and description", { timeout: 45_000 }, async t => {
  const f = await mountDatasetClient(t);
  const find = (name: string) => f.bench.querySelector(`[data-dataset-${name}]`)!;
  const idle = () => f.bench.getAttribute("aria-busy") === "false";
  f.elsewhere(db => {
    db.update(f.a.id, { columns: [], rows: [], title: "初稿", description: "说明一" });
    db.saveVersion(f.a.id, "旧版");
    db.update(f.a.id, { title: "现稿", description: "说明二" });
  });
  f.bench.querySelector(`[data-dataset-id="${f.a.id}"]`)!.click();
  await f.wait(() => idle() && find("title").value === "现稿", "opened a draft");
  f.bench.querySelector("[data-open-history]")!.click();
  await f.wait(() => idle() && f.bench.querySelector("[data-version-preview]")!.checkVisibility(), "history visible");
  f.bench.querySelector("[data-version-preview]")!.click();
  find("rollback").click();
  await f.wait(() => idle() && find("title").value === "初稿", "rollback with no columns");
  const restored = () => idle() && find("title").value === "现稿" && find("description").value === "说明二" && f.readStored(f.a.id).columns.length === 0;
  f.toasts.at(-1)!.undo!();
  await f.wait(restored, "undo restores the columnless draft");
  find("paste-open").click();
  await f.wait(() => idle() && find("csv").checkVisibility(), "open CSV");
  const paste = find("csv");
  paste.value = "内容\n'=1+2\n'+44\n'-2.3e-4\n'@abc\n'普通文本";
  paste.dispatchEvent({ type: "input" });
  const rows = () => f.bench.querySelector(".dataset-preview")!.querySelectorAll("td").map(cell => cell.textContent);
  assert.deepEqual(rows(), ["'=1+2", "'+44", "'-2.3e-4", "'@abc", "'普通文本"]);
  const restore = find("restore-quotes");
  restore.checked = true;
  restore.dispatchEvent({ type: "input" });
  const shown = rows();
  assert.deepEqual(shown, ["=1+2", "'+44", "'-2.3e-4", "@abc", "'普通文本"]);
  assert.equal(f.readStored(f.a.id).columns.length, 0);
  find("import").click();
  await f.wait(() => idle() && f.readStored(f.a.id).rows.length === shown.length, "replacement imported");
  assert.deepEqual(f.readStored(f.a.id).rows.map(row => row.cells["col-1"]), shown);
  f.toasts.at(-1)!.undo!();
  await f.wait(restored, "initial import can be undone");
});

for (const acceptLanguage of ["zh", "en", "ja"] as const) {
  const words = pageTextForPacks(acceptLanguage, [shippedPagePack("dataset", acceptLanguage)]);
  test(`Dataset in ${acceptLanguage} reports imported rows for pasted CSV and files after the replacement succeeds`, { timeout: 45_000 }, async t => {
    const f = await mountDatasetClient(t, { acceptLanguage });
    const { find, ready } = f;
    const problem = f.bench.querySelector("[data-csv-problem]")!;
    const values = () => f.readStored(f.a.id).rows.map(row => Object.values(row.cells));
    await f.open();
    await f.preview("name\nLee\nKim");
    assert.deepEqual(values(), [["A 原内容"]]);
    find("import").click();
    await f.wait(() => ready() && f.toasts.length >= 1, "paste result");
    assert.deepEqual(values(), [["Lee"], ["Kim"]]);
    const pasteMsg = f.toasts.at(-1)!.text;
    assert.equal(pasteMsg, words("dataset.import.done", { count: 2 }));
    assert.ok(!pasteMsg.toLowerCase().includes({ zh: "文件", en: "file", ja: "ファイル" }[acceptLanguage]),
      "a paste does not claim the person imported a file");
    await f.openImport();
    f.file(async () => { throw new Error("fixture file unreadable"); });
    await f.wait(() => !problem.hidden, "file read error");
    assert.equal(problem.textContent, words("dataset.import.read-error"));
    f.file("name\nJo");
    await f.wait(() => find("csv").value === "name\nJo" && problem.hidden, "file preview");
    assert.deepEqual(values(), [["Lee"], ["Kim"]]);
    find("import").click();
    await f.wait(() => ready() && f.toasts.length >= 2, "file result");
    assert.deepEqual(values(), [["Jo"]]);
    const fileMsg = f.toasts.at(-1)!.text;
    assert.equal(fileMsg, words("dataset.import.done", { count: 1 }));
    if (acceptLanguage === "en") assert.ok(fileMsg.endsWith("1 row"));
    assert.equal(problem.hidden, true);
    const options = f.bench.querySelectorAll("[data-dataset-restore-quotes]");
    assert.equal(options.length, 2);
    const setRestore = () => {
      options[1]!.checked = true;
      options[1]!.dispatchEvent({ type: "input" });
      assert.equal(options[0]!.checked, true);
    };
    assert.ok(options.every(option => !option.checked));
    for (const [source, restore, title, cell] of [
      ["paste", false, "'=Total", "''@team"], ["paste", true, "=Total", "'@team"],
      ["file", true, "'=Total", "@team"], ["file", false, "''=Total", "'@team"],
    ] as const) {
      const before = f.toasts.length;
      await f.preview(source === "file" ? "''=Total\n'@team" : "'=Total\n''@team", source === "file");
      if (restore) setRestore();
      find("import").click();
      await f.wait(() => ready() && f.toasts.length === before + 1, "import via " + source);
      assert.deepEqual([f.readStored(f.a.id).columns[0]!.name, values()], [title, [[cell]]]);
      assert.ok(options.every(option => !option.checked));
    }
    setRestore();
    f.find("back").click();
    await f.wait(() => ready() && find("stage-workspace").hidden, "leave import options");
    assert.ok(options.every(option => !option.checked));
    assert.deepEqual(f.readStored(f.b.id), f.b, "another table is not replaced");
  });
  test("Dataset Undo in " + acceptLanguage + " keeps changes after import, including a write before the first refresh", { timeout: 45_000 }, async t => {
    let append: (() => void) | undefined;
    const f = await mountDatasetClient(t, {
      acceptLanguage,
      intercept: async (url, init, next) => {
        const result = await next();
        if (init.method === "POST" && new URL(url, "http://localhost").pathname.endsWith("/import-csv")) append?.();
        return result;
      },
    });
    const { find, ready } = f;
    await f.open();
    append = () => f.elsewhere(store => store.append(f.a.id, { rows: [{ cells: { Name: "Later" } }] }));
    await f.preview("Name\nFirst");
    find("import").click();
    await f.wait(() => ready() && f.toasts.length === 1, "import receipt");
    f.toasts[0]!.undo!();
    await f.wait(() => ready() && f.toasts.length === 2, "stale Undo");
    assert.equal(toCsv(f.readStored(f.a.id)), "Name\nFirst\nLater");
    assert.equal(f.toasts[0]!.text, words("dataset.import.done", { count: 1 }));
    assert.equal(f.toasts[1]!.text, words("dataset.undo.changed", { title: f.a.title }));

    append = undefined;
    await f.preview("Name\nSecond");
    find("import").click();
    await f.wait(() => ready() && f.toasts.length === 3, "second import receipt");
    const title = find("title");
    typeValue(title, "Edited after import");
    f.toasts[2]!.undo!();
    await f.wait(() => ready() && f.toasts.length === 4, "Undo after typing");
    const latest = f.readStored(f.a.id);
    assert.deepEqual([latest.title, toCsv(latest)], ["Edited after import", "Name\nSecond"]);
    assert.equal(f.toasts[3]!.text, words("dataset.undo.changed", { title: latest.title }));
  });
  test("DPRV-03 Dataset " + acceptLanguage + " keeps Undo for long names and explains skipped Undo with a long title", { timeout: 45_000 }, async t => {
    const f = await mountDatasetClient(t, { acceptLanguage });
    const prefix = "重要📋";
    const limit = prefix + "x".repeat(4000 - words("dataset.column.removed", { name: prefix }).length);
    const title = "📝".repeat(2001), csv = "项目," + limit + "," + limit + "y\n春季,300,200";
    f.elsewhere(db => { db.importCsv(f.a.id, csv); db.update(f.a.id, { title }); });
    const { ready, columns } = f;
    await f.open(f.a, () => ready() && columns().length === 3);
    for (const index of [1, 2]) {
      const original = columns()[index]!.value;
      assert.equal(words("dataset.column.removed", { name: original }).length, 3999 + index);
      f.removeColumn(index);
      await f.wait(() => f.readStored(f.a.id).columns.length === 2, "column removed");
      const { text, undo } = f.toasts.at(-1)!;
      assert.ok(text.length <= 4000, "the entire message and its Undo reach the workbench");
      assert.equal(text, index === 1 ? words("dataset.column.removed", { name: original }) : words("dataset.column.removed-at", { n: index + 1 }));
      undo!();
      await f.wait(() => columns().length === 3, "column restored");
      assert.equal(toCsv(f.readStored(f.a.id)), csv);
      assert.equal(columns()[index]!.value, original);
    }
    await f.preview("项目\n夏季");
    f.find("import").click();
    await f.wait(() => ready() && f.toasts.length === 3, "replacement");
    typeValue(f.find("title"), title + "a");
    f.toasts.at(-1)!.undo!();
    await f.wait(() => ready() && f.toasts.length === 4, "stale Undo");
    assert.equal(f.toasts.at(-1)!.text, words("dataset.undo.changed-table"));
    assert.equal(f.readStored(f.a.id).title, title + "a");
    assert.equal(toCsv(f.readStored(f.a.id)), "项目\n夏季");
  });
}

test("DPRV-03 an unanswered column request for a long title remains visible after switching tables", async t => {
  const request = holdPageRequest(t);
  const f = await mountDatasetClient(t, { intercept: async (url, init, next) => {
    const path = new URL(url, "http://localhost").pathname;
    if (path.endsWith("/generate-ai-column")) {
      await request.wait();
      throw new Error("reply lost");
    }
    const result = await next();
    if (init.method !== "POST" && path.endsWith("/datasets")) return { ...result as object, ai_available: true };
    return result;
  } });
  const title = "📄".repeat(2001);
  const { find } = f;
  const table = f.elsewhere(db => db.update(f.a.id, { title }));
  await f.open(table);
  find("ai-prompt").value = "日期";
  find("generate-ai").click();
  await f.wait(request.waiting, "model request");
  await f.open(f.b, () => find("title").value === f.b.title);
  request.release();
  await f.wait(() => f.toasts.length === 1, "check original table");
  assert.equal(f.toasts[0]!.text, f.words("dataset.ai.check-table"));
  assert.equal(f.readStored(f.a.id).title, title);
  assert.deepEqual(f.readStored(f.b.id), f.b);
});

for (const failedRead of ["/rows", "/datasets"]) {
  test("Dataset keeps the CSV receipt and Undo when a subsequent read fails at " + failedRead, { timeout: 45_000 }, async t => {
    const receipt = holdPageRequest(t);
    const f = await interruptRefresh(t, "/import-csv", failedRead, "dataset-refresh", receipt);
    const { find, ready } = f;
    await f.open();
    const paste = find("csv"), csv = "Name\nFirst";
    await f.preview(csv, failedRead === "/datasets");
    find("import").click();
    await f.wait(receipt.waiting, "CSV imported");
    assert.ok(f.bench.querySelector(".dataset-import")!.inert, "do not edit while replacing");
    receipt.release();
    await f.wait(f.failed, "read failure shown");
    assert.equal(toCsv(f.readStored(f.a.id)), csv);
    assert.equal(f.toasts.length, 1);
    assert.equal(f.toasts[0]!.text, f.words("dataset.import.done", { count: 1 }));
    assert.ok(f.bench.querySelector('[data-molis-call-id="dataset-refresh"]'));
    if (failedRead === "/rows") {
      assert.equal(find("stage-workspace").hidden, true, "do not edit the pre-import rows");
      await f.open(f.a, () => ready() && !find("stage-workspace").hidden);
    }
    assert.equal(paste.value, "");
    f.toasts[0]!.undo!();
    await f.wait(() => ready() && toCsv(f.readStored(f.a.id)) === toCsv(f.a), "undo exactly the confirmed import");
    assert.equal(f.writes.length, 1);
    assert.deepEqual(f.readStored(f.b.id), f.b);
  });
}

for (const operation of ["restore", "undo"]) {
  test("Dataset keeps the confirmed " + operation + " when reading rows fails", { timeout: 45_000 }, async t => {
    const f = await interruptRefresh(t, "/rollback", "/rows", "dataset-after-restore");
    const { find, ready } = f;
    await f.open();
    const csv = "Name\nFirst";
    await f.preview(csv);
    find("import").click();
    await f.wait(() => ready() && f.toasts.length === 1, "initial replacement");
    if (operation === "restore") {
      await f.history();
      f.bench.querySelector("[data-version-preview]")!.click();
      find("rollback").click();
    } else f.toasts[0]!.undo!();
    await f.wait(f.failed, "restore succeeded but refreshing failed");
    assert.equal(toCsv(f.readStored(f.a.id)), toCsv(f.a));
    assert.equal(f.writes.length, 1);
    assert.equal(f.toasts[1]?.text, f.words("dataset.version.rolled-back"));
    assert.ok(f.bench.querySelector('[data-molis-call-id="dataset-after-restore"]'));
    assert.equal(find("stage-workspace").hidden, true);
    if (operation === "restore") {
      f.toasts[1]!.undo!();
      await f.wait(() => ready() && f.writes.length === 2, "undo the confirmed restore");
      assert.equal(toCsv(f.readStored(f.a.id)), csv);
    } else assert.equal(f.toasts[1]!.undo, undefined);
    assert.deepEqual(f.readStored(f.b.id), f.b);
  });
}

test("changing the CSV preview before a queued replacement keeps the new draft and leaves the table alone", { timeout: 45_000 }, async t => {
  const writing = holdPageRequest(t);
  const f = await mountDatasetClient(t, { intercept: async (url, init, next) => {
    if (init.method === "POST" && new URL(url, "http://localhost").pathname.endsWith("/versions")) await writing.wait();
    return next();
  } });
  const { find, ready } = f;
  await f.open();
  await f.preview("'=Total\n''@team");
  find("snapshot").click();
  await f.wait(writing.waiting, "snapshot request");
  const paste = find("csv"), check = find("restore-quotes");
  check.checked = true;
  check.dispatchEvent({ type: "input" });
  find("import").click();
  typeValue(paste, "Name\n'=Other");
  writing.release();
  await f.wait(ready, "queued import retired");
  assert.equal(toCsv(f.readStored(f.a.id)), toCsv(f.a));
  assert.equal(paste.value, "Name\n'=Other");
  check.checked = false;
  check.dispatchEvent({ type: "input" });
  find("import").click();
  await f.wait(() => ready() && f.toasts.length === 1, "replace the reviewed preview");
  assert.equal(toCsv(f.readStored(f.a.id)), "Name\n'=Other");
});

test("W2-18-DATASET-01/02: a file preview can be cancelled, keeps intervening writes for undo and respects placement invalidation during import", { timeout: 45_000 }, async t => {
  const csv = "名称,说明\n导入行,来自真实文件";
  const read = holdPageRequest(t), response = holdPageRequest(t), moved = holdPageRequest(t), opening = holdPageRequest(t);
  let slowTable = "";
  const imports: string[] = [];
  const f = await mountDatasetClient(t, { intercept: async (url, init, next) => {
    const path = new URL(url, "http://localhost").pathname;
    if (slowTable && path.endsWith("/" + slowTable + "/rows")) await opening.wait();
    if (init.method !== "POST" || !path.endsWith("/import-csv")) return next();
    imports.push(path);
    const result = await next();
    await (imports.length === 1 ? response : moved).wait();
    return result;
  } });
  const { ready, find, wait } = f;
  const description = find("description"), workspace = find("stage-workspace");
  const values = () => f.readStored(f.a.id).rows.map(row => Object.values(row.cells));
  await f.open();
  let reads = 0;
  slowTable = f.b.id;
  const changing = f.open(f.b);
  await wait(opening.waiting, "B is loading while A is editable");
  const choose = f.pickFile();
  opening.release();
  await changing;
  choose(async () => { reads++; return Buffer.from(csv); });
  await f.open(f.a);
  assert.deepEqual(f.readStored(f.b.id), f.b, "A's file cannot replace B");
  assert.equal(reads, 0, "a file picked for A stays unread after switching");
  assert.equal(imports.length, 0);
  assert.deepEqual(f.readStored(f.a.id), f.a);
  const problem = f.bench.querySelector("[data-csv-problem]")!;
  await f.openImport();
  f.file(async () => { reads++; return Buffer.from("82b182f182c982bf82cd", "hex"); });
  await wait(() => reads === 1 && !problem.hidden, "unknown encoding settles");
  assert.equal(problem.textContent, f.words("dataset.import.encoding"));
  assert.equal(imports.length, 0);
  assert.deepEqual(values(), [["A 原内容"]]);
  const back = () => f.bench.querySelector("[data-panel-back]")!.click();
  back();
  typeValue(description, "保留我的说明");
  await f.openImport();
  f.file(async () => { reads++; throw new Error("fixture file unreadable"); });
  await wait(() => reads === 2 && !problem.hidden, "failed read settles");
  assert.equal(problem.textContent, f.words("dataset.import.read-error"));
  assert.equal(description.value, "保留我的说明");
  assert.equal(imports.length, 0);
  f.file(async () => { await read.wait(); return Buffer.from(csv); });
  await wait(read.waiting, "reading file");
  assert.ok(!workspace.inert);
  back();
  await f.openImport();
  const paste = find("csv");
  typeValue(paste, "Name\nUntouched");
  read.release();
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(paste.value, "Name\nUntouched");
  assert.equal(imports.length, 0);
  f.file(csv);
  await wait(() => paste.value === csv && !f.bench.querySelector(".dataset-preview")!.hidden, "file preview");
  f.elsewhere(db => db.importCsv(f.a.id, "名称\n其他客户端内容"));
  assert.deepEqual(values(), [["其他客户端内容"]]);
  assert.equal(imports.length, 0);
  find("import").click();
  await wait(response.waiting, "first import committed");
  assert.deepEqual(f.bench.querySelectorAll("[data-dataset-kept]").map(box => box.inert), [true, true]);
  f.bench.dispatchEvent({ type: "molis-work:select-item", detail: { itemId: null, directory: true } });
  assert.equal(workspace.hidden, false);
  response.release();
  await wait(() => ready() && workspace.hidden, "back waits for the confirmed import");
  assert.deepEqual(values(), [["导入行", "来自真实文件"]]);
  assert.equal(f.readStored(f.a.id).description, "保留我的说明");
  assert.deepEqual(f.readStored(f.b.id), f.b);
  assert.equal(imports.length, 1);
  assert.ok(imports[0]!.endsWith('/datasets/' + f.a.id + '/import-csv'));
  f.toasts.at(-1)!.undo!();
  await wait(() => values()[0]?.[0] === "其他客户端内容", "one press has the replaced table back");
  assert.deepEqual(values(), [["其他客户端内容"]]);

  await f.open(f.a, () => ready() && !workspace.hidden);
  await f.preview(csv, true);
  find("import").click();
  await wait(moved.waiting, "second import committed");
  f.move();
  assert.equal(workspace.hidden, true);
  moved.release();
  await wait(ready, "held response finishes");
  assert.equal(workspace.hidden, true, "editor invalidation during import response must not reopen stale table");
  assert.deepEqual(f.readStored(f.b.id), f.b);
});

test("DPRV-05 the pager follows the rows for the filter in the field", async t => {
  const result = holdPageRequest(t);
  const f = await mountDatasetClient(t, { intercept: async (url, _init, next) => {
    const answer = await next();
    if (new URL(url, "http://localhost").searchParams.get("query") === "North") await result.wait();
    return answer;
  } });
  f.elsewhere(db => db.importCsv(f.a.id, "City\nNorth" + "\nSouth".repeat(50)));
  const cells = () => f.cells().map(node => node.value);
  const field = f.find("filter"), next = f.find("next"), prev = f.find("previous");
  const type = (value: string) => typeValue(field, value);
  await f.open(f.a, () => cells().length === 50 && !next.disabled);
  type("North");
  await f.wait(result.waiting, "filter result in transit");
  next.click();
  const blocked = next.disabled;
  result.release();
  await f.wait(() => cells().length === 1, "one visible row");
  assert.deepEqual([field.value, cells(), blocked], ["North", ["North"], true]);
  type("");
  await f.wait(() => cells().length === 50 && !next.disabled, "original rows");
  next.click();
  await f.wait(() => cells().length === 1 && !prev.disabled, "next page");
  assert.deepEqual(cells(), ["South"]);
  assert.equal(f.find("note").hidden, true);
  type("N");
  assert.equal(prev.disabled, true);
  type("");
  assert.equal(prev.disabled, false);
  prev.click();
  await f.wait(() => cells().length === 50, "first page again");
  assert.equal(cells()[0], "North");
});

for (const [count, index] of [[2, 1], [2, 0], [1, 0]] as const) {
  test(`DPRV-06 undo column ${index + 1} of ${count} keeps the row typed just before deletion`, async t => {
    const f = await mountDatasetClient(t);
    const original = f.elsewhere(db => db.importCsv(f.a.id, count === 2 ? "Name,Note\nFirst,Remember" : "Name\nFirst"));
    const column = original.columns[index]!.id;
    const { rows } = f;
    await f.open(f.a, () => f.ready() && rows().length === 1);
    f.elsewhere(db => db.edit(f.a.id, { read_version: original.version, rows: [{ id: original.rows[0]!.id, cells: { [column]: "别处填入" } }] }));
    f.find("add-row").click();
    const row = rows()[1]!, values = ["Second", "New note\n第二行"].slice(0, count);
    row.querySelectorAll("[data-cell]").forEach((cell, i) => typeValue(cell, values[i]!));
    f.removeColumn(index);
    await f.wait(() => f.saved() && f.readStored(f.a.id).columns.length === count - 1, "row and deletion saved together");
    const removed = f.readStored(f.a.id);
    assert.deepEqual(removed.rows.map(item => item.id), [original.rows[0]!.id, row.dataset.rowId]);
    f.toasts.at(-1)!.undo!();
    await f.wait(() => f.columns().length === count, "undo shown");
    const restored = f.readStored(f.a.id);
    assert.deepEqual(restored.columns.map(item => item.id), original.columns.map(item => item.id));
    assert.equal(restored.rows[0]!.cells[column], "别处填入");
    assert.deepEqual(restored.columns.map(item => restored.rows[1]!.cells[item.id]), values);
    assert.deepEqual(f.cells(1).map(cell => cell.value), values);
  });
}

/** Lose or delay the reply to one save, and count actual updates separately from read-only checks. */
async function holdSave(t: test.TestContext, outcome: "lost" | "unsent" | "confirmed", failCheck = false) {
  const first = holdPageRequest(t);
  let saves = 0, checks = 0, restores = 0;
  const f = await mountDatasetClient(t, { intercept: async (url, init, next) => {
    const path = new URL(url, "http://localhost").pathname;
    if (init.method === "POST" && path.endsWith("/datasets/" + f.a.id)) {
      if ((init.body as { restore?: unknown }).restore) restores++;
      if (++saves > 1) return next();
      const reply = outcome === "unsent" ? null : await next();
      await first.wait();
      if (outcome === "confirmed") return reply;
      throw Object.assign(new Error("no answer"), { recovery: "check_result" });
    }
    if (path.endsWith("/plugin-page-actions") && ++checks === 1 && failCheck) {
      throw Object.assign(new Error("check offline"), { callId: "dataset-read" });
    }
    return next();
  } });
  return { ...f, first, saves: () => saves, checks: () => checks, restores: () => restores };
}

for (const [remove, receipt] of [["column", "confirmed"], ["row", "confirmed"], ["column", "lost"], [null, "lost"]] as const) {
  test(`DPRV-06 ${remove ? "undo a " + remove : "keep editing"} after reverting or clearing cells during a save with a ${receipt} receipt`, async t => {
    const f = await holdSave(t, receipt);
    const original = f.elsewhere(db => db.importCsv(f.a.id, "Name,Note\nFirst,Remember"));
    const { rows } = f;
    const note = (index: number) => f.cells(index)[1]!;
    await f.open(f.a, () => f.ready() && rows().length === 1);
    f.find("add-row").click();
    typeValue(rows()[1]!.querySelector("[data-cell]")!, "Second");
    const names = () => [f.find("title"), f.find("description"), f.columns()[1]!];
    const rename = ([title, description, column]: string[]) => {
      typeValue(f.find("title"), title!);
      typeValue(f.find("description"), description!);
      f.nameColumn(1, column!);
    };
    if (!remove) rename(["Editing", "Editing", "Editing"]);
    typeValue(note(0), "Changed");
    typeValue(note(1), "To clear");
    await f.wait(f.first.waiting, "first save held");
    assert.equal(toCsv(f.readStored(f.a.id)), `Name,${remove ? "Note" : "Editing"}\nFirst,Changed\nSecond,To clear`);
    typeValue(note(0), "Remember");
    typeValue(note(1), "");
    if (!remove) {
      const fields = [original.title, original.description, "Note"];
      rename(fields);
      const name = original.columns[0]!.id;
      f.elsewhere(db => db.edit(f.a.id, { read_version: original.version, rows: [{ id: original.rows[0]!.id, cells: { [name]: "Elsewhere" } }] }));
      assert.equal(toCsv(f.readStored(f.a.id)), "Name,Editing\nElsewhere,Changed\nSecond,To clear");
      f.first.release();
      await f.wait(f.saved, "saving the latest edits");
      const stored = f.readStored(f.a.id);
      assert.equal(toCsv(stored), "Name,Note\nElsewhere,Remember\nSecond,");
      assert.deepEqual([stored.title, stored.description], fields.slice(0, 2));
      const checkEditor = () => {
        assert.deepEqual(names().map(field => field.value), fields);
        assert.deepEqual(f.cells().map(el => el.value), ["Elsewhere", "Remember", "Second", ""]);
      };
      checkEditor();
      await f.open(f.b);
      await f.open();
      checkEditor();
      return;
    }
    if (remove === "column") f.removeColumn(1);
    else f.rows()[1]!.querySelector("[data-row-remove]")!.click();
    f.toasts.at(-1)!.undo!();
    f.first.release();
    await f.wait(() => f.restores() === 1 && f.cells().length === 4, "undo after save");
    assert.equal(toCsv(f.readStored(f.a.id)), "Name,Note\nFirst,Remember\nSecond,");
    assert.deepEqual([note(0).value, note(1).value], ["Remember", ""]);
  });
}

for (const removed of ["column", "row"] as const) {
  test(`DPRV-06 checking an edit after another window removed its ${removed} keeps the draft without restoring deleted content`, async t => {
    const f = await holdSave(t, removed === "column" ? "unsent" : "lost");
    const table = f.elsewhere(db => db.importCsv(f.a.id, "City,Note\nNorth,Old\nWest,Keep"));
    const cells = () => f.cells(0).map(el => el.value);
    await f.open();
    typeValue(f.cells(0)[1]!, "Draft");
    await f.wait(f.first.waiting, "first save held");
    const before = f.readStored(table.id);
    assert.equal(before.rows[0]!.cells[table.columns[1]!.id], removed === "column" ? "Old" : "Draft");
    const restore = f.removeElsewhere(before, removed === "column" ? { column: 1 } : { row: 0 });
    const stored = f.readStored(table.id);
    assert.equal(toCsv(stored), removed === "column" ? "City\nNorth\nWest" : "City,Note\nWest,Keep");
    f.first.release();
    await f.wait(() => !!f.check(), "save check offered");
    f.check()!.click();
    await f.saving();
    assert.deepEqual(f.readStored(table.id), stored);
    assert.deepEqual(cells(), ["North", "Draft"]);
    assert.deepEqual([f.saved(), f.saves(), f.checks()], [false, 1, 1]);
    assert.ok(f.find("note").textContent.includes(f.words("dataset.error.changed-before-save")));
    f.find("reload").click();
    await f.wait(() => f.find("confirm").open, "ask before discarding the draft");
    f.find("confirm").close("cancel");
    await f.wait(f.ready, "keep the draft");
    assert.deepEqual(cells(), ["North", "Draft"]);
    restore();
    f.check()!.click();
    await f.wait(f.saved, "the other window undid its deletion");
    assert.equal(f.find("note").hidden, true);
    assert.equal(f.saves(), removed === "column" ? 2 : 1);
    assert.deepEqual(cells(), ["North", "Draft"]);
    assert.equal(toCsv(f.readStored(table.id)), "City,Note\nNorth,Draft\nWest,Keep");
  });
}

for (const [edit, expected] of [
  ["cell", "名称\nDraft"],
  ["deleted row", "名称\nDraft"],
  ["column name", "Draft\nA 原内容"],
  ["new row", "City,Note\nNorth,Old\nSouth,Draft"],
]) {
  test(`DPRV-06 keep the whole edit on deletion before the first save: ${edit}`, async t => {
    const f = await mountDatasetClient(t);
    const table = edit === "new row" ? f.elsewhere(db => db.importCsv(f.a.id, "City,Note\nNorth,Old")) : f.a;
    const field = () => (edit === "column name" ? f.columns() : f.cells()).at(-1);
    await f.open();
    if (edit === "new row") {
      f.find("add-row").click();
      typeValue(f.cells(1)[0]!, "South");
      typeValue(field()!, "Draft");
    }
    const restore = f.removeElsewhere(table, edit === "deleted row" ? { row: 0 } : { column: table.columns.length - 1 });
    const stored = f.readStored(table.id);
    typeValue(f.find("title"), "Updated");
    if (edit === "column name") f.nameColumn(table.columns.length - 1, "Draft");
    else if (edit !== "new row") typeValue(field()!, "Draft");
    await f.wait(() => !!f.saving(), "first save");
    await f.saving();
    assert.deepEqual(f.readStored(table.id), stored, "the title and version did not change either");
    assert.deepEqual([f.saved(), f.find("title").value, field()?.value], [false, "Updated", "Draft"]);
    assert.ok(f.find("note").textContent.includes(f.words("dataset.error.changed-before-save")));
    restore();
    f.check()!.click();
    await f.wait(f.saved, "save after restore");
    const saved = f.readStored(table.id);
    assert.deepEqual([saved.title, toCsv(saved)], ["Updated", expected]);
  });
}

for (const added of ["row", "column"]) for (const receipt of ["after another edit", "unsent", "confirmed"]) {
  test(`DPRV-06 keep typing in a new ${added}: ${receipt}`, async t => {
    const f = await holdSave(t, receipt === "unsent" ? "unsent" : "confirmed");
    const { id } = f.a, { cells } = f;
    const csv = (value: string) => added === "column" ? `名称,Note\nA 原内容,${value}` : `名称\nA 原内容\n${value}`;
    await f.open();
    if (receipt === "after another edit") f.elsewhere(db => db.update(id, { description: "Elsewhere" }));
    if (added === "column") f.nameColumn(1, "Note");
    else f.find("add-row").click();
    typeValue(cells()[1]!, "甲");
    await f.wait(f.first.waiting, "first save held");
    const first = f.readStored(id);
    assert.equal(toCsv(first), receipt === "unsent" ? "名称\nA 原内容" : csv("甲"));
    const restore = receipt === "unsent" ? null : f.removeElsewhere(first, added === "column" ? { column: 1 } : { row: 1 });
    const stored = f.readStored(id);
    assert.equal(toCsv(stored), "名称\nA 原内容");
    typeValue(cells()[1]!, "乙");
    f.first.release();
    await f.saving();
    if (restore) {
      assert.deepEqual(f.readStored(id), stored);
      assert.deepEqual(cells().map(cell => cell.value), ["A 原内容", "乙"]);
      assert.deepEqual([f.saved(), f.saves(), f.checks()], [false, 1, 1]);
      assert.ok(f.find("note").textContent.includes(f.words("dataset.error.changed-before-save")));
      restore();
      f.check()!.click();
    }
    await f.wait(f.saved, "stored the later edit");
    assert.equal(f.saves(), 2);
    const saved = f.readStored(id);
    assert.equal(saved.description, stored.description);
    assert.equal(toCsv(saved), csv("乙"));
    assert.equal(cells()[1]!.value, "乙");
  });
}

for (const change of ["saved", "delete", "revert", "confirmed"] as const) {
  test(`DPRV-06 save when the row leaves the filter: ${change}`, async t => {
    const f = await holdSave(t, change === "delete" ? "unsent" : change === "confirmed" ? "confirmed" : "lost", change === "saved" || change === "confirmed");
    const table = f.elsewhere(db => db.importCsv(f.a.id, "City,Note\nNorth,Old" + "\nWest,Stay".repeat(7)));
    const [city, note] = table.columns.map(item => item.id) as [string, string], row = table.rows[0]!;
    const otherEdit = (cells: Record<string, string>) => f.elsewhere(db => db.edit(table.id, {
      read_version: table.version, rows: [{ id: row.id, cells }] }));
    await f.open();
    typeValue(f.find("filter"), "North");
    await f.wait(() => f.rows().length === 1, "filtered row");
    const cells = () => f.bench.querySelectorAll(`[data-row-id="${row.id}"] [data-cell]`);
    if (change === "confirmed") otherEdit({ [note]: "New" });
    if (change === "delete") f.bench.querySelector("[data-row-remove]")!.click();
    else typeValue(cells()[0]!, "South");
    await f.wait(f.first.waiting, "first save held");
    if (change === "confirmed") typeValue(cells()[0]!, "North");
    else otherEdit({ ...(change === "delete" ? { [city]: "South" } : {}), [note]: "New" });
    f.first.release();
    await f.saving();
    if (change === "saved") {
      f.check()!.click();
      await f.saving();
    }
    if (change === "saved" || change === "confirmed") {
      assert.equal(f.saves(), 1);
      assert.equal(f.checks(), 1);
      assert.equal(cells()[0]!.value, change === "saved" ? "South" : "North");
      assert.ok(f.find("note").querySelector('[data-molis-call-id="dataset-read"]'));
      assert.equal(f.check()!.textContent, f.words("dataset.save.check"));
      const status = f.words(change === "saved" ? "dataset.save.unconfirmed" : "dataset.save.refresh-failed");
      assert.ok(f.find("editor-status").textContent.startsWith(status));
    }
    if (change === "revert") typeValue(cells()[0]!, "North");
    else f.check()!.click();
    await f.wait(f.saved, "save confirmed");
    assert.equal(f.find("note").querySelector('[data-molis-call-id="dataset-read"]'), null);
    const expected = change === "delete" ? [] : [change === "saved" ? "South" : "North", "New"];
    const stored = f.readStored(table.id);
    assert.deepEqual(stored.rows.filter(item => item.id === row.id).flatMap(item => Object.values(item.cells)), expected);
    assert.deepEqual(cells().map(item => item.value), change === "saved" ? [] : expected);
    assert.equal(f.saves(), change === "saved" ? 1 : 2);
    assert.deepEqual(stored.rows.slice(expected.length ? 1 : 0), table.rows.slice(1));
    await f.open(f.b);
    await f.open();
    assert.deepEqual(cells().map(item => item.value), expected);
  });
}

test("DPRV-06 a confirmed save with no later edits needs only a refresh when reading fails", async t => {
  const f = await holdSave(t, "confirmed", true);
  await f.open();
  f.elsewhere(db => db.update(f.a.id, { description: "Elsewhere" }));
  typeValue(f.find("title"), "First");
  await f.wait(f.first.waiting, "first save held");
  f.first.release();
  await f.saving();
  assert.ok(f.saved() && !f.check());
  assert.ok(f.find("note").textContent.startsWith(f.words("dataset.save.refresh-failed")));
  assert.ok(f.find("note").querySelector('[data-molis-call-id="dataset-read"]'));
  assert.equal(f.readStored(f.a.id).title, "First");
  f.elsewhere(db => db.update(f.a.id, { title: "Later", rows: [] }));
  typeValue(f.find("description"), "New");
  await f.wait(f.saved, "only the new description saved");
  const stored = f.readStored(f.a.id);
  assert.deepEqual([f.saves(), f.checks(), stored.title, stored.description], [2, 2, "Later", "New"]);
  assert.deepEqual([f.find("title").value, f.find("note").hidden], ["Later", true]);
  assert.deepEqual([stored.rows, f.rows()], [[], []], "an unrelated deletion stands");
});

async function openWithSharedRowAndColumnId(t: test.TestContext) {
  const f = await mountDatasetClient(t);
  const { elsewhere } = f;
  const table = elsewhere(store => store.update(f.a.id, {
    columns: [{ id: "same", name: "Name", type: "text" }, { id: "other", name: "Notes", type: "text" }],
    rows: Array.from({ length: 51 }, (_, i) => ({ id: i ? "r" + i : "same", cells: { same: "Name " + i, other: "Notes " + i } })),
  }));
  await f.open(table, () => f.ready() && f.rows().length === 50);
  const changeRow = () => elsewhere(store => store.edit(table.id, { read_version: table.version, rows: [{ id: "same", cells: { other: "Concurrent" } }] }));
  return { ...f, changeRow, read: () => f.readStored(table.id) };
}

test("a column rename keeps a concurrent edit in the row with the same id", async t => {
  const f = await openWithSharedRowAndColumnId(t);
  f.changeRow();
  f.nameColumn(0, "Updated");
  await f.wait(() => f.saved() && f.read().columns[0]?.name === "Updated", "column rename");
  assert.equal(f.read().rows[0]!.cells.other, "Concurrent");
  assert.equal(f.bench.querySelector('[data-cell][data-column-id="other"]')!.value, "Concurrent");
});

test("Undo restores even the off-page cells of a column with the same id as a row", async t => {
  const f = await openWithSharedRowAndColumnId(t);
  f.removeColumn(0);
  await f.wait(() => f.saved() && f.read().columns.length === 1, "column removed");
  f.toasts.at(-1)!.undo!();
  await f.wait(() => f.columns().length === 2 && f.read().columns.length === 2, "column restored");
  assert.equal(f.read().rows[50]!.cells.same, "Name 50");
});

test("Undo restores the actual row removed even when a column has the same id", async t => {
  const f = await openWithSharedRowAndColumnId(t);
  f.changeRow();
  f.bench.querySelector("[data-row-remove]")!.click();
  await f.wait(() => f.saved() && f.read().rows.length === 50, "row removed");
  f.toasts.at(-1)!.undo!();
  await f.wait(() => Boolean(f.bench.querySelector('[data-row-id="same"]')) && f.read().rows.length === 51, "row restored");
  assert.equal(f.read().rows[0]!.id, "same");
  assert.equal(f.read().rows[0]!.cells.other, "Concurrent");
});

/** Hold the first read after a save. A second device may have sent it with different item versions. */
async function holdRefresh(t: test.TestContext, remote?: Pick<DatasetRow, "added_at_version" | "changed_at_version">) {
  const refresh = holdPageRequest(t);
  const saves: Omit<DatasetEdit, "id">[] = [];
  const f = await mountDatasetClient(t, { intercept: async (url, init, next) => {
    const path = new URL(url, "http://localhost").pathname;
    if (init.method === "POST" && path.endsWith("/datasets/" + f.a.id)) saves.push(init.body as typeof saves[number]);
    const answer = await next();
    if (!saves.length || refresh.waiting() || !path.endsWith("/plugin-page-actions")) return answer;
    await refresh.wait();
    if (!remote) return answer;
    const reply = answer as { dataset: DatasetTable; items: DatasetRow[] };
    return { ...reply, dataset: { ...reply.dataset, columns: reply.dataset.columns.map(column => ({ ...column, ...remote })) },
      items: reply.items.map(row => ({ ...row, ...remote })) };
  } });
  return { f, refresh, saves };
}

test("DPRV-02 a save in flight keeps incoming cells and columns while a person edits another cell and removes a column", { timeout: 45_000 }, async t => {
  const { f, refresh, saves } = await holdRefresh(t, { added_at_version: 1, changed_at_version: 1 });
  const before = f.elsewhere(db => db.importCsv(f.a.id, "姓名,日期,备注\nMoon,周二,待定"));
  const [name, day, note] = before.columns.map(column => column.id) as [string, string, string];
  const row = before.rows[0]!;
  await f.open(f.a, () => f.ready() && f.cells().length === 3);
  f.elsewhere(db => db.update(f.a.id, { columns: [...before.columns, { id: "city", name: "地点" }],
    rows: [{ id: row.id, cells: { ...row.cells, [name]: "May", city: "东京" } }] }));
  const noteCell = f.bench.querySelector(`[data-cell][data-column-id="${note}"]`)!;
  typeValue(f.find("title"), "排班");
  typeValue(noteCell, "已确认");
  await f.wait(refresh.waiting, "second writer's rows are in transit");
  typeValue(noteCell, "待定");
  typeValue(f.bench.querySelector(`[data-cell][data-column-id="${day}"]`)!, "周三");
  f.removeColumn(2);
  refresh.release();
  await f.wait(() => saves.length >= 2 && f.saved(), "second save");
  assert.equal(toCsv(f.readStored(f.a.id)), "姓名,日期,地点\nMay,周三,东京");
  assert.deepEqual(f.cells().map(node => node.value), ["May", "周三", "东京"]);
  assert.deepEqual(structuredClone(saves[1]!.removed_columns), [note]);
  assert.deepEqual(structuredClone(saves[1]!.edited_cells), [{ row_id: row.id, column_id: day }]);
  f.toasts.at(-1)!.undo!();
  await f.wait(() => f.columns().length === 4, "undo during a concurrent refresh");
  assert.equal(toCsv(f.readStored(f.a.id)), "姓名,日期,备注,地点\nMay,周三,待定,东京");
});

test("123-2: a save that finds another writer's change takes away only the row the person removed, never one that moved up onto the page", { timeout: 45_000 }, async t => {
  const { f, refresh, saves } = await holdRefresh(t);
  const table = f.elsewhere(store => store.importCsv(f.a.id, "名称\n" + Array.from({ length: 60 }, (_, i) => `第 ${i + 1} 行`).join("\n")));
  const column = table.columns[0]!.id;
  await f.open(table, () => f.ready() && f.rows().length === 50);
  f.elsewhere(store => store.edit(table.id, { read_version: table.version, rows: [{ id: table.rows[55]!.id, cells: { [column]: "别处改的" } }] }));
  f.rows()[0]!.querySelector("[data-row-remove]")!.click();
  await f.wait(refresh.waiting, "concurrent rows in transit");
  typeValue(f.rows()[3]!.querySelector("[data-cell]")!, "边存边改");
  refresh.release();
  await f.wait(() => saves.length >= 2 && f.saved(), "the second save");
  assert.deepEqual(f.readStored(table.id).rows.map(row => row.cells[column]), table.rows.slice(1).map((row, i) => i === 3 ? "边存边改" : i === 54 ? "别处改的" : row.cells[column]));
  assert.deepEqual(saves.flatMap(save => save.removed_rows ?? []), [table.rows[0]!.id]);
  assert.equal(f.rows().at(-1)!.dataset.rowId, table.rows[50]!.id, "the row that moved up is on the page");
  assert.match(f.find("range").textContent, /59/u, "the pager counts what is there now");
});

test("P1-21①: Dataset discard-new 409 clears data-stage-new and delete closes editor even if data-stage-new clears mid-flight", { timeout: 45_000 }, async t => {
  let clearedDuringDelete = false, beforeOpen: "edit" | "snapshot" | undefined;
  const f = await mountDatasetClient(t, {
    intercept: async (url, init, next) => {
      const result = await next();
      const path = new URL(url, "http://localhost").pathname;
      if (beforeOpen && init.method === "POST" && path.endsWith("/datasets")) {
        const { dataset } = result as { dataset: DatasetTable };
        f.elsewhere(db => {
          if (beforeOpen === "snapshot") db.saveVersion(dataset.id, "协作者的快照");
          else db.edit(dataset.id, { read_version: dataset.version, title: "协作者已编辑" });
        });
      }
      if (init.method === "POST" && path.endsWith("/delete")) {
        clearedDuringDelete = true;
        f.bench.removeAttribute("data-stage-new");
      }
      return result;
    },
  });
  const workspace = f.find("stage-workspace"), dialog = f.find("confirm");
  const create = async (other?: typeof beforeOpen) => {
    beforeOpen = other;
    const count = f.receipts.length;
    f.find("new").click();
    await f.wait(() => f.ready() && !workspace.hidden && f.receipts.length > count, "new table opens");
    assert.equal(f.bench.hasAttribute("data-stage-new"), !other);
    return (f.receipts.at(-1) as { object: { id: string } }).object.id;
  };
  const confirm = async (action: MiniElement) => {
    action.click();
    await f.wait(() => dialog.open, "confirm discard");
    dialog.close("ok");
    await f.wait(f.ready, "discard settles");
  };
  const discard = () => confirm(f.bench.querySelector("[data-dataset-delete][data-stage-discard-new]")!);
  const first = await create();
  f.elsewhere(db => db.edit(first, { read_version: db.get(first).version, title: "别处修改后的新表" }));
  await discard();
  await f.wait(() => !f.find("note").hidden, "conflict reported");
  assert.equal(f.bench.hasAttribute("data-stage-new"), false);
  assert.equal(workspace.hidden, false);
  assert.equal(f.readStored(first).title, "别处修改后的新表");

  f.find("back").click();
  await f.wait(() => workspace.hidden || dialog.open, "back to list");
  assert.equal(dialog.open, false, "a refused discard is not an unsaved edit");
  const second = await create();
  await discard();
  await f.wait(() => f.ready() && workspace.hidden, "delete closes editor even if the stage flag changed");
  assert.ok(clearedDuringDelete);
  assert.equal(f.entry(second), null);
  assert.equal(f.readStored(await create("edit")).title, "协作者已编辑");
  await create("snapshot");
});
