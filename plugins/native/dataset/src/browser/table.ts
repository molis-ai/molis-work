import { svgIcon } from "@molis-ai/molis-work-plugin-sdk/browser";
import { dateArg, numberArg } from "@molis-ai/molis-work-plugin-sdk/ui";
import { displaySum } from "../display-sum.js";
import type { DatasetTotal } from "../contract.js";
import { appendMoreButton, required, textCell, uiText } from "./page.js";
import { offerPutBack } from "./undo.js";
import type { Column, Dataset, DatasetPage, Row } from "./types.js";

type CellInput = HTMLInputElement | HTMLTextAreaElement;
const isTextarea = (node: Element): node is HTMLTextAreaElement => node.tagName === "TEXTAREA";
const emptyCells = (columns: readonly Column[]) => Object.fromEntries(columns.map((column) => [column.id, ""]));
const unchangedLines = (before: string | undefined, value: string) => before?.replace(/\r\n?/g, "\n") === value ? before : value;

const grouped = (value: number) => uiText.text("common.generated.formatted", { value: numberArg(value, "decimal") });
function amount(sum: string): string {
  const figure = displaySum(sum);
  return typeof figure === "number" ? grouped(figure) : figure.decimal;
}

/** A cell's input. A date or number input that cannot hold what the cell holds (the cells are strings) falls back to a textarea. */
function cellInput(column: Column, value: string, number: number): CellInput {
  let input: CellInput;
  if (column.type === "text") input = document.createElement("textarea");
  else {
    input = document.createElement("input");
    input.type = column.type === "number" ? "number" : "date";
    if (column.type === "number") input.step = "any";
    input.value = value;
    if (input.value !== value) input = document.createElement("textarea");
  }
  input.className = "mw-input";
  input.dataset.cell = "true";
  input.dataset.columnId = column.id;
  input.setAttribute("aria-label", uiText.text("dataset.cell.aria", { column: column.name, row: number }));
  // An empty number says so, and never looks like a zero.
  if (column.type === "number") input.placeholder = "—";
  if (isTextarea(input)) { input.rows = Math.min(4, value.split("\n").length); input.dataset.fit = ""; }
  input.value = value;
  return input;
}

function headCell(column: Column, position: number): HTMLTableCellElement {
  const th = document.createElement("th");
  const args = { n: numberArg(position, "decimal") };
  th.dataset.datasetColumn = "true";
  th.dataset.columnId = column.id;
  th.dataset.kind = column.type;
  th.innerHTML = '<div class="dataset-col-head"><textarea class="mw-input" rows="1" data-fit data-column-name autocomplete="off" aria-label="' + uiText("dataset.column.name-label", args) + '"></textarea><div class="dataset-col-tools">'
    + '<select class="mw-select" data-column-type aria-label="' + uiText("dataset.column.type-label", args) + '">'
    + '<option value="text">' + uiText("dataset.column.type-text") + '</option>'
    + '<option value="number">' + uiText("dataset.column.type-number") + '</option>'
    + '<option value="date">' + uiText("dataset.column.type-date") + '</option>'
    + '</select><button class="mw-btn mw-btn--ghost mw-btn--icon-only" type="button" data-column-remove aria-label="' + uiText("dataset.column.remove", args) + '">' + svgIcon("x") + '</button></div></div>';
  required<HTMLTextAreaElement>(th, "[data-column-name]").value = column.name || "";
  required<HTMLSelectElement>(th, "[data-column-type]").value = column.type || "text";
  return th;
}

function tableHead(columns: readonly Column[]): HTMLTableSectionElement {
  const thead = document.createElement("thead");
  const headRow = document.createElement("tr");
  columns.forEach((column, index) => headRow.append(headCell(column, index + 1)));
  const addColumnCell = document.createElement("th");
  addColumnCell.className = "dataset-add-column-cell";
  addColumnCell.innerHTML = '<button class="mw-btn mw-btn--ghost mw-btn--icon-only" type="button" data-dataset-add-column aria-label="' + uiText("dataset.column.add") + '" title="' + uiText("dataset.column.add") + '">' + svgIcon("plus") + '</button>';
  headRow.append(addColumnCell);
  thead.append(headRow);
  return thead;
}

function bodyRow(columns: readonly Column[], row: Row, number: number): HTMLTableRowElement {
  const tr = document.createElement("tr");
  tr.dataset.datasetRow = "true";
  tr.dataset.rowId = row.id;
  columns.forEach((column) => {
    const td = document.createElement("td");
    td.dataset.kind = column.type;
    td.append(cellInput(column, row.cells?.[column.id] ?? "", number));
    tr.append(td);
  });
  const remove = document.createElement("td");
  remove.innerHTML = '<button class="mw-btn mw-btn--ghost mw-btn--icon-only" type="button" data-row-remove aria-label="' + uiText("dataset.row.remove", { row: numberArg(number, "decimal") }) + '">' + svgIcon("x") + '</button>';
  tr.append(remove);
  return tr;
}

const figure = (text: string, kind: Column["type"] | "" = "number") => {
  const cell = document.createElement("td");
  if (kind) cell.dataset.kind = kind;
  cell.textContent = text;
  return cell;
};

const sumOf = (totals: readonly DatasetTotal[], column: Column) => {
  const total = totals.find(({ column_id }) => column_id === column.id);
  return total?.sum ? amount(total.sum) : "";
};

/** The line under the rows: how many there are and what the number columns add up to, over the whole table. */
function totalsRow(columns: readonly Column[], count: number, totals: readonly DatasetTotal[], filtered: boolean): HTMLTableRowElement {
  const line = document.createElement("tr");
  const label = uiText.text(filtered ? "dataset.total.label-all" : "dataset.total.label", { count: numberArg(count, "decimal") });
  columns.forEach((column, index) => {
    const sum = sumOf(totals, column);
    line.append(index ? figure(sum, column.type) : figure(sum ? `${label} · ${sum}` : label, ""));
  });
  line.append(figure("", ""));
  return line;
}

/** The column rows are most likely gathered by: the first of words after the one that names each row. */
const likelyGroup = (columns: readonly Column[]) => columns.slice(1).find(column => column.type === "text") ?? columns[0];

/** The table on screen: reading it back into a draft, drawing a page of rows and the figures under it, and the version list. */
export function installTable(page: DatasetPage): void {
  const { el, s } = page;

  page.columnsFromDom = () => [...el.tableEl.querySelectorAll<HTMLElement>("[data-dataset-column]")].map((cell, index) => ({
    id: cell.dataset.columnId ?? "",
    name: unchangedLines(s.selected?.columns.find(column => column.id === cell.dataset.columnId)?.name, required<HTMLTextAreaElement>(cell, "[data-column-name]").value).trim() || uiText.text("dataset.column.default-name", { n: index + 1 }),
    type: required<HTMLSelectElement>(cell, "[data-column-type]").value as Column["type"],
    order: index + 1,
  }));

  // Textareas normalize line endings; preserve unchanged CSV bytes.
  page.rowsFromDom = () => {
    const before = new Map((s.selected?.rows || []).map((row) => [row.id, row.cells]));
    return [...el.tableEl.querySelectorAll<HTMLElement>("[data-dataset-row]")].map((row) => {
      const id = row.dataset.rowId ?? "";
      const cells = before.get(id);
      return {
        id,
        cells: Object.fromEntries([...row.querySelectorAll<CellInput>("[data-cell]")].map((input) => {
          const columnId = input.dataset.columnId ?? "";
          const previous = cells?.[columnId];
          // Half a number has no value yet; what the cell held stays until it is one.
          const value = typeof previous === "string" && (input.validity?.badInput || previous.replace(/\r\n?/g, "\n") === input.value) ? previous : input.value;
          return [columnId, value];
        })),
      };
    });
  };

  page.readDraft = () => ({
    title: unchangedLines(s.selected?.title, el.titleInput.value),
    description: unchangedLines(s.selected?.description, el.descInput.value),
    columns: page.columnsFromDom(),
    // Rows without a column have nothing to show, and are still there for the next one.
    rows: s.selected?.columns.length === 0 ? [...s.selected.rows] : page.rowsFromDom(),
  });

  // Existing cells are strings, including values a date/number input cannot represent.
  page.renderTable = (record: Dataset) => {
    const { columns, rows, at } = record;
    const starting = !columns.length;
    if (el.tableEmpty) el.tableEmpty.hidden = !starting;
    if (el.toolbar) el.toolbar.hidden = starting;
    if (starting) {
      s.grouped = false;
      el.tableEl.replaceChildren();
      for (const part of [el.tableEl, el.groupsEl, el.pager, el.rowsEmpty, el.filterEmpty]) if (part) part.hidden = true;
      return;
    }
    const body = document.createElement("tbody");
    body.append(...rows.map((row, index) => bodyRow(columns, row, at.start + index + 1)));
    el.tableEl.replaceChildren(tableHead(columns), body, document.createElement("tfoot"));
    const by = el.groupBy.value;
    el.groupBy.replaceChildren(...columns.map(column => new Option(uiText.text("dataset.group.by", { column: column.name }), column.id)));
    el.groupBy.value = columns.some(column => column.id === by) ? by : likelyGroup(columns)!.id;
    page.renderTotals();
    page.showView();
  };

  const previous = required<HTMLButtonElement>(el.pager, "[data-dataset-previous]");
  const next = required<HTMLButtonElement>(el.pager, "[data-dataset-next]");
  const updatePager = () => {
    const at = s.selected?.at, pending = el.filterInput.value.trim() !== s.query;
    previous.disabled = pending || !at?.start || previous.hasAttribute("aria-busy");
    next.disabled = pending || !at?.next_cursor || next.hasAttribute("aria-busy");
  };
  el.filterInput.addEventListener("input", updatePager, { signal: page.scope.signal });

  /** One view at a time: the rows with their pages, or the same figures gathered by a column. */
  page.showView = () => {
    const table = s.selected;
    if (!table?.columns.length) return;
    const shown = el.tableEl.querySelectorAll("[data-dataset-row]").length, count = Math.max(table.at.row_count, table.at.start + shown);
    el.viewSwitch.querySelectorAll<HTMLElement>("[data-dataset-view]").forEach(button => button.setAttribute("aria-pressed", String((button.dataset.datasetView === "groups") === s.grouped)));
    el.groupBy.hidden = !s.grouped;
    el.groupsEl.hidden = !s.grouped;
    const missed = !shown && Boolean(s.query);
    el.tableEl.hidden = s.grouped || missed;
    if (el.filterEmpty) el.filterEmpty.hidden = s.grouped || !missed;
    el.rowsEmpty.hidden = s.grouped || missed || shown > 0;
    // Offer filtering once there is something to filter through.
    const filter = el.filterInput.closest<HTMLElement>(".dataset-filter");
    if (filter) filter.hidden = s.grouped || !(table.row_count >= 8 || el.filterInput.value);
    el.pager.hidden = s.grouped || !(table.at.start || table.at.next_cursor !== null);
    required(el.pager, "[data-dataset-range]").textContent = uiText.text("dataset.pager.range", {
      from: numberArg(table.at.start + 1, "decimal"), to: numberArg(table.at.start + shown, "decimal"), count: numberArg(count, "decimal") });
    updatePager();
  };

  page.renderTotals = () => {
    const table = s.selected, foot = el.tableEl.querySelector("tfoot");
    if (!table || !foot) return;
    const { columns } = table, { totals = [], row_count = table.row_count, groups = null } = s.totals ?? {};
    foot.replaceChildren(...row_count ? [totalsRow(columns, row_count, totals, Boolean(s.query))] : []);
    if (!s.grouped || !groups) { el.groupsEl.replaceChildren(); return; }
    const by = columns.find(column => column.id === el.groupBy.value), numbers = columns.filter(column => column.type === "number" && column !== by);
    const head = document.createElement("tr");
    for (const [index, name] of [by?.name ?? "", uiText.text("dataset.group.count"), ...numbers.map(column => column.name)].entries()) {
      const cell = document.createElement("th");
      cell.scope = "col";
      if (index) cell.dataset.kind = "number";
      cell.textContent = name;
      head.append(cell);
    }
    const line = (name: string, rows: number, sums: readonly DatasetTotal[]) => {
      const row = document.createElement("tr");
      row.append(figure(name, ""), figure(grouped(rows)), ...numbers.map(column => figure(sumOf(sums, column))));
      return row;
    };
    const body = document.createElement("tbody"), end = document.createElement("tfoot"), top = document.createElement("thead");
    body.append(...groups.items.map(group => line(group.value || uiText.text("dataset.group.empty-value"), group.row_count, group.totals)));
    if (groups.next_cursor !== null) {
      const more = figure("", "");
      more.colSpan = numbers.length + 2;
      appendMoreButton(more, uiText.text("dataset.list.more"), () => page.loadTotals(true), error => page.showFailure(error));
      const row = document.createElement("tr");
      row.append(more);
      body.append(row);
    }
    end.append(line(uiText.text("dataset.total.label", { count: numberArg(row_count, "decimal") }), row_count, totals));
    top.append(head);
    el.groupsEl.replaceChildren(top, body, end);
  };

  page.renderVersions = (versions, append) => {
    page.scope.assertCurrent();
    if (!append) el.versionsEl.replaceChildren();
    versions.forEach((item) => {
      const row = document.createElement("div");
      row.className = "dataset-version";
      row.dataset.versionId = item.id;
      const button = document.createElement("button");
      button.type = "button";
      button.className = "mw-btn mw-btn--ghost";
      button.dataset.datasetRollback = "true";
      button.textContent = uiText.text("dataset.version.rollback");
      row.append(textCell("dataset-version-note", item.note || uiText.text("dataset.version.snapshot")),
        textCell("dataset-version-time", uiText.text("common.generated.formatted", { value: dateArg(item.created_at, "datetime") })), button);
      el.versionsEl.append(row);
    });
  };
}

/** Adds a column at the table's edge. The first column starts a grid with three empty rows. */
export function addColumn(page: DatasetPage, open: Dataset): void {
  const { el, s } = page;
  const draft = page.readDraft();
  const firstColumn = draft.columns.length === 0;
  draft.columns.push({
    id: "col-" + crypto.randomUUID(),
    name: uiText.text("dataset.column.default-name", { n: draft.columns.length + 1 }),
    type: "text",
    order: draft.columns.length + 1,
  });
  if (firstColumn && draft.rows.length === 0) {
    for (let index = 0; index < 3; index += 1) draft.rows.push({ id: "row-" + crypto.randomUUID(), cells: emptyCells(draft.columns) });
  }
  s.selected = { ...open, ...draft };
  page.renderTable(s.selected);
  const columns = el.tableEl.querySelectorAll<HTMLElement>("[data-dataset-column]");
  const last = columns[columns.length - 1] as HTMLElement | undefined;
  page.land(last);
  last?.querySelector<HTMLInputElement>("[data-column-name]")?.select();
  page.queueSave();
}

/** A new row goes under the last one, so that is the page shown, with nothing filtered out. */
export async function addRow(page: DatasetPage): Promise<void> {
  const { el, s } = page;
  s.grouped = false;
  page.showView();
  if (s.query || el.filterInput.value || s.selected?.at.next_cursor != null) {
    el.filterInput.value = "";
    if (!await page.turnTo({ last: true }, "")) return;
  }
  if (!s.selected) return;
  const draft = page.readDraft();
  draft.rows.push({ id: "row-" + crypto.randomUUID(), cells: emptyCells(draft.columns) });
  s.selected = { ...s.selected, ...draft };
  page.renderTable(s.selected);
  const rows = el.tableEl.querySelectorAll<HTMLElement>("[data-dataset-row]");
  const last = rows[rows.length - 1] as HTMLElement | undefined;
  page.land(last);
  last?.querySelector<HTMLElement>("[data-cell]")?.focus();
  page.queueSave();
}

export function openPaste(page: DatasetPage): void {
  const panel = page.el.bench.querySelector<HTMLDetailsElement>(".dataset-panel");
  if (panel) panel.open = true;
  page.el.csvInput.focus();
}

export function removeColumn(page: DatasetPage, open: Dataset, button: Element): void {
  const cell = button.closest<HTMLElement>("[data-dataset-column]"), id = cell?.dataset.columnId;
  if (!cell || !id) return;
  offerPutBack(page, open, "column", id);
  cell.remove();
  const draft = page.readDraft();
  page.s.selected = { ...open, ...draft };
  page.renderTable(page.s.selected);
  page.queueSave();
}

export function removeRow(page: DatasetPage, open: Dataset, button: Element): void {
  const { s } = page;
  const row = button.closest<HTMLElement>("[data-dataset-row]");
  if (!row) return;
  if (row.dataset.rowId) {
    offerPutBack(page, open, "row", row.dataset.rowId);
    s.removedRows.add(row.dataset.rowId);
  }
  row.remove();
  s.selected = { ...open, ...page.readDraft() };
  page.renderTable(s.selected);
  page.queueSave();
  // The last row of a page takes the page with it, while there are others.
  if (!s.selected.rows.length && (open.at.start || open.at.next_cursor !== null)) void page.turnTo(open.at.start ? { cursor: open.at.previous_cursor } : {}).catch(page.showSaveFailure);
}

/** Enter goes on to the next cell, as in a sheet; Shift+Enter breaks the line inside one. */
export function onCellKey(page: DatasetPage, event: KeyboardEvent): void {
  if (event.key !== "Enter" || event.shiftKey || event.altKey || event.ctrlKey || event.metaKey || event.isComposing || event.keyCode === 229) return;
  const field = (event.target as Element).closest<CellInput>("[data-cell], [data-column-name]");
  if (!field) return;
  event.preventDefault();
  const cells = [...page.el.tableEl.querySelectorAll<CellInput>("[data-cell]")];
  const next = field.matches("[data-cell]") ? cells[cells.indexOf(field) + 1] : undefined;
  if (next) { next.focus(); next.select(); } else field.blur();
}
