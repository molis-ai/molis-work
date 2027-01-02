import type { Page } from "@molis-ai/molis-work-contracts/platform/refresh";
import type { PlacementDescription } from "@molis-ai/molis-work-contracts/services/placement";
import { afterPress, isAbort, showListFailure, textCell } from "@molis-ai/molis-work-plugin-sdk/browser";
import { bindListboxSelection, formatDirectoryDate, icon } from "@molis-ai/molis-work-plugin-sdk/ui";
import { sparkSummaryText } from "../contract.js";
import { required, type Failure, type LingguangPage, type SparkDetail, type SparkSummary } from "./page.js";

const uiText = globalThis.t;

const OPTION = '[role="option"][data-lingguang-id]';

const displayTitle = (title: string) => title || uiText.text("lingguang.untitled");
const previewOf = (record: SparkSummary) => {
  // A spark named after its own first line has said it already.
  return record.summary === record.title ? "" : record.summary || uiText.text("lingguang.list.no-body");
};

function fateLabel(description: PlacementDescription): string {
  const derived = (description.associations || []).filter(item => item.type === "derived_into");
  if (!derived.length) return "";
  // Where it went is named by whoever keeps the object (the placement service reads it from the owner); nothing here knows other plugins' kinds.
  const target = derived[derived.length - 1].target;
  const keeper = target.kind === "object" ? target.plugin : null;
  return keeper ? uiText.text("lingguang.fate.into", { plugin: keeper.title }) : uiText.text("lingguang.fate.other");
}

/** The record opener in a plugin frame addresses the current project. Never send it an id from another project. */
function showLinks({ host, el, s }: LingguangPage): void {
  const record = s.selected;
  if (!record) return;
  const rows: HTMLElement[] = [];
  const add = (source: boolean, title: string, owner?: string, open?: { kind: string; id: string }) => {
    const surface = open && host.surfaceFor?.(open.kind);
    const line = document.createElement(surface ? "button" : "div");
    line.className = "lingguang-link";
    if (surface && open) {
      line.setAttribute("type", "button");
      line.dataset.workbenchItemPlugin = surface;
      line.dataset.workbenchItemId = open.id;
      line.dataset.workbenchItemTitle = title;
    }
    const leading = document.createElement("span"), ending = document.createElement("span");
    leading.innerHTML = icon(source ? "book" : "note");
    if (surface) ending.innerHTML = icon("external");
    line.append(textCell("", source ? uiText.text("lingguang.editor.source") : uiText.text("lingguang.editor.result")),
      leading, textCell("lingguang-link-name", title), textCell("lingguang-owner", owner ?? ""), ending);
    rows.push(line);
  };
  const links = s.fates.get(record.id)?.links ?? [];
  if (record.source?.title && !links.some(link => link.type === "derived_from")) add(true, record.source.title, "", record.source);
  for (const { type, target } of links) {
    if (target.kind !== "object" || !target.title) continue;
    const here = target.state === "ok" && target.object.project_id === record.project_id;
    add(type === "derived_from", target.title, target.plugin?.title, here ? target.object : undefined);
  }
  el.links.replaceChildren(...rows);
}

/** The list: rows, selection, and where each spark went. */
export function installList(page: LingguangPage): void {
  const { el, s, request } = page;
  page.paintPicks = bindListboxSelection(el.rowsEl, {
    signal: page.life.signal,
    selected: s.picks,
    keyOf: row => row.dataset.lingguangId ?? "",
    open: id => {
      s.wantedId = id;
      s.wantedByLink = false;
      void page.openWanted();
    },
    bar: el.selectionBar,
    clearSelector: "[data-selection-clear]",
    onChange: rows => {
      el.selectionBar.hidden = !rows.length;
      el.selectedCountEl.textContent = rows.length ? uiText.text("lingguang.list.selected", { count: rows.length }) : "";
    },
  });
  page.showLinks = () => showLinks(page);
  // An earlier read must not win over a conversion or a later removal of the same link.
  const annotateFates = async (items: readonly SparkSummary[]) => {
    const pending = items.filter(record => !s.fates.has(record.id));
    // Limit concurrent descriptions, while still visiting every visible page of sparks.
    for (let start = 0; start < pending.length && page.life.alive; start += 8) {
      await Promise.all(pending.slice(start, start + 8).map(async record => {
        if (s.fates.has(record.id)) return;
        const entry = { label: "", links: [] as PlacementDescription["associations"] };
        s.fates.set(record.id, entry);
        try {
          const description = await request<PlacementDescription>("POST", "/api/placement/describe", {
            object: { kind: "lingguang_spark", id: record.id, project_id: record.project_id },
          });
          if (!page.life.alive || s.fates.get(record.id) !== entry) return;
          entry.label = fateLabel(description);
          entry.links = (description.associations ?? []).filter(item => item.type === "derived_from" || item.type === "derived_into")
            .sort((a, b) => Number(a.type === "derived_into") - Number(b.type === "derived_into"));
          if (s.selected?.id === record.id) page.showLinks();
        } catch { if (s.fates.get(record.id) === entry) s.fates.delete(record.id); }
      }));
    }
    if (!page.life.alive) return;
    el.rowsEl.querySelectorAll<HTMLElement>("[data-lingguang-fate]").forEach(cell => {
      const label = s.fates.get(cell.dataset.lingguangFate || "")?.label ?? "";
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
    const label = displayTitle(record.title);
    title.dataset.lingguangPreview = "true";
    title.title = label;
    title.textContent = label;
    leading.append(title);
    const snippet = textCell("plugin-stage-fact", previewOf(record));
    snippet.dataset.lingguangSnippet = "true";
    // Where the spark went (a document, a Goal, a todo) is filled in after paint from the placement ledger.
    const fate = document.createElement("span");
    fate.className = "mw-status mw-status--plain mw-status--done mw-entry-status";
    fate.dataset.lingguangFate = record.id;
    fate.textContent = s.fates.get(record.id)?.label ?? "";
    fate.hidden = !fate.textContent;
    row.append(leading, snippet, fate, textCell("plugin-stage-meta", formatDirectoryDate(record.created_at, uiText, { clockToday: true })));
    item.append(row);
    return item;
  };
  const patchPreview = (record: SparkSummary) => {
    const row = el.rowsEl.querySelector(`[data-lingguang-id="${CSS.escape(record.id)}"]`);
    if (!row) return;
    const title = row.querySelector<HTMLElement>("[data-lingguang-preview]");
    if (title) {
      const label = displayTitle(record.title);
      title.textContent = label;
      title.title = label;
    }
    const preview = row.querySelector("[data-lingguang-snippet]");
    if (preview) preview.textContent = previewOf(record);
  };

  // A row drawn again under a press takes the click with it: the rows wait for the press to end.
  const settled = afterPress(target => el.rowsEl.contains(target), page.life.signal);
  const cursor = () => s.records.findIndex(record => record.id === s.selected?.id);
  const navigation = () => {
    const total = s.records.length, position = cursor();
    const count = total ? String(total) + (s.nextCursor ? "+" : "") : "";
    required(el.workbench, "[data-lingguang-total]").textContent = count;
    const steps = el.workbench.querySelector<HTMLElement>("[data-lingguang-steps]");
    if (!steps) return;
    steps.hidden = position < 0 || (total < 2 && !s.nextCursor);
    required<HTMLButtonElement>(steps, "[data-lingguang-previous]").disabled = position < 1;
    required<HTMLButtonElement>(steps, "[data-lingguang-next]").disabled = position + 1 === total && !s.nextCursor;
    required(steps, "[data-lingguang-position]").textContent = `${position + 1} / ${count}`;
  };
  let stepping = false;
  page.step = async direction => {
    const base = s.editorBase;
    if (!base || s.wantedId || stepping) return;
    stepping = true;
    try {
      if (direction > 0 && cursor() === s.records.length - 1 && s.nextCursor) await page.loadList(undefined, true);
      if (s.editorBase !== base || s.wantedId || !page.life.alive) return;
      const position = cursor(), next = s.records[position + direction];
      if (!next || position === -1) return;
      s.wantedId = next.id;
      s.wantedByLink = false;
      await page.openWanted();
    } finally { stepping = false; }
  };
  const drawRows = () => {
    navigation();
    const top = el.list.scrollTop || 0;
    const focusedId = el.rowsEl.querySelector<HTMLElement>(`${OPTION}:focus`)?.dataset.lingguangId;
    el.empty.hidden = s.records.length > 0;
    el.rowsEl.replaceChildren(...s.records.map(renderRow));
    void annotateFates(s.records);
    page.paintPicks();
    el.list.scrollTop = top;
    if (!focusedId) return;
    const rows = [...el.rowsEl.querySelectorAll<HTMLElement>(OPTION)];
    (rows.find(row => row.dataset.lingguangId === focusedId) ?? rows[0])?.focus();
  };
  page.renderList = () => settled(drawRows);
  page.markSelected = id => {
    navigation();
    el.rowsEl.querySelectorAll<HTMLElement>("[data-lingguang-id]").forEach(row => row.classList.toggle("is-selected", row.dataset.lingguangId === id));
  };
  page.remember = (record, base) => {
    const { body, ...rest } = record, row = { ...rest, summary: sparkSummaryText(body) };
    const index = s.records.findIndex(item => item.id === record.id);
    if (index >= 0) s.records[index] = row;
    else s.records.unshift(row);
    if (s.selected?.id === record.id && s.editorBase === base) {
      s.selected = record;
      el.titleEl.textContent = displayTitle(record.title);
    }
    page.renderList();
    patchPreview(row);
  };
}

/** Loading the list: the read, the failure card with its retry, and the spark a link asked for. */
export function installLoad(page: LingguangPage): void {
  const { el, s, request, api } = page;
  // A list that cannot be read says so where the list is, with a way to try again (the note lives in the editor).
  page.listFailed = error => showListFailure(el.rowsEl, error, {
    empty: el.empty, title: uiText.text("lingguang.list.failed-title"), hint: uiText.text("lingguang.list.failed-hint"), signal: page.life.signal, load: () => page.loadList(),
  });

  // A selection and a record request for the same spark share the answer, including the editor read.
  let opening: { id: string; place: string; shown: Promise<boolean> } | undefined;
  page.openWanted = signal => {
    const id = s.wantedId, place = page.host.placeKey;
    if (!id || signal?.aborted) return Promise.resolve(false);
    if (opening?.id === id && opening.place === place) return opening.shown;
    const current = (): boolean => page.life.alive && !signal?.aborted && opening?.shown === shown && s.wantedId === id && page.host.placeKey === place;
    const unreadable = () => el.workbench.dispatchEvent(new CustomEvent("molis-work:item-unreadable", { bubbles: true, detail: { itemId: id } }));
    const missing = () => {
      unreadable();
      if (s.wantedByLink !== "quiet") page.showNote(uiText.text("lingguang.error.gone"), true);
      return false;
    };
    const listed = () => s.records.some(item => item.id === id);
    let unlisted: unknown;
    const shown = Promise.resolve().then(async () => {
      if (!current()) return false;
      if (!listed()) {
        await (s.loadingFor ?? page.loadList().catch(error => {
          if (current() && s.wantedByLink !== "quiet") page.listFailed(error);
          throw error;
        })).catch((error: unknown) => { unlisted = error; throw error; });
        if (!current()) return false;
        if (!listed()) return missing();
      }
      if (s.selected?.id === id) { page.resumeEditor(id); return true; }
      // The previous editor stays live during the read. Save its latest text just before replacing it.
      const { spark, discussion } = await request<SparkDetail>("GET", api + "/" + encodeURIComponent(id), undefined, signal || undefined);
      if (!current()) return false;
      if (spark.id !== id || spark.status !== "inbox") return missing();
      if (s.selected && !await page.leaveEditing()) return false;
      if (!current()) return false;
      page.fillEditor(spark, discussion);
      page.renderList();
      return true;
    }).catch((error: Failure) => {
      if (!current() || isAbort(error)) return false;
      if (error.status === 403 || error.status === 404) unreadable();
      // The list says it where it is, when it is on the page.
      if (s.wantedByLink !== "quiet" && !(error === unlisted && el.rowsEl.checkVisibility())) page.showFailure(error);
      return false;
    }).finally(() => {
      if (opening?.shown !== shown) return;
      opening = undefined;
      s.wantedId = null;
      s.wantedByLink = false;
    });
    opening = { id, place, shown };
    return shown;
  };

  const moreButton = el.list.querySelector<HTMLButtonElement>("[data-lingguang-more]");
  moreButton?.addEventListener("click", () => {
    moreButton.disabled = true;
    void page.loadList(undefined, true).catch(error => page.showFailure(error)).finally(() => { moreButton.disabled = false; });
  }, { signal: page.life.signal });

  const readList = async (signal?: AbortSignal, more = false): Promise<void> => {
    const seq = ++s.listSeq;
    const records = more ? [...s.records] : [];
    // Keep existing picks and a requested deep link reachable even if new sparks pushed them onto a later page.
    const held = new Set(s.picks);
    if (s.selected) held.add(s.selected.id);
    for (const item of records) held.delete(item.id);
    let cursor = more ? s.nextCursor : null;
    do {
      const query = new URLSearchParams();
      if (cursor !== null) query.set("cursor", cursor);
      else if (s.records.length > 50) query.set("page_size", String(s.records.length));
      const payload: Page<SparkSummary> = await request("GET", api + (query.size ? "?" + query : ""), undefined, signal);
      page.life.assertCurrent(signal);
      if (seq !== s.listSeq) return;
      for (const item of payload.items) { records.push(item); held.delete(item.id); }
      cursor = payload.next_cursor;
      // The first selection can arrive while the initial page is in flight.
    } while (cursor !== null && (held.size || s.wantedId && !records.some(item => item.id === s.wantedId)));
    s.nextCursor = cursor;
    if (moreButton) moreButton.hidden = cursor === null;
    s.records = records;
    if (s.selected && s.saveState === "saved" && !s.records.some(item => item.id === s.selected?.id)) page.closeWorkspace();
    page.renderList();
    if (s.selected) {
      const open = s.selected, next = s.records.find(item => item.id === open.id);
      if (next) page.markSelected(next.id);
    }
  };
  // A refresh can overtake the startup list. Its result settles the pending link without waiting for the older read.
  let follow: ((next: Promise<void>) => void) | undefined;
  page.loadList = (signal, more) => {
    const previous = follow;
    const loading = new Promise<void>((resolve, reject) => {
      follow = resolve;
      void readList(signal, more).then(resolve, reject);
    }).finally(() => {
      if (s.loadingFor !== loading) return;
      s.loadingFor = null;
      follow = undefined;
    });
    s.loadingFor = loading;
    previous?.(loading);
    return loading;
  };
}
