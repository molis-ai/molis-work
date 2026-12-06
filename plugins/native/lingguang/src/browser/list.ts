import { messageOf } from "@molis-ai/molis-work-plugin-sdk/browser";
import { dateArg } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { PlacementDescription } from "@molis-ai/molis-work-contracts/services/placement";
import { textCell } from "./dom.js";
import { sparkSummaryText } from "../contract.js";
import type { LingguangPage, SparkSummary } from "./types.js";

const uiText = globalThis.t;

const OPTION = '[role="option"][data-lingguang-id]';

const paintRow = (row: HTMLElement, selected: boolean) => {
  row.classList.toggle("is-selected", selected);
  row.setAttribute("aria-selected", String(selected));
};

export function toggleListPick(page: LingguangPage, row: HTMLElement): void {
  const id = row.dataset.lingguangId;
  if (!id) return;
  const { picks } = page.s;
  if (picks.has(id)) picks.delete(id);
  else picks.add(id);
  paintRow(row, picks.has(id));
  page.syncSelectionBar();
}

/** The list: rows, selection, and where each spark went. */
export function installList(page: LingguangPage): void {
  const { el, s, request } = page;
  const previewOf = (record: SparkSummary) => {
    const line = record.summary;
    return line && line !== record.title ? line : uiText.text("lingguang.list.no-body");
  };
  const whenOf = (iso: string) => {
    if (!iso) return "";
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return "";
    const now = new Date();
    const sameDay = date.getFullYear() === now.getFullYear() && date.getMonth() === now.getMonth() && date.getDate() === now.getDate();
    return uiText.text("common.generated.formatted", { value: dateArg(date.toISOString(), sameDay ? "time" : "month-day") });
  };
  // Only selection belongs here. The shared listbox client handles arrows and the Tab stop.
  el.rowsEl.addEventListener("keydown", (event) => {
    if (event.defaultPrevented || event.isComposing || event.altKey) return;
    const row = (event.target as Element | null)?.closest<HTMLElement>(OPTION);
    if (!row) return;
    if (event.key === " " || event.code === "Space") {
      event.preventDefault();
      if (!event.repeat) toggleListPick(page, row);
      return;
    }
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "a") {
      event.preventDefault();
      const selectAll = () => {
        if (!page.life.alive || s.nextCursor !== null) return;
        s.records.forEach(record => s.picks.add(record.id));
        el.rowsEl.querySelectorAll<HTMLElement>(OPTION).forEach(item => paintRow(item, true));
        page.syncSelectionBar();
      };
      if (s.nextCursor === null) selectAll();
      else void page.loadList("all").then(selectAll).catch((error: unknown) => page.showNote(messageOf(error), true));
    }
  });
  const fateLabel = (description: PlacementDescription) => {
    const derived = (description.associations || []).filter((item) => item.type === "derived_into");
    if (!derived.length) return "";
    // Where it went is named by whoever keeps the object (the placement service reads it from the owner); nothing here knows other plugins' kinds.
    const target = derived[derived.length - 1].target;
    const keeper = target.kind === "object" ? target.plugin : null;
    return keeper ? uiText.text("lingguang.fate.into", { plugin: keeper.title }) : uiText.text("lingguang.fate.other");
  };
  let fateRead = 0;
  const annotateFates = async (items: readonly SparkSummary[], signal?: AbortSignal) => {
    const pending = items.filter(record => !s.fates.has(record.id));
    const sequence = ++fateRead;
    const current = () => sequence === fateRead && page.life.alive && !signal?.aborted;
    for (let start = 0; start < pending.length && current(); start += 30) {
      await Promise.all(pending.slice(start, start + 30).map(async record => {
        try {
          const description = await request<PlacementDescription>("POST", "/api/placement/describe",
            { object: { kind: "lingguang_spark", id: record.id, project_id: record.project_id } }, signal);
          if (current()) s.fates.set(record.id, fateLabel(description));
        } catch { /* A later read can retry this label. */ }
      }));
    }
    if (!current()) return;
    el.rowsEl.querySelectorAll<HTMLElement>("[data-lingguang-fate]").forEach((cell) => {
      const label = s.fates.get(cell.dataset.lingguangFate || "") || "";
      cell.textContent = label;
      cell.hidden = !label;
    });
  };
  const renderRow = (record: SparkSummary) => {
    const item = document.createElement("article");
    item.className = "mw-stage-item";
    item.setAttribute("role", "none");
    const row = document.createElement("button");
    row.type = "button";
    row.setAttribute("role", "option");
    row.tabIndex = -1;
    row.className = "mw-stage-entry directory-list-row";
    row.dataset.lingguangId = record.id;
    paintRow(row, s.picks.has(record.id) || s.selected?.id === record.id);
    const leading = document.createElement("span");
    leading.className = "mw-stage-leading";
    const title = document.createElement("strong");
    title.dataset.lingguangPreview = "true";
    title.title = record.title;
    title.textContent = record.title;
    leading.append(title);
    const snippet = textCell("plugin-stage-fact", previewOf(record));
    snippet.dataset.lingguangSnippet = "true";
    // Where the spark went (a document, a Goal, a todo) is filled in after paint from the placement ledger.
    const fate = document.createElement("span");
    fate.className = "mw-status mw-status--plain mw-status--done mw-entry-status";
    fate.dataset.lingguangFate = record.id;
    fate.textContent = s.fates.get(record.id) || "";
    fate.hidden = !fate.textContent;
    row.append(leading, snippet, fate, textCell("plugin-stage-meta", whenOf(record.created_at)));
    item.append(row);
    return item;
  };
  const paintList = (signal?: AbortSignal) => {
    const focusedId = el.rowsEl.querySelector<HTMLElement>(`${OPTION}:focus`)?.dataset.lingguangId;
    el.empty.hidden = s.records.length > 0;
    el.rowsEl.replaceChildren();
    s.records.forEach((record) => el.rowsEl.append(renderRow(record)));
    el.more.hidden = s.nextCursor === null;
    void annotateFates(s.records, signal);
    page.syncSelectionBar();
    if (!focusedId) return;
    const rows = [...el.rowsEl.querySelectorAll<HTMLElement>(OPTION)];
    return rows.find((row) => row.dataset.lingguangId === focusedId) ?? rows[0];
  };
  const patchPreview = (record: SparkSummary) => {
    const row = el.rowsEl.querySelector(`[data-lingguang-id="${record.id}"]`);
    if (!row) return;
    const title = row.querySelector("[data-lingguang-preview]");
    if (title) title.textContent = record.title;
    const preview = row.querySelector("[data-lingguang-snippet]");
    if (preview) preview.textContent = previewOf(record);
  };

  page.renderList = (signal) => {
    const top = el.list.scrollTop || 0;
    const focus = paintList(signal);
    el.list.scrollTop = top;
    focus?.focus();
  };
  page.markSelected = (id) => {
    el.rowsEl.querySelectorAll<HTMLElement>("[data-lingguang-id]").forEach((row) => paintRow(row, s.picks.has(row.dataset.lingguangId || "") || row.dataset.lingguangId === id));
  };
  page.syncSelectionBar = () => {
    const count = s.picks.size;
    el.selectionBar.hidden = count < 2;
    el.selectedCountEl.textContent = count >= 2 ? uiText.text("lingguang.list.selected", { count }) : "";
  };
  page.remember = (record, base) => {
    const { body, ...rest } = record, row = { ...rest, summary: sparkSummaryText(body) };
    const index = s.records.findIndex((item) => item.id === record.id);
    if (index >= 0) s.records[index] = row;
    else if (s.nextCursor === null) s.records.unshift(row);
    if (s.selected?.id === record.id && s.editorBase === base) {
      s.selected = record;
      el.titleEl.textContent = record.title;
    }
    page.renderList();
    patchPreview(row);
  };
}
