import { statusOf } from "@molis-ai/molis-work-plugin-sdk/browser";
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
  if ((s.saveError || s.editRev > s.savedRev) && !await page.ask(uiText.text("ppt.dialog.reload-confirm"), uiText.text("ppt.action.reload"))) return;
  if (seq !== s.editorSeq || !s.selected) return;
  const id = s.selected.id;
  const payload = await page.request<Reply>("GET", urlOf(page, id));
  if (seq !== s.editorSeq || s.selected?.id !== id) return;
  page.fillEditor(payload.presentation);
  await page.loadList();
}

export async function createDeck(page: PptPage): Promise<void> {
  await page.save();
  const payload = await page.request<Reply>("POST", page.api, {});
  await page.loadList();
  page.s.slideKey = payload.presentation.slides[0]?.id || "";
  page.fillEditor(payload.presentation);
  page.placed({ verb: "created", title: payload.presentation.title || uiText.text("ppt.deck.untitled"), object: { kind: "presentation", id: payload.presentation.id } });
}

export async function openDeck(page: PptPage, id: string, signal = page.host.scope.signal): Promise<void> {
  await page.save();
  if (signal.aborted) return;
  const payload = await page.request<Reply>("GET", urlOf(page, id), undefined, signal).catch((error: unknown) => {
    if (!signal.aborted && (statusOf(error) === 403 || statusOf(error) === 404))
      page.el.bench.dispatchEvent(new CustomEvent("molis-work:item-unreadable", { bubbles: true, detail: { itemId: id } }));
    throw error;
  });
  if (signal.aborted) return;
  page.fillEditor(payload.presentation);
}

export async function backToList(page: PptPage): Promise<void> {
  const seq = page.s.editorSeq;
  await page.save();
  if (seq !== page.s.editorSeq) return;
  page.closeEditor();
  await page.loadList();
}

/** Pins the deck as a fixed version. Publication may have reached Artifact storage before association failed. */
export async function pinFixed(page: PptPage, wanted: string): Promise<void> {
  const { s } = page;
  const id = wanted || s.selected?.id;
  if (!id) return;
  if (s.selected && s.selected.id === id) await page.save();
  const record = s.selected?.id === id ? s.selected : s.directory.records.find((item) => item.id === id);
  if (!record) return;
  let payload: { presentation: Ppt; artifact: { version: number } };
  try {
    payload = await page.request("POST", urlOf(page, id, "/promote"), {});
  } catch (error) {
    // Publication may have committed before the reply was lost: show what the deck holds now.
    const fresh = await page.request<Reply>("GET", urlOf(page, id)).catch(() => null);
    if (fresh && s.selected?.id === id) {
      s.read = fresh.presentation;
      page.remember(fresh.presentation, false);
    }
    await page.loadList().catch(() => {});
    throw error;
  }
  page.placed({ verb: "versioned", title: payload.presentation.title || uiText.text("ppt.deck.untitled"), object: { kind: "presentation", id: payload.presentation.id }, artifact: payload.artifact,
    note: uiText.text("ppt.fixed.done-note", { version: payload.artifact.version }) });
  await page.loadList();
  if (payload.presentation && s.selected && s.selected.id === payload.presentation.id) {
    s.read = payload.presentation;
    page.remember(payload.presentation, false);
  }
}

/** Exports the deck: PowerPoint (the default), the print dialog for PDF, or the JSON data file. */
export async function exportDeck(page: PptPage, button: HTMLElement): Promise<void> {
  const { s } = page;
  const seq = s.editorSeq;
  button.closest("details")?.removeAttribute("open");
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
  const deleted = await page.ask(uiText.text("ppt.dialog.delete-confirm"), uiText.text("ppt.action.delete"), async () => {
    if (!same()) return;
    await page.save();
    if (!same()) return;
    await page.request("POST", urlOf(page, page.open().id, "/delete"), {});
  });
  if (!deleted) return;
  if (same()) page.closeEditor();
  await page.loadList();
}
