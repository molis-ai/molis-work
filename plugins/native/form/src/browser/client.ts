import type { ArtifactPinResult } from "@molis-ai/molis-work-contracts/platform/actions";
import { createAndOpen, isAbort, statusOf } from "@molis-ai/molis-work-plugin-sdk/browser";
import { itemsForSave, withItemBack } from "@molis-ai/molis-work-plugin-sdk/merge";
import { saveOnDraftFlush } from "@molis-ai/molis-work-plugin-sdk/page-drafts";
import type { Reflow } from "@molis-ai/molis-work-plugin-sdk/page-globals";
import { icon as stageIcon, mountPluginStage, renderButton, renderPageHead } from "@molis-ai/molis-work-plugin-sdk/ui";
import { usesOptions } from "../pagination.js";
import type { FormQuestionType, FormRecord } from "../contract.js";
import { formDraft } from "./draft.js";
import {
  addOptionRow, assist, bringIn, clearCopyMark, closeEditor, editQuestion, fillEditor, fillOptions, formList, listFailed,
  loadList, paintModel, questionsFromDom, queueSave, refreshForm, renderQuestion, rereadForm, save, showSaveFailure,
} from "./editor.js";
import { openFillPage } from "./fill-page.js";
import { createTableLink } from "./table.js";
import { answerProgress, collectAnswers, importAnswers, loadResults, missingRequired, moveResponse, renderPreview, showReport, submitPreview } from "./results.js";
import {
  ask, draftNote, formPage, formPath, formRequest, formTitle, hasUnsaved, markTrial, placed, setTab,
  showFailure, showNote, type FormAnswer, type FormClientHost, type FormFailure, type FormPage,
} from "./status.js";

const uiText = globalThis.t;

type FormFile = { filename: string; content: string; count: number };

/** Neighbours ease to their new places when a question or an option moves or goes (the page's `molisReflow`, VUX-16/21). */
const reflow: Reflow = (list, change) => (window.molisReflow ? window.molisReflow(list, change) : change());
/** What was just added washes once, so the eye finds it. */
const land = (node: Element | null) => { if (node) window.molisCraft?.land(node); };

/**
 * The page's buttons. Each command says which clicked element it answers (`find`, given the click target and the button);
 * the first one that answers runs. Commands that write or open something run in turn (`page.work`); `here` ones run at once,
 * and a `beside` one can take long (a model's answer) and holds nothing else up.
 */
interface Command {
  readonly when?: "here" | "beside";
  readonly anywhere?: true;
  readonly unchoose?: true;
  find(page: FormPage, target: Element, button: HTMLButtonElement): HTMLElement | null;
  run(page: FormPage, found: HTMLElement, target: Element): Promise<void> | void;
}
const on = (selector: string, needsForm = true): Command["find"] => (page, target) =>
  needsForm && !page.sel ? null : target.closest<HTMLElement>(selector);
const open = (page: FormPage) => page.sel!;

/** Save first; if a failed save or half-filled preview would be lost, ask rather than trapping the person. False when the person stays. */
const leaveEditing = async (page: FormPage) => {
  if (!page.sel) return true;
  let saveFailed = Boolean(page.saveError);
  if (!saveFailed) {
    try { await save(page); }
    catch (error) {
      if (isAbort(error)) return false;
      showSaveFailure(page, error);
      saveFailed = true;
    }
  }
  if (saveFailed) return ask(page, uiText.text("form.dialog.discard-confirm"), uiText.text("form.dialog.discard"));
  return !page.answerRev || await ask(page, uiText.text("form.dialog.leave-confirm"), uiText.text("form.dialog.discard"));
};

const selectForm = async (page: FormPage, id: string, panel = "editor", signal = page.host.scope.signal) => {
  if (page.sel?.id === id) {
    if (!await leaveEditing(page) || signal.aborted || page.tab === panel) return;
    setTab(page, panel);
    if (panel === "preview") renderPreview(page, page.sel);
  } else {
    const payload = await page.request<FormAnswer>("GET", formPath(id), undefined, signal).catch((error: unknown) => {
      if (!signal.aborted && (statusOf(error) === 403 || statusOf(error) === 404))
        page.bench.dispatchEvent(new CustomEvent("molis-work:item-unreadable", { bubbles: true, detail: { itemId: id } }));
      throw error;
    });
    if (signal.aborted || !await leaveEditing(page) || signal.aborted) return;
    setTab(page, panel);
    fillEditor(page, payload.form);
  }
  if (panel === "results") await loadResults(page, false, signal);
};

/**
 * New questions were added to the form, by the model or from the person's own words: they appear at the end of the editor, and what was
 * typed meanwhile stays. The form may no longer be the one open; its list row is then all that changes.
 */
const generated = async (page: FormPage, record: FormRecord, prompt: string) => {
  if (page.sel?.id === record.id) {
    if (page.aiPrompt.value === prompt) { page.aiPrompt.value = ""; window.molisFit?.(page.aiPrompt); }
    if (page.savePromise || page.editRev > page.savedRevision) await save(page).catch((error: unknown) => showSaveFailure(page, error));
    const read = page.sel, shown = new Set(page.questionsEl.children);
    if (read?.id === record.id && record.version > read.version) bringIn(page, read, record);
    if (read?.id === record.id) [...page.questionsEl.children].filter(row => !shown.has(row)).forEach(land);
  }
  await loadList(page);
};

const changeCollection = async (page: FormPage, tail: "/publish" | "/close", note: string, after?: (sel: FormRecord) => void) => {
  await save(page);
  const sel = open(page);
  if (tail === "/publish" && !(sel.questions || []).length) { showNote(page, uiText.text("form.note.no-questions-collect"), true, "empty-collection"); return; }
  const payload = await page.request<FormAnswer>("POST", formPath(sel.id, tail), {});
  if (page.sel?.id !== sel.id) return loadList(page);
  bringIn(page, sel, payload.form);
  after?.(sel);
  await loadList(page);
  showNote(page, note, false);
};

const exportFile = async (page: FormPage, tail: string, type: string, format: (file: FormFile) => string) => {
  await save(page);
  const sel = open(page);
  const file = await page.request<FormFile>("GET", formPath(sel.id, tail));
  if (!await page.host.download(new Blob([file.content], { type }), file.filename)) return;
  placed({ verb: "exported", title: formTitle(sel), file: { name: file.filename, format: format(file) } });
};

/** Removes a question at once; the undo puts the same one back at its place, also when the person has gone to another form since. */
const removeQuestion = (page: FormPage, row: HTMLElement) => {
  const { questionsEl } = page, id = row.dataset.questionId!, formId = open(page).id;
  const rowsNow = () => [...questionsEl.querySelectorAll<HTMLElement>("[data-form-question]")].map(node => ({ id: node.dataset.questionId, node }));
  const all = questionsFromDom(page), at = all.findIndex(question => question.id === id), question = all[at]!, before = all.slice(0, at).map(({ id: earlier }) => earlier!);
  const neighbor = row.nextElementSibling ?? row.previousElementSibling;
  reflow(questionsEl, () => row.remove());
  editQuestion(page, neighbor, true);
  if (!neighbor) page.one<HTMLElement>("[data-form-add-row] summary")?.focus();
  queueSave(page);
  const putBack = async () => {
    if (page.sel?.id === formId) {
      const next = withItemBack(rowsNow(), { id, node: row }, before), place = next.findIndex(entry => entry.node === row);
      if (place < 0) return;
      reflow(questionsEl, () => questionsEl.insertBefore(row, next[place + 1]?.node ?? null));
      editQuestion(page);
      land(row);
      queueSave(page);
      return;
    }
    const { form } = await page.request<FormAnswer>("GET", formPath(formId)), edited = [id];
    await page.request<FormAnswer>("POST", formPath(formId), { questions: itemsForSave(form.questions, withItemBack<{ id?: string }>(form.questions, question, before), new Set(edited)), read_version: form.version, edited });
    await loadList(page);
  };
  page.host.showToast(uiText.text("form.question.removed", { title: question.title || uiText.text("form.result.untitled-question") }), {
    undo: () => void putBack().catch((error: unknown) => showFailure(page, error)),
  });
};

async function backToList(page: FormPage) {
  page.work.unchoose();
  if (!await leaveEditing(page)) return;
  closeEditor(page);
  await loadList(page);
}

const COMMANDS: readonly Command[] = [
  { find: (page, _target, button) => page.sel ? button.closest<HTMLElement>("[data-form-reload]") : null, run: page => rereadForm(page).then(() => {}) },
  {
    anywhere: true, unchoose: true, find: on("[data-form-new]", false),
    async run(page) {
      page.work.unchoose();
      if (!await leaveEditing(page)) return;
      const left = page.editRev;
      await createAndOpen(() => page.request<FormAnswer>("POST", "", {}), async payload => {
        if (page.editRev !== left && !await leaveEditing(page)) return;
        if (page.host.scope.signal.aborted) return;
        const fresh = page.directory.records.find(row => row.id === payload.form.id);
        const opened = fresh && fresh.version >= payload.form.version ? fresh : payload.form;
        setTab(page, "editor");
        fillEditor(page, opened, payload.form.version);
        placed({ verb: "created", title: formTitle(opened), object: { kind: "form", id: opened.id } });
      }, () => loadList(page), page.note, result => page.host.scope.alive && page.sel?.id === result.form.id);
    },
  },
  {
    find: on("[data-form-artifact]"),
    async run(page) {
      const opened = open(page), { id } = opened;
      await save(page);
      const form = page.sel?.id === id ? page.sel : opened;
      let pinned: ArtifactPinResult;
      try {
        pinned = await page.request<ArtifactPinResult>("POST", formPath(id, "/pin"), {});
      } catch (error) {
        // A lost reply can follow a successful commit. Refresh the directory without replacing any editor input.
        await loadList(page).catch(() => {});
        throw error;
      }
      if (page.host.scope.signal.aborted) return;
      if (page.noteScope === "publication") showNote(page, "", false);
      placed({ verb: "versioned", title: formTitle(form), object: { kind: "form", id }, artifact: pinned.artifact,
        note: uiText.text("form.fixed.done-note", { version: pinned.ordinal }) });
      await loadList(page);
    },
  },
  {
    anywhere: true, unchoose: true, find: on("[data-form-back]", false),
    run: backToList,
  },
  { anywhere: true, find: on("[data-form-more]", false), run: page => loadList(page, true) },
  { find: on("[data-form-results-more]"), run: page => loadResults(page, true) },
  { find: on("[data-form-results-retry]"), run: page => loadResults(page) },
  { when: "here", find: on("[data-form-report]"), run(page, found) { showReport(page, found.dataset.formReport === "each"); } },
  { when: "here", find: on("[data-form-previous]"), run: page => moveResponse(page, -1) },
  { when: "here", find: on("[data-form-next]"), run: page => moveResponse(page, 1) },
  { find: on("[data-form-tab]"), run: (page, found) => { const panel = found.dataset.formTab!; if (panel !== page.tab) return selectForm(page, open(page).id, panel); } },
  { when: "here", find: on("[data-question-edit]"), run(page, found) { editQuestion(page, found.closest("[data-form-question]"), true); } },
  { when: "here", find: on("[data-form-assist-toggle]"), run(page, found) {
    const show = found.getAttribute("aria-expanded") !== "true";
    assist(page, show);
    if (show) page.aiPrompt.focus();
  } },
  {
    when: "here", find: on("[data-form-add-question]"),
    run(page, found) {
      const type = found.dataset.formAddQuestion as FormQuestionType;
      const row = renderQuestion(page, { id: "q-" + crypto.randomUUID(), type, title: "", required: false, ...(usesOptions(type) ? { options: [{ label: "" }, { label: "" }] } : {}) });
      page.questionsEl.append(row);
      editQuestion(page, row, true);
      land(row);
      queueSave(page);
    },
  },
  {
    when: "here", find: on("[data-option-add]", false),
    run(page, _found, target) {
      const listEl = target.closest("[data-form-question]")!.querySelector<HTMLElement>("[data-question-options] > div")!;
      addOptionRow(page, listEl, { label: "" });
      land(listEl.lastElementChild);
      listEl.lastElementChild?.querySelector<HTMLElement>("[data-option-label]")?.focus();
      queueSave(page);
    },
  },
  { when: "here", find: on("[data-option-remove]", false), run(page, _found, target) { const row = target.closest(".form-option-row")!; reflow(row.parentElement!, () => row.remove()); queueSave(page); } },
  {
    when: "here", find: on("[data-question-move]", false),
    run(page, found) {
      const { questionsEl } = page, rowEl = found.closest("[data-form-question]")!, delta = Number(found.dataset.questionMove);
      const siblings = [...questionsEl.children], next = siblings.indexOf(rowEl) + delta;
      if (next < 0 || next >= siblings.length) return;
      reflow(questionsEl, () => {
        if (delta < 0) questionsEl.insertBefore(rowEl, siblings[next]!);
        else questionsEl.insertBefore(siblings[next]!, rowEl);
      });
      rowEl.querySelector("summary")?.focus();
      queueSave(page);
    },
  },
  { when: "here", find: on("[data-question-remove]", false), run(page, _found, target) { removeQuestion(page, target.closest<HTMLElement>("[data-form-question]")!); } },
  { when: "beside", find: on("[data-form-generate-ai]"), async run(page) { const id = page.sel?.id; await save(page); if (page.sel?.id === id) await page.draft!.start(); } },
  {
    find: on("[data-form-generate]"),
    async run(page) {
      await save(page);
      const sel = open(page), prompt = page.aiPrompt.value;
      const payload = await page.request<FormAnswer>("POST", formPath(sel.id, "/generate-questions"), { prompt });
      await generated(page, payload.form, prompt);
    },
  },
  {
    find: on("[data-form-publish]"),
    run: page => changeCollection(page, "/publish", uiText.text("form.note.collecting"), (sel) => {
      const state = page.one("[data-form-collect-state]");
      if (state && sel.status === "draft") window.molisCraft?.celebrate(state);
      if (document.activeElement === document.body) page.one("[data-form-fill]")?.focus({ preventScroll: true });
    }),
  },
  { find: on("[data-form-close]"), run: page => changeCollection(page, "/close", uiText.text("form.note.stopped")) },
  { find: on("[data-form-fill]"), async run(page) { await save(page); openFillPage(page, open(page)); } },
  { find: on("[data-form-export-fill]"), run: page => exportFile(page, "/fill-page", "text/html;charset=utf-8", () => uiText.text("form.export.fill-file-format")) },
  { find: on("[data-form-export-csv]"), run: page => exportFile(page, "/results.csv", "text/csv;charset=utf-8", table => uiText.text("form.export.csv-format", { count: table.count })) },
  { when: "here", find: (page, target) => page.sel && page.importInput ? target.closest<HTMLElement>("[data-form-import]") : null, run(page) { page.importInput!.value = ""; page.importInput!.click(); } },
  { find: on("[data-form-table-new]"), async run(page) { await save(page); await page.tables!.make(); } },
  { find: on("[data-form-table-fill]"), run: page => page.tables!.fill() },
  {
    find: on("[data-form-delete]"),
    async run(page, found) {
      const seq = page.editorSeq, id = page.sel?.id;
      if (!id) return;
      const discard = found.hasAttribute("data-stage-discard-new");
      const version = open(page).version;
      let removed = false;
      const sameEditor = () => seq === page.editorSeq && page.sel?.id === id;
      const same = () => sameEditor() && (!discard || page.bench.hasAttribute("data-stage-new"));
      if (!await ask(page, uiText.text("form.dialog.delete-confirm", { title: page.titleInput.value || uiText.text("form.untitled") }), uiText.text("form.action.delete"), async () => {
        if (same()) {
          clearTimeout(page.saveTimer);
          if (page.savePromise) await page.savePromise.catch(() => {});
        }
        if (!same()) {
          if (discard) throw new Error(uiText.text("form.error.discard-changed"));
          return;
        }
        try {
          await page.request("POST", formPath(id, "/delete"), discard ? { discard_version: version } : {});
        } catch (error) {
          if (discard && sameEditor() && (statusOf(error) === 409 || (error as FormFailure).code === "form.conflict"))
            page.bench.removeAttribute("data-stage-new");
          throw error;
        }
        removed = true;
      }) || !removed) return;
      if (sameEditor()) closeEditor(page);
      page.draft?.forget(id);
      await loadList(page);
    },
  },
];

/** A click on the page: the first command that answers runs; a failure is said in the note. */
const onClick = async (page: FormPage, event: MouseEvent) => {
  const target = event.target as Element, button = target.closest("button");
  if (!button || button.type === "submit" || button.closest("dialog") || button.matches("[data-molis-failure-step], [data-molis-call-id]") || button.disabled) return;
  const row = target.closest<HTMLElement>("[data-form-id]");
  const command = row ? null : COMMANDS.find(one => one.find(page, target, button));
  if (!row && !command) return;
  const directoryError = page.bench.querySelector<HTMLElement>("[data-form-open-error]")!;
  directoryError.hidden = true;
  const menu = button.closest<HTMLDetailsElement>(".plugin-stage-more");
  if (menu?.open) { menu.open = false; menu.querySelector("summary")?.focus(); }
  try {
    if (row) {
      await page.work.choose(current => selectForm(page, row.dataset.formId!, "editor", AbortSignal.any([page.host.scope.signal, current])));
      return;
    }
    if (command!.unchoose) page.work.unchoose();
    const pressedOn = page.sel?.id;
    const run = async () => {
      const found = command!.anywhere || page.sel?.id === pressedOn ? command!.find(page, target, button) : null;
      if (found) await command!.run(page, found, target);
    };
    await (command!.when === "here" ? run() : page.work.press(button, () => command!.when === "beside" ? page.work.track(run) : page.work.inTurn(run)));
  } catch (error) {
    if (isAbort(error) || !page.host.scope.alive) return;
    if (page.workspace.hidden) {
      directoryError.hidden = false;
      molisWorkRequest.show(directoryError, error, uiText.text("form.error.request"));
      directoryError.scrollIntoView({ block: "nearest" });
      return;
    }
    const failure = error as FormFailure;
    if (failure.code === "form.conflict") page.saveError = failure;
    if (page.saveError) showSaveFailure(page, error);
    else showFailure(page, error, { scope: button.matches("[data-form-artifact]") ? "publication" : "" });
  }
};

function mountFormWorkbench(root: HTMLElement): void {
  const addType = (type: FormQuestionType, label: string) =>
    renderButton({ label, variant: "ghost", className: "form-add-type", attrs: { "data-form-add-question": type } });
  const edit = uiText("form.tab.edit"), preview = uiText("form.tab.preview"), results = uiText("form.tab.result");
  mountPluginStage(root, {
    label: uiText.text("form.directory.name"),
    dataset: "form",
    body: `
    <div class="plugin-stage-list mw-stage-list mw-stage-tree" data-form="directory">
      ${renderPageHead({ directory: true, title: uiText.text("form.directory.name"), countAttrs: { "data-form-list-count": true },
        actions: renderButton({ label: uiText.text("form.action.new"), icon: "plus", variant: "primary", attrs: { "data-form-new": "" } }), more: { id: "form-page-more", help: true } })}
      <p class="mw-alert mw-alert--danger" role="alert" data-form-open-error hidden></p>
      <div class="mw-empty" data-form-empty hidden>
        <span class="mw-empty__mark">${stageIcon("clipboard")}</span>
        <strong>${uiText("form.empty.title")}</strong>
        <p>${uiText("form.empty.hint")}</p>
        <p data-placement-target></p>
      </div>
      <p class="mw-placement-line" data-placement-target></p>
      <div data-form-rows></div>
      <button type="button" class="mw-btn mw-btn--secondary mw-btn--sm" data-form-more hidden>${uiText("form.list.more")}</button>
    </div>
    <div class="plugin-stage-workspace" data-form-stage-workspace hidden>
      <div class="plugin-stage-detail-bar">
        <button class="plugin-stage-back" type="button" data-form-back aria-label="${uiText("form.editor.back")}">${stageIcon("chevron-right")}<span>${uiText("form.editor.list")}</span></button>
        <div class="mw-toggle-group form-tabs mw-stage-tabs" data-slot="toggle-group" data-view-switch role="tablist" aria-label="${uiText("form.tab.label")}">
          <button class="mw-toggle is-current" type="button" role="tab" aria-selected="true" data-form-tab="editor" aria-label="${edit}">${edit}</button>
          <button class="mw-toggle" type="button" role="tab" aria-selected="false" data-form-tab="preview" aria-label="${preview}" title="${uiText("form.try.hint")}">${preview}</button>
          <button class="mw-toggle" type="button" role="tab" aria-selected="false" data-form-tab="results" aria-label="${results}">${results}</button>
        </div>
        <div class="form-tools">
          <span data-form-progress role="status"></span>
          <button class="mw-btn mw-btn--primary" type="button" data-form-publish title="${uiText("form.collect.hint")}">${uiText("form.collect.start")}</button>
          <button class="mw-btn mw-btn--primary" type="button" data-form-fill hidden aria-label="${uiText("form.fill.open")}" title="${uiText("form.fill.open-hint")}">${stageIcon("maximize")}<span>${uiText("form.fill.open")}</span><span>${uiText("form.fill.title")}</span></button>
          <details class="plugin-stage-more">
            <summary class="mw-btn mw-btn--ghost mw-btn--icon-only" aria-label="${uiText("form.more.aria")}" title="${uiText("form.more.aria")}">${stageIcon("more")}</summary>
            <div class="plugin-stage-more-actions">
              <span data-placement-slot data-placement-saved="off"></span>
              <button class="mw-btn mw-btn--ghost" type="button" data-form-import>${uiText("form.import.action")}</button>
              <button class="mw-btn mw-btn--ghost" type="button" data-form-export-csv hidden>${uiText("form.export.csv-button")}</button>
              <button class="mw-btn mw-btn--ghost" type="button" data-form-export-fill>${uiText("form.export.fill-file")}</button>
              <button class="mw-btn mw-btn--ghost" type="button" data-form-artifact data-form-artifact-bar title="${uiText("form.fixed.hint")}">${uiText("form.fixed.save")}</button>
              <button class="mw-btn mw-btn--ghost" type="button" data-form-reload>${uiText("form.action.reload")}</button>
              <button class="mw-btn mw-btn--ghost" type="button" data-form-close hidden>${uiText("form.collect.stop")}</button>
              <button class="mw-btn mw-btn--ghost" type="button" data-form-delete data-stage-danger>${uiText("form.action.delete")}</button>
            </div>
          </details>
        </div>
        <button class="mw-btn mw-btn--ghost mw-btn--sm" type="button" data-form-delete data-stage-discard-new>${uiText("form.action.discard-new")}</button>
      </div>
      <p class="form-status-note" data-form-note role="status" aria-live="polite" hidden></p>
      <input type="file" data-form-import-files accept=".json,application/json" multiple hidden>
      <div class="form-workspace" data-form-pane="editor" data-form-kept data-draft-kept>
        <div class="form-identity">
          <textarea class="mw-textarea form-title" rows="1" data-fit data-form-title autocomplete="off" aria-label="${uiText("form.field.title")}" placeholder="${uiText("form.untitled")}"></textarea>
          <textarea class="mw-textarea form-description" rows="1" data-fit data-form-description aria-label="${uiText("form.field.description")}" placeholder="${uiText("form.field.description-placeholder")}"></textarea>
          <div class="form-facts">
            <span class="form-collect-state" data-form-collect-state hidden></span>
            <span data-form-question-count></span>
            <span data-form-editor-status role="status" aria-live="polite"></span>
          </div>
        </div>
        <div data-form-questions></div>
        <div class="form-add-row" data-form-add-row>
          <details class="plugin-stage-more">
            <summary class="mw-btn mw-btn--link">${stageIcon("plus")}${uiText("form.question.add")}</summary>
            <div class="plugin-stage-more-actions" role="group" aria-label="${uiText("form.question.add-type")}">
              ${addType("text", uiText.text("form.type.text"))}
              ${addType("singleChoice", uiText.text("form.type.single"))}
              ${addType("multiChoice", uiText.text("form.type.multi"))}
              ${addType("dropdown", uiText.text("form.type.dropdown"))}
              ${addType("rating", uiText.text("form.type.rating"))}
              ${addType("date", uiText.text("form.type.date"))}
            </div>
          </details>
          <button type="button" class="mw-btn mw-btn--link" data-form-assist-toggle aria-expanded="false" aria-controls="form-assist">${stageIcon("sparkles")}${uiText("form.ai.draft")}</button>
        </div>
        <section id="form-assist" class="form-assist" data-form-assist hidden>
          <div class="form-prompt">
            <label class="form-field">${uiText("form.ai.prompt-label")}<textarea class="mw-textarea" rows="1" data-fit data-form-ai-prompt autocomplete="off" placeholder="${uiText("form.ai.prompt-placeholder")}"></textarea></label>
            <button class="mw-btn mw-btn--secondary" type="button" data-form-generate>${uiText("form.ai.add-this")}</button>
            <button class="mw-btn mw-btn--secondary" type="button" data-form-generate-ai disabled>${stageIcon("sparkles")}<span>${uiText("form.ai.draft")}</span></button>
          </div>
          <div class="form-draft-ask" data-form-draft-ask hidden></div>
          <p class="form-assist-reason" data-form-ai-reason></p>
        </section>
      </div>
      <form class="form-workspace" data-form-pane="preview" hidden>
        <div class="form-identity">
          <h1 data-form-preview-title></h1>
          <p class="form-description" data-form-preview-description></p>
          <p class="form-facts">${uiText("form.try.hint")}</p>
        </div>
        <div data-form-preview></div>
        <div class="form-actions">
          <button class="mw-btn mw-btn--primary" type="submit" data-form-submit>${stageIcon("check")}${uiText("form.try.submit")}</button>
        </div>
      </form>
      <div class="form-workspace" data-form-pane="results" hidden>
        <div class="form-identity">
          <h1 data-form-editor-title>${uiText("form.page.title")}</h1>
          <div class="form-facts">
            <strong data-form-result-summary></strong>
            <span data-form-sources></span>
            <button class="mw-btn mw-btn--secondary mw-btn--sm" type="button" data-form-results-retry hidden>${uiText("form.result.retry")}</button>
          </div>
          <div class="form-facts" data-form-table-summary hidden>
            ${stageIcon("grid")}<span data-form-linked-table></span><span data-form-table-progress></span><span data-form-appending>${uiText("form.table.appending")}</span>
          </div>
        </div>
        <p class="form-status-note is-error" data-form-results-error role="alert" hidden></p>
        <div class="form-results-head">
          <div class="mw-toggle-group" data-view-switch data-form-result-each role="group" aria-label="${results}" hidden>
            <button class="mw-toggle is-current" type="button" data-form-report="stats" aria-pressed="true">${uiText("form.result.stats")}</button>
            <button class="mw-toggle" type="button" data-form-report="each" aria-pressed="false">${uiText("form.result.each")}</button>
          </div>
          <button type="button" class="mw-btn mw-btn--secondary mw-btn--sm" data-form-table-toggle aria-controls="form-table" aria-expanded="false" hidden>${stageIcon("grid")}<span data-form-table-label>${uiText("form.table.title")}</span></button>
        </div>
        <section class="form-table" id="form-table" data-form-table hidden>
          <div class="form-table-row">
            <label>${uiText("form.table.target")}<select class="mw-select" data-form-table-target></select></label>
            <button class="mw-btn mw-btn--secondary" type="button" data-form-table-new hidden>${uiText("form.table.make")}</button>
            <label class="form-table-automatic" hidden><span class="mw-switch" data-slot="switch"><input type="checkbox" role="switch" data-form-table-automatic><span class="mw-switch__track" aria-hidden="true"></span></span><span>${uiText("form.table.automatic")}</span></label>
          </div>
          <div class="form-table-row"><p role="status" data-form-table-state></p><button class="mw-btn mw-btn--secondary mw-btn--sm" type="button" data-form-table-fill hidden></button></div>
        </section>
        <p class="form-results-empty" data-form-result-empty hidden>${uiText("form.result.empty-hint")}</p>
        <div class="form-result-stats" data-form-result-stats></div>
        <div class="form-result-details" data-form-individual hidden>
          <div class="form-pager">
            ${renderButton({ label: uiText.text("form.result.prev"), icon: "chevron-left", iconOnly: true, variant: "ghost", attrs: { "data-form-previous": "" } })}
            <span data-form-position role="status"></span>
            ${renderButton({ label: uiText.text("form.result.next"), icon: "chevron-right", iconOnly: true, variant: "ghost", attrs: { "data-form-next": "" } })}
            <span data-form-submitted></span>
          </div>
          <div data-form-result-list></div>
        </div>
        <button type="button" class="mw-btn mw-btn--secondary mw-btn--sm" data-form-results-more hidden>${uiText("form.list.more")}</button>
      </div>
    </div>
    <dialog class="mw-dialog creative-confirm" data-form-confirm>
      <form class="creative-confirm-form" method="dialog">
        <p data-confirm-text></p>
        <div class="creative-confirm-actions">
          <button class="mw-btn mw-btn--ghost" value="cancel">${uiText("form.dialog.cancel")}</button>
          <button class="mw-btn mw-btn--danger" value="ok" data-confirm-ok>${uiText("form.action.delete")}</button>
        </div>
      </form>
    </dialog>
  ` });
}

/** Answers typed in the preview: remembered as unsent, and a required-field note goes once nothing required is empty. */
const markAnswersChanged = (page: FormPage) => {
  if (!page.trial) return;
  markTrial(page);
  const answers = collectAnswers(page.previewEl);
  answerProgress(page.one("[data-form-progress]")!, answers);
  if (page.noteScope === "required" && !missingRequired(page.trial.questions, answers)) showNote(page, "", false);
};

const listen = (page: FormPage) => {
  const { bench, host } = page;
  const { signal } = host.scope;
  bench.addEventListener("click", (event) => void onClick(page, event));
  bench.addEventListener("input", (event) => {
    const target = event.target as Element;
    if (target.closest("[data-form-pane=preview]")) { markAnswersChanged(page); return; }
    if (target.closest("[data-form-ai-prompt]")) return;
    clearCopyMark(target.closest<HTMLElement>("[data-form-question]"));
    if (target.closest("[data-form-title], [data-form-description], [data-form-question]")) queueSave(page);
  });
  bench.addEventListener("change", (event) => {
    const target = event.target as HTMLSelectElement;
    if (target.closest("[data-form-pane=preview]")) { markAnswersChanged(page); return; }
    clearCopyMark(target.closest<HTMLElement>("[data-form-question]"));
    if (target.closest("[data-form-question]")) queueSave(page);
    if (target.matches("[data-question-type]")) {
      const row = target.closest("[data-form-question]")!;
      const existing = [...row.querySelectorAll<HTMLInputElement>("[data-option-label]")].map((input) => ({
        id: input.dataset.optionId || "", label: input.value,
      }));
      fillOptions(page, row, target.value, existing.length ? existing : undefined);
    }
  });
  page.previewForm.addEventListener("submit", (event) => { event.preventDefault(); void submitPreview(page); });
  page.importInput?.addEventListener("change", () => void importAnswers(page, page.importInput!));
  host.scope.own(() => { clearTimeout(page.saveTimer); page.autosave?.dispose(); page.draft?.dispose(); });
  if (host.onRefresh) host.scope.own(host.onRefresh(event => refreshForm(page, event)));
  bench.addEventListener("molis-work:select-item", event => {
    const detail = (event as CustomEvent<{ itemId?: string | null; panel?: string; intent?: string; quiet?: boolean }>).detail;
    if (!detail) return;
    const panel = detail.panel === "preview" || detail.panel === "results" || detail.panel === "editor" ? detail.panel : undefined;
    const id = detail.itemId ?? (panel ? page.sel?.id : detail.itemId);
    if (id === undefined) return;
    page.work.unchoose();
    if (id === null) {
      if ("directory" in detail) void page.work.inTurn(() => backToList(page)).catch(error => showFailure(page, error));
      else if (page.sel && !hasUnsaved(page) && !page.savePromise) closeEditor(page);
      return;
    }
    if (typeof id !== "string" || !id) return;
    event.preventDefault();
    if (page.sel?.id === id && (!panel || page.tab === panel)) return;
    void page.work.choose(current => selectForm(page, id, panel ?? "editor", AbortSignal.any([signal, current]))).catch((error: unknown) => {
      if (signal.aborted) return;
      if (!(detail.quiet || detail.intent === "restore") || statusOf(error) !== 404) showFailure(page, error);
    });
  }, { signal });
  window.addEventListener("molis:placement-flush", (event) => {
    const detail = (event as CustomEvent<{ mode?: string; object?: { kind?: string; id?: string }; settle?: Promise<unknown>[] }>).detail;
    if (detail?.mode === "move" && detail.object?.kind === "form" && page.sel?.id === detail.object.id) detail.settle?.push(save(page));
  }, { signal });
  document.addEventListener("molis-work:model-ready", () => {
    void host.actionAvailability({ capability_id: "form.questions.draft" }).then(ai => {
      if (!signal.aborted) paintModel(page, ai.available, ai.available ? null : ai.reason);
    }).catch((error: unknown) => { if (!signal.aborted) showFailure(page, error); });
  }, { signal });
  window.addEventListener("beforeunload", (event) => {
    if (page.sel && hasUnsaved(page)) { event.preventDefault(); event.returnValue = ""; }
  }, { signal });
  saveOnDraftFlush(document, () => page.sel ? save(page) : null, signal);
};

/**
 * The Forms page in the workbench: the list of forms, the editor, the preview, the results and the full-screen fill page.
 */
export function formClient(host: FormClientHost): void {
  host.bindDirectoryPage?.({ capability_id: "form.directory.list", title: globalThis.t.text("form.directory.name"), nativeList: true });
  const { root: bench } = host;
  mountFormWorkbench(bench);
  const request = formRequest(host);
  const page = formPage(host, request, bench, formList);
  page.draft = formDraft({ host, request, ask: page.one("[data-form-draft-ask]")!, prompt: page.aiPrompt,
    button: page.one<HTMLButtonElement>("[data-form-generate-ai]")!, form: () => page.sel, available: () => page.aiAvailable, done: (record, prompt) => generated(page, record, prompt),
    note: (text, isError) => draftNote(page, text, isError), failure: (error, steps) => showFailure(page, error, { steps, scope: "draft" }),
    reread: () => rereadForm(page) });
  page.tables = createTableLink(page);
  listen(page);
  void loadList(page).catch((error: unknown) => { if (host.scope.alive && !isAbort(error)) listFailed(page, error); });
}
