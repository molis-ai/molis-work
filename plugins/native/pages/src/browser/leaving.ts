import { isAbort } from "@molis-ai/molis-work-plugin-sdk/browser";
import { closeEditor, draftFile, draftOf, hasUnsaved, loadList, noteSaveFailure, persist, placed, showDocument, storeDocument } from "./document.js";
import { required, statusOf } from "./dom.js";
import type { DocumentAnswer, Draft, PagesRecord } from "./dom.js";
import { pageTail } from "./page.js";
import type { PagesPage } from "./page.js";

const uiText = globalThis.t;

/** What the person is asked when the open document cannot be stored: stay, take the words along, or give them up. */
export const renderLeaveDialog = () => `<dialog class="mw-dialog mw-dialog--form" data-pages-leave aria-labelledby="pages-leave-title">
      <form class="mw-form" method="dialog">
        <header class="mw-form__header"><h2 id="pages-leave-title" data-leave-title></h2></header>
        <div class="mw-form__body"><p data-leave-text></p><div class="mw-field__error" role="alert" hidden></div></div>
        <footer class="mw-form__footer">
          <button class="mw-btn mw-btn--ghost" value="cancel" autofocus>${uiText("pages.leave.stay")}</button>
          <button class="mw-btn mw-btn--danger" value="discard">${uiText("pages.leave.discard")}</button>
          <button class="mw-btn mw-btn--primary" value="ok" data-leave-keep></button>
        </footer>
      </form>
    </dialog>`;

/** The words of a document deleted elsewhere, as a new document of their own. The same question sent again makes the same one. */
async function keepAsNew(page: PagesPage, draft: Draft, requestId: string): Promise<PagesRecord> {
  const { room_checkpoint: _room, ...body } = draft.body as { room_checkpoint?: string };
  const folder = page.folders.some(item => item.id === page.sel?.folder_id) ? page.sel?.folder_id : undefined;
  const { document } = await page.api<DocumentAnswer>("POST", "", { title: draft.title, body, folder_id: folder, request_id: requestId });
  storeDocument(page, document);
  placed({ verb: "created", title: document.title || uiText.text("pages.doc.untitled"), object: { kind: "pages_document", id: document.id } });
  return document;
}

/** Asks once what becomes of a draft that `error` keeps from being stored. `left` is false when the person stays; `made` is the new document. */
async function askLeaving(page: PagesPage, error: unknown): Promise<{ readonly left: boolean; readonly made?: PagesRecord }> {
  const dialog = page.el<HTMLDialogElement>("[data-pages-leave]"), draft = draftOf(page);
  if (!dialog || !draft) return { left: false };
  const deleted = statusOf(error) === 404, keep = required(dialog, "[data-leave-keep]"), requestId = crypto.randomUUID();
  required(dialog, "[data-leave-title]").textContent = uiText.text(deleted ? "pages.leave.deleted" : "pages.leave.unsaved");
  required(dialog, "[data-leave-text]").textContent = deleted ? uiText.text("pages.leave.deleted-hint") : molisWorkRequest.text(error, uiText.text("pages.error.save"));
  keep.textContent = uiText.text(deleted ? "pages.leave.keep-new" : "pages.leave.download");
  let made: PagesRecord | undefined, told = false, file: Awaited<ReturnType<typeof draftFile>> = null;
  const kept = await page.host.confirmBox(dialog, keep, async () => {
    if (deleted) { made = await keepAsNew(page, draft, requestId); return; }
    // What is given up here is only in this file: it is not given up while the file is missing a picture nobody has mentioned, or was not taken.
    file ??= await draftFile(page);
    if (!file) throw new Error(uiText.text("pages.error.save"));
    if (file.missing && !told) { told = true; throw new Error(uiText.text("pages.leave.pictures-missing", { count: file.missing })); }
    if (!await page.host.download(file.blob, file.name)) throw new Error(uiText.text("pages.leave.not-taken"));
  });
  return { left: kept || dialog.returnValue === "discard", made };
}

/**
 * Stores what is typed in the open document before it gives way to another one or to the list. False when the person stays with it. A
 * save that is refused never holds them there: they are asked, and what they decide stands until they type again.
 */
export async function leaveDocument(page: PagesPage): Promise<boolean> {
  if (!hasUnsaved(page)) { await page.saveQueue; return true; }
  if (page.givenUp === page.editRev) return true;
  try { await persist(page); return true; }
  catch (error) {
    if (isAbort(error) || page.lifetime?.signal?.aborted) return false;
    noteSaveFailure(page, error);
    const { left } = await askLeaving(page, error);
    if (left) page.givenUp = page.editRev;
    return left;
  }
}

/** 「重试」 on the save line. A document deleted elsewhere has nothing to retry on, so the same question is asked, and the new document opens in its place. */
export async function retrySave(page: PagesPage): Promise<void> {
  try { await persist(page); }
  catch (error) {
    noteSaveFailure(page, error);
    if (statusOf(error) !== 404) return;
    const { left, made } = await askLeaving(page, error);
    if (made) showDocument(page, made);
    else if (left) { page.dirty = false; closeEditor(page); await loadList(page); }
  }
}

/** Deletes a document. One already deleted elsewhere is what was asked for. */
export const deleteDocument = (page: PagesPage, id: string) => page.api("POST", pageTail(id, "/delete"), {}).catch((error: unknown) => {
  if (statusOf(error) !== 404) throw error;
});
