import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { openPartitionPluginDatabase, partitionPluginScope } from "@molis-ai/molis-work-app-local-host/testing";
import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { openDatasetStore, openFormStore, openPartitionLibraryDatabase, openPptStore } from "./fixtures/plugin-home-stores.js";
import { createFormOnce } from "../plugins/native/form/dist/store.js";
import { testPluginUuid } from "./fixtures/plugin-uuids.js";

// `services.database.requests`: a request is done once, whoever repeats it. The platform keeps the record in the plugin's own library, in the very
// transaction the work is written in, and a plugin declares nothing for it.

const REUSED = { code: "actions.request_reused", text_key: "common.error.request-reused" };

/** A plugin that knows nothing of the platform's table: one of its own, over the Host's real library. */
async function library(t: TestContext) {
  const home = await mkdtemp(join(tmpdir(), "plugin-requests-")), id = testPluginUuid("com.example.notes"), grants = { revoked: false };
  const manifest: PluginManifest = { plugin_uuid: id, name: "Notes", publisher: { publisher_id: "example" }, entrypoints: [{ deployment: "local", entrypoint: "./entry.mjs" }],
    permissions: ["storage:private", "notes:read", "notes:write"].map(permission => ({ permission, reason: "keeps notes" })), capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] },
    databases: { partition: { version: 1, read_permission: "notes:read", write_permission: "notes:write", schema: "CREATE TABLE notes (id INTEGER PRIMARY KEY, body TEXT NOT NULL);" } } };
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
