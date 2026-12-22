import type { Page } from "@molis-ai/molis-work-contracts/platform/refresh";
import type { PlacementDescription } from "@molis-ai/molis-work-contracts/services/placement";
import { isAbort, svgIcon, textCell } from "@molis-ai/molis-work-plugin-sdk/browser";
import { bindListboxSelection, dateArg } from "@molis-ai/molis-work-plugin-sdk/ui";
import { sparkSummaryText } from "../contract.js";
import type { Failure, LingguangPage, Spark, SparkSummary } from "./page.js";

const uiText = globalThis.t;

const OPTION = '[role="option"][data-lingguang-id]';

const displayTitle = (title: string) => title || uiText.text("lingguang.untitled");
const previewOf = (record: SparkSummary) => {
  // A spark named after its own first line has said it already.
  return record.summary === record.title ? "" : record.summary || uiText.text("lingguang.list.no-body");
};

function whenOf(iso: string): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const now = new Date();
  const sameDay = date.getFullYear() === now.getFullYear() && date.getMonth() === now.getMonth() && date.getDate() === now.getDate();
  return uiText.text("common.generated.formatted", { value: dateArg(date.toISOString(), sameDay ? "time" : "month-day") });
}

function fateLabel(description: PlacementDescription): string {
  const derived = (description.associations || []).filter(item => item.type === "derived_into");
  if (!derived.length) return "";
  // Where it went is named by whoever keeps the object (the placement service reads it from the owner); nothing here knows other plugins' kinds.
  const target = derived[derived.length - 1].target;
  const keeper = target.kind === "object" ? target.plugin : null;
  return keeper ? uiText.text("lingguang.fate.into", { plugin: keeper.title }) : uiText.text("lingguang.fate.other");
}

/** The list: rows, selection, and where each spark went. */
export function installList(page: LingguangPage): void {
  const { el, s, request } = page;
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
    el.rowsEl.querySelectorAll<HTMLElement>("[data-lingguang-fate]").forEach(cell => {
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
    fate.textContent = s.fates.get(record.id) || "";
    fate.hidden = !fate.textContent;
    row.append(leading, snippet, fate, textCell("plugin-stage-meta", whenOf(record.created_at)));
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

  page.renderList = () => {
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
  page.markSelected = id => {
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
  page.listFailed = error => {
    if (!page.life.alive || isAbort(error)) return;
    el.empty.hidden = true;
    const box = document.createElement("div");
    box.className = "mw-empty mw-empty--error";
    box.setAttribute("role", "alert");
    box.innerHTML = `<span class="mw-empty__mark">${svgIcon("circle-alert")}</span><strong></strong><p></p>`;
    const hint = box.querySelector("p")!;
    box.querySelector("strong")!.textContent = uiText.text("lingguang.list.failed-title");
    const show = (failure: unknown) => molisWorkRequest.show(hint, failure, uiText.text("lingguang.list.failed-hint"), { retry });
    const retry = () => {
      if (!page.life.alive || !box.isConnected) return;
      const button = hint.querySelector<HTMLButtonElement>("[data-molis-failure-step]");
      if (button) button.disabled = true;
      void page.loadList().then(() => { if (page.life.alive) box.remove(); }, next => { if (page.life.alive && box.isConnected && !isAbort(next)) show(next); });
    };
    show(error);
    el.rowsEl.replaceChildren(box);
  };

  const combineSignals = (first: AbortSignal | undefined, second: AbortSignal): { signal: AbortSignal; dispose(): void } => {
    if (!first) return { signal: second, dispose() {} };
    const merged = new AbortController();
    const abort = () => merged.abort();
    if (first.aborted || second.aborted) {
      merged.abort();
      return { signal: merged.signal, dispose() {} };
    }
    first.addEventListener("abort", abort, { once: true });
    second.addEventListener("abort", abort, { once: true });
    return {
      signal: merged.signal,
      dispose() {
        first.removeEventListener("abort", abort);
        second.removeEventListener("abort", abort);
      },
    };
  };

  // A selection and a record request for the same spark share the answer, including the editor read.
  let opening: { id: string; place: string; shown: Promise<boolean> } | undefined;
  page.cancelWanted = () => {
    s.wantedId = null;
    s.wantedByLink = false;
    opening = undefined;
    page.work.unchoose();
  };
  page.openWanted = signal => {
    const id = s.wantedId, place = page.host.placeKey;
    if (!id || signal?.aborted) return Promise.resolve(false);
    if (opening?.id === id && opening.place === place) return opening.shown;
    const current = (turnSignal?: AbortSignal): boolean =>
      page.life.alive && !signal?.aborted && !turnSignal?.aborted && opening?.shown === shown && s.wantedId === id && page.host.placeKey === place;
    const unreadable = () => el.workbench.dispatchEvent(new CustomEvent("molis-work:item-unreadable", { bubbles: true, detail: { itemId: id } }));
    const missing = () => {
      unreadable();
      if (s.wantedByLink !== "quiet") page.showNote(uiText.text("lingguang.error.gone"), true);
      return false;
    };
    const listed = () => s.records.some(item => item.id === id);
    let outcome = false;
    const shown = page.work.choose(async choiceSignal => {
      const merged = combineSignals(signal || undefined, choiceSignal);
      const turnSignal = merged.signal;
      try {
        await Promise.resolve();
        if (!current(turnSignal)) return;
        if (!listed()) {
          await (s.loadingFor ?? page.loadList().catch(error => {
            if (current(turnSignal) && s.wantedByLink !== "quiet") page.listFailed(error);
            throw error;
          }));
          if (!current(turnSignal)) return;
          if (!listed()) { outcome = missing(); return; }
        }
        if (s.selected?.id === id) { page.resumeEditor(id); outcome = true; return; }
        if (s.selected && !await page.leaveEditing(turnSignal)) return;
        if (!current(turnSignal)) return;
        // Check the place and the selection again before filling the editor, even for a late reply.
        const { spark } = await request<{ spark: Spark }>("GET", api + "/" + encodeURIComponent(id), undefined, turnSignal);
        if (!current(turnSignal)) return;
        if (spark.id !== id || spark.status !== "inbox") { outcome = missing(); return; }
        page.fillEditor(spark);
        page.renderList();
        outcome = true;
      } catch (error) {
        if (!current(turnSignal) || isAbort(error)) return;
        const failure = error as Failure;
        if (failure.status === 403 || failure.status === 404) unreadable();
        if (s.wantedByLink !== "quiet") page.showFailure(error);
      } finally {
        merged.dispose();
      }
    }).then(() => outcome).finally(() => {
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
