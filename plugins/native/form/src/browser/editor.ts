import type { RefreshEvent } from "@molis-ai/molis-work-contracts/platform/refresh";
import { createRecordList, isAbort, showListFailure, showModelReason, svgIcon } from "@molis-ai/molis-work-plugin-sdk/browser";
import { itemsForSave, sameItemOrder } from "@molis-ai/molis-work-plugin-sdk/merge";
import { createSaveWatcher, fieldAfterSave } from "@molis-ai/molis-work-plugin-sdk/page-work";
import { formatDirectoryDate } from "@molis-ai/molis-work-plugin-sdk/ui";
import { DEFAULT_PAGE_SIZE, usesOptions } from "../pagination.js";
import type { FormOption, FormQuestion, FormQuestionInput, FormRecord } from "../contract.js";
import {
  ask, clearTrial, formPath, formTitle, hasUnsaved, make,
  pagePath, paintStatus, publishContext, showFailure, showNote, textCell,
  type DirectoryEntry, type FormAnswer, type FormFailure, type FormList, type FormPage,
} from "./status.js";
import { loadResults, renderPreview } from "./results.js";

const uiText = globalThis.t;

// --- Question rows ---

// Browsers turn line endings into LF in textareas and strip them in single-line inputs.
const unchangedLines = (before: string, value: string) => before.replace(/\r\n?/gu, "\n") === value ? before : value;

export const questionsFromDom = (page: FormPage) => {
  const originals = new Map(page.sel?.questions.map(question => [question.id, question]));
  return [...page.questionsEl.querySelectorAll<HTMLElement>("[data-form-question]")].map((row, index) => {
    const type = row.querySelector<HTMLSelectElement>("[data-question-type]")!.value;
    const original = originals.get(row.dataset.questionId ?? "");
    const labels = new Map(original?.options?.map(option => [option.id, option.label]));
    const options = usesOptions(type)
      ? [...row.querySelectorAll<HTMLInputElement>("[data-option-label]")].map((input, optionIndex) => {
        const id = input.dataset.optionId || "", before = labels.get(id);
        const label = before?.replace(/[\r\n]/gu, "") === input.value ? before : input.value.trim();
        return { id, label: label || uiText.text("form.option.default-label", { n: optionIndex + 1 }) };
      })
      : undefined;
    return {
      id: row.dataset.questionId,
      type,
      title: unchangedLines(original?.title ?? "", row.querySelector<HTMLTextAreaElement>("[data-question-title]")!.value),
      required: row.querySelector<HTMLInputElement>("[data-question-required]")!.checked,
      order: index + 1,
      options,
      ...(row.dataset.copyOf ? { copy_of: row.dataset.copyOf } : {}),
    };
  });
};

type Draft = ReturnType<typeof questionsFromDom>[number];
type Comparable = { readonly type?: string; readonly title?: string; readonly required?: boolean; readonly copy_of?: string; readonly options?: readonly Partial<FormOption>[] };
/** The Host keeps a title without its outer spaces, so the one kept while the next word is on its way is no change. */
const content = (question: Comparable) => JSON.stringify([question.type, question.title?.trim(), Boolean(question.required), question.copy_of ?? null,
  (question.options ?? []).map(option => [option.id, option.label])]);

/** The questions on the page that differ from the ones the page last read: the person's edits since then (new ones included). */
const editedQuestions = (read: readonly FormQuestion[], drafts: readonly Draft[]) => {
  const before = new Map(read.map(question => [question.id, content(question)]));
  return drafts.filter(draft => before.get(draft.id ?? "") !== content(draft)).map(draft => draft.id ?? "");
};

/**
 * Brings what a save kept into the editor without touching what the person typed since sending it: questions added elsewhere and the
 * copies a save kept appear in place, one another writer changed is redrawn while its row still holds what was sent, and one removed
 * elsewhere goes while untouched. `readVersion` is the version the save was sent against, `saved` the form the Host returned.
 */
const applySavedQuestions = (page: FormPage, sent: readonly (Comparable & { readonly id?: string })[], readVersion: number, saved: { readonly version: number; readonly questions: readonly FormQuestion[] }) => {
  const rows = new Map([...page.questionsEl.querySelectorAll<HTMLElement>("[data-form-question]")].map(row => [row.dataset.questionId ?? "", row]));
  const asSent = new Map(sent.map(draft => [draft.id ?? "", content(draft)]));
  const current = questionsFromDom(page), useSavedOrder = sameItemOrder(sent, current);
  const onPage = new Map(current.map(draft => [draft.id ?? "", content(draft)]));
  const untouched = (id: string) => asSent.has(id) && onPage.get(id) === asSent.get(id);
  const kept = new Set(saved.questions.map(question => question.id));
  const active = page.questionsEl.querySelector<HTMLElement>("[data-editing=true]")?.dataset.questionId;
  for (const [id, row] of rows) if (!kept.has(id) && untouched(id)) row.remove();
  let previous: HTMLElement | null = null;
  for (const question of saved.questions) {
    let row = rows.get(question.id);
    const theirs = (question.changed_at_version ?? 0) > readVersion && (question.changed_at_version ?? 0) < saved.version;
    if (!row && asSent.has(question.id)) continue;
    if (row && theirs && untouched(question.id)) {
      const fresh = renderQuestion(question);
      row.replaceWith(fresh);
      row = fresh;
    }
    if (!row || (useSavedOrder && row.previousElementSibling !== previous)) {
      row ??= renderQuestion(question);
      // Moving a question in the DOM blurs the field the person moved on to while the save was pending.
      const focused = row.querySelector<HTMLElement>(":focus");
      if (previous) previous.after(row); else page.questionsEl.prepend(row);
      focused?.focus();
    }
    previous = row;
  }
  editQuestion(page, active ? [...page.questionsEl.children].find(row => row.getAttribute("data-question-id") === active) : null);
};

/** The person edited a copy a save kept: it is their question now, no longer marked. */
export const clearCopyMark = (row: HTMLElement | null) => {
  if (!row?.dataset.copyOf) return;
  delete row.dataset.copyOf;
  row.querySelector("[data-question-copy]")?.remove();
};

export const addOptionRow = (container: Element, option?: Partial<FormOption>) => {
  const row = make("div", "form-option-row");
  const input = make("input", "mw-input");
  input.dataset.optionLabel = "true";
  input.dataset.optionId = option?.id || crypto.randomUUID();
  input.value = option?.label || "";
  input.placeholder = uiText.text("form.option.word");
  input.setAttribute("aria-label", uiText.text("form.option.word"));
  const remove = make("button", "mw-btn mw-btn--ghost mw-btn--icon-only");
  remove.type = "button";
  remove.dataset.optionRemove = "true";
  remove.setAttribute("aria-label", uiText.text("form.option.remove"));
  remove.innerHTML = svgIcon("x");
  row.append(input, remove);
  container.append(row);
};

export const fillOptions = (row: Element, type: string | undefined, options: readonly Partial<FormOption>[] | undefined) => {
  const optionsEl = row.querySelector<HTMLElement>("[data-question-options]")!;
  optionsEl.dataset.questionOptions = type || "";
  optionsEl.replaceChildren();
  if (!usesOptions(type)) return;
  const box = make("div", "form-option-list");
  (options !== undefined ? options : [{ label: "" }, { label: "" }]).forEach((option) => addOptionRow(box, option));
  const add = make("button", "mw-btn mw-btn--link form-option-add");
  add.innerHTML = svgIcon("plus") + uiText("form.option.add");
  add.type = "button";
  add.dataset.optionAdd = "true";
  optionsEl.append(box, add);
};

export const renderQuestion = (question: FormQuestionInput) => {
  const row = make("div", "form-question");
  row.dataset.formQuestion = "true";
  row.dataset.questionId = question.id;
  row.innerHTML = `<button type="button" class="form-brief" data-question-edit>
      <span class="form-brief-title"></span>
      <span class="form-brief-required"></span>
      <span class="form-brief-type"></span>
      <span class="form-brief-edit">${svgIcon("edit")}</span>
      <span class="form-brief-options"></span>
    </button>
    <div class="form-fields">
      <textarea class="mw-textarea" rows="1" data-fit data-question-title autocomplete="off" aria-label="${uiText("form.question.title-placeholder")}"></textarea>
      <label class="mw-check-row"><input class="mw-check" type="checkbox" data-question-required><span>${uiText("form.question.required")}</span></label>
      <select class="mw-select" data-question-type aria-label="${uiText("form.question.type")}">
        <option value="text">${uiText("form.type.text")}</option>
        <option value="singleChoice">${uiText("form.type.single")}</option>
        <option value="multiChoice">${uiText("form.type.multi")}</option>
        <option value="dropdown">${uiText("form.type.dropdown")}</option>
        <option value="rating">${uiText("form.type.rating")}</option>
        <option value="date">${uiText("form.type.date")}</option>
      </select>
      <details class="plugin-stage-more">
        <summary class="mw-btn mw-btn--ghost mw-btn--icon-only" aria-label="${uiText("form.more.aria")}">${svgIcon("more")}</summary>
        <div class="plugin-stage-more-actions">
          <button class="mw-btn mw-btn--ghost" type="button" data-question-move="-1">${svgIcon("chevron-up")}${uiText("form.question.up")}</button>
          <button class="mw-btn mw-btn--ghost" type="button" data-question-move="1">${svgIcon("chevron-down")}${uiText("form.question.down")}</button>
          <button class="mw-btn mw-btn--ghost" type="button" data-question-remove>${svgIcon("x")}${uiText("form.question.remove")}</button>
        </div>
      </details>
      <div class="form-question-options" data-question-options></div>
    </div>`;
  const title = row.querySelector<HTMLTextAreaElement>("[data-question-title]")!;
  title.placeholder = uiText.text("form.question.title-placeholder");
  title.value = question.title || "";
  row.querySelector<HTMLSelectElement>("[data-question-type]")!.value = question.type || "text";
  row.querySelector<HTMLInputElement>("[data-question-required]")!.checked = Boolean(question.required);
  fillOptions(row, question.type, question.options);
  if (question.copy_of) {
    // Kept because this question was changed here and elsewhere at once: the other version, until the person edits or removes it.
    row.dataset.copyOf = question.copy_of;
    const mark = make("span", "mw-badge mw-badge--warning form-question-copy", uiText.text("form.question.copy-of"));
    mark.dataset.questionCopy = "true";
    row.prepend(mark);
  }
  return row;
};

/** Keep live fields in place for autosave, caret, option IDs and undo. Only the inactive row's reading copy changes. */
const summarize = (row: HTMLElement) => {
  const type = row.querySelector<HTMLSelectElement>("[data-question-type]")!;
  row.querySelector(".form-brief-title")!.textContent = row.querySelector<HTMLTextAreaElement>("[data-question-title]")!.value || uiText.text("form.result.untitled-question");
  row.querySelector(".form-brief-required")!.textContent = row.querySelector<HTMLInputElement>("[data-question-required]")!.checked
    ? uiText.text("form.question.required") : uiText.text("form.question.optional");
  row.querySelector(".form-brief-type")!.textContent = type.selectedOptions[0]?.textContent ?? "";
  const options = [...row.querySelectorAll<HTMLInputElement>("[data-option-label]")].map((node, i) =>
    node.value || uiText.text("form.option.default-label", { n: i + 1 }));
  row.querySelector(".form-brief-options")!.textContent = options.length ? globalThis.format.list.text(options) : "";
};

export const editQuestion = (page: FormPage, selected?: Element | null, focus = false) => {
  const rows = [...page.questionsEl.querySelectorAll<HTMLElement>("[data-form-question]")];
  const active = selected ?? rows.find(row => row.dataset.editing === "true") ?? rows[0];
  for (const row of rows) {
    if (row === active) row.dataset.editing = "true";
    else if (row.dataset.editing !== "false") {
      row.dataset.editing = "false";
      row.querySelector<HTMLDetailsElement>("details")!.open = false;
      summarize(row);
    }
  }
  if (!active) return;
  const title = active.querySelector<HTMLTextAreaElement>("[data-question-title]")!;
  window.molisFit?.(title);
  if (focus) title.focus();
};

export const assist = (page: FormPage, show: boolean) => {
  page.one("[data-form-assist]")!.hidden = !show;
  page.one("[data-form-assist-toggle]")!.setAttribute("aria-expanded", String(show));
  if (show) window.molisFit?.(page.aiPrompt);
};

const renderQuestions = (page: FormPage, questions: readonly FormQuestion[], keep?: string) => {
  page.questionsEl.replaceChildren();
  for (const question of questions) page.questionsEl.append(renderQuestion(question));
  editQuestion(page, keep ? [...page.questionsEl.children].find(row => row.getAttribute("data-question-id") === keep) : null);
};

// --- Directory list & editor lifecycle ---

/** The directory's rows and which one is open. */
export const formList = (page: FormPage) => createRecordList<DirectoryEntry>({
  list: page.list, rows: page.rowsEl, empty: page.empty, idKey: "formId", signal: page.host.scope.signal,
  records: () => page.directory.records, selected: () => page.sel?.id,
  row: record => {
    const published = record.status === "published", closed = record.status === "closed";
    const status = make("span", "mw-status mw-status--plain mw-status--" + (published ? "progress" : "quiet") + " mw-entry-status");
    status.dataset.mwState = published ? "running" : closed ? "stopped" : "idle";
    status.textContent = published ? uiText.text("form.list.collecting") : closed ? uiText.text("form.collect.stopped") : uiText.text("form.collect.off");
    return {
      title: formTitle(record),
      dimmed: closed,
      cells: [
        textCell("plugin-stage-fact", uiText.text("form.list.question-count", { count: (record.questions || []).length })),
        textCell("plugin-stage-meta", formatDirectoryDate(record.updated_at, uiText, { clockToday: true })),
        status,
      ],
      fixed: version => uiText.text("form.fixed.label", { version }),
    };
  },
  drawn: () => {
    const complete = page.directory.next === null;
    page.one<HTMLButtonElement>("[data-form-more]")!.hidden = complete;
    page.one("[data-form-list-count]")!.textContent = complete ? String(page.directory.records.length) : "";
  },
});

const resetEditing = (page: FormPage) => {
  clearTimeout(page.saveTimer);
  page.editRev = page.savedRevision = 0;
  page.saveError = null;
  page.savePromise = null;
  page.editorSeq += 1;
  clearTrial(page);
  page.resultsSeq += 1;
};

export const fillEditor = (page: FormPage, record: FormRecord, createdVersion?: number) => {
  if (createdVersion !== undefined && record.version === createdVersion) page.bench.setAttribute("data-stage-new", "");
  else page.bench.removeAttribute("data-stage-new");
  resetEditing(page);
  const switching = page.sel?.id !== record.id;
  if (switching) {
    page.draft?.suspend();
    page.tables?.reset();
    page.resultDepth = DEFAULT_PAGE_SIZE;
    page.resultCursor = null;
    page.resultIndex = 0;
    page.resultTotal = 0;
    page.one("[data-form-sources]")!.textContent = "";
    page.one("[data-form-individual]")!.hidden = true;
    page.statsEl.hidden = false;
    page.submissions = [];
    page.statistics = undefined;
    page.summaryEl.textContent = "";
    page.statsEl.replaceChildren();
    page.resultListEl.replaceChildren();
    page.one("[data-form-result-empty]")!.hidden = true;
    page.one("[data-form-result-each]")!.hidden = true;
    page.one("[data-form-export-csv]")!.hidden = true;
    page.one("[data-form-results-retry]")!.hidden = true;
    page.one("[data-form-results-error]")!.hidden = true;
    page.one<HTMLButtonElement>("[data-form-results-more]")!.hidden = true;
  }
  page.sel = record;
  showNote(page, "", false);
  page.bench.setAttribute("data-expanded", "true");
  page.workspace.hidden = false;
  page.titleEl.textContent = formTitle(record);
  watchSave(page);
  page.titleInput.value = record.title;
  window.molisFit?.(page.titleInput);
  page.descriptionInput.value = record.description || "";
  window.molisFit?.(page.descriptionInput);
  renderQuestions(page, record.questions, switching ? undefined : page.questionsEl.querySelector<HTMLElement>("[data-editing=true]")?.dataset.questionId);
  paintStatus(page, record);
  if (page.tab === "preview") renderPreview(page, record);
  page.rows.markSelected(record.id);
  if (switching) {
    page.draft?.resume();
    assist(page, !record.questions.length || !!page.aiPrompt.value || !!page.one("[data-form-draft-ask]")?.childElementCount);
  }
};

export const closeEditor = (page: FormPage) => {
  resetEditing(page);
  page.autosave?.dispose();
  page.autosave = null;
  page.draft?.suspend();
  page.sel = null;
  page.bench.querySelector("[data-form-kept]")?.setAttribute("data-draft-kept", "");
  page.bench.removeAttribute("data-stage-new");
  page.bench.setAttribute("data-expanded", "false");
  page.workspace.hidden = true;
  publishContext(page);
};

/** A saved change, including generated questions, ends the opportunity to discard an untouched form. */
const remember = (page: FormPage, record: FormRecord) => {
  page.bench.removeAttribute("data-stage-new");
  page.sel = record;
  page.directory.applyChanges(new Map([[record.id, record]]));
  page.rows.render();
  page.titleEl.textContent = formTitle(record);
  paintStatus(page, record);
  page.rows.markSelected(record.id);
};

const readList = async (page: FormPage, more: boolean, signal: AbortSignal) => {
  const { directory } = page;
  if (signal.aborted || (more && directory.next === null)) return;
  const payload = await page.request<FormList>("GET", pagePath("", more ? DEFAULT_PAGE_SIZE : directory.depth, more ? directory.next : null), undefined, signal);
  if (signal.aborted) return;
  directory.applyPage(payload, more);
  // Creation opens the editor before this read. A later version is no longer a disposable blank.
  const opened = page.sel;
  if (opened && page.bench.hasAttribute("data-stage-new")) {
    const newer = directory.records.find(row => row.id === opened.id && row.version > opened.version);
    if (newer) {
      page.bench.removeAttribute("data-stage-new");
      if (!hasUnsaved(page) && !page.savePromise) fillEditor(page, newer);
    }
  }
  page.rows.render();
  paintModel(page, payload.ai_available === true, payload.ai_unavailable_reason);
};

/** A refresh failure belongs to the directory. Never report a completed write as failed or retry it with the read. */
export const loadList = (page: FormPage, more = false) => {
  const { signal } = page.host.scope;
  const load = () => page.directory.read(() => readList(page, more, signal));
  if (more) return load(); // Keep the pages already shown if fetching the next page fails.
  return load().catch((error: unknown) => {
    if (signal.aborted || isAbort(error)) return;
    page.one("[data-form-more]")!.hidden = true;
    showListFailure(page.rowsEl, error, {
      empty: page.empty, title: uiText.text("form.list.failed-title"), hint: uiText.text("form.list.failed-hint"), signal, load,
    });
  });
};

const readRecord = async (page: FormPage, id: string, signal: AbortSignal) => {
  try {
    const { form, fixed_ordinal } = await page.request<{ form: FormRecord; fixed_ordinal: number }>("GET", formPath(id), undefined, signal);
    return { ...form, fixed_ordinal };
  } catch (error) {
    if ((error as { code?: string }).code === "form.not_found") return null;
    throw error;
  }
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
    page.rows.render();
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
      page.rows.render();
    }
    if (page.sel?.id === opened.id && !hasUnsaved(page)) { closeEditor(page); page.draft?.forget(opened.id); }
    return;
  }
  if (!hasUnsaved(page) && !page.savePromise && fresh.version !== opened.version) {
    const scroll = page.workspace.scrollTop;
    fillEditor(page, fresh);
    page.workspace.scrollTop = scroll;
  }
  if (page.tab === "results") await loadResults(page, false, signal);
});

export const paintModel = (page: FormPage, available: boolean, reasonText?: string | null) => {
  page.aiAvailable = available;
  page.aiUnavailableReason = reasonText || "";
  page.one<HTMLButtonElement>("[data-form-generate-ai]")!.disabled = !page.aiAvailable || Boolean(page.draft?.busy());
  showModelReason(page.one("[data-form-ai-reason]")!, { available, reason: page.aiUnavailableReason || uiText.text("form.ai.no-model"), settingsLabel: uiText.text("form.ai.open-settings") });
};

// --- Autosave & reread ---

/**
 * Brings a newer form into the open editor in place: what came from elsewhere appears, what the person typed stays, and the field they
 * are in keeps its caret. `read` is the form the page stood on when it asked, `sent` the questions the Host then held (a save's own).
 */
export const bringIn = (page: FormPage, read: FormRecord, form: FormRecord, sent: Parameters<typeof applySavedQuestions>[1] = read.questions) => {
  // A late answer must not replace newer fields or remove questions that another write just added.
  if (page.sel?.id !== form.id || form.version < page.sel.version) return;
  applySavedQuestions(page, sent, read.version, form);
  page.titleInput.value = fieldAfterSave(unchangedLines(read.title, page.titleInput.value), read.title, form.title);
  window.molisFit?.(page.titleInput);
  if (unchangedLines(read.description, page.descriptionInput.value) === read.description) { page.descriptionInput.value = form.description; window.molisFit?.(page.descriptionInput); }
  remember(page, form);
};

/**
 * Reads the open form again, asking first when there are edits not saved; false when the person kept their edits instead. Also how
 * a write whose outcome is not known is checked.
 */
export const rereadForm = async (page: FormPage): Promise<boolean> => {
  clearTimeout(page.saveTimer);
  if (page.savePromise) await page.savePromise.catch(() => {});
  const seq = page.editorSeq;
  if (hasUnsaved(page) && !await ask(page, uiText.text("form.dialog.reload-confirm"), uiText.text("form.action.reload"))) return false;
  if (!page.sel || page.editorSeq !== seq) return false;
  const { editRev, answerRev } = page, id = page.sel.id;
  const payload = await page.request<FormAnswer>("GET", formPath(id));
  if (page.sel?.id !== id || page.editRev !== editRev || page.answerRev !== answerRev || page.editorSeq !== seq) return false;
  fillEditor(page, payload.form);
  await loadList(page);
  if (page.tab === "results") await loadResults(page);
  return true;
};

export const showSaveFailure = (page: FormPage, error: unknown) => {
  const seq = page.editorSeq;
  showFailure(page, error, { scope: "save", fallback: uiText.text("form.save.failed"), steps: {
    check_result: () => {
      if (!page.sel || page.editorSeq !== seq) return;
      void page.work.inTurn(() => rereadForm(page)).catch(next => showFailure(page, next, { scope: "save" }));
    },
  } });
};

const drain = async (page: FormPage) => {
  if (page.saveError) throw page.saveError;
  const seq = page.editorSeq;
  while (page.sel && page.savedRevision < page.editRev) {
    if (page.editorSeq !== seq) return null;
    const revision = page.editRev;
    const read = page.sel;
    const edits = { title: unchangedLines(read.title, page.titleInput.value), description: unchangedLines(read.description, page.descriptionInput.value), questions: questionsFromDom(page) };
    try {
      const edited = editedQuestions(read.questions, edits.questions);
      const payload = await page.request<FormAnswer>("POST", formPath(read.id), {
        ...(edits.title.trim() !== read.title ? { title: edits.title } : {}),
        ...(edits.description !== read.description ? { description: edits.description } : {}),
        questions: itemsForSave(read.questions, edits.questions, new Set(edited)), read_version: read.version, edited,
      });
      if (page.editorSeq !== seq || page.sel?.id !== read.id) return null;
      page.savedRevision = revision;
      bringIn(page, read, payload.form, edits.questions);
      if (page.noteScope === "save") showNote(page, "", false);
    } catch (error) {
      if (page.editorSeq === seq && page.sel?.id === read.id) page.saveError = error as FormFailure;
      throw error;
    }
  }
  return page.editorSeq === seq ? page.sel : null;
};

const store = (page: FormPage) => {
  clearTimeout(page.saveTimer);
  if (page.savePromise) return page.savePromise;
  const run = drain(page).finally(() => {
    if (page.savePromise === run) page.savePromise = null;
    if (page.sel) paintStatus(page, page.sel);
  });
  page.savePromise = run;
  return run;
};

export const save = (page: FormPage) => {
  const waiting = page.saveError !== null || page.editRev > page.savedRevision;
  const run = store(page);
  if (waiting) void page.autosave?.flush();
  return run;
};

/** The save line beside the title, for the form now open. 「重试」 on it sends the same edits again. */
export const watchSave = (page: FormPage) => {
  page.autosave ??= createSaveWatcher({
    line: page.statusEl,
    words: { unsaved: uiText.text("form.save.unsaved"), saving: uiText.text("form.save.saving"), saved: uiText.text("form.save.saved"),
      failed: uiText.text("form.save.failed"), retry: uiText.text("form.save.retry") },
    save: () => store(page),
    retry: () => {
      page.saveError = null;
      void save(page).catch((error: unknown) => showSaveFailure(page, error));
    },
  });
  page.autosave.watch();
};

export const queueSave = (page: FormPage) => {
  const seq = page.editorSeq;
  // Any fresh edit clears a previous save failure (413, transient network error, conflict) so the editor never deadlocks.
  if (page.saveError) page.saveError = null;
  page.bench.removeAttribute("data-stage-new");
  page.editRev += 1;
  page.autosave?.markDirty();
  if (page.sel) paintStatus(page, page.sel);
  clearTimeout(page.saveTimer);
  page.saveTimer = setTimeout(() => {
    if (page.editorSeq !== seq) return;
    void save(page).catch((error: Error) => {
      if (page.editorSeq === seq) showSaveFailure(page, error);
    });
  }, 400);
};
