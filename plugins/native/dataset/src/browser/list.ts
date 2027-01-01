import { datasetDisplayTitle } from "../display-title.js";
import type { Page } from "@molis-ai/molis-work-contracts/platform/refresh";
import { createRecordList, showListFailure, showModelReason } from "@molis-ai/molis-work-plugin-sdk/browser";
import { formatDirectoryDate } from "@molis-ai/molis-work-plugin-sdk/ui";
import { appendMoreButton, textCell, uiText } from "./page.js";
import type { DatasetPage, Summary } from "./types.js";

const firstLine = (value: string) => value.trim().split("\n")[0]!.trim();

/** The directory of tables: its rows, which one is open, and loading and failing to load it. */
export function installList(page: DatasetPage): void {
  const { el, s } = page;
  let cursor: string | null = null;

  const rows = createRecordList<Summary>({
    list: el.list, rows: el.rowsEl, empty: el.empty, idKey: "datasetId", signal: page.scope.signal,
    records: () => s.records, selected: () => s.selected?.id,
    row: record => ({
      title: datasetDisplayTitle(record),
      cells: [
        textCell("plugin-stage-meta dataset-list-about", firstLine(record.description)),
        textCell("plugin-stage-fact", record.column_count ? uiText.text("dataset.list.size", { columns: record.column_count, rows: record.row_count }) : uiText.text("dataset.list.empty-table")),
        textCell("plugin-stage-meta", formatDirectoryDate(record.updated_at, uiText)),
      ],
      fixed: version => uiText.text("dataset.fixed.label", { version }),
    }),
    drawn: () => {
      if (cursor !== null) appendMoreButton(el.rowsEl, uiText.text("dataset.list.more"), () => page.loadList(undefined, true), error => page.showFailure(error));
    },
  });
  page.renderList = rows.render;
  page.markSelected = rows.markSelected;

  page.remember = (record, redraw) => {
    page.scope.assertCurrent();
    if (s.selected?.id === record.id && s.selected.version !== record.version) el.bench.removeAttribute("data-stage-new");
    s.selected = record;
    const { columns: _columns, rows: _rows, at: _at, ...rest } = record;
    const summary: Summary = { ...rest, column_count: record.columns.length };
    const index = s.records.findIndex((item) => item.id === record.id);
    if (index >= 0) s.records[index] = { ...s.records[index], ...summary };
    else s.records.unshift(summary);
    page.renderList();
    el.titleEl.textContent = datasetDisplayTitle(record);
    page.paintStatus(record);
    page.markSelected(record.id);
    if (redraw) {
      if (document.activeElement !== el.titleInput) el.titleInput.value = record.title;
      if (document.activeElement !== el.descInput) el.descInput.value = record.description || "";
      page.renderTable(record);
    }
  };

  // A directory refresh must not advance the editor's acknowledged version.
  page.loadList = async (signal, more = false) => {
    const seq = ++s.listSeq;
    const query = new URLSearchParams();
    if (more && cursor !== null) query.set("cursor", cursor);
    else if (s.records.length) query.set("page_size", String(Math.max(50, s.records.length)));
    const payload = await page.request<Page<Summary> & { ai_available: boolean; ai_unavailable_reason: string | null }>(
      "GET", page.api + (query.size ? "?" + query : ""), undefined, signal);
    page.scope.assertCurrent(signal);
    if (seq !== s.listSeq) return;
    cursor = payload.next_cursor;
    if (more) {
      const known = new Set(s.records.map(record => record.id));
      s.records.push(...payload.items.filter(record => !known.has(record.id)));
    } else s.records = [...payload.items];
    const opened = s.selected;
    if (opened && el.bench.hasAttribute("data-stage-new") && s.records.some(row => row.id === opened.id && row.version > opened.version)) {
      el.bench.removeAttribute("data-stage-new");
    }
    page.renderList();
    s.aiAvailable = payload.ai_available === true;
    s.aiUnavailableReason = payload.ai_unavailable_reason || "";
    el.generateAi.disabled = !s.aiAvailable;
    showModelReason(el.aiReason, { available: s.aiAvailable, reason: s.aiUnavailableReason || uiText.text("dataset.ai.no-model"), settingsLabel: uiText.text("dataset.ai.open-settings") });
  };

  // Report unreadable lists in place, with retry; the normal note lives in the editor.
  page.listFailed = error => showListFailure(el.rowsEl, error, {
    empty: el.empty, title: uiText.text("dataset.list.failed-title"), hint: uiText.text("dataset.list.failed-hint"), signal: page.scope.signal, load: () => page.loadList(),
  });
}
