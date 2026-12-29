import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import test, { type TestContext } from "node:test";
import { installCommands } from "../plugins/native/dataset/src/browser/commands.js";
import { installRows } from "../plugins/native/dataset/src/browser/rows.js";
import type { Dataset, DatasetPage } from "../plugins/native/dataset/src/browser/types.js";

/** Keep the first row reply in transit while the page accepts more input. */
function editor(t: TestContext) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const input = Object.assign(new EventTarget(), { value: "", matches: () => false });
  const first = Promise.withResolvers<void>(), held = Promise.withResolvers<void>();
  const reads: URLSearchParams[] = [], readErrors: unknown[] = [], saveErrors: unknown[] = [];
  const original = { id: "table", version: 1, rows: [{ id: "1", cells: { name: "North" } }, { id: "2", cells: { name: "South" } }] };
  const s = { selected: original, read: original, pageSeq: 0, editorSeq: 1, query: "", editRev: 0, savedRev: 0 };
  const page = {
    el: { bench: input, filterInput: input, tableEl: new EventTarget() },
    scope: { alive: true, signal: new AbortController().signal, own() {} },
    s, api: "/datasets",
    save: async () => s.selected,
    unsaved: () => s.editRev > s.savedRev,
    showFailure: (error: unknown) => readErrors.push(error),
    showSaveFailure: (error: unknown) => saveErrors.push(error),
    request: async (_method: string, path: string) => {
      const search = new URL(path, "https://test.invalid").searchParams;
      const { rows, ...dataset } = s.read;
      const items = rows.filter(row => row.cells.name.includes(search.get("query") ?? "")).slice(search.has("cursor") ? 1 : 0);
      reads.push(search);
      if (reads.length === 1) { first.resolve(); await held.promise; }
      return { dataset, items };
    },
    remember(record: Dataset) { page.s.selected = record; },
  } as unknown as DatasetPage;
  installRows(page);
  installCommands(page);
  const type = (value: string) => { input.value = value; input.dispatchEvent(new Event("input")); };
  const search = async () => { type("North"); t.mock.timers.runAll(); await first.promise; };
  const names = () => page.s.selected?.rows.map(row => row.cells.name);
  return { page, input, search, type, held, first, reads, readErrors, saveErrors, names };
}

test("DPRV-01 a filter in flight keeps an edit saved before the older reply lands", async t => {
  const { page, search, held, names, reads } = editor(t);
  await search();
  const s = page.s;
  s.editRev += 1;
  s.read = s.selected = { ...s.read!, version: 2, rows: [{ id: "1", cells: { name: "North yard" } }, s.read!.rows[1]!] };
  s.savedRev = s.editRev;
  held.resolve();
  await setImmediate();
  assert.deepEqual(names(), ["North yard"]);
  assert.equal(s.read?.version, 2);
  assert.deepEqual(reads.map(request => request.get("query")), ["North", "North"]);
});

test("DPRV-05 a pending filter wins over the previous result's page cursor", async t => {
  const { page, input, search, held, names, reads } = editor(t);
  await search();
  const turning = page.turnTo({ cursor: "next" });
  held.resolve();
  assert.equal(await turning, false);
  await setImmediate();
  assert.deepEqual([input.value, page.s.query, names()], ["North", "North", ["North"]]);
  assert.deepEqual(reads.map(params => params.get("cursor")), [null]);
});

test("DPRV-01 clearing the filter immediately cancels the pending result, including during the delay before a new query", async t => {
  const { page, search, type, held, names, reads } = editor(t);
  await search();
  type("");
  held.resolve();
  await setImmediate();
  assert.deepEqual(names(), ["North", "South"]);
  t.mock.timers.runAll();
  await setImmediate();
  assert.equal(page.s.query, "");
  assert.equal(reads.length, 1);
});

test("DPRV-01 a late read error stays with the abandoned filter, and a normal page turn still works", async t => {
  const { page, search, type, held, names, reads, readErrors, saveErrors } = editor(t);
  await search();
  type("");
  t.mock.timers.runAll();
  held.reject(new Error("old read"));
  await setImmediate();
  assert.deepEqual([readErrors, saveErrors], [[], []]);
  assert.equal(await page.turnTo({ cursor: "next" }), true);
  assert.deepEqual(names(), ["South"]);
  assert.equal(reads[1]?.get("cursor"), "next");
});

test("DPRV-01 a current filter read failure keeps the original rows and search text, distinct from a failed edit", async t => {
  const { page, input, search, type, held, names, readErrors, saveErrors } = editor(t);
  await search();
  const readError = new Error("read"), saveError = new Error("save");
  held.reject(readError);
  await setImmediate();
  assert.deepEqual([readErrors, saveErrors], [[readError], []]);
  assert.equal(input.value, "North");
  assert.deepEqual(names(), ["North", "South"]);
  page.s.editRev++;
  page.save = async () => { throw saveError; };
  type("South");
  t.mock.timers.runAll();
  await setImmediate();
  assert.deepEqual([readErrors, saveErrors], [[readError], [saveError]]);
  assert.ok(page.unsaved());
  assert.equal(input.value, "South");
  assert.deepEqual(names(), ["North", "South"]);
});
