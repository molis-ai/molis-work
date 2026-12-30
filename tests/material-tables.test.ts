import assert from "node:assert/strict";
import test from "node:test";
import { extractOoxmlText, readBinaryWorkbook, readOoxmlSheets, separatedRows } from "@molis-ai/molis-work-service-materials/testing";
import { office97 } from "./fixtures/office-97.js";
import { styledWorkbook as workbook } from "./fixtures/office-files.js";

// A table a person hands over is moved cell by cell (batch 114-2): a date stays a date, and what is written inside one cell never becomes two.

const read = (bytes: Uint8Array) => readOoxmlSheets(bytes).map(({ name, rows }) => ({ name, rows: rows.map(({ row, cells }) => [row, ...[...cells].map(([column, cell]) => [column, cell.kind, cell.text])]) }));

test("a workbook's dates are dates and its numbers are numbers, each under its own column", () => {
  const cells = '<row r="1"><c r="A1" t="inlineStr"><is><t>Taxi, airport\nand back</t></is></c><c r="B1" s="1"><v>46329</v></c><c r="D1" s="3"><v>128.5</v></c></row>'
    + '<row r="4"><c r="A4" s="2"><v>46329.5</v></c><c r="B4" s="4"><v>1.5</v></c><c r="C4"><v>46329</v></c><c r="D4"><v>0.30000000000000004</v></c><c r="E4" t="b"><v>1</v></c><c r="F4" t="e"><v>#N/A</v></c></row>';
  assert.deepEqual(read(workbook(cells)), [{ name: "November", rows: [
    [1, [0, "text", "Taxi, airport\nand back"], [1, "date", "2026-11-03"], [3, "number", "128.5"]],
    [4, [0, "date", "2026-11-03 12:00"], [1, "date", "36:00"], [2, "number", "46329"], [3, "number", "0.3"], [4, "boolean", "TRUE"], [5, "error", "#N/A"]],
  ] }]);
  // The words a conversation reads say the same date.
  assert.match(extractOoxmlText(workbook(cells), "xlsx"), /2026-11-03\t\t128\.5/u);
});

test("a workbook that counts its days from 1904 gives the same dates, and what is no number stays as written", () => {
  assert.deepEqual(read(workbook('<row r="1"><c r="A1" s="1"><v>44867</v></c><c r="B1" s="1"><v>next week</v></c><c r="C1" t="str"><v>0012</v></c></row>', '<workbookPr date1904="1"/>'))[0]!.rows,
    [[1, [0, "date", "2026-11-03"], [1, "text", "next week"], [2, "text", "0012"]]]);
});

test("an Excel 97 workbook is read cell by cell too", () => {
  const sheets = readBinaryWorkbook(office97("ledger.xls"));
  assert.ok(sheets.length && sheets.some(({ rows }) => rows.some(({ cells }) => [...cells.values()].some(({ kind }) => kind === "date"))), JSON.stringify(sheets.map(({ name }) => name)));
});

test("comma-separated text keeps the commas, quotes and line breaks inside a value in that value", () => {
  const rows = separatedRows('\ufeffWhat,When,Amount\r\n"Taxi, airport\nand ""back""",2026-11-03,128.50\r\n\r\nLunch,,36\r\n', ",");
  assert.deepEqual(rows.map(({ row, cells }) => [row, ...cells.map(cell => cell?.text ?? null)]),
    [[1, "What", "When", "Amount"], [2, 'Taxi, airport\nand "back"', "2026-11-03", "128.50"], [4, "Lunch", null, "36"]]);
  assert.deepEqual(separatedRows("a\tb, c\n", "\t")[0]!.cells.map(cell => cell?.text), ["a", "b, c"]);
  assert.deepEqual(separatedRows("", ","), []);
});
