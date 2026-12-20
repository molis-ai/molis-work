import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { openPartitionPluginDatabase, partitionOverviewLibraries, partitionPluginScope } from "@molis-ai/molis-work-app-local-host";
import { defineBackgroundTasksAction, defineRunsOverviewAction } from "@molis-ai/molis-work-contracts/platform/actions";
import { OVERVIEW_TABLE } from "@molis-ai/molis-work-contracts/platform/plugin";
import { codingManifest } from "@molis-ai/molis-work-plugin-coding";
import { installIdentity } from "@molis-ai/molis-work-plugin-runtime";
import { inspectActionDeclarations, isProjectReadQuery, overviewRows } from "@molis-ai/molis-work-plugin-sdk";
import { partitionRoot } from "@molis-ai/molis-work-module-projects";
import { openOverviewIndex } from "@molis-ai/molis-work-service-search";
import { openTestHome } from "./fixtures/test-home.js";

/*
 * S-49 (V17, batch 108 / 113-4): the Home's lists across partitions read only what plugins wrote into `molis_overview_rows` inside
 * their own partition libraries (`databases.partition`). The platform reads read-only, stamps partition and installation, accepts only
 * kinds declared in `overview_projection.kinds`, and keeps rows atomic with the business write. A project's own panels call only
 * read-only project queries.
 */

const ROW = { row_id: "s1", title: "会话", state: "running", waiting: false, updated_at: "2026-11-26T10:00:00.000Z" } as const;

test("S-49 UPP-37 partition overviewRows writes are atomic with the transaction, checked by schema and declared kinds, refused after close, and paginated by the overview index", { timeout: 60_000 }, async t => {
  const home = await openTestHome(t);
  const project = await home.createProject("Overview", [builtinPluginUuid("coding")]);
  const installId = installIdentity(codingManifest);
  const scope = partitionPluginScope(home.home, project.project_id, codingManifest.plugin_uuid, installId);
  let active = true;
  const opened = openPartitionPluginDatabase(scope, home.home, codingManifest, () => {
    if (!active) throw Object.assign(new Error("plugin stopped"), { code: "actions.forbidden" });
  }, { install_id: installId, installation_generation: "1" });
  t.after(() => opened.close());
  const library = opened.client;

  const ownRows = () => {
    const db = new DatabaseSync(scope.libraryPath(), { readOnly: true });
    try { return db.prepare(`SELECT kind, row_id, state FROM ${OVERVIEW_TABLE} ORDER BY kind, row_id`).all().map(row => ({ ...(row as object) })) as Array<{ kind: string; row_id: string; state: string | null }>; }
    finally { db.close(); }
  };
  const write = (body: (rows: ReturnType<typeof overviewRows>, tx: Parameters<Parameters<typeof library.transaction>[1]>[0]) => void) =>
    library.transaction(async () => {}, tx => body(overviewRows(tx), tx));

  await write(rows => rows.upsert("background_task", ROW));
  assert.deepEqual(ownRows(), [{ kind: "background_task", row_id: "s1", state: "running" }]);

  await assert.rejects(write(rows => rows.upsert("background_task", { ...ROW, updated_at: "2026-02-30T10:00:00+08:00" })), { code: "actions.input_invalid" });
  await write(rows => rows.upsert("background_task", { ...ROW, updated_at: "2028-02-29T00:01:00+08:00" }));
  await write(rows => rows.upsert("background_task", ROW));

  // A rolled-back savepoint undoes its overview write.
  await write((rows, tx) => {
    tx.savepoint(() => { rows.upsert("background_task", { ...ROW, row_id: "undone" }); return { keep: false, value: undefined }; });
  });
  assert.deepEqual(ownRows(), [{ kind: "background_task", row_id: "s1", state: "running" }]);

  // A business write that fails after its row is written rolls back the overview row too.
  await assert.rejects(write(rows => { rows.upsert("background_task", { ...ROW, row_id: "failed" }); throw new Error("refused"); }), { message: "refused" });
  assert.deepEqual(ownRows(), [{ kind: "background_task", row_id: "s1", state: "running" }]);

  // The transaction handle exposes no Host hooks, and platform tables are refused by the SQLite owner boundary.
  await library.transaction(async () => {}, tx => {
    for (const hook of ["beforeCommit", "afterCommit"]) assert.ok(!(hook in tx), `the plugin's handle has no ${hook}`);
  });
  await assert.rejects(library.transaction(async () => {}, tx => { tx.run("DELETE FROM molis_storage_space"); }),
    (error: Error & { code?: string }) => {
      assert.equal(error.code, "ERR_SQLITE_ERROR");
      assert.match(error.message, /not authorized|is prohibited/u);
      assert.doesNotMatch(error.message, /no such table/u, "the table is there: the refusal is the boundary's");
      return true;
    }, "the plugin's SQL cannot write the platform's tables");

  // Invalid kinds or row shapes are rejected by the SDK check before writing.
  await assert.rejects(write(rows => rows.upsert("made-up" as never, ROW as never)), { code: "actions.input_invalid" });
  await assert.rejects(write(rows => rows.upsert("background_task", { ...ROW, state: "made-up" } as never)), { code: "actions.input_invalid" });

  // A kind the Manifest does not declare (`scheduled_run`) is ignored by the overview index even if written directly to the library.
  await write(rows => rows.upsert("scheduled_run", { row_id: "undeclared-run", title: "r", due_at: ROW.updated_at, updated_at: ROW.updated_at }));
  const descriptors = partitionOverviewLibraries(home.home, [{ partition_id: project.project_id, plugins: [{ install_id: installId, manifest: codingManifest }] }]);
  assert.equal(descriptors.length, 1);
  const index = openOverviewIndex({ homeDirectory: home.home, partitionRoot });
  try {
    const firstRead = index.readLibrary(descriptors[0]!);
    assert.ok(firstRead);
    const kinds = [...firstRead].flatMap(page => page.items.map(row => String(row.kind)));
    assert.deepEqual(kinds, ["background_task"], "only kinds declared in overview_projection.kinds are projected");
  } finally { index.close(); }

  // SLIM-20-L1s: prefix deletion handles astral characters and literal SQL wildcard characters.
  await write(rows => {
    rows.remove("background_task", "s1");
    rows.remove("scheduled_run", "undeclared-run");
    for (const row_id of ["🙂%/a", "🙂%/b", "🙂_/a"]) rows.upsert("background_task", { ...ROW, row_id });
    rows.removePrefix("background_task", "🙂%");
  });
  assert.deepEqual(ownRows().map(row => row.row_id), ["🙂_/a"]);
  await write(rows => rows.remove("background_task", "🙂_/a"));

  // A stopped/unauthorized installation writes nothing.
  active = false;
  await assert.rejects(write(rows => rows.upsert("background_task", ROW)), { code: "actions.forbidden" }, "an installation no longer running writes nothing");
  assert.deepEqual(ownRows(), []);

  // UPP-34: the same installation can commit and project every row, including those on later source pages.
  active = true;
  const ids = Array.from({ length: 501 }, (_, i) => `task-${i}`);
  await write(rows => { for (const id of ids) rows.upsert("background_task", { ...ROW, row_id: id }); });
  const pagedIndex = openOverviewIndex({ homeDirectory: home.home, partitionRoot });
  try {
    const read = pagedIndex.readLibrary(descriptors[0]!);
    assert.ok(read);
    const rowIds: string[] = [];
    for (const page of read) rowIds.push(...page.items.map(row => String(row.row_id)));
    assert.deepEqual(rowIds.sort(), ids.sort(), "every page contains only this installation's rows");
  } finally { pagedIndex.close(); }
});

test("S-49 a project's panels call only read-only project queries: a provider that writes, calls a model or costs money is not one", () => {
  const tasks = defineBackgroundTasksAction("example.tasks", ["example_task"], "示例", ["example:read"]);
  assert.ok(isProjectReadQuery(tasks));
  assert.ok(!isProjectReadQuery({ ...tasks, operation: "command" }));
  assert.ok(!isProjectReadQuery({ ...tasks, action: { ...tasks.action, effect: "local_write" } }));
  assert.ok(!isProjectReadQuery({ ...tasks, action: { ...tasks.action, permissions: ["model:invoke"] } }));
  assert.ok(!isProjectReadQuery({ ...tasks, action: { ...tasks.action, execution: { cost: "metered" } } } as never));
  assert.ok(!isProjectReadQuery({ ...tasks, action: { ...tasks.action, scope: "home" } }));
  const runs = defineRunsOverviewAction("example.runs.overview", "示例", [], "project");
  assert.deepEqual(inspectActionDeclarations([runs], undefined), []);
  assert.ok(inspectActionDeclarations([{ ...runs, action: { ...runs.action, effect: "local_write" } }], undefined).some(problem => problem.includes("runs overview query")),
    "a project runs list that writes fails the Manifest check");
  assert.ok(!("home_aggregate" in runs.action) && !("home_aggregate" in tasks.action), "no action declares a cross-project read any more");
});
