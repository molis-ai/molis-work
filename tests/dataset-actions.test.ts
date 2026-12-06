// QEA-26: Dataset public actions, availability and actual stored data after migration to the shared binder.
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bindActionClient, LOCAL_PERSON_ACTOR_ID, type ActionCallContext, type ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import { datasetActions as actions, datasetManifest, DATASET_ACTION_PERMISSIONS, parseCsv, toCsv, DATASET_PLUGIN_ID } from "@molis-ai/molis-work-plugin-dataset";
import { datasetContent } from "@molis-ai/molis-work-plugin-dataset/contract";
import { openDatasetStore, openPartitionLibraryDatabase } from "./fixtures/plugin-home-stores.js";
import type { HostCompleteText, MolisWorkProjectRuntime } from "@molis-ai/molis-work-app-local-host";

import { openTestHome } from "./fixtures/test-home.js";

async function fixture(t: test.TestContext, completeText: HostCompleteText | null = null) {
  const { home, host, createProject } = await openTestHome(t, { host: { completeText }, catalogPolicy: true });
  const { reference: ref } = await createProject("Dataset actions", ["dataset"]);
  const caller: ActionCallContext = { actor_id: "owner", project_id: ref.project_id, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: DATASET_ACTION_PERMISSIONS };
  const client = host.actionClient(ref), bound = bindActionClient(client, () => caller);
  const invoke = (key: keyof typeof actions, args: object = {}): Promise<any> => bound.invoke(actions[key] as never, args as never);
  return { home, host, ref, caller, client, bound, invoke };
}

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
  assert.throws(() => store.listPage({ cursor: "bad" }), { code: "dataset.invalid" });
});

test("W5-01-DATASET-01: Dataset registers all business actions; snapshots, CSV and Artifact share original storage", async t => {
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
  await invoke("delete", { id: claimed.id });
  await assert.rejects(f.bound.invoke(actions.update, { id: dataset.id, columns: ["bad"] } as never), { code: "actions.input_invalid" });
  await invoke("update", { id: dataset.id, title: "Edited", read_version: dataset.version });
  assert.equal((await invoke("get", { id: dataset.id })).dataset.title, "Edited");
  await invoke("generate", { id: dataset.id, prompt: "Local column" });
  const csv = '姓名,说明,日期\r\n一骏,"a,b\nline ""quoted""",2026-09-25\r\n小陈,"",2026-09-26';
  const imported = (await invoke("import", { id: dataset.id, csv })).dataset;
  assert.equal(imported.rows.length, 2); assert.equal(imported.rows[0].cells[imported.columns[1].id], 'a,b\nline "quoted"');
  assert.equal(imported.columns[2].type, "date");
  const exported = await invoke("export", { id: dataset.id });
  assert.deepEqual(parseCsv(exported.csv).rows.map(r => r.cells), imported.rows.map((r: any) => r.cells));
  assert.equal(exported.csv, toCsv(imported));
  await assert.rejects(f.bound.invoke(actions.import, { id: dataset.id, csv: 'col\n"broken' }), { code: "dataset.invalid" });
  assert.deepEqual((await invoke("get", { id: dataset.id })).dataset, imported);
  const snapshot = (await invoke("snapshot", { id: dataset.id, note: "Original snapshot" })).version;
  assert.equal((await invoke("versions", { id: dataset.id })).items[0].id, snapshot.id);
  await invoke("update", { id: dataset.id, rows: [] });
  assert.equal((await invoke("rollback", { id: dataset.id, version_id: snapshot.id })).dataset.rows.length, 2);
  const promoted = await invoke("promote", { id: dataset.id });
  assert.equal(promoted.artifact.artifact_id, "dataset-" + dataset.id); assert.equal(promoted.dataset.artifact_version, 1);
  await f.host.withProject(f.ref, runtime => {
    const artifact = runtime.artifacts.query.getArtifactVersion(f.ref.project_id, promoted.artifact)!;
    // A pinned dataset belongs to the Home's person; the actor who pinned it is its producer.
    assert.equal(artifact.owner_actor_id, LOCAL_PERSON_ACTOR_ID); assert.equal(artifact.created_by, "owner"); assert.deepEqual((artifact.payload as any).rows, datasetContent(imported).rows);
  });
  const store = openDatasetStore(f.home, f.ref.project_id), elsewhere = openDatasetStore(f.home, "b"); let foreign: string;
  try { foreign = elsewhere.create({ title: "Private" }).id; assert.equal(store.get(dataset.id).artifact_version, 1); } finally { store.close(); elsewhere.close(); }
  for (const definition of [actions.get, actions.versions, actions.export, actions.delete]) await assert.rejects(f.bound.invoke(definition, { id: foreign }), { code: "dataset.not_found" });
  const another = await fixture(t);
  assert.deepEqual((await another.bound.invoke(actions.list, {})).items, []);
  await f.host.closeProject(f.ref);
  assert.equal((await invoke("versions", { id: dataset.id })).items[0].id, snapshot.id);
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
  assert.deepEqual((await invoke("versions", { id: read.id })).items[0].snapshot.rows, datasetContent(written).rows);
  const promoted = await invoke("promote", { id: read.id });
  await f.host.withProject(f.ref, (runtime: MolisWorkProjectRuntime) => {
    const payload = runtime.artifacts.query.getArtifactVersion(f.ref.project_id, promoted.artifact)!.payload as { rows: object[] };
    assert.deepEqual(payload.rows, datasetContent(late).rows);
  });
});

test("BSH-03 Dataset refuses the joined row write and the next pin uses the edited draft", async t => {
  const { bound, home, host, ref } = await fixture(t);
  const { dataset } = await bound.invoke(actions.create, { title: "Initial draft" });
  const id = dataset.id, sentinel = (await bound.invoke(actions.create, { title: "Constraint fixture" })).dataset;
  await bound.invoke(actions.promote, { id: sentinel.id });
  const db = openPartitionLibraryDatabase(home, ref.project_id, DATASET_PLUGIN_ID);
  try {
    db.exec("CREATE UNIQUE INDEX fail_publication ON datasets ((1)) WHERE artifact_version > 0");
    await assert.rejects(bound.invoke(actions.promote, { id }), /UNIQUE constraint failed/u);
    assert.deepEqual((await bound.invoke(actions.get, { id })).dataset, dataset);
    assert.equal(await host.withProject(ref, ({ artifacts }) => artifacts.query.latestArtifactVersion(ref.project_id, "dataset-" + id)), null);
    db.exec("DROP INDEX fail_publication");
  } finally { db.close(); }
  await bound.invoke(actions.update, { id, title: "Later edit" });
  await host.closeProject(ref);
  const pinned = await bound.invoke(actions.promote, { id });
  assert.equal(pinned.recovered, false);
  assert.equal(pinned.artifact.version, 1);
  assert.equal(pinned.dataset.title, "Later edit");
  assert.equal(pinned.dataset.publication_pending, undefined);
  const first = await host.withProject(ref, ({ artifacts }) => artifacts.query.getArtifactVersion(ref.project_id, pinned.artifact));
  assert.equal(first?.title, "Later edit");
  assert.equal((await bound.invoke(actions.promote, { id })).artifact.version, 2);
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

for (const mode of ["missing", "failure", "empty", "cancel", "edit", "delete", "success"] as const) test(`Dataset explicit AI ${mode} preserves current data and permissions`, async t => {
  const entered = Promise.withResolvers<void>(), released = Promise.withResolvers<void>(); let calls = 0;
  const f = await fixture(t, mode === "missing" ? null : async prompt => {
    calls++; assert.match(prompt, /计划截止日期/);
    if (mode === "failure") throw new Error("Fixture failure");
    if (mode === "empty") return " ";
    if (mode !== "success") { entered.resolve(); await released.promise; }
    return "截止日期";
  });
  const { dataset } = await f.bound.invoke(actions.create, {});
  await f.bound.invoke(actions.generate, { id: dataset.id, prompt: "原列" }); assert.equal(calls, 0);
  await assert.rejects(f.client.invoke({ ...f.caller, permissions: ["dataset:read", "dataset:write"] }, actions.generateAi, { id: dataset.id, prompt: "计划截止日期" }), { code: "actions.forbidden" });
  const abort = new AbortController();
  const pending = f.client.invoke({ ...f.caller, signal: abort.signal }, actions.generateAi, { id: dataset.id, prompt: "计划截止日期" });
  if (mode === "success") { assert.equal((await pending).dataset.columns.at(-1)!.name, "截止日期"); return; }
  const rejection = mode === "edit" ? Promise.resolve() : assert.rejects(pending, mode === "missing" ? { code: "actions.connection_required" } : mode === "failure" ? { code: "plugin.model_failed", message: "模型请求失败，请重试" } : mode === "empty" ? /没有返回有效列名/
    : mode === "cancel" ? { name: "AbortError" } : { code: "dataset.not_found" });
  if (mode === "edit") {
    // B-D1: the column name is paid for; a table edited while the model answered still gets it, on its latest version.
    await entered.promise;
    const edited = (await f.bound.invoke(actions.update, { id: dataset.id, title: "Concurrent edit" })).dataset;
    released.resolve();
    const done = (await pending).dataset;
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
    { ...f.caller, allowed_actions: [{ capability_id: listed.capability_id, version: listed.version, provider_id: listed.provider.provider_id }] },
  ]) {
    const result = await f.client.invoke(caller, actions.list, {});
    assert.equal(result.ai_available, false); assert.match(result.ai_unavailable_reason!, /权限/);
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
  let reply = "🟢".repeat(81);
  const f = await fixture(t, async () => reply);
  const { dataset } = await f.bound.invoke(actions.create, {});
  const added = (await f.bound.invoke(actions.generateAi, { id: dataset.id, prompt: "状态灯" })).dataset;
  assert.equal(added.columns.at(-1)!.name, "🟢".repeat(81));
  reply = " ";
  await assert.rejects(f.bound.invoke(actions.generateAi, { id: dataset.id, prompt: "状态灯" }), { code: "dataset.invalid", message: /没有返回有效列名/ });
  assert.equal((await f.bound.invoke(actions.get, { id: dataset.id })).dataset.columns.length, 1);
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
  const project = await createProject("Dataset large import", ["dataset"]);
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

test("B2-G5-M1: a CSV that fits the import but whose table would not fit its save is refused on the spot and the table is left as it was", async t => {
  const { createProject, web } = await openTestHome(t, { host: { completeText: null }, catalogPolicy: true });
  const project = await createProject("Dataset oversize import", ["dataset"]);
  const base = `/projects/${encodeURIComponent(project.project_id)}/api/plugins/2c190cf4-acdf-4090-b805-ddfbc6327da3/datasets`;
  const created = await web.post<{ dataset: { id: string; version: number } }>(base, { title: "大表", columns: [{ name: "原列" }], rows: [{ cells: {} }] });
  const before = await web.get<{ dataset: { version: number; columns: unknown[]; rows: unknown[] } }>(`${base}/${encodeURIComponent(created.dataset.id)}`);
  // A CSV of about 3.3 MB with short cells: well under the import's 8 MB body, but every saved row and cell carries an id, so the table it becomes (about 9.7 MB) is larger than 8 MB.
  const cell = "x".repeat(10);
  const csv = "a,b,c,d,e\n" + Array.from({ length: 60_000 }, () => [cell, cell, cell, cell, cell].join(",")).join("\n");
  assert.ok(Buffer.byteLength(csv) > 3_000_000 && Buffer.byteLength(csv) < 4_000_000);
  await assert.rejects(web.post(`${base}/${encodeURIComponent(created.dataset.id)}/import-csv`, { csv }),
    { status: 413, code: "dataset.too_large" });
  const after = await web.get<{ dataset: { version: number; columns: unknown[]; rows: unknown[] } }>(`${base}/${encodeURIComponent(created.dataset.id)}`);
  assert.deepEqual(after.dataset, before.dataset);
});
