import type { RefreshEvent } from "@molis-ai/molis-work-contracts/platform/refresh";
import { isAbort } from "@molis-ai/molis-work-plugin-sdk/browser";
import { DEFAULT_PAGE_SIZE } from "../pagination.js";
import { pagePath, type DirectoryEntry } from "./directory.js";
import { formatDirectoryDate } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { FormRecord } from "../contract.js";
import { icon, make, textCell } from "./dom.js";
import { renderPreview } from "./fields.js";
import { hasUnsaved, type FormList, type FormPage } from "./page.js";
import { loadResults } from "./results.js";
import { renderQuestions } from "./questions.js";
import { watchSave } from "./save.js";
import { paintStatus, publishContext, showNote } from "./status.js";

const uiText = globalThis.t;

/** The list of forms and which one is open in the editor. */
const fixedCell = (record: DirectoryEntry) => {
  const node = make("span", "mw-status mw-status--plain mw-entry-status");
  if (record.fixed_ordinal) {
    node.dataset.mwState = "saved";
    node.classList.add("mw-status--done");
    node.textContent = uiText.text("form.fixed.label", { version: record.fixed_ordinal });
  }
  else node.setAttribute("aria-hidden", "true");
  return node;
};

const listRow = (page: FormPage, record: DirectoryEntry) => {
  const { sel } = page;
  const item = make("article", "mw-stage-item creative-artifact-row");
  const row = document.createElement("button");
  row.type = "button";
  row.className = "mw-stage-entry directory-list-row" + (sel?.id === record.id ? " is-selected" : "");
  row.dataset.formId = record.id;
  if (record.status === "closed") row.dataset.dimmed = "";
  row.setAttribute("aria-selected", String(sel?.id === record.id));
  const leading = make("span", "mw-stage-leading");
  const displayTitle = record.title || uiText.text("form.untitled");
  const title = make("strong", "", displayTitle);
  title.title = displayTitle;
  leading.append(title);
  const published = record.status === "published";
  const status = document.createElement("span");
  status.className = "mw-status mw-status--plain mw-status--" + (published ? "progress" : "quiet") + " mw-entry-status";
  status.dataset.mwState = published ? "running" : record.status === "closed" ? "stopped" : "idle"; status.textContent = published ? uiText.text("form.list.collecting") : record.status === "closed" ? uiText.text("form.collect.stopped") : uiText.text("form.collect.off");
  row.append(
    leading,
    textCell("plugin-stage-fact", uiText.text("form.list.question-count", { count: (record.questions || []).length })),
    textCell("plugin-stage-meta", formatDirectoryDate(record.updated_at, uiText)),
    status,
    fixedCell(record),
  );
  item.append(row);
  return item;
};

/** Repaints the rows, keeping the list where it was scrolled to. */
export const renderList = (page: FormPage) => {
  const top = page.list?.scrollTop || 0;
  if (page.empty) page.empty.hidden = page.directory.records.length > 0;
  page.one<HTMLButtonElement>("[data-form-more]")!.hidden = page.directory.next === null;
  if (page.directory.records.some(record => record.fixed_ordinal)) page.rowsEl.dataset.hasFixed = "";
  else delete page.rowsEl.dataset.hasFixed;
  page.rowsEl.replaceChildren();
  page.directory.records.forEach((record) => page.rowsEl.append(listRow(page, record)));
  if (page.list) page.list.scrollTop = top;
};

const markSelected = (page: FormPage, id: string) => {
  page.list?.querySelectorAll<HTMLElement>("[data-form-id]").forEach((row) => {
    const on = row.dataset.formId === id;
    row.classList.toggle("is-selected", on);
    row.setAttribute("aria-selected", String(on));
  });
};

/** Forget the open form's edit state (a new form is opening, or none is). */
const resetEditing = (page: FormPage) => {
  clearTimeout(page.saveTimer);
  page.editRev = page.savedRevision = 0;
  page.saveError = null;
  page.savePromise = null;
  page.editorSeq += 1;
  page.dirty = false;
  page.submitCall = null;
  page.resultsSeq += 1;
};

export const fillEditor = (page: FormPage, record: FormRecord) => {
  resetEditing(page);
  if (page.sel?.id !== record.id) {
    page.draft?.close();
    page.resultDepth = DEFAULT_PAGE_SIZE;
    page.resultCursor = null;
    page.submissions = [];
    page.statistics = undefined;
    page.summaryEl.textContent = "";
    page.statsEl.replaceChildren();
    page.resultListEl.replaceChildren();
    page.one<HTMLButtonElement>("[data-form-results-more]")!.hidden = true;
  }
  page.sel = record;
  showNote(page, "", false);
  page.bench.setAttribute("data-expanded", "true");
  page.workspace.hidden = false;
  page.titleEl.textContent = record.title || uiText.text("form.untitled");
  watchSave(page);
  paintStatus(page, record);
  page.titleInput.value = record.title;
  page.descriptionInput.value = record.description || "";
  window.molisFit?.(page.descriptionInput);
  renderQuestions(page, record.questions);
  renderPreview(page, record);
  markSelected(page, record.id);
  page.draft?.resume();
};

export const closeEditor = (page: FormPage) => {
  resetEditing(page);
  page.autosave?.dispose();
  page.autosave = null;
  page.sel = null;
  page.bench.querySelector("[data-form-kept]")?.setAttribute("data-draft-kept", "");
  page.bench.setAttribute("data-expanded", "false");
  page.workspace.hidden = true;
  publishContext(page);
};

/** The open form changed (saved, published, versioned): keep it in the list and repaint; `redraw` refills the editor too. */
export const remember = (page: FormPage, record: FormRecord, redraw: boolean) => {
  page.sel = record;
  page.directory.applyChanges(new Map([[record.id, record]]));
  renderList(page);
  page.titleEl.textContent = record.title || uiText.text("form.untitled");
  paintStatus(page, record);
  markSelected(page, record.id);
  if (redraw) fillEditor(page, record);
};

const readList = async (page: FormPage, more: boolean, signal: AbortSignal) => {
  const { directory } = page;
  if (signal.aborted || (more && directory.next === null)) return;
  const path = pagePath("", more ? DEFAULT_PAGE_SIZE : directory.depth, more ? directory.next : null);
  const payload = await page.request<FormList>("GET", path, undefined, signal);
  if (signal.aborted) return;
  directory.applyPage(payload, more);
  renderList(page);
  paintModel(page, payload.ai_available === true, payload.ai_unavailable_reason);
};

export const loadList = (page: FormPage, more = false) =>
  page.directory.read(() => readList(page, more, page.host.scope.signal));

const readRecord = async (page: FormPage, id: string, signal: AbortSignal) => {
  try {
    const { form, fixed_ordinal } = await page.request<{ form: FormRecord; fixed_ordinal: number }>("GET", "/" + encodeURIComponent(id), undefined, signal);
    return { ...form, fixed_ordinal };
  }
  catch (error) { if ((error as { code?: string }).code === "form.not_found") return null; throw error; }
};

export const refreshForm = (page: FormPage, { signal, target }: RefreshEvent) => page.directory.read(async () => {
  if (signal.aborted) return;
  const opened = page.sel;
  let fresh: FormRecord | null | undefined;
  if (target?.subjects) {
    const changes = new Map<string, DirectoryEntry | null>();
    for (const { kind, id } of target.subjects) {
      if (kind !== "form" || changes.has(id)) continue;
      const row = await readRecord(page, id, signal);
      if (signal.aborted) return;
      changes.set(id, row);
    }
    if (!changes.size) return;
    page.directory.applyChanges(changes);
    if (opened) fresh = changes.get(opened.id);
    renderList(page);
  } else {
    await readList(page, false, signal);
    if (signal.aborted || !opened) return;
    fresh = page.directory.records.find(row => row.id === opened.id) ?? await readRecord(page, opened.id, signal);
    if (signal.aborted) return;
  }
  if (fresh === undefined || !opened || page.sel !== opened) return;
  if (fresh === null) {
    if (page.savePromise) {
      await page.savePromise.catch(() => {});
      if (signal.aborted) return;
      page.directory.applyChanges(new Map([[opened.id, null]]));
      renderList(page);
    }
    if (page.sel?.id === opened.id && !hasUnsaved(page)) closeEditor(page);
    return;
  }
  if (!hasUnsaved(page) && !page.savePromise) {
    if (fresh.version !== opened.version) {
      const scroll = page.workspace.scrollTop;
      fillEditor(page, fresh);
      page.workspace.scrollTop = scroll;
    }
  }
  if (page.tab === "results") await loadResults(page, false, signal);
});

export const paintModel = (page: FormPage, available: boolean, reasonText?: string | null) => {
  const { one } = page;
  page.aiAvailable = available;
  page.aiUnavailableReason = reasonText || "";
  const button = one<HTMLButtonElement>("[data-form-generate-ai]")!;
  button.disabled = !page.aiAvailable;
  const reason = one("[data-form-ai-reason]")!;
  reason.hidden = page.aiAvailable;
  reason.replaceChildren(document.createTextNode(page.aiUnavailableReason || uiText.text("form.ai.no-model")));
  if (!page.aiAvailable) {
    const link = make("a", "", uiText.text("form.ai.open-settings"));
    link.href = "/settings/models";
    reason.append(document.createTextNode(" "), link);
  }
};

// A list that cannot be read says so where the list is, with a way to try again (the note lives in the editor).
export const listFailed = (page: FormPage, error: unknown) => {
  if (!page.host.scope.alive || isAbort(error)) return;
  if (page.empty) page.empty.hidden = true;
  const box = make("div", "mw-empty mw-empty--error");
  box.setAttribute("role", "alert");
  box.innerHTML = '<span class="mw-empty__mark">' + icon("icon-circle-alert") + '</span><strong></strong><p></p>';
  box.querySelector("strong")!.textContent = uiText.text("form.list.failed-title");
  const text = box.querySelector("p")!;
  const show = (failure: unknown) => molisWorkRequest.show(text, failure, uiText.text("form.list.failed-hint"), { retry });
  const retry = () => {
    if (!page.host.scope.alive || !box.isConnected) return;
    const button = text.querySelector<HTMLButtonElement>("[data-molis-failure-step]");
    if (button) button.disabled = true;
    void loadList(page).then(() => { if (page.host.scope.alive) box.remove(); }, next => { if (page.host.scope.alive && box.isConnected && !isAbort(next)) show(next); });
  };
  show(error);
  page.rowsEl.replaceChildren(box);
};
