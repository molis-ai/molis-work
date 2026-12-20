import type { ArtifactReference } from "@molis-ai/molis-work-contracts/modules/artifacts";
import { isAbort, statusOf } from "@molis-ai/molis-work-plugin-sdk/browser";
import type { Ppt, PptPage } from "./types.js";

const uiText = globalThis.t;

type Reply = { presentation: Ppt };
const urlOf = (page: PptPage, id: string, tail = "") => `${page.api}/${encodeURIComponent(id)}${tail}`;

/** Reads the deck again, asking first when what is typed would be lost. */
export async function reload(page: PptPage): Promise<void> {
  const { s } = page;
  const seq = s.editorSeq;
  clearTimeout(s.saveTimer);
  if (s.saveRun) await s.saveRun.catch(() => {});
  if (seq !== s.editorSeq) return;
  if (page.unsaved() && !await page.ask(uiText.text("ppt.dialog.reload-confirm"), uiText.text("ppt.action.reload"))) return;
  if (seq !== s.editorSeq || !s.selected) return;
  const id = s.selected.id, edits = s.editRev;
  const payload = await page.request<Reply>("GET", urlOf(page, id));
  // Typed on, or moved to another deck, while it was being read: that stays.
  if (seq !== s.editorSeq || s.selected?.id !== id || s.editRev !== edits) return;
  page.fillEditor(payload.presentation);
  await page.loadList();
}

/** Save before leaving the open deck; if saving failed, ask before discarding rather than trapping the person. */
async function leaveDeck(page: PptPage): Promise<boolean> {
  if (!page.s.selected) return true;
  let saveFailed = Boolean(page.s.saveError);
  if (!saveFailed) {
    try { await page.save(); }
    catch (error) {
      if (isAbort(error)) return false;
      page.showSaveFailure(error);
      saveFailed = true;
    }
  }
  if (!saveFailed) return true;
  return page.ask(uiText.text("ppt.dialog.leave-confirm"), uiText.text("ppt.dialog.discard"));
}

export async function createDeck(page: PptPage): Promise<void> {
  if (!await leaveDeck(page)) return;
  const left = page.s.editRev;
  const payload = await page.request<Reply>("POST", page.api, {});
  await page.loadList();
  // Typed on in the deck still open while the new one was made: that is stored before it gives way.
  if (page.s.editRev !== left && !await leaveDeck(page)) return;
  page.s.slideKey = payload.presentation.slides[0]?.id || "";
  page.fillEditor(payload.presentation);
  page.placed({ verb: "created", title: payload.presentation.title || uiText.text("ppt.deck.untitled"), object: { kind: "presentation", id: payload.presentation.id } });
}

export async function openDeck(page: PptPage, id: string, signal = page.host.scope.signal): Promise<void> {
  const payload = await page.request<Reply>("GET", urlOf(page, id), undefined, signal).catch((error: unknown) => {
    if (!signal.aborted && (statusOf(error) === 403 || statusOf(error) === 404))
      page.el.bench.dispatchEvent(new CustomEvent("molis-work:item-unreadable", { bubbles: true, detail: { itemId: id } }));
    throw error;
  });
  // The deck now open stays editable while the other one is read, so it is stored and left only once that one is here.
  if (signal.aborted || !await leaveDeck(page) || signal.aborted) return;
  page.fillEditor(payload.presentation);
}

export async function backToList(page: PptPage): Promise<void> {
  const seq = page.s.editorSeq;
  if (!await leaveDeck(page)) return;
  if (seq !== page.s.editorSeq) return;
  page.closeEditor();
  await page.loadList();
}

/** A pin leaves the editor’s read version and any changes made while it ran untouched. */
export async function pinFixed(page: PptPage): Promise<void> {
  const { id } = page.open();
  await page.save();
  if (page.host.scope.signal.aborted) return;
  const payload = await page.request<Reply & { artifact: ArtifactReference; ordinal: number }>("POST", urlOf(page, id, "/promote"), {});
  if (page.host.scope.signal.aborted) return;
  page.placed({ verb: "versioned", title: payload.presentation.title || uiText.text("ppt.deck.untitled"), object: { kind: "presentation", id }, artifact: payload.artifact,
    note: uiText.text("ppt.fixed.done-note", { version: payload.ordinal }) });
  await page.loadList();
}

/** Exports the deck: PowerPoint (the default), the print dialog for PDF, or the JSON data file. */
export async function exportDeck(page: PptPage, button: HTMLElement): Promise<void> {
  const { s } = page;
  const seq = s.editorSeq;
  await page.save();
  if (seq !== s.editorSeq || !s.selected) return;
  const format = button.dataset.pptExport || "pptx";
  if (format === "pdf") { page.printDeck(page.liveRecord()); return; }
  const open = page.open();
  if (format === "pptx") {
    const exported = await page.request<{ content_base64: string; filename: string; mime_type: string; slide_count: number }>("GET", urlOf(page, open.id, "/pptx"));
    if (seq !== s.editorSeq || s.selected?.id !== open.id) return;
    const bytes = Uint8Array.from(atob(exported.content_base64), (char) => char.charCodeAt(0));
    await page.host.download(new Blob([bytes], { type: exported.mime_type }), exported.filename);
    page.placed({ verb: "exported", title: open.title || uiText.text("ppt.deck.untitled"), file: { name: exported.filename, format: uiText.text("ppt.export.pptx-format", { count: exported.slide_count }) } });
    return;
  }
  const exported = await page.request<{ content: string; filename: string; mime_type: string }>("GET", urlOf(page, open.id, "/export"));
  if (seq !== s.editorSeq || s.selected?.id !== open.id) return;
  await page.host.download(new Blob([exported.content], { type: exported.mime_type }), exported.filename);
  page.placed({ verb: "exported", title: open.title || uiText.text("ppt.deck.untitled"), file: { name: exported.filename, format: uiText.text("ppt.export.json-format") } });
}

export async function deleteDeck(page: PptPage): Promise<void> {
  const { s } = page, seq = s.editorSeq, id = s.selected?.id;
  if (!id) return;
  const same = () => seq === s.editorSeq && s.selected?.id === id;
  const deleted = await page.ask(uiText.text("ppt.dialog.delete-confirm", { title: page.el.titleInput.value || uiText.text("ppt.deck.untitled") }), uiText.text("ppt.action.delete"), async () => {
    if (!same()) return;
    clearTimeout(s.saveTimer);
    if (s.saveRun) await s.saveRun.catch(() => {});
    if (!same()) return;
    await page.request("POST", urlOf(page, page.open().id, "/delete"), {});
  });
  if (!deleted) return;
  if (same()) page.closeEditor();
  await page.loadList();
}
