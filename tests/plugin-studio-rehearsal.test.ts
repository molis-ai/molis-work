import assert from "node:assert/strict";
import test from "node:test";
import { openSqliteConnection } from "@molis-ai/molis-work-storage";
import { declaredAction } from "./fixtures/studio-manifest.js";
import { every, found, library, type Money, moves, ONCE, using, V1, V2 } from "./fixtures/studio-money.js";

// Batch 114-4 (decision 150): what trying a version on a copy tells of what it does to the data that is there.

test("what a version does wrong to what is there is told by its kind and its place", { timeout: 300_000 }, async t => {
  const h = await using(t), wrong = async (change: Money) => found(await h.next(change)), read = "money.list";
  assert.deepEqual(await wrong({ shown: "id, title, amount * 2 AS amount, note" }), [{ code: "entries-changed", capability_id: read, count: 5, at: [1, 2, 3, 4, 5], fields: ["amount"] }]);
  assert.deepEqual(await wrong({ after: `.filter((row: any) => row.id !== "r3")` }), [{ code: "entries-gone", capability_id: read, count: 1, at: [3] }]);
  // One gone and one more is as many as there were.
  assert.deepEqual(await wrong({ after: `.map((row: any) => row.id === "r3" ? { ...row, id: "r9", title: "Else" } : row)` }), [{ code: "entries-gone", capability_id: read, count: 1, at: [3] }, { code: "entries-added", capability_id: read, count: 1 }]);
  assert.deepEqual(await wrong({ after: ".map((row: any) => { throw new Error(row.title); })" }), [{ code: "read-failed", capability_id: read, kind: "internal" }]);
  // Copied again at every start, with nothing that says where from: what the person deletes is back at the next one.
  const again = await h.next({ schema: V2, table: "entries_2", start: every });
  assert.deepEqual([again.ok, found(again)], [false, [{ code: "row-came-back", table: "entries_2" }]]);
  assert.deepEqual(await wrong({ schema: `${V1}; CREATE TABLE IF NOT EXISTS opened (id TEXT PRIMARY KEY)`, start: `await db.transaction((tx: any) => tx.run("INSERT INTO entries (id, title, amount) VALUES ('s' || (SELECT count(*) FROM entries), 'Opened', 0)"));` }),
    [{ code: "entries-added", capability_id: read, count: 1 }, { code: "restart-changed", capability_id: read }, { code: "no-way-back", capability_id: read }]);
  assert.deepEqual(await wrong({ schema: V1.replace("note TEXT", "note TEXT, currency TEXT"), shown: "id, title, amount, note, currency" }), [{ code: "read-failed", capability_id: read, kind: "internal" }, { code: "columns-undone", table: "entries", fields: ["currency"] }]);
  const stopped = await h.next({ start: `const [bare] = db.all("SELECT title FROM entries WHERE note IS NULL ORDER BY id"); if (bare) throw new Error(bare.title + " has no note");` });
  assert.deepEqual([stopped.ok, found(stopped)], [false, [{ code: "start-failed", kind: "internal" }]]);
  assert.doesNotMatch(JSON.stringify(stopped), /Dinner/, "why is the plugin's own to word, and it words it with what is in there");
});

test("the platform counts for itself which rows came along, step by step, whatever the version says of it", { timeout: 300_000 }, async t => {
  const h = await using(t), v2 = { schema: V2, table: "entries_2", partition: { moved: [ONCE] } }, left = { code: "rows-left", table: "entries", to: "entries_2" };
  const wrong = async (change: Money) => { const tried = await h.next({ ...v2, ...change }); assert.equal(tried.ok, false); return found(tried).filter(({ code }) => code === "rows-left"); };
  assert.partialDeepStrictEqual(await h.next({ ...v2, start: moves() }), { ok: true, alike: true });
  // It goes on without them and says so to nobody: which rows, and what is empty in all of them, tell its makers where to look.
  assert.deepEqual(await wrong({ schema: V2.replace("note TEXT, currency", "note TEXT NOT NULL, currency"), start: moves() }), [{ ...left, count: 3, at: [2, 4, 5], fields: ["note"] }]);
  assert.deepEqual(await wrong({ start: moves(undefined, `await db.transaction((tx: any) => tx.run("DELETE FROM entries_2 WHERE id = 'r1'"));`) }), [{ ...left, count: 1, at: [1] }], "it is said to be there and is not");
  assert.deepEqual(await wrong({ start: "" }), [{ ...left, count: 5, at: [1, 2, 3, 4, 5] }], "a step that is only declared");
  assert.partialDeepStrictEqual(found(await h.next({ ...v2, start: moves(undefined, `await db.transaction((tx: any) => tx.run("UPDATE entries SET amount = 0 WHERE id = 'r2'"));`) })), [{ code: "old-table-written", table: "entries", count: 2 }, { code: "no-way-back", capability_id: "money.list" }]);
  assert.deepEqual(found(await h.next({ ...v2, schema: V2.replace("currency TEXT", "currency TEXT, CHECK (id LIKE 'r%')"), start: moves() })), [{ code: "row-refused", table: "entries_2" }]);

  // The second version in use, and a row of the first that has not come along yet, as in a space nobody opened since. The third has to know both steps.
  await h.install((await (await h.next({ ...v2, start: moves() }), h.drafts.package(h.draft.build_uuid))).bundle);
  await h.installed(h.draft.plugin_uuid, "money.list");
  const db = openSqliteConnection(library(h.f.home, h.draft.plugin_uuid));
  db.exec("INSERT INTO entries (id, title, amount) VALUES ('a0', 'Ferry', 12)");
  db.close();
  const third = V2 + "; CREATE TABLE IF NOT EXISTS entries_3 (id TEXT PRIMARY KEY, title TEXT NOT NULL, amount REAL NOT NULL, note TEXT)", twice = { from: "entries_2", key: "id", to: "entries_3", to_key: "id" };
  const on = `await moveRows(db, ${JSON.stringify(twice)}, (row: any, tx: any) => { tx.run("INSERT INTO entries_3 (id, title, amount, note) VALUES (?, ?, ?, ?)", [row.id, row.title, row.amount, row.note]); });`;
  assert.deepEqual(await wrong({ schema: third, table: "entries_3", partition: { moved: [twice] }, start: on }), [{ ...left, count: 1, at: [1], fields: ["note"] }]);
  assert.partialDeepStrictEqual(await h.next({ schema: third, table: "entries_3", partition: { moved: [ONCE, twice] }, start: moves() + on }), { ok: true });
});

test("a reminder the installed version still speaks for and the new one does not is named", { timeout: 120_000 }, async t => {
  const reminds = { actions: [declaredAction("money.remind", { permissions: ["money:write"] })], more: `{ capability_id: "money.remind", handle(_caller: any, { id }: any) { services.due.register({ entry_key: id, due_at: "2031-01-06T09:00:00.000Z" }); return {}; } },` };
  const speaks = (of: string) => `, onDue: ({ entry_key }: any) => ({ reminder: db.get("SELECT title FROM entries WHERE ${of} = ?", [entry_key]) ?? null })`;
  const h = await using(t, { ...reminds, beside: speaks("id") });
  for (const id of ["r1", "r4", "gone"]) await h.installed(h.draft.plugin_uuid, "money.remind", { id });
  assert.deepEqual(found(await h.next({ ...reminds, beside: speaks("id") })), []);
  const tried = await h.next({ ...reminds, beside: speaks("title") });
  assert.deepEqual([tried.ok, found(tried).map(({ code, count }) => [code, count])], [true, [["reminder-refused", 2]]]);
});
