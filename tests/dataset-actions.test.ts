import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
// QEA-26: Dataset public actions, availability and actual stored data after migration to the shared binder.
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import vm from "node:vm";
import { pageClientScript } from "./fixtures/page-client-script.js";
import { ActionError, bindActionClient, LOCAL_PERSON_ACTOR_ID, type ActionCallContext, type ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import { UI_HOST_CLIENT_CODES } from "@molis-ai/molis-work-contracts/platform/ui";
import { createUiFailureView, createUiRequest } from "@molis-ai/molis-work-ui-host";
import { createDatasetActionHandlers, datasetActions as actions, datasetManifest, DATASET_ACTION_PERMISSIONS, parseCsv, toCsv, DATASET_PLUGIN_ID } from "@molis-ai/molis-work-plugin-dataset";
import { ownerLineId } from "@molis-ai/molis-work-module-artifacts";
import { openAssetBlobStore } from "@molis-ai/molis-work-storage";
import { datasetContent, type DatasetRow, type DatasetRowsPage, type DatasetTable } from "@molis-ai/molis-work-plugin-dataset/contract";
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
import { recordingTextModel } from "./fixtures/recording-text-model.js";
import { partitionInstallation } from "./fixtures/home-runtime.js";
import { setServiceSwitch } from "./fixtures/runtime-grants.js";
import { cogniaScriptedResponse } from "./fixtures/cognia-model-response.js";
import { typedActionClient } from "./fixtures/typed-actions.js";

async function fixture(t: test.TestContext, completeText: HostCompleteText | null = null) {
  const { home, host, createProject } = await openTestHome(t, { host: {
    completeText: completeText && (async (data, options) => options?.structured?.name === "knowledge_card" ? organizedCard : completeText(data, options)),
  }, catalogPolicy: true });
  const { reference: ref } = await createProject("Dataset actions", [builtinPluginUuid("dataset")]);
  const caller: ActionCallContext = { actor_id: "owner", project_id: ref.project_id, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: DATASET_ACTION_PERMISSIONS };
  const client = typedActionClient(host.actionClient(ref)), bound = bindActionClient(client, () => caller);
  const invoke = (key: keyof typeof actions, args: object = {}): Promise<any> => bound.invoke(actions[key] as never, args as never);
  return { home, host, ref, caller, client, bound, invoke };
}

test("untitled tables keep their identity across pages and take their display name from the open UI", async t => {
  const home = await mkdtemp(join(tmpdir(), "dataset-untitled-"));
  const store = openDatasetStore(home, "a");
  t.after(async () => { store.close(); await rm(home, { recursive: true, force: true }); });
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
  const home = await mkdtemp(join(tmpdir(), "dataset-pages-"));
  const store = openDatasetStore(home, "a");
  t.after(async () => { store.close(); await rm(home, { recursive: true, force: true }); });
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

for (const mode of ["missing", "failure", "empty", "cancel", "edit", "delete", "success"] as const) test(`Dataset explicit AI ${mode} preserves current data and permissions`, async t => {
  const entered = Promise.withResolvers<void>(), released = Promise.withResolvers<void>(); let calls = 0;
  const f = await fixture(t, mode === "missing" ? null : async (prompt, options) => {
    calls++;
    assert.equal(options?.structured?.name, "column_name");
    assert.equal(prompt, "计划截止日期");
    assert.equal(options?.text_materials, undefined);
    if (mode === "failure") throw new Error("Fixture failure");
    if (mode === "empty") return JSON.stringify({ name: " " });
    if (mode !== "success") { entered.resolve(); await released.promise; }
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
    assert.equal(added.columns.at(-1)!.name, "截止日期");
    assert.equal(calls, 1);
    assert.deepEqual((await f.bound.invoke(actions.get, { id: dataset.id })).dataset, added);
    return;
  }
  const rejection = mode === "edit" ? Promise.resolve() : assert.rejects(pending, mode === "missing" ? { code: "actions.model_required", recovery: "open_model_settings" }
    : mode === "failure" ? modelRequestFailed : mode === "empty" ? emptyColumnName
    : mode === "cancel" ? { name: "AbortError" } : { code: "dataset.not_found", text_key: "dataset.error.not-found" });
  if (mode === "edit") {
    // B-D1: the column name is paid for; a table edited while the model answered still gets it, on its latest version.
    await entered.promise;
    const edited = (await f.bound.invoke(actions.update, { id: dataset.id, title: "Concurrent edit" })).dataset;
    released.resolve();
    const resolved = await pending;
    assert.ok("dataset" in resolved);
    const done = resolved.dataset;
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

test("B-D2: an AI column name of any length is the model's answer and is added; an empty one adds nothing", async t => {
  let reply = JSON.stringify({ name: "🟢".repeat(81) });
  const f = await fixture(t, async () => reply);
  const { dataset } = await f.bound.invoke(actions.create, {});
  const addedResult = await f.bound.invoke(actions.generateAi, { id: dataset.id, prompt: "状态灯" });
  assert.ok("dataset" in addedResult);
  const added = addedResult.dataset;
  assert.equal(added.columns.at(-1)!.name, "🟢".repeat(81));
  reply = JSON.stringify({ name: " " });
  await assert.rejects(f.bound.invoke(actions.generateAi, { id: dataset.id, prompt: "状态灯" }), emptyColumnName);
  assert.equal((await f.bound.invoke(actions.get, { id: dataset.id })).dataset.columns.length, 1);
});

function cut(text: string): Response {
  const events = [
    { type: "message_start", message: { id: "cut", type: "message", role: "assistant", model: "fixture-model", content: [], usage: { input_tokens: 20, output_tokens: 0 } } },
    { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
    { type: "content_block_delta", index: 0, delta: { type: "text_delta", text } },
    { type: "content_block_stop", index: 0 },
    { type: "message_delta", delta: { stop_reason: "max_tokens" }, usage: { output_tokens: 10 } },
    { type: "message_stop" },
  ];
  return new Response(events.map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(""),
    { headers: { "content-type": "text/event-stream" } });
}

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
  const { bound, requests, dataset } = await modelTable(t, () => stop === "max_tokens" ? cut(raw) : raw);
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

test("P1-91: Dataset surfaces truncated: true and refuses to add a column when a max_tokens reply is valid JSON", async t => {
  const raw = JSON.stringify({ name: "截止" });
  const home = await mkdtemp(join(tmpdir(), "dataset-truncated-"));
  const store = openDatasetStore(home, "a");
  t.after(async () => { store.close(); await rm(home, { recursive: true, force: true }); });
  const created = store.create({ title: "Project" });
  let writes = 0;
  const generateAi = createDatasetActionHandlers({
    read: run => run(store),
    write: async run => { writes++; return run(store); },
    modelAvailability: () => ({ available: true }),
    complete: async () => ({ text: raw, value: { name: "截止" }, truncated: true }),
  }).find(binding => binding.capability_id === actions.generateAi.capability_id)!;
  const caller = {
    actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "a", audience: "user",
    principal: { kind: "human", entry: "workbench" }, permissions: DATASET_ACTION_PERMISSIONS,
    beforeEffect: async () => {},
  } as ActionCallContext & { beforeEffect(): Promise<void> };
  await assert.rejects(() => Promise.resolve(generateAi.handle(caller as never, { id: created.id, prompt: "Project deadline" })), (error: unknown) => {
    assert.ok(error instanceof ActionError);
    assert.equal(error.code, "dataset.invalid");
    assert.equal(error.text_key, "common.error.model-output-truncated");
    assert.deepEqual(error.details, { truncated: true, text: raw });
    return true;
  });
  assert.equal(writes, 0);
  assert.deepEqual(store.get(created.id), created);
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
  assert.ok("dataset" in namedResult);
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
  assert.ok("dataset" in jaResult);
  assert.equal(jaResult.dataset.columns.at(-1)!.name, "締切日");
});

test("B-D2: a table received from a workflow keeps its whole title", async t => {
  const home = await mkdtemp(join(tmpdir(), "dataset-receive-")), store = openDatasetStore(home, "a");
  t.after(async () => { store.close(); await rm(home, { recursive: true, force: true }); });
  const received = store.receiveCsv("b-d2", "表" + "🟢".repeat(80), "列\n值");
  assert.equal(received.title, "表" + "🟢".repeat(80));
});

test("F-plugins-rest-w2-08: Dataset CSV import route accepts valid 1-2 MB CSV payloads over HTTP without 413", async t => {
  const importRoute = datasetManifest.routes?.find(route => route.route_id === "dataset.import");
  assert.ok((importRoute?.max_body_bytes ?? 0) >= 4_000_000, "dataset.import max_body_bytes covers 2M-char CSV JSON bodies");
  const { createProject, web } = await openTestHome(t, { host: { completeText: null }, catalogPolicy: true });
  const project = await createProject("Dataset large import", [builtinPluginUuid("dataset")]);
  const base = `/projects/${encodeURIComponent(project.project_id)}/api/plugins/2c190cf4-acdf-4090-b805-ddfbc6327da3/datasets`;
  const created = await web.post<{ dataset: { id: string; version: number } }>(base, { title: "大表" });
  const filler = "a".repeat(1_000);
  const csv = "col\n" + Array.from({ length: 1_400 }, () => filler).join("\n");
  assert.ok(Buffer.byteLength(csv) > 1_000_000 && Buffer.byteLength(csv) < 2_000_000);
  const imported = await web.post<{ dataset: { rows: unknown[] } }>(`${base}/${encodeURIComponent(created.dataset.id)}/import-csv`, {
    csv,
  });
  assert.equal(imported.dataset.rows.length, 1_400);
});

test("B2-G5-M1: a CSV that fits the import is taken however long its table, and one cell of it is saved on its own", async t => {
  const { createProject, web } = await openTestHome(t, { host: { completeText: null }, catalogPolicy: true });
  const project = await createProject("Dataset oversize import", [builtinPluginUuid("dataset")]);
  const base = `/projects/${encodeURIComponent(project.project_id)}/api/plugins/2c190cf4-acdf-4090-b805-ddfbc6327da3/datasets`;
  const created = await web.post<{ dataset: { id: string; version: number } }>(base, { title: "大表", columns: [{ name: "原列" }], rows: [{ cells: {} }] });
  // A CSV of about 3.3 MB with short cells: with an id on every row and cell the whole table is about 9.7 MB, more than one request takes.
  const cell = "x".repeat(10), path = `${base}/${encodeURIComponent(created.dataset.id)}`;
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

const DATASET_VOID = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"]);
const kebab = (name: string) => name.replace(/[A-Z]/gu, c => "-" + c.toLowerCase());
const decodeHtml = (text: string) => text.replace(/&lt;/gu, "<").replace(/&gt;/gu, ">").replace(/&quot;/gu, '"').replace(/&#39;/gu, "'").replace(/&amp;/gu, "&");

function splitSelectorTop(input: string, sep: string): string[] {
  const parts: string[] = [];
  let depth = 0, quote = "", start = 0;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i]!;
    if (quote) { if (ch === quote) quote = ""; continue; }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === "(" || ch === "[") depth++;
    else if (ch === ")" || ch === "]") depth--;
    else if (depth === 0 && ch === sep) { parts.push(input.slice(start, i).trim()); start = i + 1; }
  }
  parts.push(input.slice(start).trim());
  return parts.filter(Boolean);
}

function datasetMatchSimple(el: DatasetDomNode, simple: string): boolean {
  let rest = simple.trim();
  while (rest) {
    if (rest.startsWith(":not(")) {
      let depth = 0, end = -1;
      for (let i = 4; i < rest.length; i++) {
        if (rest[i] === "(") depth++;
        else if (rest[i] === ")") { depth--; if (depth === 0) { end = i; break; } }
      }
      if (datasetMatchSelector(el, rest.slice(5, end))) return false;
      rest = rest.slice(end + 1);
    } else if (rest.startsWith("[")) {
      const end = rest.indexOf("]"), expr = rest.slice(1, end), eq = expr.indexOf("=");
      if (eq < 0) { if (!el.hasAttribute(expr.trim())) return false; }
      else {
        const key = expr.slice(0, eq).trim();
        let val = expr.slice(eq + 1).trim();
        if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) val = val.slice(1, -1);
        if (el.getAttribute(key) !== val) return false;
      }
      rest = rest.slice(end + 1);
    } else if (rest.startsWith(".")) {
      const m = /^\.([a-zA-Z0-9_-]+)/u.exec(rest)!;
      if (!el.classList.contains(m[1]!)) return false;
      rest = rest.slice(m[0].length);
    } else if (rest.startsWith("#")) {
      const m = /^#([a-zA-Z0-9_-]+)/u.exec(rest)!;
      if (el.getAttribute("id") !== m[1]) return false;
      rest = rest.slice(m[0].length);
    } else if (rest.startsWith("*")) { rest = rest.slice(1); }
    else {
      const m = /^([a-zA-Z0-9_-]+)/u.exec(rest);
      if (!m || el.tagName !== m[1]!.toUpperCase()) return false;
      rest = rest.slice(m[0].length);
    }
  }
  return true;
}

function datasetMatchSelector(el: DatasetDomNode, selector: string): boolean {
  for (const branch of splitSelectorTop(selector, ",")) {
    const tokens: Array<{ rel: " " | ">"; part: string }> = [];
    let cur = "", rel: " " | ">" = " ", depth = 0, quote = "";
    for (let i = 0; i < branch.length; i++) {
      const ch = branch[i]!;
      if (quote) { cur += ch; if (ch === quote) quote = ""; continue; }
      if (ch === '"' || ch === "'") { quote = ch; cur += ch; continue; }
      if (ch === "(" || ch === "[") { depth++; cur += ch; continue; }
      if (ch === ")" || ch === "]") { depth--; cur += ch; continue; }
      if (depth === 0 && (ch === " " || ch === ">")) {
        if (cur) { tokens.push({ rel, part: cur }); cur = ""; rel = " "; }
        if (ch === ">") rel = ">";
        continue;
      }
      cur += ch;
    }
    if (cur) tokens.push({ rel, part: cur });
    const check = (node: DatasetDomNode, idx: number): boolean => {
      if (!datasetMatchSimple(node, tokens[idx]!.part)) return false;
      if (idx === 0) return true;
      if (tokens[idx]!.rel === ">") return node.parentElement ? check(node.parentElement, idx - 1) : false;
      for (let up = node.parentElement; up; up = up.parentElement) if (check(up, idx - 1)) return true;
      return false;
    };
    if (tokens.length && check(el, tokens.length - 1)) return true;
  }
  return false;
}

class DatasetDomNode {
  readonly tagName: string;
  parentNode: DatasetDomNode | null = null;
  readonly childNodes: DatasetDomNode[] = [];
  readonly attrs = new Map<string, string>();
  readonly listeners = new Map<string, Array<(event: Record<string, unknown>) => void>>();
  value = "";
  checked = false;
  type = "";
  href = "";
  title = "";
  rows = 1;
  colSpan = 1;
  scrollTop = 0;
  offsetWidth = 100;
  inert = false;
  open = false;
  returnValue = "";
  files: Array<{ size: number; arrayBuffer: () => Promise<ArrayBuffer> }> | null = null;
  private _text = "";
  readonly dataset: Record<string, string>;
  readonly classList = {
    add: (...names: string[]) => {
      const set = new Set(this.className.split(/\s+/u).filter(Boolean));
      for (const n of names) if (n) set.add(n);
      this.className = [...set].join(" ");
    },
    remove: (...names: string[]) => {
      const set = new Set(this.className.split(/\s+/u).filter(Boolean));
      for (const n of names) set.delete(n);
      this.className = [...set].join(" ");
    },
    toggle: (name: string, force?: boolean) => {
      const next = force ?? !this.classList.contains(name);
      if (next) this.classList.add(name); else this.classList.remove(name);
      return next;
    },
    contains: (name: string) => this.className.split(/\s+/u).includes(name),
  };

  constructor(tag: string) {
    this.tagName = tag.toUpperCase();
    this.dataset = new Proxy<Record<string, string>>({}, {
      get: (_t, prop) => typeof prop === "string" ? this.attrs.get("data-" + kebab(prop)) : undefined,
      set: (_t, prop, val) => { if (typeof prop === "string") this.setAttribute("data-" + kebab(prop), String(val)); return true; },
      deleteProperty: (_t, prop) => { if (typeof prop === "string") this.removeAttribute("data-" + kebab(prop)); return true; },
    });
  }
  get parentElement(): DatasetDomNode | null { return this.parentNode && !this.parentNode.tagName.startsWith("#") ? this.parentNode : null; }
  get isConnected(): boolean { return this.tagName === "BODY" || Boolean(this.parentNode?.isConnected); }
  get children(): DatasetDomNode[] { return this.childNodes.filter(c => !c.tagName.startsWith("#")); }
  get className(): string { return this.attrs.get("class") ?? ""; }
  set className(v: string) { this.attrs.set("class", v); }
  get hidden(): boolean { return this.attrs.has("hidden"); }
  set hidden(v: boolean) { if (v) this.setAttribute("hidden", ""); else this.removeAttribute("hidden"); }
  get disabled(): boolean { return this.attrs.has("disabled"); }
  set disabled(v: boolean) { if (v) this.setAttribute("disabled", ""); else this.removeAttribute("disabled"); }
  get textContent(): string {
    if (this.tagName === "#TEXT") return this._text;
    return this.childNodes.length ? this.childNodes.map(c => c.textContent).join("") : this._text;
  }
  set textContent(v: string) {
    for (const c of this.childNodes) c.parentNode = null;
    this.childNodes.length = 0;
    this._text = "";
    const text = String(v ?? "");
    if (text) {
      const node = new DatasetDomNode("#TEXT");
      node._text = text;
      node.parentNode = this;
      this.childNodes.push(node);
    }
  }
  get innerHTML(): string { return ""; }
  set innerHTML(html: string) { this.replaceChildren(...parseDatasetHtml(html)); }
  setAttribute(name: string, value: string) {
    this.attrs.set(name.toLowerCase(), String(value));
    if (name === "value") this.value = String(value);
  }
  getAttribute(name: string): string | null { return this.attrs.get(name.toLowerCase()) ?? null; }
  hasAttribute(name: string): boolean { return this.attrs.has(name.toLowerCase()); }
  removeAttribute(name: string) { this.attrs.delete(name.toLowerCase()); }
  toggleAttribute(name: string, force?: boolean): boolean {
    const next = force ?? !this.hasAttribute(name);
    if (next) this.setAttribute(name, ""); else this.removeAttribute(name);
    return next;
  }
  append(...nodes: Array<DatasetDomNode | string>) {
    for (const raw of nodes) {
      if (typeof raw === "string") {
        const text = new DatasetDomNode("#TEXT"); text._text = raw; text.parentNode = this; this.childNodes.push(text);
      } else {
        raw.remove(); raw.parentNode = this; this.childNodes.push(raw);
      }
    }
  }
  replaceChildren(...nodes: Array<DatasetDomNode | string>) {
    for (const c of this.childNodes) c.parentNode = null;
    this.childNodes.length = 0; this._text = "";
    this.append(...nodes);
  }
  remove() {
    if (!this.parentNode) return;
    const idx = this.parentNode.childNodes.indexOf(this);
    if (idx >= 0) this.parentNode.childNodes.splice(idx, 1);
    this.parentNode = null;
  }
  scrollIntoView() {}
  contains(node: DatasetDomNode | null): boolean {
    for (let at = node; at; at = at.parentNode) if (at === this) return true;
    return false;
  }
  focus() {}
  showModal() { this.open = true; }
  close(value?: string) {
    if (value !== undefined) this.returnValue = value;
    this.open = false;
    this.dispatchEvent({ type: "close", target: this });
  }
  matches(selector: string): boolean { return datasetMatchSelector(this, selector); }
  closest(selector: string): DatasetDomNode | null {
    for (let cur: DatasetDomNode | null = this; cur; cur = cur.parentElement) if (cur.matches(selector)) return cur;
    return null;
  }
  querySelectorAll(selector: string): DatasetDomNode[] {
    const found: DatasetDomNode[] = [];
    const walk = (n: DatasetDomNode) => { for (const c of n.children) { if (c.matches(selector)) found.push(c); walk(c); } };
    walk(this);
    return found;
  }
  querySelector(selector: string): DatasetDomNode | null { return this.querySelectorAll(selector)[0] ?? null; }
  addEventListener(type: string, listener: (e: Record<string, unknown>) => void, options?: { signal?: AbortSignal }) {
    if (options?.signal?.aborted) return;
    this.listeners.set(type, [...this.listeners.get(type) ?? [], listener]);
    options?.signal?.addEventListener("abort", () => this.removeEventListener(type, listener), { once: true });
  }
  removeEventListener(type: string, listener: (e: Record<string, unknown>) => void) {
    this.listeners.set(type, (this.listeners.get(type) ?? []).filter(l => l !== listener));
  }
  dispatchEvent(event: { type: string; detail?: unknown; target?: DatasetDomNode; preventDefault?: () => void }) {
    const target = event.target ?? this;
    for (let cur: DatasetDomNode | null = this; cur; cur = cur.parentElement) {
      for (const l of [...cur.listeners.get(event.type) ?? []]) l({ preventDefault() {}, ...event, target, currentTarget: cur });
    }
    return true;
  }
  click() { if (!this.disabled && !this.inert) this.dispatchEvent({ type: "click", target: this }); }
}

function parseDatasetHtml(html: string): DatasetDomNode[] {
  const root = new DatasetDomNode("#FRAGMENT"), stack = [root];
  const token = /<!--[\s\S]*?-->|<\/([a-zA-Z0-9-]+)\s*>|<([a-zA-Z0-9-]+)((?:\s+[^\s=/>]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s/>]+))?)*)\s*(\/?)>|([^<]+)/gu;
  for (const m of html.matchAll(token)) {
    const parent = stack.at(-1)!;
    if (m[1]) {
      const closing = m[1].toUpperCase();
      for (let i = stack.length - 1; i > 0; i--) if (stack[i]!.tagName === closing) { stack.length = i; break; }
    } else if (m[2]) {
      const tag = m[2].toLowerCase(), el = new DatasetDomNode(tag);
      for (const attr of (m[3] ?? "").matchAll(/([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s/>]+)))?/gu)) {
        el.setAttribute(attr[1]!, decodeHtml(attr[2] ?? attr[3] ?? attr[4] ?? ""));
      }
      parent.append(el);
      if (!m[4] && !DATASET_VOID.has(tag)) stack.push(el);
    } else if (m[5]) parent.append(decodeHtml(m[5]));
  }
  return root.childNodes;
}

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
  const project = await testHome.createProject("Dataset client state", [builtinPluginUuid("dataset")]);
  const store = openDatasetStore(testHome.home, project.project_id);
  const a = store.importCsv(store.create({ title: "表 A" }).id, "名称\nA 原内容");
  const b = store.importCsv(store.create({ title: "表 B" }).id, "名称\nB 原内容");
  store.close();
  const readStored = (id: string) => {
    const db = openDatasetStore(testHome.home, project.project_id);
    try { return db.get(id)!; } finally { db.close(); }
  };

  const body = new DatasetDomNode("body");
  const bench = new DatasetDomNode("section");
  body.append(bench);

  const winListeners = new Map<string, Array<(e: Record<string, unknown>) => void>>();
  const docListeners = new Map<string, Array<(e: Record<string, unknown>) => void>>();
  const addTarget = (map: Map<string, Array<(e: Record<string, unknown>) => void>>) => ({
    addEventListener(type: string, listener: (e: Record<string, unknown>) => void, opts?: { signal?: AbortSignal }) {
      if (opts?.signal?.aborted) return;
      map.set(type, [...map.get(type) ?? [], listener]);
      opts?.signal?.addEventListener("abort", () => map.set(type, (map.get(type) ?? []).filter(l => l !== listener)), { once: true });
    },
    dispatchEvent(event: { type: string; detail?: unknown }) {
      for (const l of [...map.get(event.type) ?? []]) l(event);
      return true;
    },
  });
  const winTarget = addTarget(winListeners), docTarget = addTarget(docListeners);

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
  const uiRequest = createUiRequest({
    fetch: (url, init) => authedFetch(url, init as RequestInit),
    origin: testHome.origin,
    token: () => testHome.controlToken,
    newKey: () => `k-${Date.now()}-${Math.random()}`,
    readText,
  }, UI_HOST_CLIENT_CODES);
  // The page's helper is the request call with the shared failure view on it.
  const view = createUiFailureView({ createElement: tag => new DatasetDomNode(tag) as never, copy: async () => {}, readText,
    setTimeout: (run, ms) => setTimeout(run, ms), clearTimeout: id => clearTimeout(id as ReturnType<typeof setTimeout>) });
  const molisWorkRequest = Object.assign(
    async (url: string, init: Record<string, unknown> = {}) => {
      const run = () => uiRequest(url, init as never);
      return options.intercept ? options.intercept(url, init, run) : run();
    },
    uiRequest, { text: view.text, show: view.show, toast: view.toast },
  );

  const fakeDocument = {
    body, documentElement: { lang: locale }, activeElement: null,
    createElement: (tag: string) => new DatasetDomNode(tag),
    createTextNode: (text: string) => Object.assign(new DatasetDomNode("#TEXT"), { textContent: text }),
    querySelector: (sel: string) => body.querySelector(sel),
    querySelectorAll: (sel: string) => body.querySelectorAll(sel),
    ...docTarget,
  };
  const timers = new Map<number, () => void>();
  let timerSeq = 0;
  const fakeWindow: Record<string, unknown> = {
    document: fakeDocument,
    ...winTarget,
    molisWorkRequest,
    // The platform's save line, without its timers: it says what the page's own write came to.
    molisAutosave: (_line: unknown, save: () => Promise<unknown>, { onStateChange }: { onStateChange(state: string): void }) => ({
      markDirty: () => onStateChange("dirty"),
      dispose() {},
      flush: () => save().then(() => onStateChange("saved"), () => onStateChange("error")),
    }),
    CustomEvent: class { constructor(public type: string, init?: { detail?: unknown }) { this.detail = init?.detail; } detail: unknown; },
    Event: class { constructor(public type: string) {} },
    CSS: { escape: (v: string) => v },
    Option: class extends DatasetDomNode { constructor(text = "", value = text) { super("option"); this.textContent = text; this.value = value; } },
    URL, URLSearchParams, AbortController, AbortSignal, DOMException, TextEncoder, Blob, crypto: globalThis.crypto,
    Promise, Map, Set, JSON, Error, Object, Array, String, Number, Boolean, Math, Date,
    // Keep autosave debounce fast without any >=500ms sleep.
    setTimeout: (fn: () => void, ms?: number) => {
      const id = ++timerSeq;
      const run = () => { if (timers.delete(id)) fn(); };
      timers.set(id, run);
      globalThis.setTimeout(run, Math.min(ms ?? 0, 10));
      return id;
    },
    clearTimeout: (id: number) => { timers.delete(id); },
    queueMicrotask, TextDecoder,
  };
  fakeWindow.window = fakeWindow;
  fakeWindow.globalThis = fakeWindow;
  const ctx = vm.createContext(fakeWindow);
  vm.runInContext(pageTextScriptForPacks(locale, packs), ctx);
  const toasts: Array<{ text: string; undo?: () => void }> = [];
  const drafts = new Map<string, string>();
  const factory = vm.runInContext(pageClientScript("dataset"), ctx) as (host: unknown) => void;
  const prefix = `/projects/${encodeURIComponent(project.project_id)}/api/plugins/${DATASET_PLUGIN_ID}`;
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
    pluginRoute: (path: string) => prefix + path,
    route: (path: string) => path,
    readRefusal: () => null,
    showToast: (text: string, options?: { undo?: () => void }) => { toasts.push({ text, ...(options?.undo ? { undo: options.undo } : {}) }); },
    // The platform's box, without its looks: the answer is how it closes, after the work that goes with OK.
    confirmBox: (dialog: DatasetDomNode, ok: DatasetDomNode, run?: () => Promise<unknown>) => new Promise<boolean>(resolve => {
      const closed = async () => { dialog.removeEventListener("close", closed); const yes = dialog.returnValue === (ok.getAttribute("value") ?? "ok"); if (yes) await run?.(); resolve(yes); };
      dialog.returnValue = "cancel";
      dialog.addEventListener("close", closed);
      dialog.showModal();
    }),
    download: async () => true,
    onRefresh: () => () => undefined,
    mountPluginClient: () => ({
      get alive() { return alive; },
      signal: life.signal,
      fetch: (url: string, init?: RequestInit) => authedFetch(url, init),
      assertCurrent(sig?: AbortSignal) { if (!alive || sig?.aborted) throw new DOMException("Aborted", "AbortError"); },
      own(fn: () => void) { cleanups.push(fn); return fn; },
    }),
  });

  const wait = async (predicate: () => boolean, what: string) => {
    for (let i = 0; i < 400; i++) {
      if (predicate()) return;
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    assert.ok(predicate(), `timed out waiting for ${what}`);
  };
  await wait(() => Boolean(bench.querySelector(`[data-dataset-id="${a.id}"]`)), "initial dataset list");
  return { testHome, project, prefix, bench, a, b, readStored, wait, winTarget, docTarget, toasts };
}

test("P1-68: save failure does not trap the user on back, switch, new or delete", { timeout: 45_000 }, async t => {
  const zhWords = pageTextForPacks("zh", chinesePagePacks("dataset"));
  let failSave = false;
  const savePosts: string[] = [];
  const createPosts: string[] = [];
  const deletePosts: string[] = [];
  let targetId = "";
  const f = await mountDatasetClient(t, {
    intercept: async (url, init, next) => {
      const path = new URL(url, "http://localhost").pathname;
      if (init.method === "POST" && path.endsWith("/datasets")) createPosts.push(path);
      if (init.method === "POST" && targetId && path.endsWith(`/datasets/${targetId}`)) {
        savePosts.push(path);
        if (failSave) {
          throw Object.assign(new Error(zhWords("dataset.error.too-large")), {
            code: "actions.input_too_large", status: 413, callId: "dataset-save-413",
            body: { code: "actions.input_too_large", error: zhWords("dataset.error.too-large"), call_id: "dataset-save-413" },
          });
        }
      }
      if (init.method === "POST" && path.endsWith("/delete")) deletePosts.push(path);
      return next();
    },
  });
  targetId = f.a.id;

  const titleInput = f.bench.querySelector("[data-dataset-title]")!;
  const workspace = f.bench.querySelector("[data-dataset-stage-workspace]")!;
  const confirmBox = f.bench.querySelector("[data-dataset-confirm]")!;
  const confirmText = () => confirmBox.querySelector("[data-confirm-text]")!.textContent;
  const note = f.bench.querySelector("[data-dataset-note]")!;
  const statusEl = f.bench.querySelector("[data-dataset-editor-status]")!;
  const rowA = () => f.bench.querySelector(`[data-dataset-id="${f.a.id}"]`)!;
  const rowB = () => f.bench.querySelector(`[data-dataset-id="${f.b.id}"]`)!;

  const triggerSaveFailure = async (draft: string) => {
    failSave = true;
    titleInput.value = draft;
    titleInput.dispatchEvent({ type: "input" });
    await f.wait(() => statusEl.dataset.mwState === "failed", "save failure status");
    savePosts.length = 0;
  };

  // 1. Open A and trigger a 413 save failure -> back asks discard-confirm without calling save() again.
  rowA().click();
  await f.wait(() => f.bench.getAttribute("aria-busy") === "false" && titleInput.value === "表 A", "open A");
  await triggerSaveFailure("超长未保存标题");
  f.bench.querySelector("[data-dataset-back]")!.click();
  await f.wait(() => confirmBox.open, "discard confirm on back");
  assert.equal(confirmText(), zhWords("dataset.dialog.discard-confirm"));
  assert.equal(savePosts.length, 0, "back must not retry failed save");
  confirmBox.close("cancel");
  await f.wait(() => f.bench.getAttribute("aria-busy") === "false", "cancel back settles");
  assert.equal(workspace.hidden, false, "cancelling discard keeps editor open");
  assert.equal(titleInput.value, "超长未保存标题");
  f.bench.querySelector("[data-dataset-back]")!.click();
  await f.wait(() => confirmBox.open, "discard confirm on second back");
  confirmBox.close("ok");
  await f.wait(() => workspace.hidden && f.bench.getAttribute("aria-busy") === "false", "back exits after confirm");
  assert.equal(savePosts.length, 0);

  // 2. Switching to B after save failure skips redundant save() and allows cancel or switch.
  rowA().click();
  await f.wait(() => f.bench.getAttribute("aria-busy") === "false" && titleInput.value === "表 A", "reopen A for switch");
  await triggerSaveFailure("切表前草稿");
  rowB().click();
  await f.wait(() => confirmBox.open, "discard confirm on switch");
  assert.equal(confirmText(), zhWords("dataset.dialog.discard-confirm"));
  assert.equal(savePosts.length, 0, "switch must not retry failed save");
  confirmBox.close("cancel");
  await f.wait(() => f.bench.getAttribute("aria-busy") === "false", "cancel switch settles");
  assert.equal(titleInput.value, "切表前草稿");
  rowB().click();
  await f.wait(() => confirmBox.open, "discard confirm on second switch");
  confirmBox.close("ok");
  await f.wait(() => f.bench.getAttribute("aria-busy") === "false" && titleInput.value === "表 B", "switch to B succeeds");
  assert.equal(savePosts.length, 0);

  // 3. New table after save failure skips redundant save() and allows cancel or create.
  rowA().click();
  await f.wait(() => f.bench.getAttribute("aria-busy") === "false" && titleInput.value === "表 A", "reopen A for new");
  await triggerSaveFailure("新建前草稿");
  createPosts.length = 0;
  f.bench.querySelector("[data-dataset-new]")!.click();
  await f.wait(() => confirmBox.open, "discard confirm on new");
  assert.equal(confirmText(), zhWords("dataset.dialog.discard-confirm"));
  assert.equal(savePosts.length, 0, "new must not retry failed save");
  confirmBox.close("cancel");
  await f.wait(() => f.bench.getAttribute("aria-busy") === "false", "cancel new settles");
  assert.equal(createPosts.length, 0);
  assert.equal(titleInput.value, "新建前草稿");
  f.bench.querySelector("[data-dataset-new]")!.click();
  await f.wait(() => confirmBox.open, "discard confirm on second new");
  confirmBox.close("ok");
  await f.wait(() => createPosts.length === 1 && f.bench.getAttribute("aria-busy") === "false" && titleInput.value === "", "new table opens");
  assert.equal(savePosts.length, 0);

  // 4. First failing save triggered directly by Back shows failure note and opens discard-confirm.
  rowA().click();
  await f.wait(() => f.bench.getAttribute("aria-busy") === "false" && titleInput.value === "表 A", "reopen A for immediate back");
  failSave = true;
  savePosts.length = 0;
  titleInput.value = "立即返回触发 413";
  titleInput.dispatchEvent({ type: "input" });
  f.bench.querySelector("[data-dataset-back]")!.click();
  await f.wait(() => confirmBox.open, "discard confirm after back triggers failing save");
  assert.equal(confirmText(), zhWords("dataset.dialog.discard-confirm"));
  assert.equal(savePosts.length, 1);
  assert.ok(note.querySelector('[data-molis-call-id="dataset-save-413"]'), "failure note surfaces diagnostic ID");
  confirmBox.close("cancel");
  await f.wait(() => f.bench.getAttribute("aria-busy") === "false", "cancel immediate back settles");

  // 5. Delete after save failure sends POST /delete directly without calling save() first.
  savePosts.length = 0;
  deletePosts.length = 0;
  f.bench.querySelector("[data-dataset-delete]")!.click();
  await f.wait(() => confirmBox.open, "delete confirm opens");
  assert.equal(confirmText(), zhWords("dataset.dialog.delete-confirm", { title: "立即返回触发 413" }));
  confirmBox.close("ok");
  await f.wait(() => deletePosts.length === 1 && workspace.hidden && f.bench.getAttribute("aria-busy") === "false", "delete completes");
  assert.equal(savePosts.length, 0, "delete must not call save before /delete");
  assert.equal(f.bench.querySelector(`[data-dataset-id="${f.a.id}"]`), null);
});

test("a CSV export reports the title and row count of the download when the table has changed elsewhere", { timeout: 45_000 }, async t => {
  const f = await mountDatasetClient(t);
  const receipts: unknown[] = [];
  f.winTarget.addEventListener("molis:placement-result", event => receipts.push(event.detail));
  f.bench.querySelector(`[data-dataset-id="${f.a.id}"]`)!.click();
  await f.wait(() => f.bench.querySelector("[data-dataset-title]")!.value === f.a.title && f.bench.getAttribute("aria-busy") === "false", "open A");
  const db = openDatasetStore(f.testHome.home, f.project.project_id);
  try {
    db.update(f.a.id, { title: "报价表" });
    db.append(f.a.id, { rows: [{ cells: { 名称: "新内容" } }] });
  } finally { db.close(); }
  f.bench.querySelector("[data-dataset-export-csv]")!.click();
  await f.wait(() => receipts.length === 1, "export receipt");
  const words = pageTextForPacks("zh", chinesePagePacks("dataset"));
  assert.deepEqual(structuredClone(receipts[0]), { verb: "exported", title: "报价表", file: { name: "报价表.csv", format: words("dataset.export.csv-format", { count: 2 }) } });
});

test("unsubmitted CSV, column requests and version notes follow their table, including a late model reply", { timeout: 45_000 }, async t => {
  const release = Promise.withResolvers<void>();
  t.after(() => release.resolve());
  let held = false;
  const f = await mountDatasetClient(t, {
    modelAnswer: () => cogniaScriptedResponse({ name: "submit_answer", input: { name: "付款日期" } }),
    intercept: async (url, _init, next) => {
      const reply = await next();
      if (url.includes("/generate-ai-column")) { held = true; await release.promise; }
      return reply;
    },
  });
  const field = (name: string) => f.bench.querySelector(`[data-dataset-${name}]`)!;
  const fields = [field("csv"), field("ai-prompt"), field("version-note")];
  const values = () => fields.map(input => input.value);
  const type = (text: string[]) => fields.forEach((input, i) => { input.value = text[i]!; input.dispatchEvent({ type: "input" }); });
  const open = async (table: typeof f.a) => {
    f.bench.querySelector(`[data-dataset-id="${table.id}"]`)!.click();
    await f.wait(() => field("title").value === table.title, table.title);
  };
  await open(f.a);
  type(["甲\n1", "付款时间", "甲的备注"]);
  field("generate-ai").click();
  await f.wait(() => held, "delayed response for A");
  await open(f.b);
  assert.deepEqual(values(), ["", "", ""]);
  const draftB = ["乙\n2", "付款时间", "乙的备注"];
  type(draftB);
  release.resolve();
  await f.wait(() => f.bench.getAttribute("aria-busy") === "false", "AI response settled");
  assert.deepEqual(values(), draftB);
  await open(f.a);
  assert.deepEqual(values(), ["甲\n1", "", "甲的备注"]);
  assert.equal(f.readStored(f.a.id).columns.at(-1)!.name, "付款日期");
  field("back").click();
  await f.wait(() => field("stage-workspace").hidden, "back to list");
  await open(f.b);
  assert.deepEqual(values(), draftB);
  assert.deepEqual(f.readStored(f.b.id), f.b);
});

test("DPRV-04 a version stays saved when its history refresh fails, and the next note stays in the editor", async t => {
  const release = Promise.withResolvers<void>();
  t.after(() => release.resolve());
  let writes = 0, failed = false, refuse = false;
  const f = await mountDatasetClient(t, { intercept: async (url, init, next) => {
    if (!new URL(url, "http://localhost").pathname.endsWith("/versions")) return next();
    if (init.method === "POST") {
      if (refuse) throw Object.assign(new Error("write failed"), { callId: "snapshot-write" });
      const answer = await next();
      writes++;
      await release.promise;
      return answer;
    }
    if (writes && !failed) {
      failed = true;
      throw Object.assign(new Error("read failed"), { callId: "history-read" });
    }
    return next();
  } });
  const find = (name: string) => f.bench.querySelector(`[data-dataset-${name}]`)!;
  const ready = () => f.bench.getAttribute("aria-busy") === "false";
  f.bench.querySelector(`[data-dataset-id="${f.a.id}"]`)!.click();
  await f.wait(() => ready() && find("title").value === f.a.title, "open table");
  const input = find("version-note");
  const type = (value: string) => { input.value = value; input.dispatchEvent({ type: "input" }); };
  type("初稿");
  find("snapshot").click();
  await f.wait(() => writes === 1, "snapshot committed");
  type("下一稿");
  release.resolve();
  await f.wait(() => ready() && failed, "history read failed");
  assert.equal(input.value, "下一稿");
  assert.ok(find("note").querySelector('[data-molis-call-id="history-read"]'));
  const words = pageTextForPacks("zh", chinesePagePacks("dataset"));
  assert.ok(find("note").textContent.startsWith(words("dataset.version.refresh-failed")));
  find("reload").click();
  await f.wait(() => ready() && !!find("rollback"), "history read again");
  assert.deepEqual(f.bench.querySelectorAll(".dataset-version-note").map(node => node.textContent), ["初稿"]);
  assert.equal(writes, 1);
  assert.equal(input.value, "下一稿");
  refuse = true;
  find("snapshot").click();
  await f.wait(() => ready() && !!find("note").querySelector('[data-molis-call-id="snapshot-write"]'), "snapshot refused");
  assert.ok(!find("note").textContent.includes(words("dataset.version.refresh-failed")));
  assert.equal(input.value, "下一稿");
});

for (const failedRead of ["/datasets", "/rows", "/versions"]) {
  test("DPRV-04 creating a table survives a failure refreshing " + failedRead, async t => {
    let id = "", writes = 0, failed = false;
    const f = await mountDatasetClient(t, { intercept: async (url, init, next) => {
      const path = new URL(url, "http://localhost").pathname;
      if (init.method === "POST" && path.endsWith("/datasets")) {
        const answer = await next() as { dataset: DatasetTable };
        id = answer.dataset.id;
        writes++;
        return answer;
      }
      if (id && !failed && path.endsWith(failedRead)) {
        failed = true;
        throw Object.assign(new Error("read failed"), { callId: "new-table-read" });
      }
      return next();
    } });
    const created: unknown[] = [];
    f.winTarget.addEventListener("molis:placement-result", event => created.push(event.detail));
    const ready = () => f.bench.getAttribute("aria-busy") === "false";
    f.bench.querySelector("[data-dataset-new]")!.click();
    await f.wait(() => ready() && failed, "new table refresh failed");
    assert.equal(f.readStored(id).title, "");
    assert.equal((created[0] as { object?: { id?: string } })?.object?.id, id);
    assert.equal(created.length, 1);
    assert.ok(f.bench.querySelector('[data-molis-call-id="new-table-read"]'));
    if (failedRead === "/datasets") {
      assert.equal(f.bench.querySelector("[data-dataset-stage-workspace]")!.hidden, false);
      assert.ok(f.bench.querySelector("[data-dataset-note]")!.hidden);
      f.bench.querySelector("[data-dataset-rows] .mw-empty > button")!.click();
      await f.wait(() => !!f.bench.querySelector(`[data-dataset-id="${id}"]`), "directory read again");
    } else {
      const words = pageTextForPacks("zh", chinesePagePacks("dataset"));
      const message = f.bench.querySelector(failedRead === "/rows" ? "[data-dataset-open-error]" : "[data-dataset-note]")!;
      assert.ok(message.textContent.startsWith(words("dataset.create.refresh-failed")));
    }
    if (failedRead === "/rows") {
      f.bench.querySelector(`[data-dataset-id="${id}"]`)!.click();
      await f.wait(() => ready() && !f.bench.querySelector("[data-dataset-stage-workspace]")!.hidden, "open existing table");
    }
    assert.ok(f.bench.querySelector(`[data-dataset-id="${id}"][aria-selected="true"]`));
    assert.equal(writes, 1);
    assert.deepEqual(f.readStored(f.a.id), f.a);
  });
}

test("DPRV-04 a confirmed column survives a failed read and a later directory failure stays in the list", async t => {
  let writes = 0, failed = false;
  const f = await mountDatasetClient(t, { intercept: async (url, init, next) => {
    const path = new URL(url, "http://localhost").pathname;
    if (init.method === "POST" && path.endsWith("/generate-column")) writes++;
    if ((writes === 1 && !failed && path.endsWith("/rows")) || (writes === 2 && path.endsWith("/datasets"))) {
      failed = true;
      throw Object.assign(new Error("read failed"), { callId: "column-read" });
    }
    return next();
  } });
  const ready = () => f.bench.getAttribute("aria-busy") === "false";
  const find = (name: string) => f.bench.querySelector(`[data-dataset-${name}]`)!;
  f.bench.querySelector(`[data-dataset-id="${f.a.id}"]`)!.click();
  await f.wait(() => ready() && find("title").value === f.a.title, "open table");
  const input = find("ai-prompt");
  input.value = "日期";
  find("generate").click();
  await f.wait(() => ready() && failed, "failed row read");
  const words = pageTextForPacks("zh", chinesePagePacks("dataset"));
  assert.ok(find("note").textContent.startsWith(words("dataset.column.refresh-failed")));
  assert.ok(find("note").querySelector('[data-molis-call-id="column-read"]'));
  assert.equal(input.value, "");
  find("reload").click();
  await f.wait(() => ready() && f.bench.querySelectorAll("[data-column-name]").length === 2, "column visible");
  input.value = "负责人";
  find("generate").click();
  await f.wait(() => ready() && writes === 2, "column committed");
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
  const find = (name: string) => f.bench.querySelector(`[data-dataset-${name}]`)!;
  f.bench.querySelector(`[data-dataset-id="${f.a.id}"]`)!.click();
  await f.wait(() => f.bench.getAttribute("aria-busy") === "false" && find("title").value === f.a.title, "open table");
  f.bench.querySelector("[data-row-remove]")!.click();
  await f.wait(() => find("editor-status").dataset.mwState === "saved" && !f.readStored(f.a.id).rows.length, "removed");
  f.toasts.at(-1)!.undo!();
  await f.wait(() => !!find("note").querySelector('[data-molis-call-id="undo-read"]'), "read failed");
  const words = pageTextForPacks("zh", chinesePagePacks("dataset"));
  assert.ok(find("note").textContent.startsWith(words("dataset.undo.refresh-failed")));
  assert.deepEqual(toCsv(f.readStored(f.a.id)), toCsv(f.a));
  find("reload").click();
  await f.wait(() => f.bench.getAttribute("aria-busy") === "false" && f.bench.querySelector("[data-cell]")?.value === "A 原内容", "restored row visible");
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
  const find = (name: string) => f.bench.querySelector(`[data-dataset-${name}]`)!;
  const ready = () => f.bench.getAttribute("aria-busy") === "false";
  const retryList = async (n: number) => {
    await f.wait(() => ready() && readsFailed === n, "directory read failed");
    assert.ok(find("note").hidden && find("open-error").hidden);
    assert.ok(find("rows").querySelector(`[data-molis-call-id="list-${n}"]`));
    find("rows").querySelector(".mw-empty > button")!.click();
    await f.wait(() => !!find("rows").querySelector(`[data-dataset-id="${f.b.id}"]`), "directory read again");
  };
  const receipts: unknown[] = [];
  f.winTarget.addEventListener("molis:placement-result", event => receipts.push(event.detail));
  f.bench.querySelector(`[data-dataset-id="${f.a.id}"]`)!.click();
  await f.wait(() => ready() && find("title").value === f.a.title, "open table");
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
  const release = Promise.withResolvers<void>();
  t.after(() => release.resolve());
  let delay = false, held = false;
  const f = await mountDatasetClient(t, { intercept: async (url, _init, next) => {
    const reply = await next();
    if (delay && url.includes("/rows?")) { delay = false; held = true; await release.promise; }
    return reply;
  } });
  const title = f.bench.querySelector("[data-dataset-title]")!;
  f.bench.querySelector(`[data-dataset-id="${f.a.id}"]`)!.click();
  await f.wait(() => title.value === f.a.title && f.bench.getAttribute("aria-busy") === "false", "open A");
  delay = true;
  f.bench.querySelector("[data-dataset-new]")!.click();
  await f.wait(() => held, "first page of new table");
  title.value = "表 A 的新标题";
  title.dispatchEvent({ type: "input" });
  release.resolve();
  await f.wait(() => title.value === "" && f.bench.getAttribute("aria-busy") === "false", "opened new table");
  assert.equal(f.readStored(f.a.id).title, "表 A 的新标题");
});

test("P1-91: Dataset client renders truncated AI reply via showFailure with its diagnostic callId", { timeout: 45_000 }, async t => {
  const raw = JSON.stringify({ name: "截止" });
  const zhWords = pageTextForPacks("zh", chinesePagePacks("dataset"));
  const f = await mountDatasetClient(t, { modelAnswer: () => cut(raw), acceptLanguage: "zh" });
  const titleInput = f.bench.querySelector("[data-dataset-title]")!;
  f.bench.querySelector(`[data-dataset-id="${f.a.id}"]`)!.click();
  await f.wait(() => f.bench.getAttribute("aria-busy") === "false" && titleInput.value === "表 A", "open A");
  const promptInput = f.bench.querySelector("[data-dataset-ai-prompt]")!;
  const aiButton = f.bench.querySelector("[data-dataset-generate-ai]")!;
  assert.equal(aiButton.disabled, false, "AI button is enabled when model service is configured");
  promptInput.value = "Project deadline";
  aiButton.click();
  const note = f.bench.querySelector("[data-dataset-note]")!;
  await f.wait(() => f.bench.getAttribute("aria-busy") === "false" && !note.hidden, "truncated AI error note");
  assert.ok(note.textContent.startsWith(zhWords("common.error.model-output-truncated")), "uses platform truncated error text");
  assert.ok(note.querySelector("[data-molis-call-id]"), "preserves diagnostic callId button via showFailure");
  assert.equal(note.querySelector(".dataset-ai-reply")?.textContent, raw, "keeps full raw model reply visible");
  assert.deepEqual(f.readStored(f.a.id).columns, f.a.columns, "truncated reply adds no column");
});

test("F-plugins-rest-w2-13: a delayed autosave response after placement move does not resurrect the moved dataset", { timeout: 45_000 }, async t => {
  let heldAutosave = false;
  const releaseAutosave = Promise.withResolvers<void>();
  const autosaveEntered = Promise.withResolvers<void>();
  t.after(() => releaseAutosave.resolve());

  let targetId = "";
  const f = await mountDatasetClient(t, {
    intercept: async (url, init, next) => {
      const result = await next();
      if (init.method === "POST" && targetId && new URL(url, "http://localhost").pathname.endsWith(`/datasets/${targetId}`) && !heldAutosave) {
        heldAutosave = true;
        autosaveEntered.resolve();
        await releaseAutosave.promise;
      }
      return result;
    },
  });
  targetId = f.a.id;

  // Open dataset A and edit its title to trigger autosave.
  f.bench.querySelector(`[data-dataset-id="${f.a.id}"]`)!.click();
  await f.wait(() => f.bench.getAttribute("aria-busy") === "false" && f.bench.querySelector("[data-dataset-title]")!.value === "表 A", "open A");
  const titleInput = f.bench.querySelector("[data-dataset-title]")!;
  titleInput.value = "移走前编辑";
  titleInput.dispatchEvent({ type: "input" });
  await autosaveEntered.promise;

  // Placement moves A out while the autosave response is still in flight.
  f.winTarget.dispatchEvent({ type: "molis:placement-changed", detail: { mode: "move", from: { kind: "dataset", id: f.a.id }, to: { kind: "dataset" } } });
  const workspace = f.bench.querySelector("[data-dataset-stage-workspace]")!;
  assert.equal(workspace.hidden, true, "placement move immediately closes the moved dataset editor");

  // Release the delayed autosave response and verify A is not resurrected or re-selected.
  releaseAutosave.resolve();
  for (let i = 0; i < 6; i++) await new Promise(resolve => setImmediate(resolve));
  assert.equal(workspace.hidden, true, "delayed autosave response must not reopen the moved dataset");
  assert.equal(f.bench.querySelector(`[data-dataset-id="${f.a.id}"]`)?.classList.contains("is-selected") ?? false, false);

  // Selecting B opens B cleanly.
  f.bench.querySelector(`[data-dataset-id="${f.b.id}"]`)!.click();
  await f.wait(() => f.bench.getAttribute("aria-busy") === "false" && titleInput.value === "表 B", "open B after move");
  assert.equal(titleInput.value, "表 B");
});

for (const acceptLanguage of ["zh", "en", "ja"] as const) {
  test(`Dataset in ${acceptLanguage} reports imported rows for pasted CSV and files after the replacement succeeds`, { timeout: 45_000 }, async t => {
    const f = await mountDatasetClient(t, { acceptLanguage });
    const find = (name: string) => f.bench.querySelector(`[data-dataset-${name}]`)!;
    const note = find("note"), input = find("import-input"), paste = find("csv");
    const values = () => f.readStored(f.a.id).rows.map(row => Object.values(row.cells));
    const words = pageTextForPacks(acceptLanguage, [shippedPagePack("dataset", acceptLanguage)]);
    const ready = () => f.bench.getAttribute("aria-busy") === "false";
    f.bench.querySelector(`[data-dataset-id="${f.a.id}"]`)!.click();
    await f.wait(() => ready() && find("title").value === "表 A", "open A");
    paste.value = "name\nLee\nKim";
    find("import").click();
    await f.wait(() => ready() && f.toasts.length >= 1, "paste result");
    assert.deepEqual(values(), [["Lee"], ["Kim"]]);
    const pasteMsg = f.toasts.at(-1)!.text;
    assert.equal(pasteMsg, words("dataset.import.done", { count: 2 }));
    assert.ok(!pasteMsg.toLowerCase().includes({ zh: "文件", en: "file", ja: "ファイル" }[acceptLanguage]),
      "a paste does not claim the person imported a file");
    input.files = [{ size: 1, arrayBuffer: async () => { throw new Error("fixture file unreadable"); } }];
    input.dispatchEvent({ type: "change" });
    await f.wait(() => ready() && !note.hidden, "file read error");
    assert.equal(note.textContent, words("dataset.import.read-failed"));
    assert.deepEqual(values(), [["Lee"], ["Kim"]]);
    const csv = "name\nJo";
    const bytes = Uint8Array.from(Buffer.from(csv));
    input.files = [{ size: bytes.byteLength, arrayBuffer: async () => bytes.buffer }];
    input.dispatchEvent({ type: "change" });
    await f.wait(() => ready() && f.toasts.length >= 2, "file result");
    assert.deepEqual(values(), [["Jo"]]);
    const fileMsg = f.toasts.at(-1)!.text;
    assert.equal(fileMsg, words("dataset.import.done", { count: 1 }));
    if (acceptLanguage === "en") assert.ok(fileMsg.endsWith("1 row"));
    assert.equal(note.hidden, true);
    const options = f.bench.querySelectorAll("[data-dataset-restore-quotes]");
    assert.equal(options.length, 2);
    const setRestore = () => {
      options[1]!.checked = true;
      options[1]!.dispatchEvent({ type: "input" });
      assert.equal(options[0]!.checked, true);
    };
    assert.ok(options.every(option => !option.checked));
    paste.value = "'=Total\n''@team";
    find("import").click();
    await f.wait(() => ready() && f.toasts.length >= 3, "external paste");
    assert.deepEqual([f.readStored(f.a.id).columns[0]!.name, values()], ["'=Total", [["''@team"]]]);
    setRestore();
    paste.value = "'=Total\n''@team";
    find("import").click();
    await f.wait(() => ready() && f.toasts.length >= 4, "restored paste");
    assert.deepEqual([f.readStored(f.a.id).columns[0]!.name, values()], ["=Total", [["'@team"]]]);
    assert.ok(options.every(option => !option.checked));
    const file = Uint8Array.from(Buffer.from("\uFEFF''=Total\n'@team"));
    input.files = [{ size: file.byteLength, arrayBuffer: async () => file.buffer }];
    setRestore();
    input.dispatchEvent({ type: "change" });
    await f.wait(() => ready() && f.toasts.length >= 5, "restored file");
    assert.deepEqual([f.readStored(f.a.id).columns[0]!.name, values()], ["'=Total", [["@team"]]]);
    assert.ok(options.every(option => !option.checked));
    input.files = [{ size: file.byteLength, arrayBuffer: async () => file.buffer }];
    input.dispatchEvent({ type: "change" });
    await f.wait(() => ready() && f.toasts.length >= 6, "external file");
    assert.deepEqual([f.readStored(f.a.id).columns[0]!.name, values()], ["''=Total", [["'@team"]]]);
    setRestore();
    f.bench.querySelector('[data-dataset-back]')!.click();
    await f.wait(() => ready() && find("stage-workspace").hidden, "leave import options");
    assert.ok(options.every(option => !option.checked));
    assert.deepEqual(f.readStored(f.b.id), f.b, "another table is not replaced");
  });
}

for (const acceptLanguage of ["zh", "en", "ja"] as const) {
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
    const find = (key: string) => f.bench.querySelector("[data-dataset-" + key + "]")!;
    const ready = () => f.bench.getAttribute("aria-busy") === "false";
    const words = pageTextForPacks(acceptLanguage, [shippedPagePack("dataset", acceptLanguage)]);
    f.bench.querySelector('[data-dataset-id="' + f.a.id + '"]')!.click();
    await f.wait(() => ready() && find("title").value === f.a.title, "open table");
    append = () => {
      const store = openDatasetStore(f.testHome.home, f.project.project_id);
      try { store.append(f.a.id, { rows: [{ cells: { Name: "Later" } }] }); } finally { store.close(); }
    };
    find("csv").value = "Name\nFirst";
    find("import").click();
    await f.wait(() => ready() && f.toasts.length === 1, "import receipt");
    f.toasts[0]!.undo!();
    await f.wait(() => ready() && f.toasts.length === 2, "stale Undo");
    assert.equal(toCsv(f.readStored(f.a.id)), "Name\nFirst\nLater");
    assert.equal(f.toasts[0]!.text, words("dataset.import.done", { count: 1 }));
    assert.equal(f.toasts[1]!.text, words("dataset.undo.changed", { title: f.a.title }));

    append = undefined;
    find("csv").value = "Name\nSecond";
    find("import").click();
    await f.wait(() => ready() && f.toasts.length === 3, "second import receipt");
    const title = find("title");
    title.value = "Edited after import";
    title.dispatchEvent({ type: "input" });
    f.toasts[2]!.undo!();
    await f.wait(() => ready() && f.toasts.length === 4, "Undo after typing");
    const latest = f.readStored(f.a.id);
    assert.deepEqual([latest.title, toCsv(latest)], ["Edited after import", "Name\nSecond"]);
    assert.equal(f.toasts[3]!.text, words("dataset.undo.changed", { title: latest.title }));
  });
}

for (const acceptLanguage of ["zh", "en", "ja"] as const) {
  test("DPRV-03 Dataset " + acceptLanguage + " keeps Undo for long names and explains skipped Undo with a long title", { timeout: 45_000 }, async t => {
    const f = await mountDatasetClient(t, { acceptLanguage });
    const words = pageTextForPacks(acceptLanguage, [shippedPagePack("dataset", acceptLanguage)]);
    const prefix = "重要📋";
    const limit = prefix + "x".repeat(4000 - words("dataset.column.removed", { name: prefix }).length);
    const title = "📝".repeat(2001), csv = "项目," + limit + "," + limit + "y\n春季,300,200";
    const db = openDatasetStore(f.testHome.home, f.project.project_id);
    try { db.importCsv(f.a.id, csv); db.update(f.a.id, { title }); } finally { db.close(); }
    const ready = () => f.bench.getAttribute("aria-busy") === "false";
    const columns = () => f.bench.querySelectorAll("[data-column-name]");
    f.bench.querySelector(`[data-dataset-id="${f.a.id}"]`)!.click();
    await f.wait(() => ready() && columns().length === 3, "open table");
    for (const index of [1, 2]) {
      const original = columns()[index]!.value;
      assert.equal(words("dataset.column.removed", { name: original }).length, 3999 + index);
      f.bench.querySelectorAll("[data-column-remove]")[index]!.click();
      await f.wait(() => f.readStored(f.a.id).columns.length === 2, "column removed");
      const { text, undo } = f.toasts.at(-1)!;
      assert.ok(text.length <= 4000, "the entire message and its Undo reach the workbench");
      assert.equal(text, index === 1 ? words("dataset.column.removed", { name: original }) : words("dataset.column.removed-at", { n: index + 1 }));
      undo!();
      await f.wait(() => columns().length === 3, "column restored");
      assert.equal(toCsv(f.readStored(f.a.id)), csv);
      assert.equal(columns()[index]!.value, original);
    }
    f.bench.querySelector("[data-dataset-csv]")!.value = "项目\n夏季";
    f.bench.querySelector("[data-dataset-import]")!.click();
    await f.wait(() => ready() && f.toasts.length === 3, "replacement");
    const input = f.bench.querySelector("[data-dataset-title]")!;
    input.value = title + "a";
    input.dispatchEvent({ type: "input" });
    f.toasts.at(-1)!.undo!();
    await f.wait(() => ready() && f.toasts.length === 4, "stale Undo");
    assert.equal(f.toasts.at(-1)!.text, words("dataset.undo.changed-table"));
    assert.equal(f.readStored(f.a.id).title, title + "a");
    assert.equal(toCsv(f.readStored(f.a.id)), "项目\n夏季");
  });
}

test("DPRV-03 an unanswered column request for a long title remains visible after switching tables", async t => {
  const release = Promise.withResolvers<void>();
  t.after(() => release.resolve());
  let pending = false;
  const f = await mountDatasetClient(t, { intercept: async (url, init, next) => {
    const path = new URL(url, "http://localhost").pathname;
    if (path.endsWith("/generate-ai-column")) {
      pending = true;
      await release.promise;
      throw new Error("reply lost");
    }
    const result = await next();
    if (init.method !== "POST" && path.endsWith("/datasets")) return { ...result as object, ai_available: true };
    return result;
  } });
  const title = "📄".repeat(2001);
  const db = openDatasetStore(f.testHome.home, f.project.project_id);
  try { db.update(f.a.id, { title }); } finally { db.close(); }
  const find = (key: string) => f.bench.querySelector("[data-dataset-" + key + "]")!;
  f.bench.querySelector(`[data-dataset-id="${f.a.id}"]`)!.click();
  await f.wait(() => find("title").value === title, "first table");
  find("ai-prompt").value = "日期";
  find("generate-ai").click();
  await f.wait(() => pending, "column request");
  f.bench.querySelector(`[data-dataset-id="${f.b.id}"]`)!.click();
  await f.wait(() => find("title").value === f.b.title, "second table");
  release.resolve();
  await f.wait(() => f.toasts.length === 1, "check original table");
  assert.equal(f.toasts[0]!.text, pageTextForPacks("zh", chinesePagePacks("dataset"))("dataset.ai.check-table"));
  assert.equal(f.readStored(f.a.id).title, title);
  assert.deepEqual(f.readStored(f.b.id), f.b);
});

for (const failedRead of ["/rows", "/versions", "/datasets"]) {
  test("Dataset keeps the CSV receipt and Undo when a subsequent read fails at " + failedRead, { timeout: 45_000 }, async t => {
    const release = Promise.withResolvers<void>();
    t.after(() => release.resolve());
    let imports = 0, failed = false;
    const f = await mountDatasetClient(t, { intercept: async (url, init, next) => {
      const path = new URL(url, "http://localhost").pathname;
      if (init.method === "POST" && path.endsWith("/import-csv")) {
        const answer = await next();
        imports++;
        await release.promise;
        return answer;
      }
      if (imports && !failed && init.method !== "POST" && path.endsWith(failedRead)) {
        failed = true;
        throw Object.assign(new Error("read unavailable"), { callId: "dataset-refresh" });
      }
      return next();
    } });
    const find = (key: string) => f.bench.querySelector("[data-dataset-" + key + "]")!;
    const ready = () => f.bench.getAttribute("aria-busy") === "false";
    const openA = () => f.bench.querySelector('[data-dataset-id="' + f.a.id + '"]')!.click();
    openA();
    await f.wait(() => ready() && find("title").value === f.a.title, "open A");
    const paste = find("csv"), input = find("import-input"), csv = "Name\nFirst";
    const draft = (value: string) => { paste.value = value; paste.dispatchEvent({ type: "input" }); };
    if (failedRead === "/datasets") {
      const bytes = Uint8Array.from(Buffer.from(csv));
      input.files = [{ size: bytes.byteLength, arrayBuffer: async () => bytes.buffer }];
      input.dispatchEvent({ type: "change" });
    } else {
      draft(csv);
      find("import").click();
    }
    await f.wait(() => imports === 1, "import stored");
    if (failedRead === "/rows") draft("Name\nNext");
    release.resolve();
    await f.wait(() => failed && ready(), "read failure shown");
    assert.equal(toCsv(f.readStored(f.a.id)), csv);
    assert.equal(f.toasts.length, 1);
    const words = pageTextForPacks("zh", chinesePagePacks("dataset"));
    assert.equal(f.toasts[0]!.text, words("dataset.import.done", { count: 1 }));
    assert.ok(f.bench.querySelector('[data-molis-call-id="dataset-refresh"]'));
    if (failedRead === "/rows") {
      assert.equal(find("stage-workspace").hidden, true, "do not edit the pre-import rows");
      openA();
      await f.wait(() => ready() && !find("stage-workspace").hidden, "reopen after failed read");
      assert.equal(paste.value, "Name\nNext");
    } else assert.equal(paste.value, "");
    f.toasts[0]!.undo!();
    await f.wait(() => ready() && toCsv(f.readStored(f.a.id)) === toCsv(f.a), "undo exactly the confirmed import");
    assert.equal(imports, 1);
    assert.deepEqual(f.readStored(f.b.id), f.b);
  });
}

for (const operation of ["restore", "undo"]) for (const failedRead of ["/rows", "/versions"]) {
  test("Dataset keeps the confirmed " + operation + " when reading " + failedRead + " fails", { timeout: 45_000 }, async t => {
    let writes = 0, failed = false;
    const f = await mountDatasetClient(t, { intercept: async (url, init, next) => {
      const path = new URL(url, "http://localhost").pathname;
      if (init.method === "POST" && path.endsWith("/rollback")) {
        const result = await next();
        writes++;
        return result;
      }
      if (writes && !failed && init.method !== "POST" && path.endsWith(failedRead)) {
        failed = true;
        throw Object.assign(new Error("read unavailable"), { callId: "dataset-after-restore" });
      }
      return next();
    } });
    const find = (key: string) => f.bench.querySelector("[data-dataset-" + key + "]")!;
    const ready = () => f.bench.getAttribute("aria-busy") === "false";
    f.bench.querySelector('[data-dataset-id="' + f.a.id + '"]')!.click();
    await f.wait(() => ready() && find("title").value === f.a.title, "open A");
    const csv = "Name\nFirst";
    find("csv").value = csv;
    find("import").click();
    await f.wait(() => ready() && f.toasts.length === 1 && !!find("rollback"), "initial replacement");
    if (operation === "restore") find("rollback").click();
    else f.toasts[0]!.undo!();
    await f.wait(() => failed && ready(), "restore succeeded but refreshing failed");
    assert.equal(toCsv(f.readStored(f.a.id)), toCsv(f.a));
    assert.equal(writes, 1);
    assert.equal(f.toasts[1]?.text, pageTextForPacks("zh", chinesePagePacks("dataset"))("dataset.version.rolled-back"));
    assert.ok(f.bench.querySelector('[data-molis-call-id="dataset-after-restore"]'));
    assert.equal(find("stage-workspace").hidden, failedRead === "/rows");
    if (operation === "restore") {
      f.toasts[1]!.undo!();
      await f.wait(() => ready() && writes === 2, "undo the confirmed restore");
      assert.equal(toCsv(f.readStored(f.a.id)), csv);
    } else assert.equal(f.toasts[1]!.undo, undefined);
    assert.deepEqual(f.readStored(f.b.id), f.b);
  });
}

test("a queued CSV paste uses the text and restore choice at the press and keeps the next draft", { timeout: 45_000 }, async t => {
  const release = Promise.withResolvers<void>();
  t.after(() => release.resolve());
  let waiting = false;
  const f = await mountDatasetClient(t, {
    intercept: async (url, init, next) => {
      if (init.method === "POST" && new URL(url, "http://localhost").pathname.endsWith("/versions")) {
        waiting = true;
        await release.promise;
      }
      return next();
    },
  });
  const find = (key: string) => f.bench.querySelector("[data-dataset-" + key + "]")!;
  const ready = () => f.bench.getAttribute("aria-busy") === "false";
  f.bench.querySelector('[data-dataset-id="' + f.a.id + '"]')!.click();
  await f.wait(() => ready() && find("title").value === "表 A", "open table");
  find("snapshot").click();
  await f.wait(() => waiting, "pending snapshot");
  const paste = find("csv"), check = find("restore-quotes");
  paste.value = "'=Total\n''@team";
  paste.dispatchEvent({ type: "input" });
  check.checked = true;
  check.dispatchEvent({ type: "input" });
  find("import").click();
  assert.equal(check.checked, false);
  paste.value = "Name\n'=Other";
  paste.dispatchEvent({ type: "input" });
  release.resolve();
  await f.wait(() => ready() && f.toasts.length === 1, "queued import");
  assert.equal(toCsv(f.readStored(f.a.id)), "=Total\n'@team");
  assert.equal(paste.value, "Name\n'=Other");
  find("import").click();
  await f.wait(() => ready() && f.toasts.length === 2, "external paste");
  assert.equal(toCsv(f.readStored(f.a.id)), "Name\n'=Other");
});

test("W2-18-DATASET-01/02: a file import finishes before the next press, respects placement invalidation, and replaces table cleanly despite external write", { timeout: 45_000 }, async t => {
  const csv = "名称,说明\n导入行,来自真实文件";
  const importCalls: Array<{ path: string; csv: string }> = [];
  let holdImportResponse = false;
  let importResponseHeld = Promise.withResolvers<void>();
  let releaseImportResponse = Promise.withResolvers<void>();
  t.after(() => releaseImportResponse.resolve());

  const f = await mountDatasetClient(t, {
    intercept: async (url, init, next) => {
      if (init.method === "POST" && new URL(url, "http://localhost").pathname.endsWith("/import-csv")) {
        importCalls.push({ path: url, csv: String((init.body as { csv?: string })?.csv ?? "") });
        const result = await next();
        if (holdImportResponse) {
          holdImportResponse = false;
          importResponseHeld.resolve();
          await releaseImportResponse.promise;
        }
        return result;
      }
      return next();
    },
  });
  const values = (id: string) => f.readStored(id).rows.map(row => Object.values(row.cells));
  const titleInput = f.bench.querySelector("[data-dataset-title]")!;
  const descInput = f.bench.querySelector("[data-dataset-description]")!;
  const importInput = f.bench.querySelector("[data-dataset-import-input]")!;
  const workspace = f.bench.querySelector("[data-dataset-stage-workspace]")!;
  let reads = 0;
  const file = (bytes: () => Promise<Uint8Array>) => { importInput.files = [{ size: csv.length, arrayBuffer: async () => { reads++; return Uint8Array.from(await bytes()).buffer; } }]; importInput.dispatchEvent({ type: "change" }); };
  const encoded = Buffer.from(csv);

  // Open A.
  f.bench.querySelector(`[data-dataset-id="${f.a.id}"]`)!.click();
  await f.wait(() => f.bench.getAttribute("aria-busy") === "false" && titleInput.value === "表 A", "open A");

  // 1. R-04: a file whose text cannot be told is refused with why, and the table stays as it was.
  file(async () => Buffer.from("82b182f182c982bf82cd", "hex"));
  await f.wait(() => reads === 1 && f.bench.getAttribute("aria-busy") === "false", "unknown encoding settles");
  assert.equal(f.bench.querySelector("[data-dataset-note]")!.textContent, pageTextForPacks("zh", chinesePagePacks("dataset"))("dataset.import.encoding"));
  assert.equal(importCalls.length, 0);
  assert.deepEqual(values(f.a.id), [["A 原内容"]]);

  // 2. Failed file read preserves unsaved edits and allows retry.
  descInput.value = "保留我的说明";
  descInput.dispatchEvent({ type: "input" });
  file(async () => { throw new Error("fixture file unreadable"); });
  await f.wait(() => reads === 2 && f.bench.getAttribute("aria-busy") === "false", "failed read settles");
  assert.equal(f.bench.querySelector("[data-dataset-note]")!.textContent, pageTextForPacks("zh", chinesePagePacks("dataset"))("dataset.import.read-failed"));
  assert.equal(descInput.value, "保留我的说明");
  assert.equal(importCalls.length, 0);

  // 3. During file read: the table takes no typing and leaving waits its turn, an external concurrent write lands on A, and the whole-table import replaces A while B stays untouched.
  const readEntered = Promise.withResolvers<void>();
  const releaseRead = Promise.withResolvers<void>();
  t.after(() => releaseRead.resolve());
  file(async () => { readEntered.resolve(); await releaseRead.promise; return encoded; });
  await readEntered.promise;
  assert.deepEqual(f.bench.querySelectorAll("[data-dataset-kept]").map(box => box.inert), [true, true], "what the import replaces takes no typing meanwhile");
  assert.ok(!workspace.inert, "the rest of the page stays usable");
  // Going back waits for the import instead of being lost.
  f.bench.querySelector("[data-dataset-back]")!.click();
  assert.equal(workspace.hidden, false);
  assert.equal(titleInput.value, "表 A");
  // Concurrent external write updates A while the file is still being read.
  const external = openDatasetStore(f.testHome.home, f.project.project_id);
  try { external.importCsv(f.a.id, "名称\n其他客户端内容"); } finally { external.close(); }
  releaseRead.resolve();
  await f.wait(() => f.bench.getAttribute("aria-busy") === "false" && importInput.value === "", "import completes after external write");
  assert.equal(workspace.hidden, true, "the list opens once the import is in");
  assert.deepEqual(values(f.a.id), [["导入行", "来自真实文件"]], "explicit whole-table import replaces the latest table");
  assert.equal(f.readStored(f.a.id).description, "保留我的说明", "unsaved description saved before import stays intact");
  assert.deepEqual(f.readStored(f.b.id), f.b, "sibling table B stays untouched");
  assert.equal(importCalls.length, 1);
  assert.ok(new URL(importCalls[0]!.path, "http://localhost").pathname.endsWith(`/datasets/${f.a.id}/import-csv`));

  // What it replaced, the other writer's rows, comes back with one press.
  const { undo } = f.toasts.at(-1)!;
  undo!();
  await f.wait(() => values(f.a.id)[0]?.[0] === "其他客户端内容", "one press has the replaced table back");
  assert.deepEqual(values(f.a.id), [["其他客户端内容"]]);

  // 4. Placement move during held import response does not reopen the closed editor.
  f.bench.querySelector(`[data-dataset-id="${f.a.id}"]`)!.click();
  await f.wait(() => f.bench.getAttribute("aria-busy") === "false" && !workspace.hidden, "open A again");
  holdImportResponse = true;
  importResponseHeld = Promise.withResolvers<void>();
  releaseImportResponse = Promise.withResolvers<void>();
  file(async () => encoded);
  await importResponseHeld.promise;
  f.winTarget.dispatchEvent({ type: "molis:placement-changed", detail: { mode: "move", from: { kind: "dataset", id: f.a.id }, to: { kind: "dataset" } } });
  assert.equal(workspace.hidden, true);
  releaseImportResponse.resolve();
  await f.wait(() => f.bench.getAttribute("aria-busy") === "false", "held response finishes");
  assert.equal(workspace.hidden, true, "editor invalidation during import response must not reopen stale table");
  assert.deepEqual(f.readStored(f.b.id), f.b);
});

test("DPRV-05 the pager follows the rows for the filter in the field", async t => {
  const release = Promise.withResolvers<void>();
  t.after(() => release.resolve());
  let waiting = false;
  const f = await mountDatasetClient(t, { intercept: async (url, _init, next) => {
    const answer = await next();
    if (new URL(url, "http://localhost").searchParams.get("query") === "North") {
      waiting = true;
      await release.promise;
    }
    return answer;
  } });
  const db = openDatasetStore(f.testHome.home, f.project.project_id);
  try { db.importCsv(f.a.id, "City\nNorth" + "\nSouth".repeat(50)); } finally { db.close(); }
  const cells = () => f.bench.querySelectorAll("[data-cell]").map(node => node.value);
  const field = f.bench.querySelector("[data-dataset-filter]")!, next = f.bench.querySelector("[data-dataset-next]")!, prev = f.bench.querySelector("[data-dataset-previous]")!;
  const type = (value: string) => { field.value = value; field.dispatchEvent({ type: "input" }); };
  f.bench.querySelector(`[data-dataset-id="${f.a.id}"]`)!.click();
  await f.wait(() => cells().length === 50 && !next.disabled, "first page");
  type("North");
  await f.wait(() => waiting, "filter result in transit");
  next.click();
  const blocked = next.disabled;
  release.resolve();
  await f.wait(() => cells().length === 1, "one visible row");
  assert.deepEqual([field.value, cells(), blocked], ["North", ["North"], true]);
  type("");
  await f.wait(() => cells().length === 50 && !next.disabled, "original rows");
  next.click();
  await f.wait(() => cells().length === 1 && !prev.disabled, "next page");
  assert.deepEqual(cells(), ["South"]);
  type("N");
  assert.equal(prev.disabled, true);
  type("");
  assert.equal(prev.disabled, false);
  prev.click();
  await f.wait(() => cells().length === 50, "first page again");
  assert.equal(cells()[0], "North");
});

const typeCell = (cell: DatasetDomNode, value: string) => {
  cell.value = value;
  cell.dispatchEvent({ type: "input" });
};

for (const [count, index] of [[2, 1], [2, 0], [1, 0]] as const) {
  test(`DPRV-06 undo column ${index + 1} of ${count} keeps the row typed just before deletion`, async t => {
    const f = await mountDatasetClient(t);
    const db = openDatasetStore(f.testHome.home, f.project.project_id);
    t.after(() => db.close());
    const original = db.importCsv(f.a.id, count === 2 ? "Name,Note\nFirst,Remember" : "Name\nFirst");
    const column = original.columns[index]!.id;
    const rows = () => f.bench.querySelectorAll("[data-dataset-row]");
    f.bench.querySelector(`[data-dataset-id="${f.a.id}"]`)!.click();
    await f.wait(() => f.bench.getAttribute("aria-busy") === "false" && rows().length === 1, "open table");
    db.edit(f.a.id, { read_version: original.version, rows: [{ id: original.rows[0]!.id, cells: { [column]: "别处填入" } }] });
    f.bench.querySelector("[data-dataset-add-row]")!.click();
    const row = rows()[1]!, values = ["Second", "New note\n第二行"].slice(0, count);
    row.querySelectorAll("[data-cell]").forEach((cell, i) => typeCell(cell, values[i]!));
    f.bench.querySelectorAll("[data-column-remove]")[index]!.click();
    await f.wait(() => f.bench.querySelector("[data-dataset-editor-status]")!.dataset.mwState === "saved" && db.get(f.a.id).columns.length === count - 1, "row and deletion saved together");
    const removed = db.get(f.a.id);
    assert.deepEqual(removed.rows.map(item => item.id), [original.rows[0]!.id, row.dataset.rowId]);
    f.toasts.at(-1)!.undo!();
    await f.wait(() => f.bench.querySelectorAll("[data-column-name]").length === count, "undo shown");
    const restored = db.get(f.a.id);
    assert.deepEqual(restored.columns.map(item => item.id), original.columns.map(item => item.id));
    assert.equal(restored.rows[0]!.cells[column], "别处填入");
    assert.deepEqual(restored.columns.map(item => restored.rows[1]!.cells[item.id]), values);
    assert.deepEqual(rows()[1]!.querySelectorAll("[data-cell]").map(cell => cell.value), values);
  });
}

for (const [remove, receipt] of [["column", "confirmed"], ["row", "confirmed"], ["column", "lost"]] as const) {
  test(`DPRV-06 undo a ${remove} after reverting or clearing cells during a save with a ${receipt} receipt`, async t => {
    const release = Promise.withResolvers<void>();
    t.after(() => release.resolve());
    let waiting = false, restores = 0;
    const f = await mountDatasetClient(t, { intercept: async (_url, init, next) => {
      const answer = await next();
      if (init.method === "POST") {
        if ((init.body as { restore?: unknown }).restore) restores++;
        if (!waiting) {
          waiting = true;
          await release.promise;
          if (receipt === "lost") throw Object.assign(new Error("no answer"), { recovery: "check_result" });
        }
      }
      return answer;
    } });
    const db = openDatasetStore(f.testHome.home, f.project.project_id);
    t.after(() => db.close());
    db.importCsv(f.a.id, "Name,Note\nFirst,Remember");
    const rows = () => f.bench.querySelectorAll("[data-dataset-row]");
    const note = (index: number) => rows()[index]!.querySelectorAll("[data-cell]")[1]!;
    f.bench.querySelector(`[data-dataset-id="${f.a.id}"]`)!.click();
    await f.wait(() => f.bench.getAttribute("aria-busy") === "false" && rows().length === 1, "open table");
    f.bench.querySelector("[data-dataset-add-row]")!.click();
    typeCell(rows()[1]!.querySelector("[data-cell]")!, "Second");
    typeCell(note(0), "Changed");
    typeCell(note(1), "To clear");
    await f.wait(() => waiting, "first receipt held");
    assert.equal(toCsv(db.get(f.a.id)), "Name,Note\nFirst,Changed\nSecond,To clear");
    typeCell(note(0), "Remember");
    typeCell(note(1), "");
    f.bench.querySelectorAll(`[data-${remove}-remove]`)[1]!.click();
    f.toasts.at(-1)!.undo!();
    release.resolve();
    await f.wait(() => restores === 1 && f.bench.querySelectorAll("[data-cell]").length === 4, "undo after save");
    assert.equal(toCsv(db.get(f.a.id)), "Name,Note\nFirst,Remember\nSecond,");
    assert.deepEqual([note(0).value, note(1).value], ["Remember", ""]);
  });
}

async function openWithSharedRowAndColumnId(t: test.TestContext) {
  const f = await mountDatasetClient(t);
  const elsewhere = <T,>(write: (store: ReturnType<typeof openDatasetStore>) => T) => {
    const store = openDatasetStore(f.testHome.home, f.project.project_id);
    try { return write(store); } finally { store.close(); }
  };
  const table = elsewhere(store => store.update(f.a.id, {
    columns: [{ id: "same", name: "Name", type: "text" }, { id: "other", name: "Notes", type: "text" }],
    rows: Array.from({ length: 51 }, (_, i) => ({ id: i ? "r" + i : "same", cells: { same: "Name " + i, other: "Notes " + i } })),
  }));
  f.bench.querySelector(`[data-dataset-id="${table.id}"]`)!.click();
  await f.wait(() => f.bench.getAttribute("aria-busy") === "false" && f.bench.querySelectorAll("[data-dataset-row]").length === 50, "first page");
  const saved = () => f.bench.querySelector("[data-dataset-editor-status]")!.dataset.mwState === "saved";
  const changeRow = () => elsewhere(store => store.edit(table.id, { read_version: table.version, rows: [{ id: "same", cells: { other: "Concurrent" } }] }));
  return { ...f, saved, changeRow, read: () => f.readStored(table.id) };
}

test("a column rename keeps a concurrent edit in the row with the same id", async t => {
  const f = await openWithSharedRowAndColumnId(t);
  f.changeRow();
  const name = f.bench.querySelector("[data-column-name]")!;
  name.value = "Updated";
  name.dispatchEvent({ type: "input" });
  await f.wait(() => f.saved() && f.read().columns[0]?.name === "Updated", "column rename");
  assert.equal(f.read().rows[0]!.cells.other, "Concurrent");
  assert.equal(f.bench.querySelector('[data-cell][data-column-id="other"]')!.value, "Concurrent");
});

test("Undo restores even the off-page cells of a column with the same id as a row", async t => {
  const f = await openWithSharedRowAndColumnId(t);
  f.bench.querySelector("[data-column-remove]")!.click();
  await f.wait(() => f.saved() && f.read().columns.length === 1, "column removed");
  f.toasts.at(-1)!.undo!();
  await f.wait(() => f.bench.querySelectorAll("[data-column-name]").length === 2 && f.read().columns.length === 2, "column restored");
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

test("DPRV-02 a save in flight keeps incoming cells and columns while a person edits another cell and removes a column", { timeout: 45_000 }, async t => {
  const release = Promise.withResolvers<void>();
  t.after(() => release.resolve());
  let held = false;
  const saves: { removed_columns?: string[]; edited_cells?: unknown[] }[] = [];
  const f = await mountDatasetClient(t, { intercept: async (url, init, next) => {
    const path = new URL(url, "http://localhost").pathname;
    if (init.method === "POST") saves.push(init.body as typeof saves[number]);
    const answer = await next();
    if (saves.length && !held && path.endsWith("/rows")) {
      held = true;
      await release.promise;
      // The remote writer started with a lower counter than this page, as in the two-library test.
      const reply = answer as { dataset: DatasetTable; items: DatasetRow[] };
      const remote = { added_at_version: 1, changed_at_version: 1 };
      return { ...reply, dataset: { ...reply.dataset, columns: reply.dataset.columns.map(column => ({ ...column, ...remote })) },
        items: reply.items.map(row => ({ ...row, ...remote })) };
    }
    return answer;
  } });
  const db = openDatasetStore(f.testHome.home, f.project.project_id);
  t.after(() => db.close());
  const before = db.importCsv(f.a.id, "姓名,日期,备注\nMoon,周二,待定");
  const [name, day, note] = before.columns.map(column => column.id) as [string, string, string];
  const row = before.rows[0]!;
  f.bench.querySelector(`[data-dataset-id="${f.a.id}"]`)!.click();
  await f.wait(() => f.bench.getAttribute("aria-busy") === "false" && f.bench.querySelectorAll("[data-cell]").length === 3, "open table");
  db.update(f.a.id, { columns: [...before.columns, { id: "city", name: "地点" }],
    rows: [{ id: row.id, cells: { ...row.cells, [name]: "May", city: "东京" } }] });
  const type = (selector: string, text: string) => {
    const input = f.bench.querySelector(selector)!;
    input.value = text;
    input.dispatchEvent({ type: "input" });
  };
  type("[data-dataset-title]", "排班");
  await f.wait(() => held, "second writer's rows are in transit");
  type(`[data-cell][data-column-id="${day}"]`, "周三");
  f.bench.querySelectorAll("[data-column-remove]")[2]!.click();
  release.resolve();
  await f.wait(() => saves.length >= 2 && f.bench.querySelector("[data-dataset-editor-status]")!.dataset.mwState === "saved", "second save");
  assert.equal(toCsv(f.readStored(f.a.id)), "姓名,日期,地点\nMay,周三,东京");
  assert.deepEqual(f.bench.querySelectorAll("[data-cell]").map(node => node.value), ["May", "周三", "东京"]);
  assert.deepEqual(structuredClone(saves[1]!.removed_columns), [note]);
  assert.deepEqual(structuredClone(saves[1]!.edited_cells), [{ row_id: row.id, column_id: day }]);
});

test("123-2: a save that finds another writer's change takes away only the row the person removed, never one that moved up onto the page", { timeout: 45_000 }, async t => {
  const answers: Array<{ entered: () => void; release: Promise<void> }> = [];
  const saves: Array<{ removed_rows?: string[] }> = [];
  let targetId = "";
  const f = await mountDatasetClient(t, {
    intercept: async (url, init, next) => {
      const path = new URL(url, "http://localhost").pathname;
      if (init.method === "POST" && path.endsWith(`/datasets/${targetId}`)) saves.push(init.body as { removed_rows?: string[] });
      const result = await next();
      // The page is read again after a save that was not alone: that answer is held while the person types on.
      if (init.method !== "POST" && saves.length && path.endsWith(`/datasets/${targetId}/rows`)) { const held = answers.shift(); if (held) { held.entered(); await held.release; } }
      return result;
    },
  });
  const elsewhere = <T,>(run: (store: ReturnType<typeof openDatasetStore>) => T): T => {
    const store = openDatasetStore(f.testHome.home, f.project.project_id);
    try { return run(store); } finally { store.close(); }
  };
  const table = elsewhere(store => store.importCsv(f.a.id, "名称\n" + Array.from({ length: 60 }, (_, i) => `第 ${i + 1} 行`).join("\n")));
  targetId = table.id;
  const column = table.columns[0]!.id, idle = () => f.bench.getAttribute("aria-busy") === "false";
  const drawnRows = () => f.bench.querySelectorAll("[data-dataset-row]"), saved = () => f.bench.querySelector("[data-dataset-editor-status]")!.dataset.mwState === "saved";
  f.bench.querySelector(`[data-dataset-id="${table.id}"]`)!.click();
  await f.wait(() => idle() && drawnRows().length === 50, "the first page of rows");
  elsewhere(store => store.edit(table.id, { read_version: table.version, rows: [{ id: table.rows[55]!.id, cells: { [column]: "别处改的" } }] }));

  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  t.after(() => release.resolve());
  answers.push({ entered: entered.resolve, release: release.promise });
  drawnRows()[0]!.querySelector("[data-row-remove]")!.click();
  await entered.promise;
  const cell = drawnRows()[3]!.querySelector("[data-cell]")!;
  cell.value = "边存边改";
  cell.dispatchEvent({ type: "input" });
  release.resolve();
  await f.wait(() => saves.length >= 2 && saved(), "the second save");

  const kept = elsewhere(store => store.get(table.id));
  assert.deepEqual(kept.rows.map(row => row.cells[column]), table.rows.slice(1).map((row, i) => i === 3 ? "边存边改" : i === 54 ? "别处改的" : row.cells[column]));
  assert.deepEqual(saves.flatMap(save => save.removed_rows ?? []), [table.rows[0]!.id]);
  assert.equal(drawnRows().at(-1)!.dataset.rowId, table.rows[50]!.id, "the row that moved up is on the page");
  assert.match(f.bench.querySelector("[data-dataset-range]")!.textContent, /59/u, "the pager counts what is there now");
});

test("PR-41 / P0-31: Dataset generateAi invokes reply.validateResult inside write before adding a column", async t => {
  const home = await mkdtemp(join(tmpdir(), "dataset-pr41-"));
  const store = openDatasetStore(home, "p1");
  t.after(async () => { store.close(); await rm(home, { recursive: true, force: true }); });
  const read = <T>(fn: (s: typeof store) => T) => fn(store);
  const write = async <T>(fn: (s: typeof store) => T): Promise<T> => fn(store);
  const { dataset } = { dataset: store.create({ title: "T" }) };
  const initialColumns = dataset.columns.length;
  let validated = 0;
  let stale = true;
  const handlers = createDatasetActionHandlers({
    read,
    write,
    modelAvailability: () => ({ available: true }),
    complete: async () => ({
      value: { name: "NewCol" },
      text: "",
      validateResult: () => {
        validated += 1;
        if (stale) throw new ActionError("actions.configuration_changed", "model changed", { text_key: "common.error.conflict" });
      },
    }),
  });
  const generateAi = handlers.find(h => h.capability_id === actions.generateAi.capability_id)!;
  await assert.rejects(
    async () => generateAi.handle(
      { actor_id: "alice", project_id: "p1", audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: DATASET_ACTION_PERMISSIONS, beforeEffect: async () => {} },
      { id: dataset.id, prompt: "col" },
    ),
    { code: "actions.configuration_changed" },
  );
  assert.equal(validated, 1);
  assert.equal(store.get(dataset.id)!.columns.length, initialColumns);
  stale = false;
  await generateAi.handle(
    { actor_id: "alice", project_id: "p1", audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: DATASET_ACTION_PERMISSIONS, beforeEffect: async () => {} },
    { id: dataset.id, prompt: "col" },
  );
  assert.equal(validated, 2);
  assert.equal(store.get(dataset.id)!.columns.length, initialColumns + 1);
});
