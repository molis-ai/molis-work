import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { openPartitionPluginDatabase, partitionPluginScope } from "@molis-ai/molis-work-app-local-host/testing";
import type { PluginDatabaseTransaction, PluginManifest, PluginSqlRow } from "@molis-ai/molis-work-contracts/platform/plugin";
import { moveRows } from "@molis-ai/molis-work-plugin-sdk";
import { openDatasetStore, openFormStore, openPartitionLibraryDatabase, openPptStore } from "./fixtures/plugin-home-stores.js";
import { createFormOnce } from "../plugins/native/form/dist/store.js";
import { testPluginUuid } from "./fixtures/plugin-uuids.js";

// `services.database.requests`: a request is done once, whoever repeats it. The platform keeps the record in the plugin's own library, in the very
// transaction the work is written in, and a plugin declares nothing for it.

const REUSED = { code: "actions.request_reused", text_key: "common.error.request-reused" };

/** A plugin that knows nothing of the platform's table: one of its own, over the Host's real library. */
async function library(t: TestContext, schema = "CREATE TABLE notes (id INTEGER PRIMARY KEY, body TEXT NOT NULL);") {
  const home = await mkdtemp(join(tmpdir(), "plugin-requests-")), id = testPluginUuid("com.example.notes"), grants = { revoked: false };
  const manifest: PluginManifest = { plugin_uuid: id, name: "Notes", publisher: { publisher_id: "example" }, entrypoints: [{ deployment: "local", entrypoint: "./entry.mjs" }],
    permissions: ["storage:private", "notes:read", "notes:write"].map(permission => ({ permission, reason: "keeps notes" })), capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] },
    databases: { partition: { version: 1, read_permission: "notes:read", write_permission: "notes:write", schema } } };
  const scope = partitionPluginScope(home, "p", id, "notes-test");
  await mkdir(scope.root, { recursive: true });
  const open = () => openPartitionPluginDatabase(scope, home, manifest, () => { if (grants.revoked) throw new Error("revoked"); }, { install_id: "notes-test", installation_generation: "1" });
  let opened = open();
  t.after(async () => { opened.close(); await rm(home, { recursive: true, force: true }); });
  const note = (key: string, body: string, operation = "create", fail = false) => opened.client.transaction(tx => {
    const done = tx.requests.once({ operation, key, input: { body } }, () => Number(tx.run("INSERT INTO notes (body) VALUES (?)", [body]).changes) && Number(tx.get("SELECT max(id) AS id FROM notes")!.id));
    if (fail) throw new Error("later in the same write");
    return done;
  });
  return { grants, note, count: () => Number(opened.client.get("SELECT count(*) AS n FROM notes")!.n), done: (key: string, operation = "create") => opened.client.requests.done<number>(operation, key), client: () => opened.client, id,
    records() { opened.close(); const db = openPartitionLibraryDatabase(home, "p", id); try { return (db.prepare("SELECT operation, actor_id FROM idempotency_records").all() as { operation: string; actor_id: string }[]).map(({ operation, actor_id }) => ({ operation, actor_id })); } finally { db.close(); opened = open(); } },
    restart() { opened.close(); opened = open(); } };
}

/** A plugin whose entries went from an amount in one currency to one that names it: both tables, and what its `start` does. */
async function entries(t: TestContext, rows: readonly (readonly [id: string, amount: string])[]) {
  const s = await library(t, `CREATE TABLE IF NOT EXISTS entries (id TEXT PRIMARY KEY, amount TEXT NOT NULL, under TEXT);
    CREATE TABLE IF NOT EXISTS entries_2 (id TEXT PRIMARY KEY, amount TEXT NOT NULL CHECK (amount <> ''), currency TEXT, under TEXT REFERENCES entries_2(id));`);
  const run = (sql: string, ...values: string[]) => s.client().transaction(tx => { tx.run(sql, values); });
  await s.client().transaction(tx => { for (const row of rows) tx.run("INSERT INTO entries (id, amount) VALUES (?, ?)", row); });
  const copy = (row: PluginSqlRow, tx: PluginDatabaseTransaction) => { tx.run("INSERT INTO entries_2 (id, amount, under) VALUES (?, ?, ?)", [row.id!, row.amount!, row.under!]); };
  const start = async (how = copy) => { s.restart(); const { moved, failed } = await moveRows(s.client(), { from: "entries", key: "id", to: "entries_2", to_key: "id" }, how); return { moved, failed: failed.map(row => row.key) }; };
  return { ...s, run, start, copy, kept: () => s.client().all("SELECT id, amount FROM entries_2 ORDER BY id").map(row => `${row.id}=${row.amount}`) };
}

test("a request said again gives what it made, also after a restart; the same id for something else is refused and makes nothing", async t => {
  const s = await library(t);
  assert.equal(s.done("r1"), null);
  assert.deepEqual(await s.note("r1", "milk"), { value: 1, again: false });
  assert.deepEqual([await s.note("r1", "milk"), s.count(), s.done("r1")], [{ value: 1, again: true }, 1, { value: 1 }]);
  s.restart();
  assert.deepEqual([await s.note("r1", "milk"), s.count()], [{ value: 1, again: true }, 1]);
  await assert.rejects(s.note("r1", "bread"), REUSED);
  assert.deepEqual([s.count(), s.done("r1")], [1, { value: 1 }]);
  // The same id for another thing a plugin does is another request.
  assert.deepEqual(await s.note("r1", "milk", "copy"), { value: 2, again: false });
});

test("what a request made and the record of it are there together or not at all", async t => {
  const s = await library(t);
  await assert.rejects(s.note("r1", "milk", "create", true), /later in the same write/u);
  assert.deepEqual([s.count(), s.done("r1")], [0, null], "it can be asked for again");
  await assert.rejects(s.client().transaction(tx => tx.requests.once({ operation: "create", key: "r2", input: null }, () => { tx.run("INSERT INTO notes (body) VALUES ('x')"); throw new Error("no"); })), /no/u);
  await assert.rejects(s.client().transaction(tx => tx.requests.once({ operation: "create", key: "r3", input: null }, async () => 1)), { code: "actions.async_required" });
  assert.deepEqual([s.count(), s.done("r2"), s.done("r3")], [0, null, null]);
  // A plugin that catches it and goes on with the same write keeps that write, and nothing of the request.
  assert.equal(await s.client().transaction(tx => {
    tx.run("INSERT INTO notes (body) VALUES ('before')");
    try { tx.requests.once({ operation: "create", key: "r4", input: null }, () => { tx.run("INSERT INTO notes (body) VALUES ('half')"); throw new Error("no"); }); } catch { return "went on"; }
  }), "went on");
  assert.deepEqual([s.count(), s.client().get("SELECT body FROM notes")!.body, s.done("r4")], [1, "before", null]);
  await s.note("r1", "milk");
  assert.equal(s.count(), 2);
});

test("what is asked for is told apart as JSON has it: another date is another request, and a key left out is one that is not there", async t => {
  const s = await library(t), ask = (input: unknown) => s.client().transaction(tx => tx.requests.once({ operation: "remind", key: "r1", input }, () => "made"));
  assert.deepEqual(await ask({ at: new Date(1), note: undefined }), { value: "made", again: false });
  assert.deepEqual(await ask({ at: new Date(1).toISOString() }), { value: "made", again: true });
  await assert.rejects(ask({ at: new Date(2) }), REUSED);
});

test("a table, a deck and a form made by an id are given back to it, and what else is asked for under that id is refused", async t => {
  const home = await mkdtemp(join(tmpdir(), "plugin-requests-made-")), dataset = openDatasetStore(home, "p"), deck = openPptStore(home, "p"), form = openFormStore(home, "p");
  t.after(async () => { for (const store of [dataset, deck, form]) store.close(); await rm(home, { recursive: true, force: true }); });
  for (const [store, make] of [[dataset, (title: string) => dataset.createOnce(title, "r1")], [deck, (title: string) => deck.createOnce(title, "r1")], [form, (title: string) => createFormOnce(form, title, "r1")],
    [dataset, (title: string) => dataset.receiveCsv("r2", title, "a,b\n1,2")], [deck, (title: string) => deck.receive("r2", title, [{ title: "One", bullets: [], notes: "" }])]] as const) {
    const made = make("First"), all = store.list().length;
    assert.equal(make("First").id, made.id);
    assert.throws(() => make("Second"), REUSED);
    assert.equal(store.list().length, all);
  }
});

test("moveRows copies each old row once: what the person deleted or changed in the new table stays so at every later start", async t => {
  const s = await entries(t, [["a", "1"], ["b", "2"], ["c", "3"]]);
  assert.deepEqual([await s.start(), s.kept()], [{ moved: 3, failed: [] }, ["a=1", "b=2", "c=3"]]);
  await s.run("DELETE FROM entries_2 WHERE id = 'b'");
  await s.run("UPDATE entries_2 SET amount = '30' WHERE id = 'c'");
  assert.deepEqual([await s.start(), s.kept()], [{ moved: 0, failed: [] }, ["a=1", "c=30"]]);
  // The person went back to the earlier version for a while: a row it changed was copied already, one it added was not.
  await s.run("UPDATE entries SET amount = '9' WHERE id = 'a'");
  await s.run("INSERT INTO entries (id, amount) VALUES ('d', '4')");
  assert.deepEqual([await s.start(), s.kept()], [{ moved: 1, failed: [] }, ["a=1", "c=30", "d=4"]]);
  // The format of the record is read by others: both tables in the operation, the old row's id as the key.
  assert.deepEqual([s.done("b", "moved:entries:entries_2"), s.done("b", "moved:entries:entries_3")], [{ value: null }, null]);
  assert.deepEqual((await moveRows(s.client(), { from: "ENTRIES", key: "ID", to: "Entries_2", to_key: "ID" }, s.copy)).moved, 0, "SQLite takes it for the same table");
});

test("moveRows takes a number for a row's id only where it stays that number", async t => {
  const s = await library(t, "CREATE TABLE old (id INTEGER PRIMARY KEY); CREATE TABLE kept (id INTEGER PRIMARY KEY); CREATE TABLE worded (id TEXT PRIMARY KEY);");
  await s.client().transaction(tx => { tx.run("INSERT INTO old (id) VALUES (5), (6)"); });
  const to = (table: string, id: (row: PluginSqlRow) => string | number) => moveRows(s.client(), { from: "old", key: "id", to: table, to_key: "id" }, (row, tx) => { tx.run(`INSERT INTO ${table} (id) VALUES (?)`, [id(row)]); });
  assert.deepEqual(await to("kept", row => row.id as number), { moved: 2, failed: [] });
  for (const id of [(row: PluginSqlRow) => row.id as number, (row: PluginSqlRow) => String(row.id)]) {
    const { moved, failed } = await to("worded", id);
    assert.deepEqual([moved, failed.map(row => row.key), s.client().all("SELECT id FROM worded")], [0, ["5", "6"], []]);
    assert.match(String(failed[0]!.error), /in a column of the same type/u);
  }
});

test("moveRows leaves out only the row whose copy fails or does not arrive, and tries it again at the next start", async t => {
  const s = await entries(t, Array.from({ length: 450 }, (_, at) => [`r${String(at).padStart(3, "0")}`, at === 210 ? "" : "1"] as const));
  assert.deepEqual([await s.start(), s.kept().length, s.done("r210", "moved:entries:entries_2")], [{ moved: 449, failed: ["r210"] }, 449, null]);
  assert.deepEqual(await s.start((row, tx) => { tx.run("INSERT OR IGNORE INTO entries_2 (id, amount) VALUES (?, ?)", [row.id!, row.amount!]); }), { moved: 0, failed: ["r210"] }, "a copy that says nothing is not taken at its word");
  assert.deepEqual(await s.start((_row, tx) => { tx.run("INSERT INTO entries_2 (id, amount) VALUES (?, ?)", ["another", "0"]); }), { moved: 0, failed: ["r210"] });
  assert.equal(s.kept().length, 449, "nothing of a failed copy stays");
  assert.deepEqual(await s.start((async (row: PluginSqlRow, tx: PluginDatabaseTransaction) => { s.copy({ ...row, amount: "0" }, tx); }) as typeof s.copy), { moved: 0, failed: ["r210"] });
  assert.deepEqual([await s.start((row, tx) => s.copy({ ...row, amount: "0" }, tx)), s.kept().length], [{ moved: 1, failed: [] }, 450]);
  // Every start of the plugin waits for this, so one with nothing to copy does not ask for each row.
  let asked = 0;
  const { all, transaction, requests } = s.client();
  await moveRows({ all, transaction, requests: { done: (operation, key) => { asked += 1; return requests.done(operation, key); } } }, { from: "entries", key: "id", to: "entries_2", to_key: "id" }, s.copy);
  assert.equal(asked, 1);
});

test("moveRows copies a row that refers to a later one of its own table", async t => {
  const s = await entries(t, [["a", "1"], ["b", "2"], ["c", "3"]]);
  await s.run("UPDATE entries SET under = CASE id WHEN 'a' THEN 'b' WHEN 'b' THEN 'c' END");
  assert.deepEqual([await s.start(), s.kept()], [{ moved: 3, failed: [] }, ["a=1", "b=2", "c=3"]]);
});

test("moveRows takes over from a plugin that copied without a record: what is there is only recorded", async t => {
  const s = await entries(t, [["a", "1"], ["b", "2"], ["c", "3"]]);
  await s.run("INSERT INTO entries_2 (id, amount) SELECT id, amount || '0' FROM entries WHERE id <> 'c'");
  assert.deepEqual([await s.start(), s.kept()], [{ moved: 1, failed: [] }, ["a=10", "b=20", "c=3"]]);
  await s.run("DELETE FROM entries_2 WHERE id = 'a'");
  assert.deepEqual([await s.start(), s.kept()], [{ moved: 0, failed: [] }, ["b=20", "c=3"]]);
  // Later an id that is taken is another entry's, so it is said and not passed over.
  await s.run("INSERT INTO entries (id, amount) VALUES ('d', '4')");
  await s.run("INSERT INTO entries_2 (id, amount) VALUES ('d', '40')");
  assert.deepEqual([await s.start(), s.kept()], [{ moved: 0, failed: ["d"] }, ["b=20", "c=3", "d=40"]]);
});

test("S-63 C-09 the record asks the plugin's grants before each call, and no statement of the plugin reaches it", async t => {
  const s = await library(t);
  await s.note("r1", "milk");
  assert.throws(() => s.client().get("SELECT * FROM idempotency_records"), /not authorized|prohibited/u);
  await assert.rejects(s.client().transaction(tx => tx.run("DELETE FROM idempotency_records")), /not authorized|prohibited/u);
  await assert.rejects(s.client().transaction(tx => { s.grants.revoked = true; return tx.requests.once({ operation: "create", key: "r9", input: null }, () => 1); }), /revoked/u);
  assert.throws(() => s.done("r1"), /revoked/u);
  s.grants.revoked = false;
  assert.deepEqual([s.count(), s.done("r9"), s.done("r1")], [1, null, { value: 1 }]);
  // The operations a journal takes to other computers are declared by their bare names, which hold no colon: this one is never among them.
  assert.deepEqual(s.records(), [{ operation: `${s.id}:request:create`, actor_id: "" }]);
});
