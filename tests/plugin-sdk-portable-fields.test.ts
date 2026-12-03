import assert from "node:assert/strict";
import test from "node:test";
import { readFields, readRow } from "@molis-ai/molis-work-plugin-sdk";
import { validateProjectReplicaRows } from "@molis-ai/molis-work-storage";

// D-03: a receiver reads what it knows. Missing required fields are refused, unknown fields are ignored and never
// passed on, and each owner keeps its own refusal.
class Refused extends Error {}
const refuse = (): never => { throw new Refused(); };

test("D-03 readFields ignores unknown fields and returns only the named ones", () => {
  const value = { id: "a", title: "T", note: null, added_later: { nested: true } };
  const read = readFields(value, ["id", "title"], ["note", "absent"], refuse);
  assert.deepEqual(read, { id: "a", title: "T", note: null });
  assert.notEqual(read, value);
  assert.equal(Object.hasOwn(read, "absent"), false);
});

test("D-03 readFields refuses a missing or undefined required field and anything that is not a plain object", () => {
  assert.throws(() => readFields({ id: "a" }, ["id", "title"], [], refuse), Refused);
  assert.throws(() => readFields({ id: "a", title: undefined }, ["id", "title"], [], refuse), Refused);
  for (const value of [null, undefined, "text", 1, ["id"]]) assert.throws(() => readFields(value, ["id"], [], refuse), Refused);
  assert.deepEqual(readFields({ id: null }, ["id"], [], refuse), { id: null });
});

test("D-03 readRow takes only the declared columns and refuses a cell that is not text, a finite number or null", () => {
  assert.deepEqual(readRow({ id: "a", size: 2, note: null, extra: [1] }, ["id", "size", "note"], refuse), { id: "a", size: 2, note: null });
  for (const cell of [true, { a: 1 }, [1], Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.throws(() => readRow({ id: "a", size: cell }, ["id", "size"], refuse), Refused);
  }
  assert.throws(() => readRow({ id: "a" }, ["id", "size"], refuse), Refused);
});

test("D-03 project replica rows keep the owner's refusals and drop columns the receiver does not know", () => {
  const definition = { id: "notes", tables: [{ name: "notes", columns: ["id", "project_id", "body"], keys: ["id"] }] } as unknown as Parameters<typeof validateProjectReplicaRows>[1];
  const rows = validateProjectReplicaRows({ notes: [{ id: "n1", project_id: "p", body: "x", added_later: 1 }], later_table: [] }, definition, "p");
  assert.deepEqual(rows, { notes: [{ id: "n1", project_id: "p", body: "x" }] });
  assert.throws(() => validateProjectReplicaRows({ notes: [{ id: "n1", project_id: "p" }] }, definition, "p"), /replica_columns_invalid/);
  assert.throws(() => validateProjectReplicaRows({ notes: [{ id: "n1", project_id: "p", body: {} }] }, definition, "p"), /replica_value_invalid/);
  assert.throws(() => validateProjectReplicaRows({}, definition, "p"), /replica_tables_invalid/);
});
