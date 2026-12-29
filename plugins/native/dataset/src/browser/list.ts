import { datasetDisplayTitle } from "../display-title.js";
import type { Page } from "@molis-ai/molis-work-contracts/platform/refresh";
import { afterPress, fixedVersionCell, isAbort, svgIcon } from "@molis-ai/molis-work-plugin-sdk/browser";
import { formatDirectoryDate } from "@molis-ai/molis-work-plugin-sdk/ui";
import { appendMoreButton, textCell, uiText } from "./page.js";
import type { DatasetPage, Summary } from "./types.js";

const firstLine = (value: string) => value.trim().split("\n")[0]!.trim();

// The directory reads the ordinal from the owner's fixed versions, independently of the draft.
const fixedCell = (record: Summary): HTMLSpanElement =>
  fixedVersionCell(record.fixed_ordinal, record.fixed_ordinal ? uiText.text("dataset.fixed.label", { version: record.fixed_ordinal }) : "");

function listRow(record: Summary, selectedId: string | undefined): HTMLElement {
  const selected = selectedId === record.id;
  const item = document.createElement("article");
  item.className = "mw-stage-item creative-artifact-row";
  const row = document.createElement("button");
  row.type = "button";
  row.className = "mw-stage-entry directory-list-row" + (selected ? " is-selected" : "");
  row.dataset.datasetId = record.id;
  row.setAttribute("aria-selected", String(selected));
  const leading = document.createElement("span");
  leading.className = "mw-stage-leading";
  const title = document.createElement("strong");
  title.title = datasetDisplayTitle(record);
  title.textContent = title.title;
  leading.append(title);
  const columns = record.column_count, rows = record.row_count;
  row.append(
    leading,
    textCell("plugin-stage-meta dataset-list-about", firstLine(record.description)),
    textCell("plugin-stage-fact", columns ? uiText.text("dataset.list.size", { columns, rows }) : uiText.text("dataset.list.empty-table")),
    textCell("plugin-stage-meta", formatDirectoryDate(record.updated_at, uiText)),
    fixedCell(record),
  );
  item.append(row);
  return item;
}

function paintAiAvailability({ el, s }: DatasetPage): void {
  el.generateAi.disabled = !s.aiAvailable;
  const reason = el.aiReason;
  reason.hidden = s.aiAvailable;
  reason.replaceChildren(document.createTextNode(s.aiUnavailableReason || uiText.text("dataset.ai.no-model")));
  if (!s.aiAvailable) {
    const link = document.createElement("a");
    link.href = "/settings/models";
    link.textContent = uiText.text("dataset.ai.open-settings");
    reason.append(document.createTextNode(" "), link);
  }
}

/** The directory of tables: its rows, which one is open, and loading and failing to load it. */
export function installList(page: DatasetPage): void {
  const { el, s } = page;
  let cursor: string | null = null;

  // A row drawn again under a press takes the click with it: the rows wait for the press to end.
  const settled = afterPress(target => el.rowsEl.contains(target), page.scope.signal);
  const drawRows = () => {
    const top = el.list.scrollTop || 0;
    el.empty.hidden = s.records.length > 0;
    if (s.records.some(record => record.fixed_ordinal)) el.rowsEl.dataset.hasFixed = "";
    else delete el.rowsEl.dataset.hasFixed;
    el.rowsEl.replaceChildren(...s.records.map(record => listRow(record, s.selected?.id)));
    if (cursor !== null) {
      appendMoreButton(el.rowsEl, uiText.text("dataset.list.more"), () => page.loadList(undefined, true), error => page.showFailure(error));
    }
    el.list.scrollTop = top;
  };
  page.renderList = () => settled(drawRows);

  page.markSelected = (id) => {
    el.list.querySelectorAll<HTMLElement>("[data-dataset-id]").forEach((row) => {
      const on = row.dataset.datasetId === id;
      row.classList.toggle("is-selected", on);
      row.setAttribute("aria-selected", String(on));
    });
  };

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
    page.renderList();
    s.aiAvailable = payload.ai_available === true;
    s.aiUnavailableReason = payload.ai_unavailable_reason || "";
    paintAiAvailability(page);
  };

  // Report unreadable lists in place, with retry; the normal note lives in the editor.
  page.listFailed = (error) => {
    if (!page.scope.alive || isAbort(error)) return;
    el.empty.hidden = true;
    const box = document.createElement("div");
    box.className = "mw-empty mw-empty--error";
    box.setAttribute("role", "alert");
    box.innerHTML = `<span class="mw-empty__mark">${svgIcon("circle-alert")}</span><strong></strong><p></p>`;
    const hint = box.querySelector("p")!;
    box.querySelector("strong")!.textContent = uiText.text("dataset.list.failed-title");
    const show = (failure: unknown) => molisWorkRequest.show(hint, failure, uiText.text("dataset.list.failed-hint"), { retry });
    const retry = () => {
      if (!page.scope.alive || !box.isConnected) return;
      const button = hint.querySelector<HTMLButtonElement>("[data-molis-failure-step]");
      if (button) button.disabled = true;
      void page.loadList().then(() => { if (page.scope.alive) box.remove(); }, (next: unknown) => {
        if (page.scope.alive && box.isConnected && !isAbort(next)) show(next);
      });
    };
    show(error);
    el.rowsEl.replaceChildren(box);
  };
}
