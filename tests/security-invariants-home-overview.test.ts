import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { LocalProjectDatabase, mainOverviewLibrary, openPluginProjectLibrary, pluginOverviewFor } from "@molis-ai/molis-work-app-local-host";
import { defineBackgroundTasksAction, defineRunsOverviewAction } from "@molis-ai/molis-work-contracts/platform/actions";
import { OVERVIEW_TABLE_SQL, type PluginInstanceRecord, type PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { codingManifest } from "@molis-ai/molis-work-plugin-coding";
import { installIdentity } from "@molis-ai/molis-work-plugin-runtime";
import { inspectActionDeclarations, isProjectReadQuery } from "@molis-ai/molis-work-plugin-sdk";
import { partitionRoot } from "@molis-ai/molis-work-module-projects";
import { openOverviewIndex } from "@molis-ai/molis-work-storage";
import { openTestHome } from "./fixtures/test-home.js";

/*
 * S-49 (V17, batch 108): the Home's lists across partitions read only what plugins wrote into the overview. A main-database plugin writes
 * through `services.overview`, which stamps its installation, takes only the kinds its Manifest declares, refuses an installation no longer
 * running, and keeps a row with the business write it sums up or not at all. A project's own panels call only read-only project queries.
 */

const ROW = { row_id: "s1", title: "会话", state: "running", waiting: false, updated_at: "2026-11-26T10:00:00.000Z" } as const;

// A main-database plugin that declares overview kinds: Coding's Manifest with its tables in the project's library, as a plugin without a
// library of its own keeps them (Coding itself now keeps one in each partition). The overview table there is the platform's, not the plugin's.
const { deletion: _deletion, pinned_rows: _pinned, ...codingTables } = codingManifest.databases!.partition!;
const mainDatabasePlugin: PluginManifest = { ...codingManifest, databases: { project: { ...codingTables, schema: codingTables.schema.replace(OVERVIEW_TABLE_SQL, "") } } };

test("S-49 UPP-37 services.overview stamps the installation, writes only declared kinds, refuses a stopped installation, and changes with the business write or not at all", { timeout: 60_000 }, async t => {
  const home = await openTestHome(t);
  const project = await home.createProject("Overview", ["coding"]);
  const store = new LocalProjectDatabase(project.database_path);
  t.after(() => store.close());
  const library = openPluginProjectLibrary({ db: store.db, path: store.path }, mainDatabasePlugin, () => {}, { install_id: "overview-security", installation_generation: "1" }).client;
  const installId = installIdentity(mainDatabasePlugin);
  let state: PluginInstanceRecord["state"] = "running";
  const record = () => ({ install_id: installId, plugin_id: mainDatabasePlugin.plugin_uuid, state }) as PluginInstanceRecord;
  const context = { install_id: installId };
  const changed: string[] = [];
  // As the overview index joins: one copy of its read per transaction, after the commit; a rolled-back savepoint drops what it registered.
  const read = () => changed.push(installId);
  // Its mark goes in before the COMMIT: the write's own connection already sees the business row, another connection not yet.
  const outside = new DatabaseSync(store.path, { readOnly: true });
  t.after(() => outside.close());
  const ownRows = (db: { prepare(sql: string): { get(...values: string[]): unknown } }) =>
    (db.prepare("SELECT count(*) AS n FROM plugin_overview_rows WHERE install_id = ?").get(installId) as { n: number }).n;
  const marks: Array<{ readonly inside: number; readonly outside: number }> = [];
  const mark = () => { marks.push({ inside: ownRows(store.db), outside: ownRows(outside) }); };
  const overview = pluginOverviewFor(mainDatabasePlugin, context, library, store.db, () => {}, record, hooks => { hooks.beforeCommit(mark, true); hooks.afterCommit(read, true); });
  assert.ok(overview, "a plugin that keeps its data in the main database and declares overview kinds is given the client");
  const rows = () => store.db.prepare("SELECT install_id, kind, row_id, state FROM plugin_overview_rows ORDER BY install_id, row_id").all() as Array<{ install_id: string; kind: string; row_id: string; state: string }>;
  const write = (body: Parameters<NonNullable<typeof overview>["join"]>[1]) => library.transaction(async () => {}, tx => overview!.join(tx, body));

  await write(rows => rows.upsert("background_task", ROW));
  assert.deepEqual(rows(), [{ install_id: installId, kind: "background_task", row_id: "s1", state: "running" }], "the platform stamps the installation; the plugin names none");
  assert.deepEqual(changed, [installId], "the overview is read again after the commit");
  assert.deepEqual(marks, [{ inside: 1, outside: 0 }], "the mark was written before the COMMIT, inside the write's transaction");
  // A savepoint rolled back takes the mark it registered with it: nothing else in the transaction changed a row, so nothing is marked.
  await library.transaction(async () => {}, tx => overview!.join(tx, rows => {
    tx.savepoint(() => { rows.upsert("background_task", { ...ROW, row_id: "undone" }); return { keep: false, value: undefined }; });
  }));
  assert.deepEqual(marks.length, 1, "the rolled-back savepoint's mark did not run");
  // A business write that fails after its row is written takes the mark with it, as it takes the row.
  await assert.rejects(library.transaction(async () => {}, tx => overview!.join(tx, rows => { rows.upsert("background_task", { ...ROW, row_id: "failed" }); throw new Error("refused"); })));
  assert.deepEqual(marks.length, 1, "a rolled-back write marks nothing");
  // The hooks are the Host's: the plugin's transaction handle carries neither, and a platform table the plugin's SQL tries to write is refused.
  await library.transaction(async () => {}, tx => {
    for (const hook of ["beforeCommit", "afterCommit"]) assert.ok(!(hook in tx), `the plugin's handle has no ${hook}`);
  });
  await assert.rejects(library.transaction(async () => {}, tx => { tx.run("DELETE FROM molis_storage_space"); }),
    (error: Error) => { assert.doesNotMatch(error.message, /no such table/u, "the table is there: the refusal is the boundary's"); return true; }, "the plugin's SQL cannot write the platform's tables");
  assert.deepEqual(marks.length, 1, "and a refused write marks nothing");
  // B2R-07: routine sweeps of absent rows never request a new read of the partition database.
  await write(rows => { rows.remove("background_task", "absent"); rows.removePrefix("background_task", "absent:"); });
  assert.deepEqual(changed, [installId]);
  // Another installation's rows in the same table are not this one's to change.
  store.db.prepare("INSERT INTO plugin_overview_rows (install_id, kind, row_id, title, state, waiting, updated_at) VALUES ('someone-else', 'background_task', 's1', 'x', 'running', 0, ?)").run(ROW.updated_at);
  await library.transaction(async () => {}, tx => overview.join(tx, rows => {
    rows.remove("background_task", "absent");
    tx.savepoint(() => {
      rows.upsert("background_task", { ...ROW, row_id: "rolled-back" });
      return { keep: false, value: undefined };
    });
    rows.removePrefix("background_task", "s");
  }));
  assert.deepEqual(changed, [installId, installId], "removing an existing row refreshes the index");
  assert.deepEqual(rows(), [{ install_id: "someone-else", kind: "background_task", row_id: "s1", state: "running" }], "it reaches only its own rows");

  await assert.rejects(write(rows => rows.upsert("scheduled_run", { row_id: "r", title: "r", due_at: ROW.updated_at, updated_at: ROW.updated_at })), { code: "actions.forbidden" },
    "a kind the Manifest does not declare is refused");
  await assert.rejects(write(rows => rows.upsert("made-up" as never, ROW as never)), { code: "actions.input_invalid" });
  await assert.rejects(write(rows => rows.upsert("background_task", { ...ROW, state: "made-up" } as never)), { code: "actions.input_invalid" }, "a row the SDK's check refuses is refused here too");

  // The row and the business write are one commit: a write that fails takes its row with it.
  await assert.rejects(library.transaction(async () => {}, tx => overview!.join(tx, rows => { rows.upsert("background_task", ROW); throw new Error("the business write failed"); })));
  assert.equal(rows().filter(row => row.install_id === installId).length, 0, "nothing of the failed write is kept");

  // SLIM-20-L1s: prefix deletion handles astral characters and literal SQL wildcard characters.
  await write(writer => {
    for (const row_id of ["🙂%/a", "🙂%/b", "🙂_/a"]) writer.upsert("background_task", { ...ROW, row_id });
    writer.removePrefix("background_task", "🙂%");
  });
  assert.deepEqual(rows().filter(row => row.install_id === installId).map(row => row.row_id), ["🙂_/a"]);
  await write(writer => writer.remove("background_task", "🙂_/a"));
  state = "disabled";
  await assert.rejects(write(rows => rows.upsert("background_task", ROW)), { code: "actions.forbidden" }, "an installation no longer running writes nothing");
  assert.equal(rows().filter(row => row.install_id === installId).length, 0);

  // UPP-34: the same installation can commit and project every row, including those on later source pages.
  state = "running";
  const ids = Array.from({ length: 501 }, (_, i) => `task-${i}`);
  await write(rows => { for (const id of ids) rows.upsert("background_task", { ...ROW, row_id: id }); });
  const index = openOverviewIndex({ homeDirectory: home.home, partitionRoot });
  try {
    const read = index.readLibrary(mainOverviewLibrary(home.home, project.project_id, installId, mainDatabasePlugin));
    assert.ok(read);
    const rowIds: string[] = [];
    for (const page of read) rowIds.push(...page.items.map(row => String(row.row_id)));
    assert.deepEqual(rowIds.sort(), ids.sort(), "every page contains only this installation's rows");
  } finally { index.close(); }
});

test("S-49 a project's panels call only read-only project queries: a provider that writes, calls a model or costs money is not one", () => {
  const tasks = defineBackgroundTasksAction("example.tasks", 1, ["example_task"], "示例", ["example:read"]);
  assert.ok(isProjectReadQuery(tasks));
  assert.ok(!isProjectReadQuery({ ...tasks, operation: "command" }));
  assert.ok(!isProjectReadQuery({ ...tasks, action: { ...tasks.action, effect: "local_write" } }));
  assert.ok(!isProjectReadQuery({ ...tasks, action: { ...tasks.action, permissions: ["model:invoke"] } }));
  assert.ok(!isProjectReadQuery({ ...tasks, action: { ...tasks.action, execution: { cost: "metered" } } } as never));
  assert.ok(!isProjectReadQuery({ ...tasks, action: { ...tasks.action, scope: "home" } }));
  const runs = defineRunsOverviewAction("example.runs.overview", 1, "示例", [], "project");
  assert.deepEqual(inspectActionDeclarations([runs], undefined), []);
  assert.ok(inspectActionDeclarations([{ ...runs, action: { ...runs.action, effect: "local_write" } }], undefined).some(problem => problem.includes("运行概况")),
    "a project runs list that writes fails the Manifest check");
  assert.ok(!("home_aggregate" in runs.action) && !("home_aggregate" in tasks.action), "no action declares a cross-project read any more");
});
