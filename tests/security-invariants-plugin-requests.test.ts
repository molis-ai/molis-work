import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { openPartitionPluginDatabase, partitionPluginScope } from "@molis-ai/molis-work-app-local-host/testing";
import type { PluginDatabase, PluginDatabaseTransaction, PluginManifest, PluginSqlRow, PluginSqlValue, PluginStatementRequest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { movedOperation, moveRows } from "@molis-ai/molis-work-plugin-sdk";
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

const STEP = { from: "entries", key: "id", to: "entries_2", to_key: "id" };

/** A plugin whose entries went from an amount in one currency to one that names it: both tables, and what its `start` does. */
async function entries(t: TestContext, rows: readonly (readonly [id: string, amount: string])[]) {
  const s = await library(t, `CREATE TABLE IF NOT EXISTS entries (id TEXT PRIMARY KEY, amount TEXT NOT NULL, under TEXT);
    CREATE TABLE IF NOT EXISTS entries_2 (id TEXT PRIMARY KEY, amount TEXT NOT NULL CHECK (amount <> ''), currency TEXT, under TEXT REFERENCES entries_2(id));`);
  const run = (sql: string, ...values: string[]) => s.client().transaction(tx => { tx.run(sql, values); });
  await s.client().transaction(tx => { for (const row of rows) tx.run("INSERT INTO entries (id, amount) VALUES (?, ?)", row); });
  const copy = (row: PluginSqlRow, tx: PluginDatabaseTransaction) => { tx.run("INSERT INTO entries_2 (id, amount, under) VALUES (?, ?, ?)", [row.id!, row.amount!, row.under!]); };
  const start = async (how = copy) => { s.restart(); const { moved, failed } = await moveRows(s.client(), STEP, how); return { moved, failed: failed.map(row => row.key) }; };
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
  assert.deepEqual([s.done("b", "moved:entries:entries_2"), s.done("b", "moved:entries:entries_3"), movedOperation({ from: "Entries", to: "entries_2" })], [{ value: null }, null, "moved:entries:entries_2"]);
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

test("moveRows copies nothing by a column that two rows have the same in", async t => {
  const s = await library(t, "CREATE TABLE tags (entry TEXT, tag TEXT, PRIMARY KEY (entry, tag)); CREATE TABLE tags_2 (entry TEXT, tag TEXT);");
  await s.client().transaction(tx => { tx.run("INSERT INTO tags (entry, tag) VALUES ('a', 'red'), ('a', 'blue'), ('b', 'red')"); });
  await assert.rejects(moveRows(s.client(), { from: "tags", key: "entry", to: "tags_2", to_key: "entry" }, (row, tx) => { tx.run("INSERT INTO tags_2 (entry, tag) VALUES (?, ?)", [row.entry!, row.tag!]); }), /Two rows of tags have the same entry/);
  assert.deepEqual(s.client().all("SELECT * FROM tags_2"), [], "one of the two would have been lost, and nobody told");
  // Any number of rows may have no id at all where the column allows it: each is left out alone.
  const n = await library(t, "CREATE TABLE old (id TEXT PRIMARY KEY, what TEXT); CREATE TABLE kept (id TEXT PRIMARY KEY, what TEXT);");
  await n.client().transaction(tx => { tx.run("INSERT INTO old (id, what) VALUES (NULL, 'one'), (NULL, 'two'), ('a', 'three')"); });
  const { moved, failed } = await moveRows(n.client(), { from: "old", key: "id", to: "kept", to_key: "id" }, (row, tx) => { tx.run("INSERT INTO kept (id, what) VALUES (?, ?)", [row.id!, row.what!]); });
  assert.deepEqual([moved, failed.length > 0, n.client().all("SELECT what FROM kept").map(row => row.what)], [1, true, ["three"]]);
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
  await moveRows({ all, transaction, requests: { done: (operation, key) => { asked += 1; return requests.done(operation, key); }, doneOf: (operation, keys) => { asked += 1; return requests.doneOf(operation, keys); } } }, STEP, s.copy);
  assert.equal(asked, 1);
});

test("moveRows copies a row that refers to a later one of its own table", async t => {
  const s = await entries(t, [["a", "1"], ["b", "2"], ["c", "3"]]);
  await s.run("UPDATE entries SET under = CASE id WHEN 'a' THEN 'b' WHEN 'b' THEN 'c' END");
  assert.deepEqual([await s.start(), s.kept()], [{ moved: 3, failed: [] }, ["a=1", "b=2", "c=3"]]);
});

test("many requests handed over at once are each done once and by themselves, and what is no statement of the plugin's stays refused", async t => {
  const s = await library(t), add = (id: number, body: string | null) => ({ sql: "INSERT INTO notes (id, body) VALUES (?, ?)", parameters: [id, body] }), there = (id: number) => ({ sql: "SELECT 1 FROM notes WHERE id = ?", parameters: [id] });
  const ask = (requests: readonly Omit<PluginStatementRequest, "operation" | "input">[], input: unknown = null) => s.client().transaction(tx => tx.requests.onceEach(requests.map(request => ({ operation: "take", input, ...request }))));
  const said = async (...given: Parameters<typeof ask>) => (await ask(...given)).map(outcome => "error" in outcome ? String(outcome.error).split(":")[0] : outcome.again);
  assert.deepEqual(await said([{ key: "a", statements: [add(1, "a"), add(2, "a too")] }, { key: "b", statements: [add(3, "half"), add(4, null)] }, { key: "c", statements: [add(5, "c")], finds: there(5) },
    { key: "d", statements: [add(6, "d")], finds: there(60) }, { key: "e", statements: [{ sql: "DROP TABLE notes" }] }, { key: "f", statements: [{ sql: "DELETE FROM idempotency_records" }] }]), [false, "Error", false, "ActionError", "ActionError", "Error"]);
  const kept = () => s.client().all("SELECT id FROM notes ORDER BY id").map(row => row.id);
  assert.deepEqual([kept(), s.client().requests.doneOf("take", ["f", "c", "b", "a"]), s.client().requests.doneOf("create", ["a"])], [[1, 2, 5], ["c", "a"], []], "nothing of one that failed is left, and it is not recorded");
  assert.deepEqual([await said([{ key: "a", statements: [add(1, "a")] }, { key: "b", statements: [add(3, "b")] }]), kept()], [[true, false], [1, 2, 3, 5]]);
  await assert.rejects(ask([{ key: "a", statements: [] }], "else").then(([one]) => { throw (one as { error: unknown }).error; }), REUSED);
  // What nobody may write in any more is no single request's error.
  let ended = false;
  await assert.rejects(s.client().transaction(tx => {
    s.grants.revoked = true;
    try { return tx.requests.onceEach([{ operation: "take", key: "g", input: null, statements: [add(9, "g")] }]); } catch (error) { ended = true; throw error; }
  }), /revoked/u);
  assert.equal(ended, true, "the call itself, not only the commit");
  s.grants.revoked = false;
  assert.deepEqual([kept(), s.done("g", "take")], [[1, 2, 3, 5], null]);
});

test("moveRows hands a batch over at once, and asks for each row only where the copy itself wants an answer", async t => {
  const s = await entries(t, Array.from({ length: 120 }, (_, at) => [`r${String(at).padStart(3, "0")}`, String(at)] as const)), { all, requests, transaction } = s.client();
  let calls = 0;
  const count = <T extends object>(of: T): T => Object.fromEntries(Object.entries(of).map(([name, member]) => [name, typeof member === "function" ? (...given: unknown[]) => { calls += 1; return Reflect.apply(member, of, given); } : name === "requests" ? count(member as object) : member])) as T;
  const { moved } = await moveRows({ all, requests: count(requests), transaction: write => { calls += 1; return transaction(tx => write(count(tx))); } } as Pick<PluginDatabase, "all" | "requests" | "transaction">, STEP, s.copy);
  assert.deepEqual([moved, s.kept().length], [120, 120]);
  assert.ok(calls < 40, `${calls} calls for 120 rows`);
});

test("a copy that reads, counts what it changed or goes on after a refusal gets what the database says, as if it ran alone", async t => {
  const rows = [["a", "1"], ["b", "2"], ["c", ""], ["d", "4"]] as const, put = (tx: PluginDatabaseTransaction, id: PluginSqlValue, amount: PluginSqlValue) => tx.run("INSERT INTO entries_2 (id, amount, currency) VALUES (?, ?, (SELECT count(*) FROM entries_2))", [id, amount]);
  const run = async (how: (row: PluginSqlRow, tx: PluginDatabaseTransaction) => void) => { const s = await entries(t, rows); return [await s.start(how), s.client().all("SELECT id, amount, currency FROM entries_2 ORDER BY id").map(row => `${row.id}=${row.amount}/${row.currency}`)]; };
  // What the rows before it left is there for the next one to read; what itself wrote is, too.
  assert.deepEqual(await run((row, tx) => { put(tx, row.id!, `${row.amount || "0"} after ${tx.get("SELECT max(id) AS id FROM entries_2")!.id}`); }), [{ moved: 4, failed: [] }, ["a=1 after null/0", "b=2 after a/1", "c=0 after b/2", "d=4 after c/3"]]);
  assert.deepEqual(await run((row, tx) => { put(tx, row.id!, "x"); tx.run("UPDATE entries_2 SET amount = ? WHERE id = ?", [`${tx.all("SELECT id FROM entries_2").length}`, row.id!]); }), [{ moved: 4, failed: [] }, ["a=1/0", "b=2/1", "c=3/2", "d=4/3"]]);
  assert.deepEqual(await run((row, tx) => { if (tx.run("UPDATE entries_2 SET amount = 'seen' WHERE id = ?", [row.id!]).changes === 0) put(tx, row.id!, "new"); }), [{ moved: 4, failed: [] }, ["a=new/0", "b=new/1", "c=new/2", "d=new/3"]]);
  assert.deepEqual(await run((row, tx) => { try { put(tx, row.id!, row.amount!); } catch { put(tx, row.id!, "none given"); } }), [{ moved: 4, failed: [] }, ["a=1/0", "b=2/1", "c=none given/3", "d=4/2"]]);
  assert.deepEqual(await run((row, tx) => { tx.savepoint(() => { put(tx, row.id!, "undone"); return { keep: false, value: null }; }); put(tx, row.id!, "kept"); }), [{ moved: 4, failed: [] }, ["a=kept/0", "b=kept/1", "c=kept/2", "d=kept/3"]]);
  // Whatever a copy makes of not being answered, what it wrote before does not count.
  assert.deepEqual(await run((row, tx) => { put(tx, row.id!, "first"); let seen: unknown = "nothing"; try { seen = tx.get("SELECT amount FROM entries_2 WHERE id = ?", [row.id!])!.amount; } catch { /* goes on */ } tx.run("UPDATE entries_2 SET amount = ? WHERE id = ?", [`saw ${String(seen)}`, row.id!]); }),
    [{ moved: 4, failed: [] }, ["a=saw first/0", "b=saw first/1", "c=saw first/2", "d=saw first/3"]]);
});

test("a copy's transaction is refused once its row was copied, and a value it changes afterwards is copied as it was", async t => {
  const s = await library(t, "CREATE TABLE old (id TEXT PRIMARY KEY); CREATE TABLE kept (id TEXT PRIMARY KEY, bytes BLOB);"), held: PluginDatabaseTransaction[] = [], bytes = new Uint8Array(1);
  await s.client().transaction(tx => { for (const id of ["a", "b"]) tx.run("INSERT INTO old (id) VALUES (?)", [id]); });
  await moveRows(s.client(), { from: "old", key: "id", to: "kept", to_key: "id" }, (row, tx) => { held.push(tx); bytes[0] = held.length; tx.run("INSERT INTO kept (id, bytes) VALUES (?, ?)", [row.id!, bytes]); });
  assert.deepEqual(s.client().all("SELECT bytes FROM kept ORDER BY id").map(row => (row.bytes as Uint8Array)[0]), [1, 2]);
  for (const use of [(tx: PluginDatabaseTransaction) => tx.run("DELETE FROM kept"), (tx: PluginDatabaseTransaction) => tx.get("SELECT 1"), (tx: PluginDatabaseTransaction) => tx.savepoint(() => ({ keep: true, value: 1 }))]) assert.throws(() => use(held[0]!), { code: "actions.forbidden" });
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
