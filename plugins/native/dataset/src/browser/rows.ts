import { isAbort } from "@molis-ai/molis-work-plugin-sdk/browser";
import type { DatasetRowsPage, DatasetTable } from "../contract.js";
import { datasetUrl } from "./page.js";
import type { DatasetPage, Totals } from "./types.js";

/** Rows on one page: what a screen scrolls through in a few turns, and few enough fields for typing to stay immediate in a table of any length. */
const PAGE_ROWS = 50;

/** Reading the open table a page at a time, and the figures that cover all of it. */
export function installRows(page: DatasetPage): void {
  const { el, s, scope } = page;

  page.readRows = async (id, place = {}, query = "", signal) => {
    const search = new URLSearchParams({ page_size: String(place.size ?? PAGE_ROWS) });
    if (place.last) search.set("last", "true");
    else if (place.cursor) search.set("cursor", place.cursor);
    if (query) search.set("query", query);
    const { dataset, items, ...at } = await page.request<DatasetRowsPage & { dataset: DatasetTable }>("GET", datasetUrl(page, id, "/rows?" + search), undefined, signal);
    return { ...dataset, rows: items, at };
  };

  page.readAgain = async (signal, sent) => {
    const { id, at: { cursor }, rows } = s.selected!;
    const size = Math.max(PAGE_ROWS, rows.length + s.removedRows.size);
    if (!sent) return page.readRows(id, { cursor, size }, s.query, signal);
    // A write may move a row past the cursor or out of the filter. Check its id with the same read.
    const check_ids = [...sent.rows.map(row => row.id), ...s.removedRows];
    const { dataset, items, outside, ...at } = await page.host.invokeAction<DatasetRowsPage & { dataset: DatasetTable; outside: DatasetRowsPage["items"] }>(
      { capability_id: "dataset.rows.list" }, { id, cursor, page_size: size, query: s.query, check_ids });
    return { ...dataset, rows: items, outside, at };
  };

  page.turnTo = async (place, query = s.query) => {
    // A cursor on the page still shown cannot cancel the rows requested for a different filter.
    if (query !== el.filterInput.value.trim()) return false;
    const seq = ++s.pageSeq, epoch = s.editorSeq, id = s.selected?.id;
    const current = () => scope.alive && seq === s.pageSeq && epoch === s.editorSeq && s.selected?.id === id;
    if (!id) return false;
    // What is typed while the page is on its way is stored before that page takes its place.
    for (;;) {
      await page.save();
      if (!current()) return false;
      const read = s.read;
      const next = await page.readRows(id, place, query).catch(error => {
        if (current()) page.showFailure(error);
        return null;
      });
      if (!next || !current()) return false;
      // A save or refresh can finish entirely while these rows are in transit.
      if (s.read !== read || page.unsaved() || s.saveRun) continue;
      s.query = query;
      s.read = next;
      s.pendingCheck = null;
      page.remember(next, true);
      return true;
    }
  };

  let asked = 0;
  page.loadTotals = async (more = false) => {
    const table = s.selected, seq = ++asked;
    if (!table?.columns.length) { s.totals = null; return; }
    const search = new URLSearchParams();
    const by = s.grouped ? el.groupBy.value : "";
    if (!more && s.totals) {
      // A new grouping must not show the previous column's figures, even when the request fails.
      s.totals = null;
      page.renderTotals();
    }
    if (by) search.set("group_by", by);
    const shown = s.totals?.groups;
    if (by && more && shown?.next_cursor) search.set("cursor", shown.next_cursor);
    let next: Totals;
    try { next = await page.request<Totals>("GET", datasetUrl(page, table.id, "/summary?" + search)); }
    catch (error) {
      // A column removed or a table left meanwhile has no figures; anything else is said, with the table still usable.
      if (seq === asked && s.selected?.id === table.id && !isAbort(error)) page.showFailure(error);
      return;
    }
    if (!scope.alive || seq !== asked || s.selected?.id !== table.id) return;
    s.totals = more && shown && next.groups ? { ...next, groups: { ...next.groups, items: [...shown.items, ...next.groups.items] } } : next;
    page.renderTotals();
  };
}
