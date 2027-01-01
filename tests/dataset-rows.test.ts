// A table's rows are records of their own: read a page at a time, saved a cell at a time, added up in code, and synced whole.
import { requestsOver } from "./fixtures/plugin-requests.js";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { createDatasetActionHandlers, DATASET_DATABASE, DatasetStore, datasetActions, toCsv } from "@molis-ai/molis-work-plugin-dataset";
import { datasetContent } from "@molis-ai/molis-work-plugin-dataset/contract";
import type { PresentationBlockSeries, PresentationBlockValue } from "@molis-ai/molis-work-contracts/platform/presentation";
import { ownPartitionStores } from "@molis-ai/molis-work-plugin-sdk";
import { presentationBlockLooks, presentationBlockProblems } from "@molis-ai/molis-work-plugin-sdk/presentation";
import { assertActionInput } from "@molis-ai/molis-work-kernel";
import type { AggregateReplicaContext } from "@molis-ai/molis-work-module-sync-replication";
import { ensureStorageSpace, personalStorageSpace } from "@molis-ai/molis-work-storage";
import { openTestSqlite } from "@molis-ai/molis-work-test-kit/sqlite";
import { openDatasetStore } from "./fixtures/plugin-sync-stores.js";

function openStore(t: TestContext) {
  const db = openTestSqlite(":memory:"), writes: string[] = [];
  t.after(() => { db.close(); });
  db.exec(DATASET_DATABASE.schema);
  const store = new DatasetStore({ requests: requestsOver(db),
    get: (sql, params = []) => db.prepare<unknown[], Record<string, unknown>>(sql).get(...params),
    all: (sql, params = []) => db.prepare<unknown[], Record<string, unknown>>(sql).all(...params),
    run: (sql, params = []) => { const result = db.prepare(sql).run(...params); if (!sql.includes("dataset_undos")) writes.push(`${/dataset_rows/u.test(sql) ? "rows" : "table"}:${result.changes}`); return result; },
  }, "project", run => db.transaction(run).immediate());
  const table = store.importCsv(store.create({ title: "报名表" }).id, "姓名,场次,人数\n小组,夜场,6\n周宁,黄昏,2\n林夏,夜场,\n陈默,,0\n高远,夜场,0.1\n田心,黄昏,0.2");
  const [name, show, people] = table.columns.map(column => column.id) as [string, string, string];
  return { store, table, name, show, people, writes, id: table.id };
}

test("rows are read a page at a time in table order, forward, back and from the end, and a filter pages through its matches", t => {
  const { store, id, name, table } = openStore(t);
  const names = (page: { items: readonly { cells: Readonly<Record<string, string>> }[] }) => page.items.map(row => row.cells[name]);
  const first = store.rowPage(id, { page_size: 2 }), second = store.rowPage(id, { page_size: 2, cursor: first.next_cursor }), last = store.rowPage(id, { page_size: 4, last: true });
  assert.deepEqual([names(first), first.start, first.row_count, first.previous_cursor], [["小组", "周宁"], 0, 6, null]);
  assert.deepEqual([names(second), second.start, second.previous_cursor], [["林夏", "陈默"], 2, null], "the page before the second one is the first");
  assert.deepEqual([names(last), last.start, last.next_cursor], [["高远", "田心"], 4, null]);
  assert.deepEqual(store.rowPage(id, { page_size: 4, cursor: last.cursor }), { ...last, cursor: second.next_cursor }, "a page says how to ask for it again");
  const third = store.rowPage(id, { page_size: 2, cursor: second.next_cursor });
  assert.deepEqual(store.rowPage(id, { page_size: 2, cursor: third.previous_cursor }), second);
  const found = store.rowPage(id, { page_size: 2, query: " 夜场 " });
  assert.deepEqual([names(found), found.row_count, found.dataset.row_count], [["小组", "林夏"], 3, 6]);
  assert.deepEqual(names(store.rowPage(id, { page_size: 2, query: "夜场", cursor: found.next_cursor })), ["高远"]);
  const { rows } = table;
  const checked = store.rowPage(id, { page_size: 2, query: "夜场", check_ids: [rows[4]!.id, rows[1]!.id, rows[2]!.id, rows[1]!.id, "absent"] });
  assert.deepEqual(checked, { ...found, outside: [rows[1], rows[4]] }, "check only the named rows without changing the filter, counts or cursors");
  store.append(id, { rows: [{ cells: { 姓名: "MIRA é" } }] });
  assert.deepEqual(names(store.rowPage(id, { query: "mira É" })), ["MIRA é"]);
  assert.throws(() => store.rowPage(id, { cursor: "bad" }), { code: "dataset.invalid", text_key: "common.error.invalid" });
});

test("insert after a stable row keeps later edits and refuses a missing anchor or an existing row ID", t => {
  const { store, id, table, name } = openStore(t);
  const anchor = table.rows[1]!, other = table.rows[3]!;
  const row = { id: "added", cells: { [name]: "李华" } };
  const insert = { read_version: table.version, rows: [row], insert_after: anchor.id };
  store.edit(id, { read_version: table.version, rows: [{ id: other.id, cells: { [name]: "新名字" } }] });
  const before = store.get(id);
  const written = store.edit(id, insert);
  const after = store.get(id);
  assert.equal(after.rows[2]!.cells[name], "李华");
  assert.deepEqual(after.rows.filter(item => item.id !== row.id), before.rows);
  assert.throws(() => store.edit(id, insert), { code: "dataset.invalid" });
  assert.deepEqual(store.get(id), after);
  store.restore(id, written.dataset.version);
  assert.deepEqual(store.get(id).rows.map(item => item.cells), before.rows.map(item => item.cells));
  store.edit(id, { read_version: store.get(id).version, removed_rows: [anchor.id] });
  const removed = store.get(id);
  assert.throws(() => store.edit(id, insert), { code: "dataset.conflict" });
  assert.deepEqual(store.get(id), removed, "a missing anchor never turns into an append");
});

test("number columns add up exactly over the whole table and by group; an empty cell is not a zero", t => {
  const { store, id, show, people, name } = openStore(t);
  const { totals, groups, row_count } = store.summary(id, { group_by: show });
  assert.equal(row_count, 6);
  assert.deepEqual(totals, [{ column_id: people, count: 5, sum: "8.3" }]);
  assert.deepEqual(groups!.items, [
    { value: "夜场", row_count: 3, totals: [{ column_id: people, count: 2, sum: "6.1" }] },
    { value: "黄昏", row_count: 2, totals: [{ column_id: people, count: 2, sum: "2.2" }] },
    { value: "", row_count: 1, totals: [{ column_id: people, count: 1, sum: "0" }] },
  ]);
  const one = store.summary(id, { group_by: name, page_size: 4 }).groups!;
  assert.deepEqual([one.items.length, store.summary(id, { group_by: name, page_size: 4, cursor: one.next_cursor }).groups!.items.map(group => group.value)], [4, ["高远", "田心"]]);
  assert.throws(() => store.summary(id, { group_by: "missing" }), { code: "dataset.invalid", text_key: "dataset.error.no-column" });
  // Digits a floating-point number would lose, an exponent, a sign, and words in a number column.
  const wide = store.importCsv(store.create({}).id, "n\n1");
  const n = wide.columns[0]!.id;
  store.append(wide.id, { rows: ["9007199254740993", "-0.5", "1e2", "说不准"].map(value => ({ cells: { [n]: value } })) });
  assert.deepEqual(store.summary(wide.id, {}).totals, [{ column_id: n, count: 4, sum: "9007199254741093.5" }]);
});

test("a save writes only the rows it names and keeps what another writer put in the others (decision 70)", t => {
  const { store, table, id, name, people, writes } = openStore(t);
  const [group, zhou, lin] = table.rows.map(row => row.id) as [string, string, string];
  // Another writer, after this page read: 小组's count, 周宁's name, a new row.
  store.edit(id, { read_version: table.version, rows: [{ id: group, cells: { [people]: "60" } }, { id: zhou, cells: { [name]: "周 宁" } }, { id: "other", cells: { [name]: "佐藤" } }] });
  writes.length = 0;
  const saved = store.edit(id, { read_version: table.version, edited_cells: [{ row_id: group, column_id: name }, { row_id: zhou, column_id: people }, { row_id: zhou, column_id: name }],
    rows: [{ id: group, cells: { [name]: "青禾小组", [people]: "6" } }, { id: zhou, cells: { [name]: "周宁宁", [people]: "8" } }, { id: "mine", cells: { [name]: "Mira" } }], removed_rows: [lin] });
  assert.deepEqual(writes, ["table:1", "rows:1", "rows:3"], "one table record, one removal and three rows");
  assert.deepEqual(saved.rows.map(row => [row.id, row.cells[name], row.cells[people]]), [[group, "青禾小组", "60"], [zhou, "周宁宁", "8"], ["mine", "Mira", ""]]);
  assert.deepEqual(store.get(id).rows.map(row => row.cells[name]), ["青禾小组", "周宁宁", "陈默", "高远", "田心", "佐藤", "Mira"]);
  // The same save sent again after its answer was lost changes nothing more and adds no second row.
  const again = store.edit(id, { read_version: table.version, edited_cells: [], rows: [{ id: "mine", cells: { [name]: "Mira" } }] });
  assert.equal(again.dataset.row_count, 7);
  // A removed column takes its cells with it.
  const narrow = store.edit(id, { read_version: again.dataset.version, columns: again.dataset.columns.filter(column => column.id !== people) });
  const originalColumns = { read_version: narrow.dataset.version, columns: again.dataset.columns };
  assert.throws(() => store.edit(id, { ...originalColumns, added: { rows: [], columns: [] } }),
    { code: "dataset.conflict", text_key: "dataset.error.changed-before-save" });
  store.edit(id, originalColumns);
  assert.ok(store.get(id).rows.every(row => row.cells[people] === ""));
  assert.throws(() => store.edit(id, { read_version: 1, rows: [{ id: "x", cells: {} }, { id: "x", cells: {} }] }), { code: "dataset.invalid" });
});

test("what an edit takes out goes back whole: a column with every row's value, a row at its place and with its item", t => {
  const { store, id, show } = openStore(t);
  store.append(id, { rows: [{ cells: { 姓名: "佐藤" }, key: "answer-1" }] });
  const table = store.get(id), seen = ({ columns, rows }: Pick<ReturnType<DatasetStore["get"]>, "columns" | "rows">) => ({
    columns: columns.map(({ id: column, name, type, order }) => ({ column, name, type, order })), rows: rows.map(({ id: row, cells, source_item_key }) => ({ row, cells, source_item_key })) });
  const without = table.columns.filter(column => column.id !== show);
  const column = store.edit(id, { read_version: table.version, columns: without, keep_removed: true });
  assert.deepEqual(store.get(id).columns.map(({ name }) => name), ["姓名", "人数"]);
  // Another writer goes on meanwhile: that stays, and the column comes back beside it.
  const [first, second] = table.rows;
  store.edit(id, { read_version: column.dataset.version, removed_rows: [first!.id], title: "改过名" });
  store.edit(id, { read_version: column.dataset.version, restore: column.removed! });
  assert.deepEqual(seen(store.get(id)), { ...seen(table), rows: seen(table).rows.slice(1) });
  assert.equal(store.get(id).title, "改过名");

  const last = table.rows.at(-1)!;
  const rows = store.edit(id, { read_version: 1, removed_rows: [second!.id, last.id], keep_removed: true });
  store.append(id, { rows: [{ cells: { 姓名: "后来" } }] });
  store.edit(id, { read_version: rows.dataset.version, restore: rows.removed! });
  assert.deepEqual(store.get(id).rows.map(row => row.id).slice(0, -1), table.rows.slice(1).map(row => row.id), "each at its place, before what was added after");
  assert.deepEqual(seen(store.get(id)).rows.slice(0, -1), seen(table).rows.slice(1));
  assert.equal(store.append(id, { rows: [{ cells: {}, key: "answer-1" }] }).skipped, 1, "its item is still there once");
  const again = store.get(id);
  store.edit(id, { read_version: again.version, restore: rows.removed! });
  assert.deepEqual(seen(store.get(id)), seen(again), "what is back is not put back twice");
  assert.equal(store.edit(id, { read_version: again.version, removed_rows: [last.id] }).removed, undefined, "an edit that does not ask is not told");
});

test("repeating a column restore preserves edits made after the first restore, including a cleared cell", t => {
  const { store, id, table, show, people } = openStore(t);
  const removed = store.edit(id, { read_version: table.version, columns: table.columns.filter(column => column.id !== show && column.id !== people), keep_removed: true });
  const first = store.edit(id, { read_version: removed.dataset.version, restore: { columns: removed.removed!.columns.filter(column => column.id === show), rows: [] } });
  const [a, b] = table.rows;
  store.edit(id, { read_version: first.dataset.version, rows: [
    { id: a!.id, cells: { [show]: "午场" } },
    { id: b!.id, cells: { [show]: "" } },
  ] });
  const before = store.get(id);
  store.edit(id, { read_version: removed.dataset.version, restore: removed.removed! });
  const back = store.get(id);
  assert.deepEqual(back.rows.map(row => row.cells[show]), before.rows.map(row => row.cells[show]));
  assert.deepEqual(back.rows.map(row => row.cells[people]), table.rows.map(row => row.cells[people]), "the other column still comes back");
  store.edit(id, { read_version: removed.dataset.version, restore: removed.removed! });
  assert.deepEqual(store.get(id).rows, back.rows);
  assert.throws(() => store.edit(id, { read_version: back.version, restore: {
    columns: [{ ...removed.removed!.columns[0]!, name: " " }], rows: [],
  } }), { code: "dataset.invalid" }, "duplicated columns must still pass validation");
});

test("a rollback keeps a title and description even after the last column was removed", t => {
  const { store, id } = openStore(t);
  const saved = store.saveVersion(id);
  const draft = store.update(id, { title: "新标题", description: "待补充资料", columns: [], rows: [] });
  const back = store.replacing(id, () => store.rollback(id, saved.id));
  assert.ok(back.replaced_version_id);
  const restored = store.rollback(id, back.replaced_version_id);
  assert.deepEqual([restored.title, restored.description, restored.columns, restored.rows], [draft.title, draft.description, [], []]);
  const empty = store.create({ title: "新表" });
  const first = store.replacing(empty.id, () => store.importCsv(empty.id, "名称\n林夏"));
  assert.equal(first.replaced_version_id, undefined, "the first import leaves the title alone and had no rows or columns to replace");
});

test("column and row identities remain usable in a snapshot and in sync", t => {
  const { store, id, table, name } = openStore(t);
  const duplicate = [table.columns[0]!, table.columns[0]!];
  for (const change of [{ columns: duplicate }, { columns: [{ id: "   " }] }, { rows: [{ id: "   ", cells: {} }] }]) {
    assert.throws(() => store.update(id, change), { code: "dataset.invalid" });
    assert.throws(() => store.edit(id, { ...change, read_version: table.version }), { code: "dataset.invalid" });
  }
  assert.throws(() => store.edit(id, { read_version: table.version, restore: {
    columns: [{ id: " ", name: "备注", type: "text", cells: {}, before: [] }], rows: [],
  } }), { code: "dataset.invalid" });
  assert.deepEqual(store.get(id), table);
  const added = store.edit(id, { read_version: table.version, added: { rows: [], columns: [] },
    columns: [...table.columns, { name: "姓名" }], rows: [{ cells: { [name]: "叶欣" } }] });
  assert.equal(added.rows[0]!.cells[name], "叶欣");
  assert.deepEqual(added.rows, [store.get(id).rows.at(-1)], "the store assigns and returns the new row's id");
  assert.equal(added.dataset.columns.length, 4, "a duplicate label is allowed when the column ids differ");
});

test("an empty cell stays empty when its column id is also an Object property", t => {
  const { store, id, table } = openStore(t);
  const columns = [...table.columns, { id: "constructor", name: "建造人" }, { id: "toString", name: "说明" }];
  store.edit(id, { read_version: table.version, columns });
  const cells = (row: { cells: Readonly<Record<string, string>> }) => columns.slice(-2).map(({ id }) => row.cells[id]);
  assert.deepEqual(cells(store.get(id).rows[0]!), ["", ""]);
  store.append(id, { rows: [{ cells: { 建造人: "陈乐" } }] });
  assert.deepEqual(store.rowPage(id, { query: "陈乐" }).items.map(cells), [["陈乐", ""]]);
  assert.deepEqual(cells(store.update(id, { rows: [{ cells: {} }] }).rows[0]!), ["", ""]);
});

test("a write of a table, its creation and its deletion are taken back exactly, and refused after a later edit", t => {
  const { store, id, name, people } = openStore(t);
  store.append(id, { rows: [{ cells: { 姓名: "佐藤" }, key: "answer-1" }] });
  const plain = () => { const { title, description, status, columns, rows } = datasetContent(store.get(id)); return { title, description, status, columns, rows }; };
  const undone = (write: () => { version: number }) => {
    const before = plain(), { version } = write();
    assert.notDeepEqual(plain(), before);
    store.restore(id, version);
    assert.deepEqual(plain(), before);
  };
  const table = store.get(id), row = table.rows[1]!;
  undone(() => store.edit(id, { read_version: table.version, title: "改名", rows: [{ id: row.id, cells: { [name]: "改" } }, { cells: { [name]: "新" } }], removed_rows: [table.rows[0]!.id] }).dataset);
  undone(() => store.edit(id, { read_version: store.get(id).version, columns: table.columns.filter(column => column.id !== people) }).dataset);
  undone(() => store.append(id, { rows: [{ cells: {}, key: "answer-2" }] }).dataset);
  undone(() => store.importCsv(id, "x\n1"));

  const first = store.update(id, { title: "一" });
  store.edit(id, { read_version: first.version, title: "二" });
  assert.throws(() => store.restore(id, first.version), { code: "dataset.conflict" });
  assert.equal(store.get(id).title, "二", "the later edit stays");

  const snapshot = store.saveVersion(id, "留"), before = plain(), deleted = store.delete(id);
  assert.equal(store.list().length, 0);
  assert.throws(() => store.restore(id, deleted - 1), { code: "dataset.conflict" }, "the write before the deletion does not bring the table back");
  store.restore(id, deleted);
  assert.deepEqual([plain(), store.versionPage(id, {}).items.map(item => item.id)], [before, [snapshot.id]]);
  assert.throws(() => store.restore(id, deleted), { code: "dataset.conflict" });
  store.discardVersion(id, snapshot.id);
  assert.deepEqual(store.versionPage(id, {}).items, []);

  const kept = store.create({}), dropped = store.create({});
  store.update(kept.id, { title: "用了" });
  assert.throws(() => store.restore(kept.id, kept.version), { code: "dataset.conflict" });
  assert.equal(store.restore(dropped.id, dropped.version), undefined);
  assert.throws(() => store.get(dropped.id), { code: "dataset.not_found" });
});

test("a downloaded table keeps its numbers, and a cell a spreadsheet would run stays guarded", t => {
  const { store } = openStore(t);
  const numbers = ["-5", "-12.3", "0", "7"];
  const table = store.importCsv(store.create({}).id, "n\n" + numbers.join("\n"));
  const again = store.importCsv(store.create({}).id, toCsv(table, true));
  assert.deepEqual([again.columns[0]!.type, again.rows.map(row => Object.values(row.cells)[0])], ["number", numbers]);
  const text = store.importCsv(store.create({}).id, "t\n=1+1\n+cmd\n@x\n-1+cmd\n-5 kg");
  assert.equal(toCsv(text, true), "t\n'=1+1\n'+cmd\n'@x\n'-1+cmd\n'-5 kg");
  assert.equal(toCsv(text), "t\n=1+1\n+cmd\n@x\n-1+cmd\n-5 kg", "only the file is guarded");
  // What the guard added comes off again; a ' the person wrote stays.
  const back = store.importCsv(store.create({}).id, toCsv(text, true) + "\n'70s", true);
  assert.deepEqual(back.rows.map(row => Object.values(row.cells)[0]), ["=1+1", "+cmd", "@x", "-1+cmd", "-5 kg", "'70s"]);
  const headers = store.importCsv(store.create({}).id, "=Total,'70s,-2\n1,2,3");
  const downloaded = toCsv(headers, true);
  assert.equal(downloaded, "'=Total,'70s,-2\n1,2,3");
  const reimported = store.importCsv(store.create({}).id, downloaded, true);
  assert.deepEqual(reimported.columns.map(column => column.name), ["=Total", "'70s", "-2"]);
});

test("Dataset preserves apostrophes on external CSV and decodes one layer only for its own downloads", t => {
  const { store } = openStore(t);
  const cells = ["=Total", "'=Total", "''=Total", "'@team", "'''@team", "''-cmd", "'+cmd", "'70s", "'-3", "-3", "'''", "'x", "🧭"];
  const csv = cells.join(",") + "\n" + cells.join(",");
  const external = store.importCsv(store.create({}).id, csv);
  const guarded = ["'=Total", "''=Total", "'''=Total", "''@team", "''''@team", "'''-cmd", "''+cmd", "'70s", "'-3", "-3", "'''", "'x", "🧭"];
  assert.equal(toCsv(external), csv);
  const file = toCsv(external, true);
  assert.equal(file, guarded.join(",") + "\n" + guarded.join(","));
  assert.equal(toCsv(store.importCsv(store.create({}).id, file)), file, "a file cannot prove its own origin");
  const restored = store.importCsv(store.create({}).id, "\uFEFF" + file, true);
  assert.equal(toCsv(restored), csv);
  assert.equal(toCsv(restored, true), file);
  const multi = "n\n\"'=1,\"\"quoted\"\"\nend\"\n\"''\tstart\"\n\"'\rreturn\"";
  const original = store.importCsv(store.create({}).id, multi);
  const downloaded = toCsv(original, true);
  assert.equal(downloaded, "n\n\"''=1,\"\"quoted\"\"\nend\"\n'''\tstart\n\"''\rreturn\"");
  assert.equal(toCsv(store.importCsv(store.create({}).id, downloaded, true)), toCsv(original));
});

test("rows are appended by column name, each keyed item once, also after a rollback and a move", t => {
  const { store, id, name, writes } = openStore(t);
  writes.length = 0;
  const added = store.append(id, { rows: [{ key: "answer-1", cells: { 姓名: "何川", 人数: "2" } }, { key: "answer-1", cells: { 姓名: "何川" } }, { cells: { [name]: "无编号" } }] });
  assert.deepEqual([added.row_ids.length, added.skipped, added.dataset.row_count, writes], [2, 1, 8, ["table:1", "rows:2"]]);
  const version = added.dataset.version;
  assert.deepEqual([store.append(id, { rows: [{ key: "answer-1", cells: { 姓名: "何川" } }] }).skipped, store.table(id).version], [1, version], "a repeated delivery leaves the table as it is");
  const saved = store.saveVersion(id);
  store.update(id, { rows: [] });
  store.rollback(id, saved.id);
  assert.equal(store.append(id, { rows: [{ key: "answer-1", cells: {} }] }).skipped, 1);
  const { record } = store.exportRecord(id);
  store.delete(id);
  store.putRecord(record, "move", id);
  assert.equal(store.append(id, { rows: [{ key: "answer-1", cells: {} }] }).skipped, 1);
  assert.throws(() => store.append(id, { rows: [{ cells: { 电话: "1" } }] }), { code: "dataset.invalid", text_key: "dataset.error.no-column" });
  store.edit(id, { read_version: store.table(id).version, columns: store.table(id).columns.map(column => ({ ...column, name: "同名" })) });
  assert.throws(() => store.append(id, { rows: [{ cells: { 同名: "1" } }] }), { code: "dataset.invalid", text_key: "dataset.error.same-name-columns" });
});

function twoDevices(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "dataset-edits-")), homes = [join(root, "a"), join(root, "b")] as const;
  const space = personalStorageSpace("http://127.0.0.1:8787", "work", "alice");
  for (const home of homes) ensureStorageSpace(home, space);
  const context: AggregateReplicaContext = { spaceId: space.spaceId, authorize() {}, canUploadProject: () => true, project: () => ({ title: "测试项目" }), hasArtifact: () => true };
  const a = openDatasetStore(homes[0], "project"), b = openDatasetStore(homes[1], "project");
  t.after(() => { a.close(); b.close(); rmSync(root, { recursive: true, force: true }); });
  const left = a.replica(context), right = b.replica(context);
  let revision = 0;
  const send = (source: typeof left, other: typeof left) => {
    for (let mutation = source.next(); mutation; mutation = source.next()) {
      const event = { ...mutation, revision: ++revision };
      source.receive(event);
      other.receive(event);
    }
    assert.deepEqual([source.conflicts(), other.conflicts()], [[], []]);
  };
  return { a, b, left, right, send };
}

test("a table of more than ten thousand rows reaches another device whole, and one edited cell follows", t => {
  const { a, b, left, right, send } = twoDevices(t);
  const table = a.importCsv(a.create({ title: "大表" }).id, "n\n" + Array.from({ length: 10_001 }, (_, i) => i).join("\n"));
  send(left, right);
  assert.equal(b.table(table.id).row_count, 10_001);
  const row = table.rows[10_000]!, column = table.columns[0]!.id;
  a.edit(table.id, { read_version: table.version, rows: [{ id: row.id, cells: { [column]: "改" } }] });
  send(left, right);
  assert.deepEqual(b.rowPage(table.id, { last: true, page_size: 1 }).items.map(item => item.cells[column]), ["改"]);
  assert.equal(left.next(), null);
});

test("DPRV-02 editing after a round trip keeps the other device's cell and column regardless of its version counter", t => {
  const { a, b, left, right, send } = twoDevices(t);
  const { id } = a.importCsv(a.create({}).id, "姓名,日期,备注\nMoon,周二,待定");
  for (const title of ["排班", "下周排班", "下周排班安排"]) a.update(id, { title });
  send(left, right);
  const local = b.get(id);
  assert.ok(local.version < local.columns[2]!.added_at_version!);
  const removed = b.edit(id, { read_version: local.version, columns: local.columns.slice(0, 2), keep_removed: true });
  assert.equal(toCsv(b.get(id)), "姓名,日期\nMoon,周二");
  assert.equal(removed.removed!.columns[0]!.name, "备注");
  b.edit(id, { read_version: removed.dataset.version, restore: removed.removed! });
  assert.equal(toCsv(b.get(id)), "姓名,日期,备注\nMoon,周二,待定");
  const read = a.get(id), row = read.rows[0]!, [name, day, note] = read.columns.map(column => column.id) as [string, string, string];
  b.edit(id, { read_version: b.table(id).version, columns: [...local.columns, { id: "city", name: "地点" }],
    rows: [{ id: row.id, cells: { [name]: "May", city: "东京" } }] });
  send(right, left);
  assert.equal(toCsv(a.get(id)), "姓名,日期,备注,地点\nMay,周二,待定,东京");
  assert.ok(a.get(id).rows[0]!.changed_at_version! < read.version);
  const patch = { read_version: read.version, edited: [], columns: read.columns.slice(0, 2), removed_columns: [note],
    edited_cells: [{ row_id: row.id, column_id: day }], rows: [{ id: row.id, cells: { ...row.cells, [day]: "周三" } }] };
  assertActionInput(datasetActions.edit.action.input_schema, { id, ...patch });
  const saved = a.edit(id, patch);
  assert.equal(toCsv(a.get(id)), "姓名,日期,地点\nMay,周三,东京");
  a.edit(id, { read_version: read.version, columns: read.columns.slice(0, 2), removed_columns: [], edited: [] });
  assert.equal(toCsv(a.get(id)), "姓名,日期,地点\nMay,周三,东京");
  a.edit(id, { read_version: saved.dataset.version, rows: [{ id: row.id, cells: { [name]: "林", [day]: "周末" } }] });
  assert.equal(toCsv(a.get(id)), "姓名,日期,地点\n林,周末,东京");
  send(left, right);
  assert.equal(toCsv(b.get(id)), toCsv(a.get(id)));
});

test("restore rejects blank ids at schema and deduplicates keys while keeping sync aggregate valid", t => {
  assert.throws(() => assertActionInput(datasetActions.edit.action.input_schema, {
    id: "t1", read_version: 1,
    restore: { columns: [], rows: [{ id: "   ", order: 0, cells: {} }] },
  }), { code: "actions.input_invalid" });
  assert.throws(() => assertActionInput(datasetActions.edit.action.input_schema, {
    id: "t1", read_version: 1,
    restore: { columns: [], rows: [{ id: "r1", order: 0, cells: {}, source_item_key: "  " }] },
  }), { code: "actions.input_invalid" });

  const { a, b, left, right, send } = twoDevices(t);
  const table = a.importCsv(a.create({ title: "恢复校验" }).id, "姓名\n甲");
  const col = table.columns[0]!.id;
  a.edit(table.id, {
    read_version: table.version,
    restore: {
      columns: [],
      rows: [
        { id: "   ", order: 1, cells: { [col]: "空白" } },
        { id: "restored-1", order: 2, cells: { [col]: "首条" }, source_item_key: "   " },
        { id: "restored-1", order: 3, cells: { [col]: "重复id" }, source_item_key: "k-1" },
        { id: "restored-2", order: 4, cells: { [col]: "带键" }, source_item_key: "k-1" },
        { id: "restored-3", order: 5, cells: { [col]: "重复键" }, source_item_key: "k-1" },
      ],
    },
  });
  const got = a.get(table.id);
  assert.equal(got.rows.some(r => !r.id.trim()), false, "blank row id must be skipped");
  assert.equal(new Set(got.rows.map(r => r.id)).size, got.rows.length, "row ids must stay unique");
  assert.equal(got.rows.length, 4, "blank id and duplicate id are skipped; rows with colliding item keys keep row data without colliding");
  const keys = got.rows.map(r => r.source_item_key).filter((k): k is string => k !== undefined);
  assert.deepEqual(keys, ["k-1"], "blank source_item_key is stripped and duplicate source_item_key is assigned once");
  send(left, right);
  assert.equal(b.table(table.id).row_count, 4);
});

// Decision 132: what another page may put of a table. The figures are the table's own, added up by its own reads.
test("a table gives its counts by group and its figures as display blocks, each answering the variant asked for", async t => {
  const { store, id, name, show, people } = openStore(t), subject = { kind: "dataset", id };
  const handlers = createDatasetActionHandlers({ ...ownPartitionStores(run => run(store)), modelAvailability: () => ({ available: true }) });
  const ask = async <Answer>(definition: { capability_id: string }, input: Record<string, unknown>) =>
    await handlers.find(handler => handler.capability_id === definition.capability_id)!.handle({} as never, input as never) as Answer;
  const tally = (input: Record<string, unknown>) => ask<PresentationBlockSeries>(datasetActions.tallyBlock, input), figure = (input: Record<string, unknown>) => ask<PresentationBlockValue>(datasetActions.figureBlock, input);
  const said = (answer: PresentationBlockSeries) => answer.points.map(point => [(point.name as { literal?: string; key?: string }).literal ?? (point.name as { key: string }).key, point.value]);

  const opening = await tally({ subject });
  assert.equal(opening.choice, show, "it opens with the first column that says the same thing on several rows, not with the names");
  assert.deepEqual([said(opening), opening.total], [[["夜场", 3], ["黄昏", 2], ["dataset.presentation.blank", 1]], 6]);
  assert.deepEqual([presentationBlockLooks("series", opening), presentationBlockProblems({ gives: "series" }, { subject }, opening)], [["columns", "share", "total", "list"], []]);
  assert.equal((await tally({ subject, choice: name })).points.length, 6);
  await assert.rejects(tally({ subject, choice: "gone" }), { code: "dataset.not_found" });
  await assert.rejects(tally({ subject: { kind: "dataset", id: "gone" } }), { code: "dataset.not_found" });

  const rows = await figure({ subject });
  assert.deepEqual([rows.value, rows.choice, rows.choices?.map(choice => choice.id)], [6, "rows", ["rows", `column:${people}`]]);
  assert.equal((await figure({ subject, choice: rows.choices![1]!.id })).value, 8.3);

  const special = store.create({ title: "合计" }), target = { kind: "dataset", id: special.id };
  const columns = ["rows", "column:rows"].map(id => ({ id, name: id, type: "number" as const }));
  store.update(special.id, { columns, rows: [{ id: "line", cells: { rows: "73", "column:rows": "17" } }] });
  const counts = await figure({ subject: target });
  assert.deepEqual(presentationBlockProblems({ gives: "value" }, { subject: target }, counts), []);
  assert.equal(counts.value, 1);
  const values = await Promise.all(counts.choices!.map(async ({ id: choice }) => {
    const input = { subject: target, choice }, result = await figure(input);
    assert.deepEqual(presentationBlockProblems({ gives: "value" }, input, result), []);
    return result.value;
  }));
  assert.deepEqual(values, [1, 73, 17]);
  store.update(special.id, { columns: columns.slice(1), rows: [] });
  await assert.rejects(figure({ subject: target, choice: counts.choices![1]!.id }), { code: "dataset.not_found" });

  const dated = store.importCsv(store.create({ title: "签到" }).id, `日期,人\n${Array.from({ length: 30 }, (_, at) => `2026-11-${String(30 - at).padStart(2, "0")},x`).join("\n")}`);
  const day = dated.columns[0]!.id;
  store.update(dated.id, { columns: dated.columns.map(column => column.id === day ? { ...column, type: "date" as const } : column) });
  const recent = await tally({ subject: { kind: "dataset", id: dated.id }, choice: day });
  assert.deepEqual([recent.points.length, recent.points[0]?.at, recent.points.at(-1)?.at, recent.rest, recent.total], [24, "2026-11-07", "2026-11-30", 6, 30], "days end with the latest");
  assert.deepEqual(presentationBlockProblems({ gives: "series" }, {}, recent), []);

  // One row without a day does not turn days into names: they stay in time, and the row stays in the total.
  const gap = store.importCsv(store.create({ title: "到场" }).id, "日期,人\n2026-12-02,a\n2026-12-02,b\n,c\n2026-12-01,d"), on = gap.columns[0]!.id;
  store.update(gap.id, { columns: gap.columns.map(column => column.id === on ? { ...column, type: "date" as const } : column) });
  const days = await tally({ subject: { kind: "dataset", id: gap.id }, choice: on });
  assert.deepEqual([days.points.map(point => [point.at, point.value]), days.rest, days.total], [[["2026-12-01", 1], ["2026-12-02", 2]], 1, 4]);
  assert.deepEqual(presentationBlockLooks("series", days), ["columns", "trend", "total", "list"]);

  // More names than a chart can be read with are counted, not listed.
  const long = store.importCsv(store.create({ title: "名单" }).id, `姓名\n${Array.from({ length: 600 }, (_, at) => `n${at}`).join("\n")}`);
  const names = await tally({ subject: { kind: "dataset", id: long.id }, choice: long.columns[0]!.id });
  assert.deepEqual([names.points.length, names.rest, names.total], [24, 576, 600]);
});

test("a displayed column sum keeps digits beyond a number or its default precision", async t => {
  const { store } = openStore(t);
  const handler = createDatasetActionHandlers({ ...ownPartitionStores(run => run(store)), modelAvailability: () => ({ available: true }) })
    .find(action => action.capability_id === datasetActions.figureBlock.capability_id)!;
  for (const [values, decimal] of [["9007199254740992\n1", "9007199254740993"], ["0.0002\n-0.0001", "0.0001"]] as const) {
    const table = store.importCsv(store.create({ title: "合计" }).id, "金额\n" + values), subject = { kind: "dataset", id: table.id };
    const read = async (choice?: string) => await handler.handle({} as never, { subject, choice } as never) as PresentationBlockValue;
    const choice = (await read()).choices![1]!.id, figure = await read(choice);
    assert.deepEqual(presentationBlockProblems({ gives: "value" }, { subject, choice }, figure), []);
    assert.deepEqual(figure.value, { decimal });
  }
});
