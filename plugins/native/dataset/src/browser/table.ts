import { icon, numberArg, renderButton, renderMenu, renderMenuItem } from "@molis-ai/molis-work-plugin-sdk/ui";
import { displaySum } from "../display-sum.js";
import type { DatasetTotal } from "../contract.js";
import { appendMoreButton, datasetUrl, required, uiText } from "./page.js";
import { offerPutBack } from "./undo.js";
import type { Column, Dataset, DatasetPage, Row } from "./types.js";

type CellInput = HTMLInputElement | HTMLTextAreaElement;
const isTextarea = (node: Element): node is HTMLTextAreaElement => node.tagName === "TEXTAREA";
const emptyCells = (columns: readonly Column[]) => Object.fromEntries(columns.map((column) => [column.id, ""]));
const unchangedLines = (before: string | undefined, value: string) => before?.replace(/\r\n?/g, "\n") === value ? before : value;

const grouped = (value: number) => uiText.text("common.generated.formatted", { value: numberArg(value, "decimal") });
export function amount(sum: string): string {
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

function headCell(column: Column, index: number): HTMLTableCellElement {
  const th = document.createElement("th");
  th.dataset.datasetColumn = "true";
  th.dataset.columnId = column.id;
  th.dataset.kind = column.type;
  th.scope = "col";
  const button = document.createElement("button");
  button.type = "button";
  button.dataset.columnName = "";
  button.value = column.name;
  button.title = uiText.text("dataset.column.edit", { name: column.name, n: index + 1 });
  button.setAttribute("aria-label", button.title);
  button.setAttribute("aria-haspopup", "dialog");
  button.innerHTML = icon(column.type === "number" ? "hash" : column.type === "date" ? "calendar" : "text");
  const label = document.createElement("span");
  label.textContent = column.name;
  button.append(label);
  th.append(button);
  return th;
}

function tableHead(columns: readonly Column[]): HTMLTableSectionElement {
  const thead = document.createElement("thead");
  const headRow = document.createElement("tr");
  thead.append(headRow);
  const corner = document.createElement("th");
  corner.setAttribute("aria-label", uiText.text("dataset.row.index"));
  headRow.append(corner);
  columns.forEach((column, index) => headRow.append(headCell(column, index)));
  const add = document.createElement("th");
  add.innerHTML = renderButton({ label: uiText.text("dataset.column.add"), icon: "plus", variant: "ghost", iconOnly: true,
    attrs: { "data-dataset-add-column": true, "aria-haspopup": "dialog", title: uiText.text("dataset.column.add") } });
  headRow.append(add);
  return thead;
}

function rowActions(number: number, filtered: boolean): HTMLTableCellElement {
  const cell = document.createElement("td"), id = `dataset-row-${number}`;
  const label = uiText.text("dataset.row.actions", { row: numberArg(number, "decimal") });
  const items = (filtered ? "" : renderMenuItem({ label: uiText.text("dataset.row.insert"), iconName: "plus", attrs: { "data-row-insert": true } }))
    + renderMenuItem({ label: uiText.text("dataset.row.remove", { row: numberArg(number, "decimal") }), danger: true, iconName: "trash", attrs: { "data-row-remove": true } });
  cell.innerHTML = renderButton({ label: grouped(number), variant: "ghost", attrs: { id: id + "-button", "data-row-actions": true, "data-anchored-menu": true,
    popovertarget: id, "aria-label": label, title: label, "aria-controls": id, "aria-haspopup": "menu", "aria-expanded": "false" } })
    + renderMenu({ items, labelledBy: id + "-button", className: "mw-anchored-menu", attrs: { id, popover: "auto" } });
  return cell;
}

export function updateNumber(input: HTMLInputElement): void {
  // Group exact values for reading only. Editing, selection, and saves always use the original input.
  const display = input.nextElementSibling;
  if (display?.matches(".dataset-number")) display.textContent = input.value ? amount(input.value) : "";
}

/** Undo may bring text back to a column now shown as a date or number. A native input would silently erase it. */
export function drawCell(td: HTMLTableCellElement, column: Column, value: string, number: number): CellInput {
  td.dataset.kind = column.type;
  const input = cellInput(column, value, number);
  td.replaceChildren(input);
  if (input instanceof HTMLInputElement && input.type === "number") {
    const display = document.createElement("span");
    display.className = "dataset-number";
    display.setAttribute("aria-hidden", "true");
    td.append(display);
    updateNumber(input);
  }
  return input;
}

function bodyRow(columns: readonly Column[], row: Row, number: number, filtered: boolean): HTMLTableRowElement {
  const tr = document.createElement("tr");
  tr.dataset.datasetRow = "true";
  tr.dataset.rowId = row.id;
  tr.append(rowActions(number, filtered));
  columns.forEach((column) => {
    const td = document.createElement("td");
    tr.append(td);
    drawCell(td, column, row.cells?.[column.id] ?? "", number);
  });
  tr.append(document.createElement("td"));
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
  line.append(figure("", ""));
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
    name: required<HTMLButtonElement>(cell, "[data-column-name]").value,
    type: cell.dataset.kind as Column["type"],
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
    const widths = document.createElement("colgroup");
    for (const [index, column] of [null, ...columns, null].entries()) {
      const col = document.createElement("col");
      col.className = !column ? "dataset-slot" : index === 1 ? "dataset-first" : column.type === "date" ? "dataset-date"
        : column.type === "number" ? (column.name.length > 3 ? "dataset-amount" : "dataset-quantity") : "dataset-word";
      widths.append(col);
    }
    if (el.tableEmpty) el.tableEmpty.hidden = !starting;
    if (el.toolbar) el.toolbar.hidden = starting;
    if (starting) {
      s.grouped = false;
      el.tableEl.replaceChildren();
      for (const part of [el.tableEl, el.groupsEl, el.pager, el.rowsEmpty, el.filterEmpty]) if (part) part.hidden = true;
      return;
    }
    const body = document.createElement("tbody");
    body.append(...rows.map((row, index) => bodyRow(columns, row, at.start + index + 1, Boolean(s.query))));
    el.tableEl.replaceChildren(widths, tableHead(columns), body, document.createElement("tfoot"));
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
    required(el.workspace, "[data-group-choice]").hidden = !s.grouped;
    required(el.workspace, ".dataset-append").hidden = s.grouped || (!shown && !s.query);
    required(el.workspace, "[data-dataset-matches]").textContent = !s.grouped && s.query ? uiText.text("dataset.filter.matches", { count: numberArg(count, "decimal") }) : "";
    el.groupsEl.hidden = !s.grouped;
    const missed = !shown && Boolean(s.query);
    el.tableEl.hidden = s.grouped || missed;
    if (el.filterEmpty) el.filterEmpty.hidden = s.grouped || !missed;
    el.rowsEmpty.hidden = s.grouped || missed || shown > 0;
    // Offer filtering once there is something to filter through.
    const filter = el.filterInput.closest<HTMLElement>(".dataset-filter");
    const hide = s.grouped || !(table.row_count >= 8 || el.filterInput.value || s.query);
    if (filter) filter.hidden = hide;
    required(el.workspace, "[data-filter-toggle]").hidden = hide;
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
}

/** Adds or updates a column. The first column starts a grid with three empty rows. */
export function applyColumn(page: DatasetPage, id: string | undefined, name: string, type: Column["type"]): void {
  const { el, s } = page;
  if (!s.selected) return;
  const draft = page.readDraft(), firstColumn = !draft.columns.length;
  const index = id ? draft.columns.findIndex(column => column.id === id) : draft.columns.length;
  if (index < 0) return;
  draft.columns[index] = { id: id ?? "col-" + crypto.randomUUID(), name, type, order: index + 1 };
  if (firstColumn && draft.rows.length === 0) {
    for (let index = 0; index < 3; index += 1) draft.rows.push({ id: "row-" + crypto.randomUUID(), cells: emptyCells(draft.columns) });
  }
  s.selected = { ...s.selected, ...draft };
  page.renderTable(s.selected);
  const cell = el.tableEl.querySelectorAll<HTMLElement>("[data-dataset-column]")[index];
  page.land(cell);
  const first = el.tableEl.querySelectorAll<HTMLElement>("tbody tr:first-child [data-cell]")[index];
  (id || !first ? cell?.querySelector<HTMLElement>("[data-column-name]") : first)?.focus();
  page.queueSave();
}

/** A targeted insertion is persisted before re-reading the page so its next cursor still follows the last row shown. */
export async function insertRow(page: DatasetPage, open: Dataset, button: HTMLElement): Promise<void> {
  const { s, el } = page;
  const anchor = button.closest<HTMLElement>("[data-dataset-row]")?.dataset.rowId;
  const epoch = s.editorSeq;
  if (!anchor || s.query || !el.tableEl.contains(button)) return;
  await page.save();
  if (!page.scope.alive || s.editorSeq !== epoch || !s.selected || s.query || !s.selected.rows.some(row => row.id === anchor)) return;
  const id = "row-" + crypto.randomUUID(), { at, version } = s.selected;
  const seq = s.pageSeq;
  await page.request("POST", datasetUrl(page, open.id), { read_version: version, insert_after: anchor, rows: [{ id, cells: {} }] });
  if (!page.scope.alive || epoch !== s.editorSeq || seq !== s.pageSeq) return;
  // Keep the regular page size. A larger temporary page would skip a row on the way back from a later page.
  if (!await page.turnTo({ cursor: at.cursor })) return;
  if (!s.selected.rows.some(row => row.id === id) && s.selected.at.next_cursor) {
    if (!await page.turnTo({ cursor: s.selected.at.next_cursor })) return;
  }
  void page.loadTotals();
  const row = el.tableEl.querySelector<HTMLElement>(`[data-row-id="${id}"]`);
  page.land(row);
  row?.querySelector<HTMLElement>("[data-cell]")?.focus();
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
  const field = (event.target as Element).closest<CellInput>("[data-cell]");
  if (!field) return;
  event.preventDefault();
  const cells = [...page.el.tableEl.querySelectorAll<CellInput>("[data-cell]")];
  const next = field.matches("[data-cell]") ? cells[cells.indexOf(field) + 1] : undefined;
  if (next) { next.focus(); next.select(); } else field.blur();
}
