import type { RefreshEvent } from "@molis-ai/molis-work-contracts/platform/refresh";
import { DEFAULT_PAGE_SIZE } from "../pagination.js";
import { pagePath } from "./directory.js";
import { formatDirectoryDate } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { FormRecord } from "../contract.js";
import { arrive, firstLine, icon, make, textCell } from "./dom.js";
import { renderPreview } from "./fields.js";
import { hasUnsaved, type FormList, type FormPage } from "./page.js";
import { loadResults } from "./results.js";
import { renderQuestions } from "./questions.js";
import { paintStatus, publishContext, showNote } from "./status.js";
import type { Translate } from "./types.js";

const uiText = globalThis.t;

/** The list of forms and which one is open in the editor. */
// A row's only label is its state: a fixed version exists, or one is still being saved. Nothing repeats the plugin's name.
const fixedCell = (_L: Translate, record: FormRecord) => {
  const node = make("span", "mw-status mw-status--plain mw-entry-status");
  if (record.publication_pending) { node.dataset.mwState = "unsaved"; node.classList.add("mw-status--attention"); node.textContent = uiText.text("form.fixed.unfinished"); }
  else if (record.artifact_version > 0) { node.dataset.mwState = "saved"; node.classList.add("mw-status--done"); node.textContent = uiText.text("form.fixed.label") + " v" + record.artifact_version; }
  else node.setAttribute("aria-hidden", "true");
  return node;
};

const artifactLabel = (_L: Translate, record: FormRecord | null) => record?.publication_pending ? uiText.text("form.fixed.resume") : record && record.artifact_version > 0 ? uiText.text("form.fixed.again") : uiText.text("form.fixed.save");

const listRow = (page: FormPage, record: FormRecord) => {
  const { readText, sel } = page;
  const item = make("article", "mw-stage-item creative-artifact-row");
  const row = document.createElement("button");
  row.type = "button";
  row.className = "mw-stage-entry directory-list-row" + (sel?.id === record.id ? " is-selected" : "");
  row.dataset.formId = record.id;
  row.setAttribute("aria-selected", String(sel?.id === record.id));
  const leading = make("span", "mw-stage-leading");
  const title = make("strong", "", record.title);
  title.title = record.title;
  leading.append(title);
  const published = record.status === "published";
  const status = document.createElement("span");
  status.className = "mw-status mw-status--plain mw-status--" + (published ? "progress" : "quiet") + " mw-entry-status";
  status.dataset.mwState = published ? "doing" : record.status === "closed" ? "stopped" : "idle"; status.textContent = published ? uiText.text("form.list.collecting") : record.status === "closed" ? uiText.text("form.collect.stopped") : uiText.text("form.collect.off");
  row.append(
    leading,
    textCell("plugin-stage-fact", uiText.text("form.list.question-count", { count: (record.questions || []).length })),
    textCell("plugin-stage-meta", firstLine(record.description, formatDirectoryDate(record.updated_at, uiText))),
    status,
    fixedCell(readText, record),
  );
  item.append(row);
  return item;
};

/** Repaints the rows, keeping the list where it was scrolled to. */
export const renderList = (page: FormPage) => {
  const top = page.list?.scrollTop || 0;
  if (page.empty) page.empty.hidden = page.directory.records.length > 0;
  page.one<HTMLButtonElement>("[data-form-more]")!.hidden = page.directory.next === null;
  page.rowsEl.replaceChildren();
  page.directory.records.forEach((record) => page.rowsEl.append(listRow(page, record)));
  const bar = page.one("[data-form-artifact-bar]");
  if (bar) bar.textContent = artifactLabel(page.readText, page.sel);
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
  const opening = page.workspace.hidden;
  page.bench.setAttribute("data-expanded", "true");
  page.workspace.hidden = false;
  if (opening) arrive(page.workspace);
  page.titleEl.textContent = record.title;
  paintStatus(page, record);
  page.titleInput.value = record.title;
  page.descriptionInput.value = record.description || "";
  renderQuestions(page, record.questions);
  renderPreview(page, record);
  markSelected(page, record.id);
};

export const closeEditor = (page: FormPage) => {
  resetEditing(page);
  page.sel = null;
  page.bench.setAttribute("data-expanded", "false");
  page.workspace.hidden = true;
  publishContext(page);
};

/** The open form changed (saved, published, versioned): keep it in the list and repaint; `redraw` refills the editor too. */
export const remember = (page: FormPage, record: FormRecord, redraw: boolean) => {
  page.sel = record;
  page.directory.applyChanges(new Map([[record.id, record]]));
  renderList(page);
  page.titleEl.textContent = record.title;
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
  try { return (await page.request<{ form: FormRecord }>("GET", "/" + encodeURIComponent(id), undefined, signal)).form; }
  catch (error) { if ((error as { code?: string }).code === "form.not_found") return null; throw error; }
};

export const refreshForm = (page: FormPage, { signal, target }: RefreshEvent) => page.directory.read(async () => {
  if (signal.aborted) return;
  const opened = page.sel;
  let fresh: FormRecord | null | undefined;
  if (target?.subjects) {
    const changes = new Map<string, FormRecord | null>();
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
export const listFailed = (page: FormPage, error: Error | undefined) => {
  if (page.empty) page.empty.hidden = true;
  const box = make("div", "mw-empty mw-empty--error");
  box.setAttribute("role", "alert");
  box.innerHTML = '<span class="mw-empty__mark">' + icon("icon-circle-alert") + '</span><strong></strong><p></p><button class="mw-btn mw-btn--secondary" type="button"></button>';
  box.querySelector("strong")!.textContent = uiText.text("form.list.failed-title");
  const text = box.querySelector("p")!;
  text.textContent = error?.message || uiText.text("form.list.failed-hint");
  const retry = box.querySelector("button")!;
  retry.textContent = uiText.text("form.list.retry");
  retry.addEventListener("click", () => { retry.disabled = true; void loadList(page).then(() => box.remove(), (next: Error | undefined) => { retry.disabled = false; text.textContent = next?.message || uiText.text("form.list.failed-hint"); }); });
  page.rowsEl.replaceChildren(box);
};
