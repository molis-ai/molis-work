import { toastText } from "@molis-ai/molis-work-plugin-sdk/browser";
import { withItemBack } from "@molis-ai/molis-work-plugin-sdk/merge";
import { numberArg } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { DatasetTaken } from "../actions.js";
import type { DatasetTable } from "../contract.js";
import { datasetUrl, showRefreshFailure, uiText } from "./page.js";
import type { Dataset, DatasetPage, Removal } from "./types.js";

/** Shows what a write to the open table left, once the page has not read that far itself. */
export async function catchUp(page: DatasetPage, written: Pick<DatasetTable, "id" | "version">, confirmed?: string): Promise<boolean> {
  const { s } = page;
  while (s.read?.id === written.id && written.version > s.read.version) {
    const read = s.read, latest = await page.readAgain().catch(error => {
      if (!confirmed) throw error;
      if (s.read === read) showRefreshFailure(page, error, confirmed);
      return null;
    });
    // Another page or a save came in meanwhile: that is the page to read again.
    if (s.read !== read) continue;
    // An ordinary page cannot settle a pending edit whose row may have left the filter.
    if (!latest || s.pendingCheck && page.unsaved()) return false;
    page.bringIn(latest);
    return true;
  }
  return s.selected?.id === written.id;
}

/** Compare only the removed cells, including rows the page is adding in the same write. */
export function pendingCells({ id, column, cells }: Pick<Removal, "id" | "column" | "cells">, before: Pick<Dataset, "rows">) {
  const stored = column ? Object.fromEntries(before.rows.map(item => [item.id, item.cells[id] ?? ""]))
    : before.rows.find(item => item.id === id)?.cells ?? {};
  return Object.fromEntries(Object.entries(cells).filter(([key, value]) => value !== (Object.hasOwn(stored, key) ? stored[key] : "")));
}

/** Says a column or row was removed, with one press to have the same one back. Called while it is still on the page. */
export function offerPutBack(page: DatasetPage, open: Dataset, kind: "column" | "row", id: string): void {
  const { s } = page, draft = page.readDraft();
  const column = kind === "column" ? draft.columns.find(item => item.id === id) : undefined;
  const row = kind === "row" ? draft.rows.find(item => item.id === id) : undefined;
  if (!row && !column) return;
  const list = column ? draft.columns : draft.rows, at = list.findIndex(item => item.id === id);
  const cells = column ? Object.fromEntries(draft.rows.map(item => [item.id, item.cells[id] ?? ""])) : row!.cells;
  const removal: Removal = s.removal = { table: open.id, id, before: list.slice(0, at).map(item => item.id), column, row,
    cells, typed: pendingCells({ id, column, cells }, s.read ?? open) };
  const message = column
    ? toastText(uiText.text("dataset.column.removed", { name: column.name }), () => uiText.text("dataset.column.removed-at", { n: numberArg(at + 1, "decimal") }))
    : uiText.text("dataset.row.removed", { row: numberArg(open.at.start + at + 1, "decimal") });
  page.host.showToast(message, {
    undo: () => void putBack(page, removal).catch((error: unknown) => page.showFailure(error)),
  });
}

/** What the Host took out, with what the person had typed there and not stored yet. */
function whole({ taken }: NonNullable<Removal["kept"]>, { id, column, typed }: Removal): DatasetTaken {
  return column
    ? { columns: taken.columns.filter(item => item.id === id).map(item => ({ ...item, name: column.name, type: column.type, cells: { ...item.cells, ...typed } })), rows: [] }
    : { columns: [], rows: taken.rows.filter(item => item.id === id).map(item => ({ ...item, cells: { ...item.cells, ...typed } })) };
}

async function putBack(page: DatasetPage, removal: Removal): Promise<void> {
  const { s } = page, { table } = removal;
  if (s.selected?.id === table && s.saveRun) await s.saveRun.catch(() => {});
  page.scope.assertCurrent();
  if (removal.lost && !removal.kept) { page.showNote(uiText.text("dataset.undo.lost"), true); return; }
  if (!removal.kept) { inDraft(page, removal); return; }
  const { dataset } = await page.request<{ dataset: DatasetTable }>("POST", datasetUrl(page, table), { read_version: removal.kept.version, restore: whole(removal.kept, removal) });
  page.scope.assertCurrent();
  if (await catchUp(page, dataset, uiText.text("dataset.undo.refresh-failed"))) {
    page.land(page.el.tableEl.querySelector(removal.column ? `[data-column-id="${CSS.escape(removal.id)}"]` : `[data-row-id="${CSS.escape(removal.id)}"]`));
    void page.loadTotals();
  }
  if (page.scope.alive) await page.loadList().catch(page.listFailed);
}

/** The removal never reached the Host: nothing was taken out there, so it only comes back on the page. */
function inDraft(page: DatasetPage, { table, id, before, column, row, cells }: Removal): void {
  const { s } = page;
  if (s.selected?.id !== table) return;
  const draft = page.readDraft();
  if (row) s.removedRows.delete(id);
  s.selected = { ...s.selected, ...draft,
    columns: column ? withItemBack(draft.columns, column, before).map((item, index) => ({ ...item, order: index + 1 })) : draft.columns,
    rows: row ? withItemBack(draft.rows, row, before) : column ? draft.rows.map(item => ({ ...item, cells: { ...item.cells, [id]: cells[item.id] ?? "" } })) : draft.rows };
  page.renderTable(s.selected);
  page.queueSave();
}
