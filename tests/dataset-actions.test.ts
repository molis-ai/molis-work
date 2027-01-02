import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
// QEA-26: Dataset public actions, availability and actual stored data after migration to the shared binder.
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import vm from "node:vm";
import { MiniElement } from "./fixtures/mini-element.js";
import { pageClientScript } from "./fixtures/page-client-script.js";
import { ActionError, bindActionClient, LOCAL_PERSON_ACTOR_ID, type ActionCallContext, type ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import { UI_HOST_CLIENT_CODES } from "@molis-ai/molis-work-contracts/platform/ui";
import { createUiFailureView, createUiRequest } from "@molis-ai/molis-work-ui-host";
import { createDatasetActionHandlers, createDatasetContentHandlers, datasetActions as actions, datasetManifest, DATASET_ACTION_PERMISSIONS, DATASET_DATABASE, DatasetStore, parseCsv, toCsv, DATASET_PLUGIN_ID } from "@molis-ai/molis-work-plugin-dataset";
import { ownPartitionStores } from "@molis-ai/molis-work-plugin-sdk";
import { createIsolatedPluginHarness } from "@molis-ai/molis-work-test-kit";
import { memoryPluginDatabase } from "./fixtures/plugin-database.js";
import { ownerLineId } from "@molis-ai/molis-work-module-artifacts";
import { openAssetBlobStore } from "@molis-ai/molis-work-storage";
import { datasetContent, type DatasetRow, type DatasetRowsPage, type DatasetTable } from "@molis-ai/molis-work-plugin-dataset/contract";
import { openDatasetStore, openPartitionLibraryDatabase } from "./fixtures/plugin-home-stores.js";
import type { HostCompleteText } from "@molis-ai/molis-work-service-models";
import { installHostUiText } from "@molis-ai/molis-work-app-local-host";
import { pluginPackageText } from "@molis-ai/molis-work-app-local-host/testing";
import { withConnectorConnections } from "@molis-ai/molis-work-service-connectors";
import { runWithLocale, runWithRegisteredText } from "@molis-ai/molis-work-host-base";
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

type DatasetActionOutput<K extends keyof typeof actions> = (typeof actions)[K] extends { readonly __types__?: { output: infer O } } ? O : never;

async function fixture(t: test.TestContext, completeText: HostCompleteText | null = null) {
  const { home, host, createProject } = await openTestHome(t, { host: {
    completeText: completeText && (async (data, options) => options?.structured?.name === "knowledge_card" ? organizedCard : completeText(data, options)),
  }, catalogPolicy: true });
  const { reference: ref } = await createProject("Dataset actions", [builtinPluginUuid("dataset")]);
  const caller: ActionCallContext = { actor_id: "owner", project_id: ref.project_id, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: DATASET_ACTION_PERMISSIONS };
  const client = typedActionClient(host.actionClient(ref)), bound = bindActionClient(client, () => caller);
  const invoke = <K extends keyof typeof actions>(key: K, args: object = {}): Promise<DatasetActionOutput<K>> => bound.invoke(actions[key] as never, args as never);
  return { home, host, ref, caller, client, bound, invoke };
}
async function isolatedDataset(t: test.TestContext, completeText: HostCompleteText | null = null) {
  installHostUiText();
  const home = await mkdtemp(join(tmpdir(), "dataset-actions-isolated-"));
  const projectId = "dataset-isolated";
  const store = openDatasetStore(home, projectId);
  t.after(async () => { store.close(); await rm(home, { recursive: true, force: true }); });
  const stores = ownPartitionStores<DatasetStore>(run => run(store));
  const modelAvailability = () => completeText
    ? { available: true as const }
    : { available: false as const, code: "actions.model_required", reason: "请先配置文字模型", text_key: "common.error.model-required" };
  const complete: Parameters<typeof createDatasetActionHandlers>[0]["complete"] = completeText ? async (prompt, options) => {
    await options.beforeDispatch?.();
    const raw = await completeText(prompt.data, {
      ...(options.signal ? { signal: options.signal } : {}),
      structured: { name: options.output.name ?? "structured_output", schema: options.output.schema as never },
    });
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (parsed && typeof parsed === "object" && typeof (parsed as { name?: unknown }).name === "string") {
        return { text: raw, value: parsed, validateResult() {} };
      }
      return { text: raw, json_invalid: true as const, validateResult() {} };
    } catch {
      return { text: raw, json_invalid: true as const, validateResult() {} };
    }
  } : undefined;
  const handlers = new Map([
    ...createDatasetActionHandlers({ ...stores, modelAvailability, ...(complete ? { complete } : {}) }),
    ...createDatasetContentHandlers(stores),
  ].map(handler => [handler.capability_id, handler]));
  const caller: ActionCallContext = { actor_id: "owner", project_id: projectId, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: DATASET_ACTION_PERMISSIONS };
  const provider = { provider_id: DATASET_PLUGIN_ID, plugin_id: DATASET_PLUGIN_ID, title: datasetManifest.name, kind: "plugin" as const, project_id: projectId };
  const text = pluginPackageText(datasetManifest)!;
  const harness = createIsolatedPluginHarness({
    defaultCaller: caller,
    plugins: [{
      id: DATASET_PLUGIN_ID,
      actions: datasetManifest.actions!.map(definition => ({
        ...definition,
        provider,
        availability: definition.capability_id === actions.generateAi.capability_id ? modelAvailability() : { available: true as const },
      })),
      invoke: (ref, input, who) => {
        const handler = handlers.get(ref.capability_id);
        if (!handler) throw new Error(`Missing Dataset handler: ${ref.capability_id}`);
        return runWithRegisteredText(text, () => handler.handle({ ...who, beforeEffect: async () => { who.signal?.throwIfAborted(); } }, input));
      },
    }],
  });
  const client = typedActionClient(harness.actions), bound = bindActionClient(client, () => caller);
  const invoke = <K extends keyof typeof actions>(key: K, args: object = {}): Promise<DatasetActionOutput<K>> => bound.invoke(actions[key] as never, args as never);
  return { home, ref: { project_id: projectId }, caller, client, bound, invoke };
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
  const { invoke } = await isolatedDataset(t);
  const empty = await invoke("overview");
  assert.deepEqual([empty.items, "key" in empty.summary ? empty.summary.key : undefined], [[], "dataset.presentation.summary-none"]);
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
  assert.deepEqual(parseCsv(exported.csv).rows.map(r => r.cells), imported.rows.map((r: DatasetRow) => r.cells));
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
  const keptRows = async (id: string | undefined) => (await invoke("versions", { id: dataset.id })).items.find((item: { id: string }) => item.id === id)?.snapshot.rows.length;
  assert.deepEqual([await keptRows(emptied.replaced_version_id), await keptRows(rolledBack.replaced_version_id)], [2, 0]);
  assert.equal((await invoke("update", { id: dataset.id, title: dataset.title })).replaced_version_id, undefined, "nothing was taken away, so nothing is kept");
  const again = (await invoke("get", { id: dataset.id })).dataset;
  const pinnedNow = await invoke("artifactPin", { subject_id: dataset.id });
  assert.equal(pinnedNow.ordinal, 1);
  assert.deepEqual((await f.bound.invoke(actions.get, { id: dataset.id })).dataset, again, "pinning leaves the editable table unchanged");
  assert.equal((await invoke("list")).items.find((item: { id: string }) => item.id === dataset.id)?.fixed_ordinal, 1);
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
  assert.deepEqual((await invoke("versions", { id: read.id })).items.find((item: { id: string }) => item.id === snapshot.id)?.snapshot.rows, datasetContent(written).rows);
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
  const setup = mode === "failure" ? fixture : isolatedDataset;
  const f = await setup(t, mode === "missing" ? null : async (prompt, options) => {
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
  const f = await isolatedDataset(t, async () => "列名");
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
  const f = await isolatedDataset(t), wide = (count: number) => "🟢".repeat(count);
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
  const f = await isolatedDataset(t, async () => reply);
  const { dataset } = await f.bound.invoke(actions.create, {});
  const addedResult = await f.bound.invoke(actions.generateAi, { id: dataset.id, prompt: "状态灯" });
  assert.ok("dataset" in addedResult);
  const added = addedResult.dataset;
  assert.equal(added.columns.at(-1)!.name, "🟢".repeat(81));
  reply = JSON.stringify({ name: " " });
  await assert.rejects(f.bound.invoke(actions.generateAi, { id: dataset.id, prompt: "状态灯" }), emptyColumnName);
  assert.equal((await f.bound.invoke(actions.get, { id: dataset.id })).dataset.columns.length, 1);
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
  const f = await isolatedDataset(t, async (_prompt, options) => { asked = options?.structured; return reply; });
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

  const body = new MiniElement("body");
  const bench = new MiniElement("section");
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
  const view = createUiFailureView({ createElement: tag => new MiniElement(tag) as never, copy: async () => {}, readText,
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
    createElement: (tag: string) => new MiniElement(tag),
    createTextNode: (text: string) => Object.assign(new MiniElement("#TEXT"), { textContent: text }),
    querySelector: (sel: string) => body.querySelector(sel),
    querySelectorAll: (sel: string) => body.querySelectorAll(sel),
    ...docTarget,
  };
  const timers = new Map<number, () => void>();
  let timerSeq = 0;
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
      flush: () => save().then(() => onStateChange("saved"), () => onStateChange("error")),
    }),
    CustomEvent: class { constructor(public type: string, init?: { detail?: unknown }) { this.detail = init?.detail; } detail: unknown; },
    Event: class { constructor(public type: string) {} },
    CSS: { escape: (v: string) => v },
    Option: class extends MiniElement { constructor(text = "", value = text) { super("option"); this.textContent = text; this.value = value; } },
    URL, URLSearchParams, AbortController, AbortSignal, DOMException, TextEncoder, crypto: globalThis.crypto,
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
  let refresh: (context: { signal: AbortSignal }) => Promise<void>;
  const factory = vm.runInContext(pageClientScript("dataset"), ctx) as (host: unknown) => void;
  const prefix = `/projects/${encodeURIComponent(project.project_id)}/api/plugins/${DATASET_PLUGIN_ID}`;
  factory({
    root: bench,
    pluginId: DATASET_PLUGIN_ID,
    projectId: () => project.project_id,
    pluginRoute: (path: string) => prefix + path,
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

  const wait = async (predicate: () => boolean, what: string) => {
    for (let i = 0; i < 400; i++) {
      if (predicate()) return;
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    assert.ok(predicate(), `timed out waiting for ${what}`);
  };
  await wait(() => Boolean(bench.querySelector(`[data-dataset-id="${a.id}"]`)), "initial dataset list");
  return { testHome, project, prefix, bench, a, b, readStored, wait, winTarget, docTarget, toasts, refresh: () => refresh({ signal: life.signal }) };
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

test("P1-91: Dataset client renders truncated AI reply via showFailure with its diagnostic callId", { timeout: 45_000 }, async t => {
  const raw = JSON.stringify({ name: "截止" });
  const zhWords = pageTextForPacks("zh", chinesePagePacks("dataset"));
  const f = await mountDatasetClient(t, { modelAnswer: () => truncatedReply(raw), acceptLanguage: "zh" });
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

test("Dataset reads snapshots on demand, refreshes visible history and retries without showing the previous table", { timeout: 45_000 }, async t => {
  let attempts = 0;
  const f = await mountDatasetClient(t, { intercept: async (url, _init, next) => {
    if (url.includes("/versions") && ++attempts === 2) throw new Error("versions unavailable");
    return next();
  } });
  const db = openDatasetStore(f.testHome.home, f.project.project_id);
  try {
    db.saveVersion(f.a.id, "A 快照");
    db.saveVersion(f.b.id, "B 快照");
  } finally { db.close(); }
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
  const other = openDatasetStore(f.testHome.home, f.project.project_id);
  try { other.saveVersion(f.b.id, "B 新快照"); } finally { other.close(); }
  await f.refresh();
  assert.equal(f.bench.querySelectorAll("[data-version-preview]").length, 2);
  assert.equal(version(), "B 新快照");
});

test("Dataset previews spreadsheet escapes exactly as imported, and restores a columnless draft with its title and description", { timeout: 45_000 }, async t => {
  const f = await mountDatasetClient(t);
  const find = (name: string) => f.bench.querySelector(`[data-dataset-${name}]`)!;
  const idle = () => f.bench.getAttribute("aria-busy") === "false";
  const db = openDatasetStore(f.testHome.home, f.project.project_id);
  try {
    db.update(f.a.id, { columns: [], rows: [], title: "初稿", description: "说明一" });
    db.saveVersion(f.a.id, "旧版");
    db.update(f.a.id, { title: "现稿", description: "说明二" });
  } finally { db.close(); }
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
  const shown = f.bench.querySelector(".dataset-preview")!.querySelectorAll("td").map(cell => cell.textContent);
  assert.deepEqual(shown, ["=1+2", "'+44", "'-2.3e-4", "@abc", "'普通文本"]);
  assert.equal(f.readStored(f.a.id).columns.length, 0);
  find("import").click();
  await f.wait(() => idle() && f.readStored(f.a.id).rows.length === shown.length, "replacement imported");
  assert.deepEqual(f.readStored(f.a.id).rows.map(row => row.cells["col-1"]), shown);
  f.toasts.at(-1)!.undo!();
  await f.wait(restored, "initial import can be undone");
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
    find("paste-open").click();
    await f.wait(() => ready() && paste.checkVisibility(), "open paste preview");
    paste.value = "name\nLee\nKim";
    paste.dispatchEvent({ type: "input" });
    assert.deepEqual(values(), [["A 原内容"]]);
    find("import").click();
    await f.wait(() => ready() && f.toasts.length >= 1, "paste result");
    assert.deepEqual(values(), [["Lee"], ["Kim"]]);
    const pasteMsg = f.toasts.at(-1)!.text;
    assert.equal(pasteMsg, words("dataset.import.done", { count: 2 }));
    assert.ok(!pasteMsg.toLowerCase().includes({ zh: "文件", en: "file", ja: "ファイル" }[acceptLanguage]),
      "a paste does not claim the person imported a file");
    const csv = "name\nJo";
    find("paste-open").click();
    await f.wait(() => ready() && paste.checkVisibility(), "open file preview");
    const bytes = Uint8Array.from(Buffer.from(csv));
    input.files = [{ size: bytes.byteLength, arrayBuffer: async () => bytes.buffer }];
    input.dispatchEvent({ type: "change" });
    await f.wait(() => ready() && paste.value === csv, "file preview");
    assert.deepEqual(values(), [["Lee"], ["Kim"]]);
    find("import").click();
    await f.wait(() => ready() && f.toasts.length >= 2, "file result");
    assert.deepEqual(values(), [["Jo"]]);
    const fileMsg = f.toasts.at(-1)!.text;
    assert.equal(fileMsg, words("dataset.import.done", { count: 1 }));
    if (acceptLanguage === "en") assert.ok(fileMsg.endsWith("1 row"));
    assert.equal(note.hidden, true);
    assert.deepEqual(f.readStored(f.b.id), f.b, "another table is not replaced");
  });
}

test("W2-18-DATASET-01/02: a file preview can be cancelled, keeps intervening writes for undo and respects placement invalidation during import", { timeout: 45_000 }, async t => {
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

  const openImport = async () => {
    f.bench.querySelector("[data-dataset-paste-open]")!.click();
    await f.wait(() => workspace.dataset.panel === "csv", "open import");
  };
  const confirm = () => f.bench.querySelector("[data-dataset-import]")!.click();
  const problem = f.bench.querySelector("[data-csv-problem]")!;
  const readyFile = () => f.wait(() => f.bench.querySelector("[data-dataset-csv]")!.value === csv && !f.bench.querySelector(".dataset-preview")!.hidden, "file preview");
  await openImport();
  // 1. R-04: a file whose text cannot be told is refused with why, and the table stays as it was.
  file(async () => Buffer.from("82b182f182c982bf82cd", "hex"));
  await f.wait(() => reads === 1 && !problem.hidden, "unknown encoding settles");
  assert.equal(problem.textContent, pageTextForPacks("zh", chinesePagePacks("dataset"))("dataset.import.encoding"));
  assert.equal(importCalls.length, 0);
  assert.deepEqual(values(f.a.id), [["A 原内容"]]);

  // 2. Failed file read preserves unsaved edits and allows retry.
  f.bench.querySelector("[data-panel-back]")!.click();
  descInput.value = "保留我的说明";
  descInput.dispatchEvent({ type: "input" });
  await openImport();
  file(async () => { throw new Error("fixture file unreadable"); });
  await f.wait(() => reads === 2 && !problem.hidden, "failed read settles");
  assert.equal(problem.textContent, pageTextForPacks("zh", chinesePagePacks("dataset"))("dataset.import.read-error"));
  assert.equal(descInput.value, "保留我的说明");
  assert.equal(importCalls.length, 0);

  // 3. Cancel while reading. The late file never replaces the text of another preview.
  const readEntered = Promise.withResolvers<void>();
  const releaseRead = Promise.withResolvers<void>();
  t.after(() => releaseRead.resolve());
  file(async () => { readEntered.resolve(); await releaseRead.promise; return encoded; });
  await readEntered.promise;
  assert.ok(!workspace.inert);
  f.bench.querySelector("[data-panel-back]")!.click();
  await openImport();
  const paste = f.bench.querySelector("[data-dataset-csv]")!;
  paste.value = "Name\nUntouched";
  paste.dispatchEvent({ type: "input" });
  releaseRead.resolve();
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(paste.value, "Name\nUntouched");
  assert.equal(importCalls.length, 0);
  file(async () => encoded);
  await readyFile();
  const external = openDatasetStore(f.testHome.home, f.project.project_id);
  try { external.importCsv(f.a.id, "名称\n其他客户端内容"); } finally { external.close(); }
  assert.deepEqual(values(f.a.id), [["其他客户端内容"]]);
  assert.equal(paste.value, csv);
  assert.equal(importCalls.length, 0);
  holdImportResponse = true;
  confirm();
  await importResponseHeld.promise;
  assert.deepEqual(f.bench.querySelectorAll("[data-dataset-kept]").map(box => box.inert), [true, true], "grid locked during replacement");
  f.bench.dispatchEvent({ type: "molis-work:select-item", detail: { itemId: null, directory: true } });
  assert.equal(workspace.hidden, false);
  releaseImportResponse.resolve();
  await f.wait(() => f.bench.getAttribute("aria-busy") === "false" && workspace.hidden, "back waits for the confirmed import");
  assert.deepEqual(values(f.a.id), [["导入行", "来自真实文件"]]);
  assert.equal(f.readStored(f.a.id).description, "保留我的说明");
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
  await openImport();
  file(async () => encoded);
  await readyFile();
  confirm();
  await importResponseHeld.promise;
  f.winTarget.dispatchEvent({ type: "molis:placement-changed", detail: { mode: "move", from: { kind: "dataset", id: f.a.id }, to: { kind: "dataset" } } });
  assert.equal(workspace.hidden, true);
  releaseImportResponse.resolve();
  await f.wait(() => f.bench.getAttribute("aria-busy") === "false", "held response finishes");
  assert.equal(workspace.hidden, true, "editor invalidation during import response must not reopen stale table");
  assert.deepEqual(f.readStored(f.b.id), f.b);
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

test("P1-21①: Dataset discard-new 409 clears data-stage-new and delete closes editor even if data-stage-new clears mid-flight", { timeout: 45_000 }, async t => {
  let createdId = "";
  let beforeOpen: "edit" | "snapshot" | undefined;
  let clearStageNewOnDelete = false;
  const f = await mountDatasetClient(t, {
    intercept: async (url, init, next) => {
      const path = new URL(url, "http://localhost").pathname;
      const result = await next();
      if (init.method === "POST" && path.endsWith("/datasets")) {
        createdId = (result as { dataset: { id: string } }).dataset.id;
        if (beforeOpen) {
          const store = openDatasetStore(f.testHome.home, f.project.project_id);
          try {
            if (beforeOpen === "snapshot") store.saveVersion(createdId, "协作者的快照");
            else store.edit(createdId, { read_version: store.get(createdId)!.version, title: "协作者已编辑" });
          } finally { store.close(); }
        }
      }
      if (init.method === "POST" && path.endsWith("/delete") && clearStageNewOnDelete) {
        clearStageNewOnDelete = false;
        f.bench.removeAttribute("data-stage-new");
      }
      return result;
    },
  });
  const workspace = f.bench.querySelector("[data-dataset-stage-workspace]")!;
  const confirmBox = f.bench.querySelector("[data-dataset-confirm]")!;
  const note = f.bench.querySelector("[data-dataset-note]")!;
  const discardBtn = () => f.bench.querySelector("[data-dataset-delete][data-stage-discard-new]")!;
  const idle = () => f.bench.getAttribute("aria-busy") === "false";

  const create = async (other?: typeof beforeOpen) => {
    beforeOpen = other;
    createdId = "";
    f.bench.querySelector("[data-dataset-new]")!.click();
    await f.wait(() => idle() && !workspace.hidden && createdId !== "", "new table opens");
    assert.equal(f.bench.hasAttribute("data-stage-new"), !other, "another person edited or kept this table");
    return createdId;
  };

  const firstId = await create();
  const external = openDatasetStore(f.testHome.home, f.project.project_id);
  try {
    const fresh = external.get(firstId)!;
    external.edit(firstId, { read_version: fresh.version, title: "别处修改后的新表" });
  } finally { external.close(); }

  discardBtn().click();
  await f.wait(() => confirmBox.open, "discard confirm opens");
  confirmBox.close("ok");
  await f.wait(() => idle() && !note.hidden, "409 discard failure settles");
  assert.equal(f.bench.hasAttribute("data-stage-new"), false, "409 conflict on discard-new clears data-stage-new");
  assert.equal(workspace.hidden, false, "editor stays open on 409 conflict");
  assert.equal(f.readStored(firstId).title, "别处修改后的新表", "externally edited table is not deleted");

  // 2. Create another new table -> if data-stage-new clears while POST /delete is in flight, successful delete still closes the editor.
  f.bench.querySelector("[data-dataset-back]")!.click();
  await f.wait(() => confirmBox.open, "discard confirm after conflict");
  confirmBox.close("ok");
  await f.wait(() => idle() && workspace.hidden, "back to list");
  const secondId = await create();
  clearStageNewOnDelete = true;
  discardBtn().click();
  await f.wait(() => confirmBox.open, "second discard confirm opens");
  confirmBox.close("ok");
  await f.wait(() => idle() && workspace.hidden, "delete closes editor even when data-stage-new cleared mid-flight");
  assert.equal(f.bench.querySelector(`[data-dataset-id="${secondId}"]`), null);

  assert.equal(f.readStored(await create("edit")).title, "协作者已编辑");
  await create("snapshot");
});

test("the directory lists tables by last edit", async t => {
  installHostUiText();
  const db = memoryPluginDatabase(DATASET_DATABASE.schema);
  t.after(() => db.close());
  const store = new DatasetStore({ ...db, run: (sql, args = []) => db.raw.prepare(sql).run(...args) }, "project");
  t.mock.timers.enable({ apis: ["Date"] });
  const first = store.create({ title: "Draft" });
  t.mock.timers.tick(1);
  const blank = store.create({});
  t.mock.timers.tick(1);
  store.update(first.id, { title: "Workshop attendance" });

  const id = datasetManifest.plugin_uuid;
  const action = datasetManifest.actions!.find(item => item.capability_id === "dataset.directory.list")!;
  const handlers = createDatasetActionHandlers({ ...ownPartitionStores(run => run(store)), modelAvailability: () => ({ available: true }) });
  const { boundActions } = createIsolatedPluginHarness({
    defaultCaller: { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "isolated-test-project", audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: action.action.permissions },
    plugins: [{
      id, actions: [{ ...action, provider: { provider_id: id, kind: "plugin", title: datasetManifest.name }, availability: { available: true } }],
      invoke: (ref, input, caller) => handlers.find(handler => handler.capability_id === ref.capability_id)!
        .handle({ ...caller, beforeEffect: async () => assert.fail("listing must not write") }, input),
    }],
  });
  await runWithLocale("zh", () => runWithRegisteredText(pluginPackageText(datasetManifest)!, async () => {
    assert.deepEqual(await boundActions.invoke(actions.directoryList, { limit: 2 }), {
      tools: { page: "directory", search: { key: "common.directory-list.search" } },
      sections: [{ rows: [{ id: first.id, title: "Workshop attendance", kind: "dataset" }, { id: blank.id, title: "未命名数据表", kind: "dataset" }] }], more: 0,
    });
  }));

  // 121-2: shown elsewhere it is its name and size; nothing of its rows goes along.
  const shown = datasetManifest.actions!.find(item => item.capability_id === "dataset.presentation.values")!;
  store.update(first.id, { columns: [{ id: "c1", name: "Name", type: "text" }], rows: [{ id: "r1", cells: { c1: "SECRET" } }] } as never);
  const { items } = await handlers.find(handler => handler.capability_id === shown.capability_id)!.handle({ actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "project", audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: ["dataset:read"], beforeEffect: async () => assert.fail("a read writes nothing") } as never,
    { subjects: [{ kind: "dataset", id: first.id }, { kind: "dataset", id: "gone" }], fields: ["title", "rows", "columns"] } as never) as { items: Array<{ state: string; values?: Record<string, unknown> }> };
  assert.deepEqual(items.map(one => [one.state, one.values?.title, one.values?.rows, one.values?.columns]), [["ok", "Workshop attendance", 1, 1], ["deleted", undefined, undefined, undefined]]);
  assert.doesNotMatch(JSON.stringify(items), /SECRET/);
});
