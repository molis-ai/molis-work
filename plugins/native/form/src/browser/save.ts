import { itemsForSave } from "@molis-ai/molis-work-plugin-sdk/merge";
import { followSave } from "@molis-ai/molis-work-plugin-sdk/page-work";
import { loadResults } from "./results.js";
import { fillEditor, loadList, remember } from "./list.js";
import { type FormAnswer, type FormPage, hasUnsaved } from "./page.js";
import { applySavedQuestions, editedQuestions, questionsFromDom } from "./questions.js";
import type { FormRecord } from "../contract.js";
import { ask, paintStatus, showFailure, showNote } from "./status.js";
import type { FormFailure } from "./types.js";

const uiText = globalThis.t;

/**
 * Brings a newer form into the open editor in place: what came from elsewhere appears, what the person typed stays, and the field they
 * are in keeps its caret. `read` is the form the page stood on when it asked, `sent` the questions the Host then held (a save's own).
 */
export const bringIn = (page: FormPage, read: FormRecord, form: FormRecord, sent: Parameters<typeof applySavedQuestions>[1] = read.questions) => {
  applySavedQuestions(page, sent, read.version, form);
  // Another writer's title or description reaches the page when the person has not touched that field since the read.
  if (unchangedLines(read.title, page.titleInput.value) === read.title) page.titleInput.value = form.title;
  if (unchangedLines(read.description, page.descriptionInput.value) === read.description) { page.descriptionInput.value = form.description; window.molisFit?.(page.descriptionInput); }
  // The Host's record, so the next save says what changed since it; edits made meanwhile are still on the page. An answer that comes
  // after a later write's (starting collection while a save is out) holds nothing that later one does not.
  if (form.version >= page.sel!.version) remember(page, form, false);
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
  const id = page.sel.id, edits = page.editRev;
  const payload = await page.request<FormAnswer>("GET", "/" + encodeURIComponent(id));
  // Typed on, or moved to another form, while it was being read: that stays.
  if (page.sel?.id !== id || page.editRev !== edits || page.editorSeq !== seq) return false;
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

const unchangedLines = (before: string, value: string) => before.replace(/\r\n?/gu, "\n") === value ? before : value;

/** Saving the editor: every edit bumps a revision; one save at a time sends the newest, until the Host has them all. */
const draftFromDom = (page: FormPage, read: FormAnswer["form"]) => ({
  title: unchangedLines(read.title, page.titleInput.value),
  description: unchangedLines(read.description, page.descriptionInput.value),
  questions: questionsFromDom(page),
});

const drain = async (page: FormPage) => {
  if (page.saveError) throw page.saveError;
  const seq = page.editorSeq;
  while (page.sel && page.savedRevision < page.editRev) {
    if (page.editorSeq !== seq) return null;
    const revision = page.editRev;
    const read = page.sel, edits = draftFromDom(page, read);
    try {
      // Sent with the version this page read and the questions changed since: what another writer added or changed meanwhile
      // stays. The title and description go only when the person changed them, so a page that read earlier does not put back
      // what another writer changed since.
      const edited = editedQuestions(read.questions, edits.questions);
      const payload = await page.request<FormAnswer>("POST", "/" + encodeURIComponent(read.id), {
        ...(edits.title !== read.title ? { title: edits.title } : {}),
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

/** One save at a time: a press that needs the editor stored waits for the one already going out. */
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
  // The save line follows this same save; with nothing to store it stays silent.
  if (waiting) void page.autosave?.flush();
  return run;
};

/** The save line beside the title, for the form now open. 「重试」 on it sends the same edits again. */
export const watchSave = (page: FormPage) => {
  page.autosave?.dispose();
  page.autosave = followSave(page.statusEl, {
    words: { unsaved: uiText.text("form.save.unsaved"), saving: uiText.text("form.save.saving"), saved: uiText.text("form.save.saved"),
      failed: uiText.text("form.save.failed"), retry: uiText.text("form.save.retry") },
    save: () => store(page),
    retry: () => {
      page.saveError = null;
      void save(page).catch((error: unknown) => showSaveFailure(page, error));
    },
  });
};

export const queueSave = (page: FormPage) => {
  const seq = page.editorSeq;
  // Any fresh edit clears a previous save failure (413, transient network error, conflict) so the editor never deadlocks.
  if (page.saveError) page.saveError = null;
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
