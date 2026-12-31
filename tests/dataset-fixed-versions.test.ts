import { requestsOver } from "./fixtures/plugin-requests.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { type TestContext } from "node:test";
import { ActionError, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { ActionService } from "@molis-ai/molis-work-kernel";
import { createIsolatedPluginHarness } from "@molis-ai/molis-work-test-kit";
import { openTestSqlite } from "@molis-ai/molis-work-test-kit/sqlite";
import { createDatasetActionHandlers, DATASET_ACTION_PERMISSIONS, DATASET_DATABASE, DATASET_PLUGIN_ID, datasetActions, datasetManifest,
  DatasetStore } from "@molis-ai/molis-work-plugin-dataset";
import { ownPartitionStores } from "@molis-ai/molis-work-plugin-sdk";
import { callStores } from "./fixtures/call-stores.js";
import { DATASET_ARTIFACT_TYPE_ID } from "@molis-ai/molis-work-plugin-dataset/contract";

const content = { title: "", description: "  原文\n  ", columns: [{ name: "值", type: "text" }, { name: "值", type: "number" }], rows: [["A, B", "001"]] };

/** The fixed version is served at the plugin boundary. The Dataset action, its receipt and its transaction are real. */
function fixture(t: TestContext, readJson: (uuid: string) => Promise<unknown>) {
  const db = openTestSqlite(":memory:");
  t.after(() => { db.close(); });
  db.exec(DATASET_DATABASE.schema);
  const store = new DatasetStore({ requests: requestsOver(db),
    get: (sql, params = []) => db.prepare<unknown[], Record<string, unknown>>(sql).get(...params),
    all: (sql, params = []) => db.prepare<unknown[], Record<string, unknown>>(sql).all(...params),
    run: (sql, params = []) => db.prepare(sql).run(...params),
  }, "project", run => db.transaction(run).immediate());
  const service = new ActionService();
  const action = datasetActions.artifactContinue;
  const { stores, within } = callStores<DatasetStore>(run => run(store));
  const handlers = createDatasetActionHandlers({ ...stores, modelAvailability: () => ({ available: true }),
    fixed: { readJson, latest: () => new Map(), fix: async () => assert.fail("a copy never pins") } });
  service.registerProvider({ provider: { provider_id: DATASET_PLUGIN_ID, title: "Dataset", kind: "plugin", project_id: "project" },
    definitions: [action], handlers: handlers.filter(h => h.capability_id === action.capability_id).map(within) });
  const caller: ActionCallContext = { actor_id: "reader", project_id: "project", audience: "user",
    principal: { kind: "human", entry: "workbench" }, permissions: DATASET_ACTION_PERMISSIONS };
  const harness = createIsolatedPluginHarness({ plugins: [{ id: DATASET_PLUGIN_ID, actions: service.discover(caller),
    invoke: (ref, input, who) => service.invoke(who, ref, input) }] });
  const version_uuid = randomUUID();
  const copy = (who = caller, uuid = version_uuid, inline?: unknown) => harness.actions.invoke(who, { capability_id: datasetManifest.push!.kinds[0]!.continue_action }, {
    request_id: "save", artifact: { version_uuid: uuid, ...(inline ? { content_kind: "inline", payload: inline } : { content_kind: "reference", content_ref: uuid }), artifact_type_id: DATASET_ARTIFACT_TYPE_ID, availability: "available" },
  });
  return { db, store, copy, caller, version_uuid };
}

test("Dataset refuses a broken row, and a failed receipt leaves no partial table or stale request", async t => {
  let value = { ...content, rows: [["one cell missing"]] };
  const { db, store, copy } = fixture(t, async () => value);
  await assert.rejects(copy(), { code: "dataset.invalid", text_key: "common.error.invalid" });
  assert.deepEqual(store.list(), []);
  await assert.rejects(copy(undefined, undefined, content), { code: "dataset.invalid", text_key: "dataset.error.fixed-required" });
  assert.deepEqual(store.list(), []);
  value = content;
  db.exec("CREATE TRIGGER fail_receipt BEFORE INSERT ON idempotency_records BEGIN SELECT RAISE(ABORT, 'receipt rejected'); END");
  await assert.rejects(copy(), { message: "receipt rejected" });
  assert.deepEqual(store.list(), []);
  db.exec("DROP TRIGGER fail_receipt");
  await copy();
  const first = store.list()[0]!;
  const table = store.get(first.id);
  assert.deepEqual([table.title, table.description, table.columns.map(c => [c.name, c.type]), table.columns.map(c => table.rows[0]!.cells[c.id])],
    ["", "  原文\n  ", [["值", "text"], ["值", "number"]], ["A, B", "001"]]);
  await assert.rejects(copy(undefined, randomUUID()), { code: "actions.request_reused", text_key: "common.error.request-reused" });
  assert.deepEqual(store.list(), [first]);
});

test("Dataset refuses a late save if authority changes while the fixed version is being read", async t => {
  const started = Promise.withResolvers<string>(), result = Promise.withResolvers<unknown>();
  const { store, copy, caller, version_uuid } = fixture(t, async uuid => { started.resolve(uuid); return result.promise; });
  let allowed = true;
  const waiting = copy({ ...caller, assert_authority_current() {
    if (!allowed) throw new ActionError("actions.forbidden", "revoked", { text_key: "" });
  } });
  assert.equal(await started.promise, version_uuid);
  allowed = false;
  result.resolve(content);
  await assert.rejects(waiting, { code: "actions.forbidden" });
  assert.deepEqual(store.list(), []);
  await copy();
  assert.equal(store.list()[0]?.description, content.description);
});

test("Dataset edits one cell of a wide copy without sending or touching the rest", async t => {
  const columns = Array.from({ length: 64 }, (_, i) => ({ name: String(i), type: "text" }));
  const cells = columns.map(column => column.name);
  const { store, copy } = fixture(t, async () => ({ ...content, columns, rows: Array(3000).fill(cells) }));
  await copy();
  const table = store.get(store.list()[0]!.id);
  assert.equal(table.rows[2999]!.cells[table.columns[63]!.id], "63");
  const row = table.rows[1500]!, column = table.columns[2]!.id;
  const saved = store.edit(table.id, { read_version: table.version, title: "编辑后的预算", rows: [{ id: row.id, cells: { [column]: "改" } }], edited_cells: [{ row_id: row.id, column_id: column }] });
  assert.deepEqual(saved.rows.map(changed => changed.cells), [{ ...row.cells, [column]: "改" }]);
  const after = store.get(table.id);
  assert.deepEqual([after.title, after.rows.length], ["编辑后的预算", 3000]);
  assert.deepEqual(after.rows.filter((_, i) => i !== 1500), table.rows.filter((_, i) => i !== 1500));
});

test("P1-23 promoting an untitled dataset stores empty title '' instead of localized placeholder while preview still formats display title", async t => {
  const db = openTestSqlite(":memory:");
  t.after(() => { db.close(); });
  db.exec(DATASET_DATABASE.schema);
  const store = new DatasetStore({ requests: requestsOver(db),
    get: (sql, params = []) => db.prepare<unknown[], Record<string, unknown>>(sql).get(...params),
    all: (sql, params = []) => db.prepare<unknown[], Record<string, unknown>>(sql).all(...params),
    run: (sql, params = []) => db.prepare(sql).run(...params),
  }, "project", run => db.transaction(run).immediate());
  const fixedCalls: Array<{ title: string; content: unknown }> = [];
  const versionUuid = randomUUID();
  const service = new ActionService();
  const handlers = createDatasetActionHandlers({
    ...ownPartitionStores(run => run(store)),
    modelAvailability: () => ({ available: true }),
    fixed: {
      latest: () => new Map(),
      async readJson() { return fixedCalls.at(-1)!.content; },
      async fix(entry) {
        fixedCalls.push({ title: entry.title, content: "json" in entry.content ? entry.content.json : null });
        return { version: { version_uuid: versionUuid, ordinal: 1 }, created: true } as never;
      },
    },
  });
  service.registerProvider({
    provider: { provider_id: DATASET_PLUGIN_ID, title: "Dataset", kind: "plugin", project_id: "project" },
    definitions: [datasetActions.create, datasetActions.restore, datasetActions.artifactPin, datasetActions.artifactPreview],
    handlers: handlers.filter(h => [datasetActions.create.capability_id, datasetActions.restore.capability_id, datasetActions.artifactPin.capability_id, datasetActions.artifactPreview.capability_id].includes(h.capability_id)),
  });
  const caller: ActionCallContext = {
    actor_id: "reader", project_id: "project", audience: "user",
    principal: { kind: "human", entry: "workbench" }, permissions: DATASET_ACTION_PERMISSIONS,
  };
  const created = await service.invoke(caller, datasetActions.create, {}) as { dataset: { id: string; title: string } };
  assert.equal(created.dataset.title, "", "untitled table created with empty title");
  await service.invoke(caller, datasetActions.artifactPin, { subject_id: created.dataset.id });
  assert.equal(fixedCalls[0]!.title, "", "fixed version stores empty title '' rather than localized placeholder");
  const preview = await service.invoke(caller, datasetActions.artifactPreview, {
    artifact: { version_uuid: versionUuid, artifact_type_id: DATASET_ARTIFACT_TYPE_ID, availability: "available", content_kind: "reference", content_ref: versionUuid, title: "" },
  }) as { title?: string };
  assert.match(preview.title ?? "", /^.+\.csv$/u, "preview falls back to display title for untitled version");
  assert.notEqual(preview.title, ".csv");
});
