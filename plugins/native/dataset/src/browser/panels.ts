import { fileText } from "@molis-ai/molis-work-plugin-sdk/file-text";
import { dateArg, numberArg, renderButton } from "@molis-ai/molis-work-plugin-sdk/ui";
import { DATASET_TABLE_BODY_BYTES } from "../contract.js";
import { csvRecords, inferColumnType } from "../csv.js";
import { datasetDisplayTitle } from "../display-title.js";
import { required, textCell, uiText } from "./page.js";
import { amount } from "./table.js";
import type { Column, DatasetPage, Version } from "./types.js";

export type Panel = "grid" | "csv" | "history" | "past" | "assist";
export interface Preview { read_version: number; csv?: string; restore_export_quotes?: boolean; version_id?: string }
const size = (columns: number, rows: number) => uiText.text("dataset.list.size", { columns: numberArg(columns, "decimal"), rows: numberArg(rows, "decimal") });
const date = (item: Version) => uiText.text("common.generated.formatted", { value: dateArg(item.created_at, "datetime") });
const tooLarge = () => uiText.text("dataset.error.too-large");
function textCellValue(value: string, type: Column["type"]): HTMLTableCellElement {
  const td = document.createElement("td");
  td.dataset.kind = type;
  td.textContent = type === "number" && value !== "" ? amount(value) : value;
  return td;
}
const MAX_ROWS = 10, MAX_COLUMNS = 24;

class PreviewError extends Error {}

/** Only restore a protective apostrophe for an explicitly selected export, matching DatasetStore.importCsv. */
function previewCell(value: string): string {
  const raw = value.replace(/^'+/u, "");
  return raw !== value && /^[=+@\t\r-]/u.test(raw) && !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/iu.test(raw) ? value.slice(1) : value;
}

/** Keep the grid mounted: leaving the preview returns to the same cells, filter, and page. */
export function installPanels(page: DatasetPage): void {
  const { el, s, scope } = page;
  const { workspace, csvInput } = el;
  const heading = required(workspace, ".dataset-panel-heading"), stage = required(workspace, ".dataset-workspace");
  const preview = required(workspace, ".dataset-preview"), problem = required(workspace, "[data-csv-problem]");
  const options = { signal: scope.signal };
  let generation = 0, panel: Panel = "grid", scrollTop = 0, returnTo: HTMLElement | null = null;

  function clearPreview(): void {
    generation++;
    s.preview = null;
    preview.hidden = problem.hidden = true;
    required(preview, "table").replaceChildren();
  }

  function show(next: Panel, reset = false): void {
    clearPreview();
    if (panel === "grid" && next !== "grid") {
      scrollTop = stage.scrollTop;
      returnTo = workspace.querySelector<HTMLElement>(next === "history" ? "[data-open-history]" : "#dataset-sheet-more-button");
    }
    panel = next;
    const grid = next === "grid";
    workspace.dataset.panel = next;
    for (const part of workspace.querySelectorAll<HTMLElement>("[data-sheet-panel]")) part.hidden = part.dataset.sheetPanel !== next;
    for (const part of workspace.querySelectorAll<HTMLElement>(".dataset-actions, .dataset-revisions, [data-dataset-back]")) part.hidden = !grid;
    const back = required(workspace, ".dataset-head [data-panel-back]");
    back.hidden = grid;
    required(back, "[data-slot=button-label]").textContent = uiText.text(next === "past" ? "dataset.version.heading" : "dataset.directory.name");
    heading.hidden = grid;
    stage.scrollTop = grid && !reset ? scrollTop : 0;
    if (reset) {
      required(workspace, "[data-filter-toggle]").setAttribute("aria-expanded", "false");
      const wrap = el.tableEl.parentElement!;
      wrap.scrollTop = wrap.scrollLeft = 0;
      returnTo = null;
      return;
    }
    if (!s.saveError) page.showNote("");
    if (grid) {
      returnTo?.focus({ preventScroll: true });
      return;
    }
    const title = required(heading, "h1");
    title.textContent = uiText.text(next === "past" ? "dataset.version.preview" : next === "csv" ? "dataset.import.summary" : next === "assist" ? "dataset.ai.summary" : "dataset.version.heading");
    const record = s.selected!;
    required(heading, "p").textContent = datasetDisplayTitle(record) + " · " + size(record.columns.length, record.row_count);
    if (next === "csv" && csvInput.value) previewCsv(csvInput.value);
    (next === "assist" ? el.aiPrompt : next === "csv" ? csvInput : title).focus({ preventScroll: true });
  }

  function draw(label: string, columns: readonly Pick<Column, "name" | "type">[], count: number, cell: (i: number, j: number) => string, draft: Preview): void {
    const table = required<HTMLTableElement>(preview, "table");
    const names = columns.map(col => col.name);
    const csv = draft.csv !== undefined;
    required(preview, ".dataset-preview-title strong").textContent = label;
    required(preview, ".dataset-preview-title span").textContent = size(names.length, count);
    const cols = columns.slice(0, MAX_COLUMNS), limit = Math.min(count, MAX_ROWS);
    const top = document.createElement("thead"), head = document.createElement("tr");
    top.append(head);
    for (const { name, type } of cols) {
      const th = document.createElement("th");
      th.dataset.kind = type;
      th.textContent = name;
      head.append(th);
    }
    const body = document.createElement("tbody");
    table.replaceChildren(top, body);
    for (let i = 0; i < limit; ++i) {
      const row = document.createElement("tr");
      for (let j = 0; j < cols.length; j++) row.append(textCellValue(cell(i, j), cols[j]!.type));
      body.append(row);
    }
    const hint = required(preview, "[data-preview-hint]");
    hint.textContent = [
      limit < count || names.length > cols.length ? uiText.text("dataset.preview.sample", { rows: limit, columns: cols.length }) : "",
      csv && new Set(names).size < names.length ? uiText.text("dataset.preview.duplicates") : "",
    ].filter(Boolean).join(" ");
    hint.hidden = !hint.textContent;
    required(preview, "[data-preview-effect]").textContent = uiText.text(csv ? "dataset.import.effect" : "dataset.version.effect");
    required(preview, "[data-dataset-import]").hidden = !csv;
    required(preview, "[data-dataset-rollback]").hidden = csv;
    preview.hidden = false;
    s.preview = draft;
  }

  function showCsv(csv: string, file?: string): void {
    const record = s.selected;
    if (panel !== "csv" || !record || !csv) return;
    const restore = el.restoreQuotes.some(option => option.checked);
    const input = { csv, ...(restore ? { restore_export_quotes: true } : {}) };
    if (new TextEncoder().encode(JSON.stringify(input)).length > DATASET_TABLE_BODY_BYTES) throw new PreviewError(tooLarge());
    const [headers, ...rows] = csvRecords(csv, (_, issue) => new PreviewError(uiText.text(issue === "quote" ? "dataset.error.csv-invalid-quote"
      : issue === "unclosed" ? "dataset.error.csv-unclosed-quote" : "dataset.error.csv-extra-columns")));
    if (!headers) throw new PreviewError(uiText.text("dataset.error.csv-header-required"));
    const cell = (value: string) => restore ? previewCell(value) : value;
    const names = headers.map((name, i) => cell(name.trim()) || uiText.text("dataset.column.default-name", { n: i + 1 }));
    const columns = names.map((name, j) => ({ name, type: j < MAX_COLUMNS ? inferColumnType(rows.map(row => row[j] ?? "")) : "text" as const }));
    draw(file || uiText.text("dataset.import.preview"), columns, rows.length, (i, j) => cell(rows[i]?.[j] ?? ""), { ...input, read_version: record.version });
  }

  function report(error: unknown): void {
    problem.textContent = error instanceof PreviewError ? error.message : uiText.text("dataset.import.read-error");
    problem.hidden = false;
  }

  function previewCsv(csv: string): void {
    clearPreview();
    try { showCsv(csv); } catch (error) { report(error); }
  }
  csvInput.addEventListener("input", () => previewCsv(csvInput.value), options);
  for (const input of el.restoreQuotes) input.addEventListener("input", () => {
    for (const option of el.restoreQuotes) option.checked = input.checked;
    if (panel === "csv" && s.preview?.csv !== undefined) previewCsv(s.preview.csv);
  }, options);
  el.importInput?.addEventListener("change", async () => {
    const file = el.importInput?.files?.[0];
    if (panel !== "csv" || !file) return;
    clearPreview();
    const pending = generation;
    try {
      if (file.size > DATASET_TABLE_BODY_BYTES) throw new PreviewError(tooLarge());
      const bytes = await file.arrayBuffer();
      if (pending !== generation || !scope.alive) return;
      const csv = fileText(new Uint8Array(bytes));
      if (csv === null) throw new PreviewError(uiText.text("dataset.import.encoding"));
      if (!csv) throw new PreviewError(uiText.text("dataset.error.csv-header-required"));
      // Keep the file's original line endings in the body even though the textarea normalizes them.
      csvInput.value = csv;
      showCsv(csv, file.name);
    } catch (error) {
      if (pending === generation && scope.alive) report(error);
    }
  }, options);

  page.showPanel = show;
  workspace.addEventListener("click", event => {
    if ((event.target as Element).closest("[data-panel-back]")) show(panel === "past" ? "history" : "grid");
  }, options);

  page.renderVersions = (versions, append) => {
    scope.assertCurrent();
    if (!append) el.versionsEl.replaceChildren();
    if (!append && !versions.length) el.versionsEl.append(textCell("dataset-note", uiText.text("dataset.version.empty")));
    for (const item of versions) {
      const row = document.createElement("div");
      const { columns, rows } = item.snapshot;
      row.className = "dataset-version";
      row.dataset.versionId = item.id;
      row.innerHTML = renderButton({ label: uiText.text("dataset.version.preview"), variant: "ghost", icon: "chevron-right", attrs: { "data-version-preview": true } });
      row.replaceChildren(textCell("dataset-version-note", item.note || uiText.text("dataset.version.snapshot")),
        textCell("dataset-version-time", date(item)), textCell("dataset-version-time", size(columns.length, rows.length)), required(row, "button"));
      required(row, "button").addEventListener("click", () => {
        show("past");
        draw([item.note || date(item), datasetDisplayTitle(item.snapshot)].join(" · "), columns, rows.length,
          (i, j) => rows[i]?.cells[columns[j]!.id] ?? "", { read_version: s.selected!.version, version_id: item.id });
      });
      el.versionsEl.append(row);
    }
  };
}
