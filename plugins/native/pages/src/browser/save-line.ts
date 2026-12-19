import { followSave } from "@molis-ai/molis-work-plugin-sdk/page-work";
import { saveQuietly } from "./document.js";
import type { PagesPage } from "./page.js";

const uiText = globalThis.t;

/** The save line beside the title, for the document now open. 「重试」 on it sends the same draft again. */
export function watchSave(page: PagesPage) {
  page.autosave?.dispose();
  page.writing = null;
  page.autosave = followSave(page.statusEl, {
    words: { unsaved: uiText.text("pages.status.unsaved"), saving: uiText.text("pages.status.saving"), saved: uiText.text("pages.status.saved"),
      failed: uiText.text("pages.error.save"), retry: uiText.text("pages.action.retry") },
    save: () => page.writing ?? Promise.resolve(),
    retry: () => saveQuietly(page),
  });
}

/** The save line follows this write until it is stored or refused. */
export function followWrite(page: PagesPage, write: Promise<unknown>) {
  page.writing = write;
  void page.autosave?.flush();
}

/** The room takes no edits from here now: the line says so in place of how the last save went. */
export function sayReadOnly(page: PagesPage) {
  unwatchSave(page);
  page.statusEl.className = "mw-status mw-status--plain mw-status--quiet";
  delete page.statusEl.dataset.mwState;
  page.statusEl.textContent = uiText.text("pages.realtime.read-only");
}

export function unwatchSave(page: PagesPage) {
  page.autosave?.dispose();
  page.autosave = null;
  page.writing = null;
}
