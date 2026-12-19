import { mergeDatasetDraftRows } from "../row-merge.js";
import { dateArg } from "@molis-ai/molis-work-plugin-sdk/ui";
import { required, textCell } from "./dom.js";
import type { Column, Dataset, DatasetPage, Row, Translate } from "./types.js";

const uiText = globalThis.t;

type CellInput = HTMLInputElement | HTMLTextAreaElement;
const isTextarea = (node: Element): node is HTMLTextAreaElement => node.tagName === "TEXTAREA";

/** A cell's input. A date or number input that cannot hold what the cell holds (the cells are strings) falls back to a textarea. */
function cellInput(column: Column, value: string): CellInput {
  let input: CellInput;
  if (column.type === "text") input = document.createElement("textarea");
  else {
    input = document.createElement("input");
    input.type = column.type === "number" ? "number" : "date";
    input.value = value;
    if (input.value !== value) input = document.createElement("textarea");
  }
  input.className = "mw-input";
  input.dataset.cell = "true";
  input.dataset.columnId = column.id;
  if (isTextarea(input)) { input.rows = Math.min(4, value.split("\n").length); input.dataset.fit = ""; }
  input.value = value;
  return input;
}

function headCell(_L: Translate, column: Column): HTMLTableCellElement {
  const th = document.createElement("th");
  th.dataset.datasetColumn = "true";
  th.dataset.columnId = column.id;
  th.innerHTML = '<div class="dataset-col-head"><textarea class="mw-input" rows="1" data-fit data-column-name autocomplete="off"></textarea>'
    + '<select class="mw-select dataset-col-type" data-column-type>'
    + '<option value="text">' + uiText.text("dataset.column.type-text") + '</option>'
    + '<option value="number">' + uiText.text("dataset.column.type-number") + '</option>'
    + '<option value="date">' + uiText.text("dataset.column.type-date") + '</option>'
    + '</select><button class="mw-btn mw-btn--ghost mw-btn--icon-only" type="button" data-column-remove aria-label="' + uiText.text("dataset.column.remove") + '"><svg aria-hidden="true"><use href="#icon-x"></use></svg></button></div>';
  required<HTMLTextAreaElement>(th, "[data-column-name]").value = column.name || "";
  required<HTMLSelectElement>(th, "[data-column-type]").value = column.type || "text";
  return th;
}

function tableHead(readText: Translate, columns: readonly Column[]): HTMLTableSectionElement {
  const thead = document.createElement("thead");
  const headRow = document.createElement("tr");
  columns.forEach((column) => headRow.append(headCell(readText, column)));
  const addColumnCell = document.createElement("th");
  addColumnCell.className = "dataset-add-column-cell";
  addColumnCell.innerHTML = '<button class="mw-btn mw-btn--ghost mw-btn--icon-only" type="button" data-dataset-add-column aria-label="' + uiText.text("dataset.column.add") + '" title="' + uiText.text("dataset.column.add") + '"><svg aria-hidden="true"><use href="#icon-plus"></use></svg></button>';
  headRow.append(addColumnCell);
  thead.append(headRow);
  return thead;
}

function bodyRow(_L: Translate, columns: readonly Column[], row: Row): HTMLTableRowElement {
  const tr = document.createElement("tr");
  tr.dataset.datasetRow = "true";
  tr.dataset.rowId = row.id;
  columns.forEach((column) => {
    const td = document.createElement("td");
    td.append(cellInput(column, row.cells?.[column.id] ?? ""));
    tr.append(td);
  });
  const remove = document.createElement("td");
  remove.innerHTML = '<button class="mw-btn mw-btn--ghost mw-btn--icon-only" type="button" data-row-remove aria-label="' + uiText.text("dataset.row.remove") + '"><svg aria-hidden="true"><use href="#icon-x"></use></svg></button>';
  tr.append(remove);
  return tr;
}

/** A long table is drawn a window at a time; this line below the drawn rows draws the next window (by itself once it scrolls into view). */
function moreRowsLine(columns: readonly Column[], count: number): HTMLTableRowElement {
  const line = document.createElement("tr");
  line.className = "dataset-add-row";
  line.dataset.datasetMoreRowsLine = "true";
  const cell = document.createElement("td");
  cell.colSpan = columns.length + 1;
  const button = document.createElement("button");
  button.className = "mw-btn mw-btn--ghost";
  button.type = "button";
  button.dataset.datasetMoreRows = "true";
  button.textContent = uiText.text("dataset.row.more", { count });
  cell.append(button);
  line.append(cell);
  return line;
}

function addRowLine(_L: Translate, columns: readonly Column[]): HTMLTableRowElement {
  const addRow = document.createElement("tr");
  addRow.className = "dataset-add-row";
  const cell = document.createElement("td");
  cell.colSpan = columns.length + 1;
  cell.innerHTML = '<button class="mw-btn mw-btn--ghost" type="button" data-dataset-add-row><svg aria-hidden="true"><use href="#icon-plus"></use></svg><span>' + uiText.text("dataset.row.add") + '</span></button>';
  addRow.append(cell);
  return addRow;
}

/** Rows drawn at a time. A table has no row limit; drawing tens of thousands of inputs at once would stall the page. */
const ROW_WINDOW = 200;

const matchesQuery = (columns: readonly Column[], query: string) => (row: Row) =>
  !query || columns.some((column) => String(row.cells?.[column.id] ?? "").toLowerCase().includes(query));

/** The table on screen: reading it back into a draft, drawing a record into it, and the version list. */
export function installTable(page: DatasetPage): void {
  const { readText, el, s } = page;
  // Rows the filter lets through but not yet drawn, in table order; the next window is taken from here.
  let pendingIds: string[] = [];
  let moreObserver: IntersectionObserver | undefined;
  page.scope.signal.addEventListener("abort", () => moreObserver?.disconnect(), { once: true });

  const drawRows = (tbody: HTMLTableSectionElement, columns: readonly Column[], rows: readonly Row[]) => {
    for (const row of rows) {
      tbody.append(bodyRow(readText, columns, row));
      s.renderedRowIds.add(row.id);
    }
  };

  // Below the drawn rows: the line that draws more while rows are left, else (unfiltered) the line that adds one.
  const endLine = (tbody: HTMLTableSectionElement, columns: readonly Column[], query: string) => {
    moreObserver?.disconnect();
    if (pendingIds.length) {
      const line = moreRowsLine(columns, Math.min(ROW_WINDOW, pendingIds.length));
      tbody.append(line);
      if (typeof IntersectionObserver === "function") {
        moreObserver = new IntersectionObserver((entries) => {
          if (s.selected && entries.some((entry) => entry.isIntersecting)) page.showMoreRows();
        });
        moreObserver.observe(line);
      }
    } else if (!query) tbody.append(addRowLine(readText, columns));
  };

  const unchangedLines = (before: string | undefined, value: string) => before?.replace(/\r\n?/g, "\n") === value ? before : value;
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
          const value = typeof previous === "string" && previous.replace(/\r\n?/g, "\n") === input.value ? previous : input.value;
          return [columnId, value];
        })),
      };
    });
  };

  page.readDraft = () => {
    const columns = page.columnsFromDom();
    const rows = mergeDatasetDraftRows(s.selected?.rows || [], page.rowsFromDom(), s.renderedRowIds);
    return { title: unchangedLines(s.selected?.title, el.titleInput.value), description: unchangedLines(s.selected?.description, el.descInput.value), columns, rows };
  };

  const noColumns = () => {
    moreObserver?.disconnect();
    pendingIds = [];
    s.renderedRowIds = new Set();
    el.tableEl.replaceChildren();
    el.tableEl.hidden = true;
    if (el.toolbar) el.toolbar.hidden = !el.filterInput.value;
    if (el.tableEmpty) el.tableEmpty.hidden = false;
    if (el.filterEmpty) el.filterEmpty.hidden = true;
  };

  // Existing cells are strings, including values a date/number input cannot represent. A long table draws its first windows; the rest
  // follow as the end of the table scrolls into view. Another table, or a new filter, starts again from the first window.
  page.renderTable = (record: Dataset, options) => {
    const columns = record.columns || [];
    if (!columns.length) { noColumns(); return; }
    if (options?.fromTop || s.windowFor !== record.id) {
      s.windowFor = record.id;
      s.rowWindow = ROW_WINDOW;
    }
    el.tableEl.hidden = false;
    if (el.tableEmpty) el.tableEmpty.hidden = true;
    const query = (el.filterInput.value || "").trim().toLowerCase();
    const matching = (record.rows || []).filter(matchesQuery(columns, query));
    const tbody = document.createElement("tbody");
    s.renderedRowIds = new Set();
    drawRows(tbody, columns, matching.slice(0, s.rowWindow));
    pendingIds = matching.slice(s.rowWindow).map((row) => row.id);
    const noMatch = Boolean(query && !matching.length);
    // Grow from the table edge, with a "+" after the last column and below the last row.
    endLine(tbody, columns, query);
    el.tableEl.replaceChildren(tableHead(readText, columns), tbody);
    // Offer filtering once there is something to filter through.
    if (el.toolbar) el.toolbar.hidden = !((record.rows || []).length >= 8 || query);
    el.tableEl.hidden = noMatch;
    if (el.filterEmpty) el.filterEmpty.hidden = !noMatch;
  };

  // Draws the next window under the rows already drawn, leaving what was typed in them as it is.
  page.showMoreRows = () => {
    const tbody = el.tableEl.tBodies[0];
    if (!tbody || !pendingIds.length) return;
    const columns = page.columnsFromDom();
    const byId = new Map((s.selected?.rows || []).map((row) => [row.id, row]));
    const next = pendingIds.slice(0, ROW_WINDOW).map((id) => byId.get(id)).filter((row): row is Row => Boolean(row));
    pendingIds = pendingIds.slice(ROW_WINDOW);
    s.rowWindow += ROW_WINDOW;
    tbody.querySelector("[data-dataset-more-rows-line]")?.remove();
    drawRows(tbody, columns, next);
    endLine(tbody, columns, (el.filterInput.value || "").trim().toLowerCase());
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
