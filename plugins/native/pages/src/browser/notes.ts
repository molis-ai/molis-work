import type { UiFailureSteps } from "@molis-ai/molis-work-contracts/platform/ui";
import { fieldText } from "../whole-characters.js";
import { composing, isAbort } from "@molis-ai/molis-work-plugin-sdk/browser";
import { required } from "./dom.js";
import type { PagesPage } from "./page.js";

const uiText = globalThis.t;

/** The line under the editor: what is wrong or pending, or nothing. */
export function showNote(page: PagesPage, text: string, isError?: boolean, externalRevision?: number) {
  const { note } = page;
  if (!note) return;
  delete note.dataset.autosaveFailure;
  if (externalRevision === undefined) delete note.dataset.externalRevision;
  else note.dataset.externalRevision = String(externalRevision);
  // While the open body cannot be shown, clearing other notes leaves this one: the page is read-only for that reason.
  if (!text && page.unshowable) { text = uiText.text("pages.note.unshowable"); isError = true; }
  note.hidden = !text;
  note.textContent = text || "";
  note.classList.toggle("is-error", Boolean(isError && text));
}

export function clearListNote(page: PagesPage) {
  if (page.listNote) page.listNote.hidden = true;
}

/** Says a failure in its own words or the fallback: on the open document's note line, or on the list's while none is open. */
export function noteFailure(page: PagesPage, error: unknown, fallback: string, steps?: UiFailureSteps) {
  if (page.lifetime?.signal?.aborted || isAbort(error)) return;
  if (page.workspace.hidden && page.listNote) {
    page.listNote.hidden = false;
    molisWorkRequest.show(page.listNote, error, fallback, steps);
    return page.listNote;
  }
  showNote(page, fallback, true);
  if (page.note) molisWorkRequest.show(page.note, error, fallback, steps);
  return page.note;
}

/** The shared box (host.confirmBox): with a run function the request goes out inside it and a refusal is said there. */
export function ask(page: PagesPage, message: string, okLabel: string, run?: () => Promise<unknown>): Promise<boolean> {
  const { confirmDialog } = page;
  if (!confirmDialog) return Promise.resolve(false);
  const ok = required(confirmDialog, "[data-confirm-ok]");
  required(confirmDialog, "[data-confirm-text]").textContent = message; ok.textContent = okLabel;
  return page.host.confirmBox(confirmDialog, ok, run);
}

/** Asks for a name; the answer is saved inside the dialog by `save`, whose refusal is said there. Null when it was cancelled. */
export function askName(page: PagesPage, message: string, initial: string, save: (name: string) => Promise<unknown>): Promise<string | null> {
  return new Promise((resolve) => {
    const { nameDialog } = page;
    if (!nameDialog) { resolve(null); return; }
    const input = required<HTMLTextAreaElement>(nameDialog, "[data-name-input]"), ok = required<HTMLButtonElement>(nameDialog, "[data-name-ok]"), bad = required(nameDialog, "[data-name-error]");
    required(nameDialog, "[data-name-label]").textContent = message; input.value = initial || ""; bad.hidden = true; nameDialog.returnValue = "cancel"; let busy = false;
    input.onkeydown = event => {
      if (event.key !== "Enter" || event.shiftKey || composing(event)) return;
      event.preventDefault();
      ok.click();
    };
    nameDialog.onclose = () => { nameDialog.onclose = nameDialog.oncancel = null; resolve(nameDialog.returnValue === "ok" ? fieldText(input.value, initial) : null); };
    nameDialog.oncancel = (event) => { if (busy) event.preventDefault(); };
    required(nameDialog, "[data-name-cancel]").onclick = () => { if (!busy) nameDialog.close("cancel"); };
    required<HTMLFormElement>(nameDialog, "form").onsubmit = async (event) => {
      event.preventDefault();
      if (busy) return;
      busy = true; input.readOnly = true; bad.hidden = true; ok.setAttribute("data-loading", ""); ok.insertAdjacentHTML("afterbegin", '<span class="mw-spinner" aria-hidden="true"></span>');
      try { await save(fieldText(input.value, initial)); nameDialog.close("ok"); } catch (error) { if (isAbort(error)) return; molisWorkRequest.show(bad, error, uiText.text("pages.error.save")); bad.hidden = false; input.focus(); }
      finally { busy = false; input.readOnly = false; ok.removeAttribute("data-loading"); ok.querySelector(".mw-spinner")?.remove(); }
    };
    nameDialog.showModal(); input.focus(); input.select();
  });
}
