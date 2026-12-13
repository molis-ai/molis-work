import { itemsForSave } from "@molis-ai/molis-work-plugin-sdk/merge";
import { remember } from "./list.js";
import type { FormAnswer, FormPage } from "./page.js";
import { applySavedQuestions, editedQuestions, questionsFromDom } from "./questions.js";
import { paintStatus, showNote } from "./status.js";
import type { FormFailure } from "./types.js";

const uiText = globalThis.t;

/** Saving the editor: every edit bumps a revision; one save at a time sends the newest, until the Host has them all. */
const draftFromDom = (page: FormPage) => ({ title: page.titleInput.value, description: page.descriptionInput.value, questions: questionsFromDom(page) });

const drain = async (page: FormPage) => {
  if (page.saveError) throw page.saveError;
  while (page.sel && page.savedRevision < page.editRev) {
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
      page.savedRevision = revision;
      applySavedQuestions(page, edits.questions, read.version, payload.form);
      // Another writer's title or description reaches the page when the person has not touched that field since the read.
      if (page.titleInput.value === read.title) page.titleInput.value = payload.form.title;
      if (page.descriptionInput.value === read.description) page.descriptionInput.value = payload.form.description;
      // The Host's record, so the next save says what changed since it; edits made while this one was in flight are still on the page.
      remember(page, payload.form, false);
      if (page.noteScope === "save") showNote(page, "", false);
    } catch (error) {
      page.saveError = error as FormFailure;
      throw error;
    }
  }
  return page.sel;
};

export const save = (page: FormPage) => {
  clearTimeout(page.saveTimer);
  if (page.savePromise) return page.savePromise;
  page.savePromise = drain(page).finally(() => {
    page.savePromise = null;
    if (page.sel) paintStatus(page, page.sel);
  });
  if (page.sel) paintStatus(page, page.sel);
  return page.savePromise;
};

export const queueSave = (page: FormPage) => {
  if (page.saveError && ["form.invalid", "actions.input_invalid"].includes(page.saveError.code ?? "")) page.saveError = null;
  page.editRev += 1;
  if (page.sel) paintStatus(page, page.sel);
  clearTimeout(page.saveTimer);
  if (!page.saveError) page.saveTimer = setTimeout(() => { void save(page).catch((error: Error) => showNote(page, error.message || uiText.text("form.save.failed"), true, "save")); }, 400);
};
