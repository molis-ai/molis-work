import assert from "node:assert/strict";
import test from "node:test";
import { every, found, type Money, using, V1, V2 } from "./fixtures/studio-money.js";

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
