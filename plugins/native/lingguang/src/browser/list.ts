import { bindListboxSelection, dateArg } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { PlacementDescription } from "@molis-ai/molis-work-contracts/services/placement";
import { textCell } from "./dom.js";
import { sparkSummaryText } from "../contract.js";
import type { LingguangPage, SparkSummary } from "./types.js";

const uiText = globalThis.t;

const OPTION = '[role="option"][data-lingguang-id]';

/** The list: rows, selection, and where each spark went. */
export function installList(page: LingguangPage): void {
  const { el, s, request } = page;
  const previewOf = (record: SparkSummary) => {
    const line = record.summary;
    // A spark named after its own first line has said it already.
    return line === record.title ? "" : line || uiText.text("lingguang.list.no-body");
  };
  const whenOf = (iso: string) => {
    if (!iso) return "";
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return "";
    const now = new Date();
    const sameDay = date.getFullYear() === now.getFullYear() && date.getMonth() === now.getMonth() && date.getDate() === now.getDate();
    return uiText.text("common.generated.formatted", { value: dateArg(date.toISOString(), sameDay ? "time" : "month-day") });
  };
  page.paintPicks = bindListboxSelection(el.rowsEl, {
    signal: page.life.signal,
    selected: s.picks,
    keyOf: row => row.dataset.lingguangId ?? "",
    open: id => void page.pick(id),
    bar: el.selectionBar,
    clearSelector: "[data-selection-clear]",
    onChange: rows => {
      el.selectionBar.hidden = !rows.length;
      el.selectedCountEl.textContent = rows.length ? uiText.text("lingguang.list.selected", { count: rows.length }) : "";
    },
  });
  const fateLabel = (description: PlacementDescription) => {
    const derived = (description.associations || []).filter((item) => item.type === "derived_into");
    if (!derived.length) return "";
    // Where it went is named by whoever keeps the object (the placement service reads it from the owner); nothing here knows other plugins' kinds.
    const target = derived[derived.length - 1].target;
    const keeper = target.kind === "object" ? target.plugin : null;
    return keeper ? uiText.text("lingguang.fate.into", { plugin: keeper.title }) : uiText.text("lingguang.fate.other");
  };
  const annotateFates = async (items: readonly SparkSummary[]) => {
    const pending = items.filter(record => !s.fates.has(record.id));
    // Limit concurrent descriptions, while still visiting every visible page of sparks.
    for (let start = 0; start < pending.length && page.life.alive; start += 8) {
      await Promise.all(pending.slice(start, start + 8).map(async record => {
        try { s.fates.set(record.id, fateLabel(await request<PlacementDescription>("POST", "/api/placement/describe", { object: { kind: "lingguang_spark", id: record.id, project_id: record.project_id } }))); }
        catch { /* Transient failure or abort must not cache an empty fate forever. */ }
      }));
    }
    if (!page.life.alive) return;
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
    row.classList.toggle("is-selected", s.selected?.id === record.id);
    const leading = document.createElement("span");
    leading.className = "mw-stage-leading";
    const title = document.createElement("strong");
    const displayTitle = record.title || uiText.text("lingguang.untitled");
    title.dataset.lingguangPreview = "true";
    title.title = displayTitle;
    title.textContent = displayTitle;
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
  const paintList = () => {
    const focusedId = el.rowsEl.querySelector<HTMLElement>(`${OPTION}:focus`)?.dataset.lingguangId;
    el.empty.hidden = s.records.length > 0;
    el.rowsEl.replaceChildren();
    s.records.forEach((record) => el.rowsEl.append(renderRow(record)));
    void annotateFates(s.records);
    page.paintPicks();
    if (!focusedId) return;
    const rows = [...el.rowsEl.querySelectorAll<HTMLElement>(OPTION)];
    return rows.find((row) => row.dataset.lingguangId === focusedId) ?? rows[0];
  };
  const patchPreview = (record: SparkSummary) => {
    const row = el.rowsEl.querySelector(`[data-lingguang-id="${CSS.escape(record.id)}"]`);
    if (!row) return;
    const title = row.querySelector<HTMLElement>("[data-lingguang-preview]");
    if (title) {
      const displayTitle = record.title || uiText.text("lingguang.untitled");
      title.textContent = displayTitle;
      title.title = displayTitle;
    }
    const preview = row.querySelector("[data-lingguang-snippet]");
    if (preview) preview.textContent = previewOf(record);
  };

  page.renderList = () => {
    const top = el.list.scrollTop || 0;
    const focus = paintList();
    el.list.scrollTop = top;
    focus?.focus();
  };
  page.markSelected = (id) => {
    el.rowsEl.querySelectorAll<HTMLElement>("[data-lingguang-id]").forEach((row) => row.classList.toggle("is-selected", row.dataset.lingguangId === id));
  };
  page.remember = (record, base) => {
    const { body, ...rest } = record, row = { ...rest, summary: sparkSummaryText(body) };
    const index = s.records.findIndex((item) => item.id === record.id);
    if (index >= 0) s.records[index] = row;
    else s.records.unshift(row);
    if (s.selected?.id === record.id && s.editorBase === base) {
      s.selected = record;
      el.titleEl.textContent = record.title || uiText.text("lingguang.untitled");
    }
    page.renderList();
    patchPreview(row);
  };
}
