import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openSqliteConnection } from "@molis-ai/molis-work-storage";
import { inputsFor, samplesOf } from "../apps/local-host/dist/plugin-studio/made-inputs.js";

// What a version's actions are asked on a copy before its earlier tables are emptied (S-plugin-earlier-version): about entries that are there.

const text = { type: "string" };

test("what an action is asked is about rows that are there: by the name of a column, and for a time by the day, the month or the moment of one", () => {
  const folder = mkdtempSync(join(tmpdir(), "made-inputs-")), file = join(folder, "plugin.db"), db = openSqliteConnection(file);
  try {
    db.exec(`CREATE TABLE trips (id TEXT PRIMARY KEY, day TEXT); INSERT INTO trips VALUES ('a', '2024-03-09'), ('b', '2024-04-01'), ('c', '2024-05-02'), ('d', '2024-06-30');
      CREATE TABLE stops (trip_id TEXT, place TEXT, at INTEGER); INSERT INTO stops VALUES ('b', 'Kobe', ${new Date(2024, 6, 5, 12).getTime()}); CREATE TABLE notes (id TEXT PRIMARY KEY)`);
    db.close();
    const samples = samplesOf(file, ["Trips", "stops", "notes", "gone"]);
    const asked = (properties: object, required = Object.keys(properties)) => inputsFor({ type: "object", properties, required }, samples).inputs as Record<string, unknown>[];
    assert.deepEqual(samples.map(rows => rows.map(({ id }) => id)), [["b"], ["a", "c", "d"]], "the first, the middle and the last of each table that has any");
    assert.deepEqual([...new Set(asked({ month: { ...text, pattern: "^\\d{4}-\\d{2}$" } }).map(({ month }) => month))].sort(), ["2024-03", "2024-05", "2024-06", "2024-07"]);
    assert.deepEqual([...new Set(asked({ on: { ...text, format: "date" } }).map(({ on }) => on))].sort(), ["2024-03-09", "2024-05-02", "2024-06-30", "2024-07-05"]);
    assert.ok(asked({ tripId: text, place: text }).some(one => one.tripId === "b" && one.place === "Kobe"), "both from one row");
    assert.ok(asked({ id: text, when: text }).some(one => one.id === "a" && one.when === "2024-03"), "a time beside an id where the schema does not say which is which");
    // Each that a schema names itself, with every other; and each field that may be left out.
    const ways = asked({ kind: { enum: ["x", "y"] }, done: { type: "boolean" }, note: text }, ["kind", "done"]), has = (one: object) => ways.some(way => Object.entries(one).every(([name, value]) => way[name] === value));
    for (const kind of ["x", "y"]) for (const done of [true, false]) assert.ok(has({ kind, done }), `${kind} ${done}`);
    assert.ok(ways.some(way => !("note" in way)) && ways.some(way => "note" in way));
    assert.equal(inputsFor({ type: "object", properties: { code: { enum: Array.from({ length: 2_000 }, (_, index) => index) } }, required: ["code"] }, samples).cut, true, "more than are made is told");
  } finally { rmSync(folder, { recursive: true, force: true }); }
});
