// QEA-26: Dataset public actions, availability and actual stored data after migration to the shared binder.
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bindActionClient, LOCAL_PERSON_ACTOR_ID, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { datasetActions as actions, datasetManifest, DATASET_ACTION_PERMISSIONS, parseCsv, toCsv } from "@molis-ai/molis-work-plugin-dataset";
import { openDatasetStore, openPartitionLibraryDatabase } from "./fixtures/plugin-home-stores.js";
import type { HostCompleteText } from "@molis-ai/molis-work-app-local-host";

import { openTestHome } from "./fixtures/test-home.js";
async function fixture(t: test.TestContext, completeText: HostCompleteText | null = null) {
  const { home, host, createProject } = await openTestHome(t, { host: { completeText }, catalogPolicy: true });
  const { reference: ref } = await createProject("Dataset actions", ["dataset"]);
  const caller: ActionCallContext = { actor_id: "owner", project_id: ref.project_id, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: DATASET_ACTION_PERMISSIONS };
  const client = host.actionClient(ref), bound = bindActionClient(client, () => caller);
  return { home, host, ref, caller, client, bound };
}

test("W5-01-DATASET-01: Dataset registers all business actions; snapshots, CSV and Artifact share original storage", async t => {
  const f = await fixture(t);
  const invoke = (key: keyof typeof actions, args: object = {}): Promise<any> => f.bound.invoke(actions[key] as never, args as never);
  const catalog = await f.bound.discover();
  for (const action of Object.values(actions)) assert.ok(catalog.some(item => item.capability_id === action.capability_id));
  assert.equal(catalog.find(item => item.capability_id === actions.generateAi.capability_id)!.availability.available, false);
  const { dataset } = await invoke("create", { title: "Original" });
  assert.equal((await invoke("list")).datasets[0].id, dataset.id);
  await assert.rejects(f.client.invoke({ ...f.caller, project_id: "b" }, actions.list, {}), { code: "actions.scope_mismatch" });
  await assert.rejects(f.client.invoke({ ...f.caller, permissions: ["dataset:read"] }, actions.create, {}), { code: "actions.forbidden" });
  // A project named in the input is dropped before the handler: the dataset is made in the caller's own project.
  const claimed = (await f.bound.invoke(actions.create, { project_id: "b" } as never)).dataset;
  assert.equal((await invoke("get", { id: claimed.id })).dataset.id, claimed.id);
  await invoke("delete", { id: claimed.id });
  await assert.rejects(f.bound.invoke(actions.update, { id: dataset.id, columns: ["bad"] } as never), { code: "actions.input_invalid" });
  const updated = (await invoke("update", { id: dataset.id, title: "Edited", expected_version: dataset.version })).dataset;
  await assert.rejects(f.bound.invoke(actions.update, { id: dataset.id, title: "Stale", expected_version: dataset.version }), { code: "dataset.conflict" });
  assert.equal((await invoke("get", { id: dataset.id })).dataset.title, "Edited");
  await invoke("generate", { id: dataset.id, prompt: "Local column", expected_version: updated.version });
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
  assert.equal((await invoke("versions", { id: dataset.id })).versions[0].id, snapshot.id);
  await invoke("update", { id: dataset.id, rows: [] });
  assert.equal((await invoke("rollback", { id: dataset.id, version_id: snapshot.id })).dataset.rows.length, 2);
  const promoted = await invoke("promote", { id: dataset.id });
  assert.equal(promoted.artifact.artifact_id, "dataset-" + dataset.id); assert.equal(promoted.dataset.artifact_version, 1);
  await f.host.withProject(f.ref, runtime => {
    const artifact = runtime.artifacts.query.getArtifactVersion(f.ref.project_id, promoted.artifact)!;
    // A pinned dataset belongs to the Home's person; the actor who pinned it is its producer.
    assert.equal(artifact.owner_actor_id, LOCAL_PERSON_ACTOR_ID); assert.equal(artifact.created_by, "owner"); assert.deepEqual((artifact.payload as any).rows, imported.rows);
  });
  const store = openDatasetStore(f.home, f.ref.project_id), elsewhere = openDatasetStore(f.home, "b"); let foreign: string;
  try { foreign = elsewhere.create({ title: "Private" }).id; assert.equal(store.get(dataset.id).artifact_version, 1); } finally { store.close(); elsewhere.close(); }
  for (const definition of [actions.get, actions.versions, actions.export, actions.delete]) await assert.rejects(f.bound.invoke(definition, { id: foreign }), { code: "dataset.not_found" });
  const another = await fixture(t);
  assert.deepEqual((await another.bound.invoke(actions.list, {})).datasets, []);
  await f.host.closeProject(f.ref);
  assert.equal((await invoke("versions", { id: dataset.id })).versions[0].id, snapshot.id);
  await invoke("delete", { id: dataset.id }); assert.deepEqual((await invoke("list")).datasets, []);
});

test("BSH-03 Dataset refuses the joined row write and the next pin uses the edited draft", async t => {
  const { bound, home, host, ref } = await fixture(t);
  const { dataset } = await bound.invoke(actions.create, { title: "Initial draft" });
  const id = dataset.id, sentinel = (await bound.invoke(actions.create, { title: "Constraint fixture" })).dataset;
  await bound.invoke(actions.promote, { id: sentinel.id });
  const db = openPartitionLibraryDatabase(home, ref.project_id, "dataset");
  try {
    db.exec("CREATE UNIQUE INDEX fail_publication ON datasets ((1)) WHERE artifact_version > 0");
    await assert.rejects(bound.invoke(actions.promote, { id }), /UNIQUE constraint failed/u);
    assert.deepEqual((await bound.invoke(actions.get, { id })).dataset, dataset);
    assert.equal(await host.withProject(ref, ({ artifacts }) => artifacts.query.latestArtifactVersion(ref.project_id, "dataset-" + id)), null);
    db.exec("DROP INDEX fail_publication");
  } finally { db.close(); }
  const edited = (await bound.invoke(actions.update, { id, title: "Later edit", expected_version: dataset.version })).dataset;
  await host.closeProject(ref);
  const pinned = await bound.invoke(actions.promote, { id, expected_version: edited.version });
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
  const db = openPartitionLibraryDatabase(home, ref.project_id, "dataset");
  try {
    db.exec("CREATE TRIGGER fail_delete BEFORE DELETE ON datasets BEGIN SELECT RAISE(ABORT, 'fixture delete failure'); END");
    await assert.rejects(bound.invoke(actions.delete, { id: dataset.id }), /not authorized/);
    assert.equal((await bound.invoke(actions.get, { id: dataset.id })).dataset.id, dataset.id);
    assert.equal((await bound.invoke(actions.versions, { id: dataset.id })).versions[0]!.id, saved.version.id);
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
  const rejection = assert.rejects(pending, mode === "missing" ? { code: "actions.connection_required" } : mode === "failure" ? { code: "plugin.model_failed", message: "模型请求失败，请重试" } : mode === "empty" ? /没有返回有效列名/
    : mode === "cancel" ? { name: "AbortError" } : mode === "edit" ? { code: "dataset.conflict" } : { code: "dataset.not_found" });
  if (["cancel", "edit", "delete"].includes(mode)) {
    await entered.promise;
    if (mode === "cancel") abort.abort();
    else if (mode === "edit") await f.bound.invoke(actions.update, { id: dataset.id, title: "Concurrent edit" });
    else await f.bound.invoke(actions.delete, { id: dataset.id });
    released.resolve();
  }
  await rejection;
  if (mode !== "delete") assert.equal((await f.bound.invoke(actions.get, { id: dataset.id })).dataset.columns.length, 1);
});


test("Dataset AI availability follows all required grants and the caller capability allowlist", async t => {
  const f = await fixture(t, async () => "列名");
  for (const caller of [
    { ...f.caller, permissions: ["dataset:read", "model:invoke"] },
    { ...f.caller, allowed_capability_ids: [actions.list.capability_id] },
  ]) {
    const result = await f.client.invoke(caller, actions.list, {});
    assert.equal(result.ai_available, false); assert.match(result.ai_unavailable_reason!, /权限/);
    await assert.rejects(f.client.invoke(caller, actions.generateAi, { id: "irrelevant", prompt: "日期" }), { code: "actions.forbidden" });
  }
  assert.equal((await f.bound.invoke(actions.list, {})).ai_available, true);
});

test("RAC-1612: Dataset counts a column name, title, description and snapshot note in Unicode characters, as its action schemas do", async t => {
  // README:13 and the maxLength in src/actions.ts count characters; one 🟢 is one character but two UTF-16 units.
  const f = await fixture(t), wide = (count: number) => "🟢".repeat(count);
  const { dataset } = await f.bound.invoke(actions.create, { title: wide(80) });
  assert.equal(dataset.title, wide(80), "create keeps an 80-character title");
  const added = (await f.bound.invoke(actions.generate, { id: dataset.id, prompt: wide(80) })).dataset;
  assert.equal(added.columns.at(-1)!.name, wide(80), "columns.add keeps an 80-character name");
  const described = (await f.bound.invoke(actions.update, { id: dataset.id, description: wide(2000) })).dataset;
  assert.equal(described.description, wide(2000), "update keeps a 2000-character description");
  const { version } = await f.bound.invoke(actions.snapshot, { id: dataset.id, note: wide(80) });
  assert.equal(version.note, wide(80), "a snapshot keeps its whole 80-character note");
});

test("RAC-1613: an AI column name of 80 Unicode characters is added; one of 81 is refused as the model's and adds nothing", async t => {
  let reply = "🟢".repeat(80);
  const f = await fixture(t, async () => reply);
  const { dataset } = await f.bound.invoke(actions.create, {});
  const added = (await f.bound.invoke(actions.generateAi, { id: dataset.id, prompt: "状态灯" })).dataset;
  assert.equal(added.columns.at(-1)!.name, "🟢".repeat(80), "the model's 80-character name is kept");
  reply = "🟢".repeat(81);
  await assert.rejects(f.bound.invoke(actions.generateAi, { id: dataset.id, prompt: "状态灯" }),
    { code: "dataset.invalid", message: /没有返回有效列名/ }, "81 characters is refused as the model's answer, not by the store");
  assert.equal((await f.bound.invoke(actions.get, { id: dataset.id })).dataset.columns.length, 1, "the refused name adds no column");
});

test("RAC-1614: a table received from a workflow cuts its title at 80 whole Unicode characters", async t => {
  const home = await mkdtemp(join(tmpdir(), "dataset-receive-")), store = openDatasetStore(home, "a");
  t.after(async () => { store.close(); await rm(home, { recursive: true, force: true }); });
  const received = store.receiveCsv("rac-1614", "表" + "🟢".repeat(80), "列\n值");
  assert.equal(received.title, "表" + "🟢".repeat(79), "the title keeps 80 whole characters, never half of one");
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
    csv, expected_version: created.dataset.version,
  });
  assert.equal(imported.dataset.rows.length, 1_400);
});
