import { itemsForSave } from "@molis-ai/molis-work-plugin-sdk/merge";
import { loadResults } from "./results.js";
import { fillEditor, loadList, remember } from "./list.js";
import { type FormAnswer, type FormPage, hasUnsaved } from "./page.js";
import { applySavedQuestions, editedQuestions, questionsFromDom } from "./questions.js";
import { ask, paintStatus, setBusy, showFailure, showNote } from "./status.js";
import type { FormFailure } from "./types.js";

const uiText = globalThis.t;

/**
 * Reads the open form again, asking first when there are edits not saved; false when the person kept their edits instead. Also how
 * a write whose outcome is not known is checked.
 */
export const rereadForm = async (page: FormPage): Promise<boolean> => {
  clearTimeout(page.saveTimer);
  if (page.savePromise) await page.savePromise.catch(() => {});
  if (hasUnsaved(page) && !await ask(page, uiText.text("form.dialog.reload-confirm"), uiText.text("form.action.reload"))) return false;
  const payload = await page.request<FormAnswer>("GET", "/" + encodeURIComponent(page.sel!.id));
  fillEditor(page, payload.form);
  await loadList(page);
  if (page.tab === "results") await loadResults(page);
  return true;
};

export const showSaveFailure = (page: FormPage, error: unknown) => {
  const seq = page.editorSeq;
  showFailure(page, error, { scope: "save", fallback: uiText.text("form.save.failed"), steps: {
    check_result: () => {
      if (page.busy || !page.sel || page.editorSeq !== seq) return;
      setBusy(page, true);
      void rereadForm(page).catch(next => showFailure(page, next, { scope: "save" })).finally(() => setBusy(page, false));
    },
  } });
};

/** Saving the editor: every edit bumps a revision; one save at a time sends the newest, until the Host has them all. */
const draftFromDom = (page: FormPage) => ({ title: page.titleInput.value, description: page.descriptionInput.value, questions: questionsFromDom(page) });

const drain = async (page: FormPage) => {
  if (page.saveError) throw page.saveError;
  const seq = page.editorSeq;
  while (page.sel && page.savedRevision < page.editRev) {
    if (page.editorSeq !== seq) return null;
    const revision = page.editRev;
    const edits = draftFromDom(page), read = page.sel;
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
      applySavedQuestions(page, edits.questions, read.version, payload.form);
      // Another writer's title or description reaches the page when the person has not touched that field since the read.
      if (page.titleInput.value === read.title) page.titleInput.value = payload.form.title;
      if (page.descriptionInput.value === read.description) page.descriptionInput.value = payload.form.description;
      // The Host's record, so the next save says what changed since it; edits made while this one was in flight are still on the page.
      remember(page, payload.form, false);
      if (page.noteScope === "save") showNote(page, "", false);
    } catch (error) {
      if (page.editorSeq === seq && page.sel?.id === read.id) page.saveError = error as FormFailure;
      throw error;
    }
  }
  return page.editorSeq === seq ? page.sel : null;
};

export const save = (page: FormPage) => {
  clearTimeout(page.saveTimer);
  if (page.savePromise) return page.savePromise;
  const run = drain(page).finally(() => {
    if (page.savePromise === run) page.savePromise = null;
    if (page.sel) paintStatus(page, page.sel);
  });
  page.savePromise = run;
  if (page.sel) paintStatus(page, page.sel);
  return run;
};

export const queueSave = (page: FormPage) => {
  const seq = page.editorSeq;
  // Any fresh edit clears a previous save failure (413, transient network error, conflict) so the editor never deadlocks.
  if (page.saveError) page.saveError = null;
  page.editRev += 1;
  if (page.sel) paintStatus(page, page.sel);
  clearTimeout(page.saveTimer);
  page.saveTimer = setTimeout(() => {
    if (page.editorSeq !== seq) return;
    void save(page).catch((error: Error) => {
      if (page.editorSeq === seq) showSaveFailure(page, error);
    });
  }, 400);
};
