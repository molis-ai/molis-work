import type { ArtifactReference } from "@molis-ai/molis-work-contracts/modules/artifacts";
import { isAbort, statusOf } from "@molis-ai/molis-work-plugin-sdk/browser";
import type { FormQuestionType } from "../contract.js";
import type { Reflow } from "@molis-ai/molis-work-plugin-sdk/page-globals";
import { renderPreview } from "./fields.js";
import { openFillPage } from "./fill-page.js";
import { closeEditor, fillEditor, loadList } from "./list.js";
import { type FormAnswer, type FormPage } from "./page.js";
import { addOptionRow, renderQuestion, usesOptions } from "./questions.js";
import { loadResults } from "./results.js";
import { bringIn, queueSave, rereadForm, save, showSaveFailure } from "./save.js";
import { ask, placed, setTab, showFailure, showNote } from "./status.js";
import type { FormFailure } from "./types.js";

const uiText = globalThis.t;

type FormFile = { filename: string; content: string; count: number };

/** Neighbours ease to their new places when a question or an option moves or goes (the page's `molisReflow`, VUX-16/21). */
const reflow: Reflow = (list, change) => (window.molisReflow ? window.molisReflow(list, change) : change());
type Versioned = FormAnswer & { artifact: ArtifactReference; ordinal: number };

/** What was just added washes once, so the eye finds it. */
const land = (node: Element | null) => { if (node) window.molisCraft?.land(node); };

/**
 * The page's buttons. Each command says which clicked element it answers (`find`, given the click target and the button);
 * the first one that answers runs. A command answers only when it can act (most need an open form). Commands that write or open
 * something run in turn (`page.work`); `here` ones only change what is on the page and run at once, and a `beside` one can take long
 * (a model's answer) and holds nothing else up. One pressed on a form that has been left by its turn is dropped, unless it opens,
 * starts or leaves one itself (`anywhere`).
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
const path = (id: string, tail = "") => "/" + encodeURIComponent(id) + tail;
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
  if (saveFailed) {
    return ask(page, uiText.text("form.dialog.discard-confirm"), uiText.text("form.dialog.discard"));
  }
  return !page.dirty || await ask(page, uiText.text("form.dialog.leave-confirm"), uiText.text("form.dialog.discard"));
};

const reload: Command = {
  find: (page, _target, button) => page.sel ? button.closest<HTMLElement>("[data-form-reload]") : null,
  async run(page) { await rereadForm(page); },
};

const create: Command = {
  anywhere: true,
  unchoose: true,
  find: on("[data-form-new]", false),
  async run(page) {
    page.work.unchoose();
    if (!await leaveEditing(page)) return;
    const left = page.editRev;
    const payload = await page.request<FormAnswer>("POST", "", {});
    await loadList(page);
    // Typed on in the form still open while the new one was made: that is stored before it gives way.
    if (page.editRev !== left && !await leaveEditing(page)) return;
    setTab(page, "editor");
    fillEditor(page, payload.form);
    placed({ verb: "created", title: payload.form.title || uiText.text("form.untitled"), object: { kind: "form", id: payload.form.id } });
  },
};

const version: Command = {
  find: on("[data-form-artifact]", false),
  async run(page, found) {
    const id = found.dataset.formArtifact || (page.sel && page.sel.id);
    if (!id) return;
    if (page.sel && page.sel.id === id) await save(page);
    let payload: Versioned;
    try {
      payload = await page.request<Versioned>("POST", path(id, "/promote"), {});
    } catch (error) {
      // A lost reply can follow a successful commit. Refresh the directory without replacing any editor input.
      await loadList(page).catch(() => {});
      throw error;
    }
    if (page.host.scope.signal.aborted) return;
    if (page.noteScope === "publication") showNote(page, "", false);
    placed({ verb: "versioned", title: payload.form.title || uiText.text("form.untitled"), object: { kind: "form", id: payload.form.id }, artifact: payload.artifact,
      note: uiText.text("form.fixed.done-note", { version: payload.ordinal }) });
    await loadList(page);
  },
};

export const selectForm = async (page: FormPage, id: string, panel = "editor", signal = page.host.scope.signal) => {
  if (page.sel?.id === id) {
    if (!await leaveEditing(page) || signal.aborted || page.tab === panel) return;
    page.dirty = false;
    setTab(page, panel);
    if (panel === "preview") renderPreview(page, page.sel);
  } else {
    const payload = await page.request<FormAnswer>("GET", path(id), undefined, signal).catch((error: unknown) => {
      if (!signal.aborted && (statusOf(error) === 403 || statusOf(error) === 404))
        page.bench.dispatchEvent(new CustomEvent("molis-work:item-unreadable", { bubbles: true, detail: { itemId: id } }));
      throw error;
    });
    // The form now open stays editable while the other one is read, so it is left (and stored) only once that one is here.
    if (signal.aborted || !await leaveEditing(page) || signal.aborted) return;
    setTab(page, panel);
    fillEditor(page, payload.form);
  }
  if (panel === "results") await loadResults(page, false, signal);
};

const back: Command = {
  anywhere: true,
  unchoose: true,
  find: on("[data-form-back]", false),
  async run(page) {
    page.work.unchoose();
    if (!await leaveEditing(page)) return;
    closeEditor(page);
    await loadList(page);
  },
};

const switchTab: Command = {
  find: on("[data-form-tab]"),
  run: (page, found) => {
    const panel = found.dataset.formTab!;
    if (panel !== page.tab) return selectForm(page, open(page).id, panel);
  },
};

const addQuestion: Command = {
  when: "here",
  find: on("[data-form-add-question]"),
  run(page, found) {
    // A type chip adds that type and remembers it; the plain button adds the last type used.
    const type = (found.dataset.formAddQuestion || page.typeSelect?.value || "text") as FormQuestionType;
    if (page.typeSelect) page.typeSelect.value = type;
    const row = renderQuestion(page, {
      id: "q-" + crypto.randomUUID(),
      type,
      title: "",
      required: false,
      ...(usesOptions(type) ? { options: [{ label: "" }, { label: "" }] } : {}),
    });
    page.questionsEl.append(row);
    land(row);
    row.querySelector<HTMLElement>("[data-question-title]")?.focus();
    queueSave(page);
  },
};

const addOption: Command = {
  when: "here",
  find: on("[data-option-add]", false),
  run(page, _found, target) {
    const listEl = target.closest("[data-form-question]")!.querySelector<HTMLElement>("[data-question-options] > div")!;
    addOptionRow(page, listEl, { label: "" });
    land(listEl.lastElementChild);
    listEl.lastElementChild?.querySelector<HTMLElement>("[data-option-label]")?.focus();
    queueSave(page);
  },
};

const removeOption: Command = {
  when: "here",
  find: on("[data-option-remove]", false),
  run(page, _found, target) { const row = target.closest(".form-option-row")!; reflow(row.parentElement!, () => row.remove()); queueSave(page); },
};

const moveQuestion: Command = {
  when: "here",
  find: on("[data-question-move]", false),
  run(page, found) {
    const { questionsEl } = page;
    const rowEl = found.closest("[data-form-question]")!;
    const delta = Number(found.dataset.questionMove);
    const siblings = [...questionsEl.children];
    const next = siblings.indexOf(rowEl) + delta;
    if (next < 0 || next >= siblings.length) return;
    reflow(questionsEl, () => {
      if (delta < 0) questionsEl.insertBefore(rowEl, siblings[next]!);
      else questionsEl.insertBefore(siblings[next]!, rowEl);
    });
    found.focus();
    queueSave(page);
  },
};

const removeQuestion: Command = {
  when: "here",
  find: on("[data-question-remove]", false),
  run(page, _found, target) { const row = target.closest("[data-form-question]")!; reflow(page.questionsEl, () => row.remove()); queueSave(page); },
};

const draftWithModel: Command = {
  when: "beside",
  find: on("[data-form-generate-ai]"),
  async run(page) { await save(page); await page.draft!.start(); },
};

const generate: Command = {
  find: on("[data-form-generate]"),
  async run(page) {
    await save(page);
    const sel = open(page);
    const prompt = page.aiPrompt.value;
    const payload = await page.request<FormAnswer>("POST", path(sel.id, "/generate-questions"), { prompt });
    await generated(page, payload.form, prompt);
  },
};

/**
 * New questions were added to the form, by the model or from the person's own words: they appear at the end of the editor, and what was
 * typed meanwhile stays. The form may no longer be the one open; its list row is then all that changes.
 */
export const generated = async (page: FormPage, record: FormAnswer["form"], prompt: string) => {
  if (page.aiPrompt.value === prompt) page.aiPrompt.value = "";
  if (page.sel?.id === record.id) {
    // Edits made while the questions were being written go first. The Host keeps both, so that save can already bring the questions.
    if (page.savePromise || page.editRev > page.savedRevision) await save(page).catch((error: unknown) => showSaveFailure(page, error));
    const read = page.sel, shown = new Set(page.questionsEl.children);
    if (read?.id === record.id && record.version > read.version) bringIn(page, read, record);
    if (read?.id === record.id) [...page.questionsEl.children].filter(row => !shown.has(row)).forEach(land);
  }
  await loadList(page);
};

const publish: Command = {
  find: on("[data-form-publish]"),
  async run(page) {
    await save(page);
    const sel = open(page);
    if (!(sel.questions || []).length) { showNote(page, uiText.text("form.note.no-questions-collect"), true); return; }
    const payload = await page.request<FormAnswer>("POST", path(sel.id, "/publish"), {});
    if (page.sel?.id !== sel.id) return loadList(page);
    bringIn(page, sel, payload.form);
    const state = page.one("[data-form-collect-state]");
    if (state && sel.status === "draft") window.molisCraft?.celebrate(state);
    // 「开始收集」 gave its place to 「打开填写页」: the focus goes to what took it.
    if (document.activeElement === document.body) page.one("[data-form-fill]")?.focus({ preventScroll: true });
    await loadList(page);
    showNote(page, uiText.text("form.note.collecting"), false);
  },
};

const stopCollecting: Command = {
  find: on("[data-form-close]"),
  async run(page) {
    await save(page);
    const sel = open(page);
    const payload = await page.request<FormAnswer>("POST", path(sel.id, "/close"), {});
    if (page.sel?.id !== sel.id) return loadList(page);
    bringIn(page, sel, payload.form);
    await loadList(page);
    showNote(page, uiText.text("form.note.stopped"), false);
  },
};

const fill: Command = {
  find: on("[data-form-fill]"),
  async run(page) { await save(page); openFillPage(page, open(page)); },
};

/** An export: store the editor, save the form's file on this computer and say what it is. */
const exportFile = async (page: FormPage, tail: string, type: string, format: (file: FormFile) => string) => {
  await save(page);
  const sel = open(page);
  const file = await page.request<FormFile>("GET", path(sel.id, tail));
  await page.host.download(new Blob([file.content], { type }), file.filename);
  placed({ verb: "exported", title: sel.title || uiText.text("form.untitled"), file: { name: file.filename, format: format(file) } });
};

const exportFill: Command = {
  find: on("[data-form-export-fill]"),
  run: (page) => exportFile(page, "/fill-page", "text/html;charset=utf-8",
    () => uiText.text("form.export.fill-file-format")),
};

const exportCsv: Command = {
  find: on("[data-form-export-csv]"),
  run: (page) => exportFile(page, "/results.csv", "text/csv;charset=utf-8",
    (table) => uiText.text("form.export.csv-format", { count: table.count })),
};

const importFiles: Command = {
  when: "here",
  find: (page, target) => page.sel && page.importInput ? target.closest<HTMLElement>("[data-form-import]") : null,
  run(page) { page.importInput!.value = ""; page.importInput!.click(); },
};

const toDataset: Command = {
  find: on("[data-form-to-dataset]"),
  async run(page) {
    await save(page);
    const sel = open(page);
    const table = await page.request<FormFile>("GET", path(sel.id, "/results.csv?dataset=true"));
    if (!table.count) { showNote(page, uiText.text("form.note.no-responses-dataset"), true); return; }
    const displayTitle = sel.title || uiText.text("form.untitled");
    window.dispatchEvent(new CustomEvent("molis:placement-convert", { detail: { source: { kind: "form", id: sel.id }, station: "dataset",
      title: displayTitle + " · " + uiText.text("form.result.response-word"), payload: { title: displayTitle + " · " + uiText.text("form.result.response-word"), body: table.content },
      note: uiText.text("form.note.dataset-made", { count: table.count }) } }));
  },
};

const remove: Command = {
  find: on("[data-form-delete]"),
  async run(page) {
    const seq = page.editorSeq, id = page.sel?.id;
    if (!id) return;
    const same = () => seq === page.editorSeq && page.sel?.id === id;
    if (!await ask(page, uiText.text("form.dialog.delete-confirm", { title: page.titleInput.value || uiText.text("form.untitled") }), uiText.text("form.action.delete"), async () => {
      if (!same()) return;
      clearTimeout(page.saveTimer);
      if (page.savePromise) await page.savePromise.catch(() => {});
      if (!same()) return;
      await page.request("POST", path(open(page).id, "/delete"), {});
    })) return;
    if (same()) closeEditor(page);
    await loadList(page);
  },
};

const COMMANDS: readonly Command[] = [reload, create, version, back,
  { anywhere: true, find: on("[data-form-more]", false), run: page => loadList(page, true) },
  { find: on("[data-form-results-more]"), run: page => loadResults(page, true) }, switchTab, addQuestion, addOption, removeOption, moveQuestion,
  removeQuestion, draftWithModel, generate, publish, stopCollecting, fill, exportFill, exportCsv, importFiles, toDataset, remove];

/** A click on the page: the first command that answers runs; a failure is said in the note. */
export const onClick = async (page: FormPage, event: MouseEvent) => {
  const target = event.target as Element;
  const button = target.closest("button");
  if (!button || button.type === "submit" || button.closest("dialog") || button.matches("[data-molis-failure-step], [data-molis-call-id]") || button.disabled) return;
  const row = target.closest<HTMLElement>("[data-form-id]");
  const command = row ? null : COMMANDS.find(one => one.find(page, target, button));
  if (!row && !command) return;
  // A pressed menu item has been answered: its menu closes and the focus goes back to the menu's own button.
  const menu = button.closest<HTMLDetailsElement>(".plugin-stage-more");
  if (menu?.open) { menu.open = false; menu.querySelector("summary")?.focus(); }
  try {
    if (row) {
      await page.work.choose(current => selectForm(page, row.dataset.formId!, "editor", AbortSignal.any([page.host.scope.signal, current])));
      return;
    }
    if (command!.unchoose) page.work.unchoose();
    // Asked again when its turn comes: by then the form can have been closed, or another opened.
    const pressedOn = page.sel?.id;
    const run = async () => {
      const found = command!.anywhere || page.sel?.id === pressedOn ? command!.find(page, target, button) : null;
      if (found) await command!.run(page, found, target);
    };
    await (command!.when === "here" ? run() : page.work.press(button, () => command!.when === "beside" ? page.work.track(run) : page.work.inTurn(run)));
  } catch (error) {
    const failure = error as FormFailure;
    if (failure.code === "form.conflict") page.saveError = failure;
    if (page.saveError) showSaveFailure(page, error);
    else showFailure(page, error, { scope: button.matches("[data-form-artifact]") ? "publication" : "" });
  }
};
