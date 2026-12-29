import { composing } from "@molis-ai/molis-work-plugin-sdk/browser";
import { newDocument, openSaveTemplate, openTemplates, templateClick } from "./templates.js";
import { openVersionDiff, openWordExport } from "./versions.js";
import { clearPicked, closeCreate, closeMore, closeMove, loadGoals, openMove, pickedRecords, reportFocus, toggleCreate, toggleMore, togglePicked } from "./context.js";
import { assertReadable, closeEditor, createPage, draftOf, exportDocument, loadList, openDocument, persist, printDocument, publishPage, queueSave, readDocuments, remember, saveOpen, setCreationToken, storeDocument, toggleStar } from "./document.js";
import { deleteDocument, leaveDocument } from "./leaving.js";
import { ask, askName, clearListNote, noteFailure } from "./notes.js";
import { pageTail } from "./page.js";
import type { PagesPage } from "./page.js";
import { statusOf, stop } from "./dom.js";
import type { DocumentAnswer, PagesRecord } from "./dom.js";
import type { PagesRemovedFolder } from "../contract.js";
import type { ContextActionChosen } from "@molis-ai/molis-work-contracts/services/contextual";
import { bindListKeyboard, filterFavorites, listFailed, pickTo, renderList, toggleFolder } from "./list.js";
import { readTeamPage } from "./shared.js";

const uiText = globalThis.t;

/** One request for each, in the order shown. What went through is read back even when a later one is refused. */
async function forEach(page: PagesPage, records: readonly PagesRecord[], send: (record: PagesRecord) => Promise<unknown>) {
  const sent: string[] = [];
  try {
    for (const record of records) {
      await saveOpen(page, record.id);
      await send(record);
      sent.push(record.id);
    }
  } finally { if (sent.length) await readDocuments(page, sent); }
}

/** Stars every picked document, or takes the star off when all of them have one. */
export function starPicked(page: PagesPage) {
  const records = pickedRecords(page), starred = records.some((record) => !record.starred);
  return forEach(page, records.filter((record) => record.starred !== starred), (record) => page.api("POST", pageTail(record.id), { starred }));
}

export function moveAll(page: PagesPage, ids: readonly string[], folderId: string) {
  const records = page.records.filter((record) => ids.includes(record.id) && (record.folder_id || "") !== folderId);
  return forEach(page, records, (record) => page.api("POST", pageTail(record.id), { folder_id: folderId }));
}

/** Asks once for all of them. After a refusal the same box tries again with the ones still here. */
export async function deletePicked(page: PagesPage) {
  const picked = pickedRecords(page);
  if (!picked.length) return;
  const message = picked.length === 1 ? uiText.text("pages.doc.delete-confirm") : uiText.text("pages.list.delete-confirm", { count: picked.length });
  await ask(page, message, uiText.text("pages.action.delete"), async () => {
    const gone: string[] = [];
    try {
      for (const { id } of pickedRecords(page)) {
        await deleteDocument(page, id);
        if (page.sel?.id === id) closeEditor(page);
        gone.push(id);
      }
    } finally { if (gone.length) await readDocuments(page, gone); }
  });
}

/**
 * Pages' part in 「放进左边」 and in the bar's choices. The landing — where something in hand would go in the open document, and the
 * preview there — is the editor's `mountPagesLanding` (landing-editor.ts); this joins it to the open document, its saving and its list.
 */
export function bindLanding(page: PagesPage) {
  const { Editor, bench, readText, host } = page;
  page.landing = Editor.mountPagesLanding({ bench, translate: readText, view: () => (page.editor ? page.editor.view : null),
    // Only the saved text has a landing: its positions belong to the version it is reported with.
    open: () => (page.sel && !page.unshowable && !page.saveTimer && !page.dirty ? { id: page.sel.id, version: page.sel.version, title: page.titleInput.value || page.sel.title } : null),
    refresh: id => readDocuments(page, [id]) });
  // The person chose one of this document's actions in the bar: run it on the range they had in hand when it was
  // ranked, through the writing popup, so the result is a candidate they accept before anything is written. A
  // whole-document action (also one of the Assistant's starting points, with nothing in hand) runs on this document
  // when it is the one open here.
  window.addEventListener?.("molis:assistant-context-action-chosen", (event) => {
    const chosen = (event as CustomEvent<ContextActionChosen>).detail;
    if (!chosen || chosen.plugin_id !== host.pluginId) return;
    const { sel, editor, focusShown, focusNow } = page;
    const whole = chosen.scope === "object" && Boolean(chosen.object && sel && !page.unshowable && chosen.object.id === sel.id);
    if (!whole && (!focusShown || !focusNow || chosen.context_id !== focusShown.context_id || focusShown.granularity === "objects")) return;
    if (!editor || !editor.runCommand || !["result", "replace", "insert_after"].includes(chosen.apply) || typeof chosen.prepare !== "function") return;
    event.preventDefault();
    if (!sel) return;
    const documentId = sel.id;
    void editor.runCommand("", undefined, { ...(whole ? { scope: "object" as const } : { localId: focusNow!.local_id }), title: chosen.title,
      mode: chosen.apply === "replace" ? "replace" : "insert_after", okLabel: chosen.apply === "replace" ? "pages.landing.replace" : "pages.landing.insert-after",
      prepare: async () => {
        const prepared = await chosen.prepare();
        const input = (prepared && prepared.input ? prepared.input : {}) as { id?: unknown; command?: unknown; style?: unknown; text?: unknown };
        if (input.id !== documentId || typeof input.command !== "string") throw new Error(uiText.text("pages.landing.cannot-prepare"));
        return { command: input.command, style: typeof input.style === "string" ? input.style : undefined, text: typeof input.text === "string" ? input.text : undefined };
      } });
  });
}

type Hit = <T extends HTMLElement = HTMLElement>(selector: string) => T | null;

/** The menus, the folders and the ways to make a document: true when the click was one of them. */
async function menuClick(page: PagesPage, event: MouseEvent, hit: Hit): Promise<boolean> {
  if (hit("[data-pages-more]")) {
    stop(event);
    closeMove(page);
    closeCreate(page);
    toggleMore(page);
    return true;
  }
  if (hit("[data-pages-create-more]")) {
    stop(event);
    closeMove(page);
    toggleCreate(page);
    return true;
  }
  const moveTo = hit("[data-pages-move-to]");
  if (moveTo) {
    stop(event);
    const ids = page.movingIds;
    const folderId = moveTo.dataset.pagesMoveTo || "";
    closeMove(page);
    await moveAll(page, ids, folderId);
    return true;
  }
  const move = hit("[data-pages-move]");
  if (move) {
    stop(event);
    closeMore(page);
    if (move.getAttribute("aria-expanded") === "true") closeMove(page);
    else openMove(page, move, [move.dataset.pagesMove!], event.detail === 0);
    return true;
  }
  const movePicked = hit("[data-pages-move-picked]");
  if (movePicked) {
    stop(event);
    if (movePicked.getAttribute("aria-expanded") === "true") closeMove(page);
    else openMove(page, movePicked, pickedRecords(page).map((record) => record.id), event.detail === 0);
    return true;
  }
  const star = hit("[data-pages-star]");
  if (star) {
    stop(event);
    await toggleStar(page, star.dataset.pagesStar!);
    return true;
  }
  const folderNew = hit("[data-pages-folder-new]");
  if (folderNew) {
    stop(event);
    await newDocument(page, folderNew.dataset.pagesFolderNew);
    return true;
  }
  const folderRename = hit("[data-pages-folder-rename]");
  if (folderRename) {
    stop(event);
    const folder = page.folders.find((item) => item.id === folderRename.dataset.pagesFolderRename);
    if (!folder) return true;
    const title = await askName(page, uiText.text("pages.folder.name"), folder.title, (name) => page.api("POST", "/folders/" + encodeURIComponent(folder.id), { title: name }));
    if (title == null) return true;
    await loadList(page, { subjects: [{ kind: "pages_folder", id: folder.id }] });
    return true;
  }
  const folderDelete = hit("[data-pages-folder-delete]");
  if (folderDelete) {
    stop(event);
    const id = folderDelete.dataset.pagesFolderDelete!;
    if (page.sel?.folder_id === id) await saveOpen(page, page.sel.id);
    const { removed } = await page.api<{ removed: PagesRemovedFolder }>("POST", "/folders/" + encodeURIComponent(id) + "/delete", {});
    page.host.showToast?.(uiText.text("pages.folder.deleted", { title: removed.title }), { undo: () => {
      void page.host.invokeAction({ capability_id: "pages.folders.restore" }, { folder: removed }).then(() => loadList(page))
        .catch((error) => noteFailure(page, error, uiText.text("pages.error.request")));
    } });
    await loadList(page);
    return true;
  }
  const template = hit("[data-pages-template]");
  if (template) {
    page.templateDialog?.close();
    await createPage(page, { template_id: template.dataset.pagesTemplate, folder_id: page.templateFolderId || undefined });
    page.templateFolderId = "";
    return true;
  }
  if (hit("[data-pages-templates]")) {
    closeCreate(page);
    page.templateFolderId = "";
    await openTemplates(page);
    return true;
  }
  if (hit("[data-pages-join]")) {
    closeCreate(page);
    await askName(page, uiText.text("pages.realtime.id"), "", async value => {
      const shared = await readTeamPage(page, value.trim());
      await openDocument(page, shared);
    });
    return true;
  }
  if (hit("[data-pages-new-folder]")) {
    closeCreate(page);
    const title = await askName(page, uiText.text("pages.folder.name"), "", (name) => page.api("POST", "/folders", { title: name }));
    if (title == null) return true;
    await loadList(page);
    return true;
  }
  if (await templateClick(page, hit)) return true;
  if (hit("[data-pages-new]")) {
    closeCreate(page);
    await newDocument(page);
    return true;
  }
  if (hit("[data-pages-new-blank]")) {
    closeCreate(page);
    await createPage(page, {});
    return true;
  }
  return false;
}

/** The document list and the open document's controls. */
async function documentClick(page: PagesPage, event: MouseEvent, hit: Hit): Promise<void> {
  const batch = hit<HTMLButtonElement>("[data-pages-star-picked], [data-pages-delete-picked]");
  if (batch) {
    if ("pagesDeletePicked" in batch.dataset) await deletePicked(page);
    else await (window.molisBusy ? window.molisBusy(batch, () => starPicked(page)) : starPicked(page));
    return;
  }
  if (hit("[data-selection-clear]")) {
    clearPicked(page);
    return;
  }
  const view = hit("[data-pages-view]");
  if (view) {
    filterFavorites(page, view.dataset.pagesView === "favorites");
    return;
  }
  if (hit("[data-pages-prev]") || hit("[data-pages-next]")) {
    const order = page.readingOrder;
    if (page.sel && order) {
      const at = order.indexOf(page.sel.id);
      const id = order[at + (hit("[data-pages-prev]") ? -1 : 1)];
      if (at >= 0) await openDocument(page, page.records.find(record => record.id === id));
    }
    return;
  }
  const row = hit("button[data-page-id]");
  if (row && event.shiftKey) {
    pickTo(page, row.closest<HTMLElement>('[role="row"]')!);
    return;
  }
  if (row && (event.metaKey || event.ctrlKey)) {
    togglePicked(page, row.dataset.pageId!);
    return;
  }
  if (row) {
    clearPicked(page);
    const record = page.records.find((item) => item.id === row.dataset.pageId);
    if (record) await openDocument(page, record);
    return;
  }
  if ((hit("[data-pages-star-editor]") || hit("[data-pages-star-menu]")) && page.sel) {
    closeMore(page);
    await toggleStar(page, page.sel.id);
    return;
  }
  // Back saves what is unsaved, as opening another document does: a document that was only read is not written again.
  if (hit("[data-pages-back]")) {
    const seq = ++page.selectionSeq;
    page.openingId = null;
    if (!await leaveDocument(page) || seq !== page.selectionSeq) return;
    page.dirty = false;
    closeEditor(page);
    await loadList(page);
    return;
  }
  if (hit("[data-pages-extract]") && page.sel) {
    closeMore(page); assertReadable(page);
    const id = page.sel.id, epoch = page.editorEpoch;
    await persist(page);
    if (page.sel?.id !== id || page.editorEpoch !== epoch) return;
    const draft = draftOf(page);
    const payload = await page.api<DocumentAnswer & { created: DocumentAnswer["document"][] }>("POST", pageTail(id, "/extract"), {});
    storeDocument(page, payload.document);
    if (page.sel?.id === id && page.editorEpoch === epoch) {
      if (draft && page.editRev === draft.version && !page.dirty && !page.saveTimer) { remember(page, payload.document); page.editRev += 1; }
      else await persist(page);
    }
    await readDocuments(page, [id, ...payload.created.map(document => document.id)]);
    return;
  }
  if (hit("[data-pages-promote]") && page.sel) {
    closeMore(page);
    await publishPage(page, page.sel.id);
    return;
  }
  if (hit("[data-pages-compare-versions]") || hit("[data-pages-compare-menu]")) {
    closeMore(page);
    openVersionDiff(page);
    return;
  }
  if (hit("[data-pages-save-template]")) {
    closeMore(page);
    assertReadable(page);
    openSaveTemplate(page);
    return;
  }
  if (hit("[data-pages-word]")) {
    closeMore(page);
    openWordExport(page);
    return;
  }
  const exported = hit("[data-pages-export]");
  if (exported && page.sel) {
    closeMore(page);
    await exportDocument(page, exported.dataset.pagesExport || "html");
    return;
  }
  if (hit("[data-pages-print]") && page.sel) {
    closeMore(page);
    await printDocument(page);
    return;
  }
  const discard = hit("[data-stage-discard-new]");
  if ((discard || hit("[data-pages-delete]")) && page.sel) {
    closeMore(page);
    const id = page.sel.id;
    const token = page.creationToken;
    if (discard && !token) return;
    const ok = discard
      ? await ask(page, uiText.text("pages.doc.discard-confirm"), uiText.text("pages.action.delete"), async () => {
          if (page.sel?.id !== id || page.creationToken !== token) throw new Error(uiText.text("pages.error.discard-conflict"));
          try {
            await page.api("POST", pageTail(id, "/discard"), { creation_token: token });
          } catch (error) {
            if (statusOf(error) === 409 && page.creationToken === token) setCreationToken(page);
            throw error;
          }
        })
      : await ask(page, uiText.text("pages.doc.delete-confirm"), uiText.text("pages.action.delete"), () => deleteDocument(page, id));
    if (!ok) return;
    if (page.sel?.id === id) closeEditor(page);
    await readDocuments(page, [id]);
  }
}

/** One handler for every click in the workbench: the first control it finds under the pointer decides. */
export function bindClick(page: PagesPage) {
  const { bench } = page;
  bench.addEventListener("click", async (event) => {
    const target = event.target as HTMLElement;
    const hit: Hit = (selector) => target.closest(selector);
    clearListNote(page);
    try {
      const folderToggle = hit("[data-pages-folder-toggle]");
      if (folderToggle) {
        stop(event);
        if (Date.now() < page.suppressFoldToggleUntil) return;
        toggleFolder(page, folderToggle.dataset.pagesFolderToggle ?? "");
        return;
      }
      if (await menuClick(page, event, hit)) return;
      await documentClick(page, event, hit);
    } catch (error) {
      noteFailure(page, error, uiText.text("pages.error.request"));
    }
  });
}

function bindFields(page: PagesPage) {
  const { titleInput, titleEl, searchInput, goalSelect } = page;
  const jump = page.el<HTMLSelectElement>("[data-pages-switch]");
  jump?.addEventListener("change", () => {
    const next = page.records.find(record => record.id === jump.value);
    // Keep the old selection until leaving it has actually succeeded.
    jump.value = page.sel?.id ?? "";
    void openDocument(page, next).catch(error => noteFailure(page, error, uiText.text("pages.error.save")));
  });
  let beforeTitle: { value: string; start: number } | undefined;
  titleInput.addEventListener("beforeinput", event => {
    beforeTitle = event.isTrusted ? { value: titleInput.value, start: titleInput.selectionStart ?? titleInput.value.length } : undefined;
  });
  titleInput.addEventListener("input", event => {
    const input = beforeTitle !== undefined && event.isTrusted
      ? { before: beforeTitle.value, start: beforeTitle.start, end: titleInput.selectionEnd ?? titleInput.value.length, inserted: event instanceof InputEvent ? event.data : null } : undefined;
    beforeTitle = undefined;
    if (titleEl) titleEl.textContent = titleInput.value || uiText.text("pages.doc.untitled");
    if (page.editor && page.host.realtime) page.Editor.publishTitle(page.editor, titleInput.value, input);
    queueSave(page);
  });
  titleInput.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" || composing(event)) return;
    if (!page.editor) return;
    event.preventDefault();
    page.Editor.focusStart(page.editor);
  });
  searchInput?.addEventListener("input", () => {
    page.query = searchInput.value || "";
    renderList(page);
  });
  goalSelect?.addEventListener("change", () => {
    if (page.sel) queueSave(page, goalSelect.value);
  });
}

const clearDrop = (page: PagesPage) => {
  page.els("[data-pages-drop].is-drop").forEach((node) => node.classList.remove("is-drop"));
};

function bindDrag(page: PagesPage) {
  const { bench } = page;
  const foldOf = (event: Event) => (event.target as HTMLElement).closest<HTMLElement>("[data-pages-drop=folder]");
  bench.addEventListener("dragstart", (event) => {
    if ((event.target as HTMLElement).closest(".pages-row-act, .pages-folder-actions")) {
      event.preventDefault();
      return;
    }
    const row = (event.target as HTMLElement).closest<HTMLElement>(".pages-doc-row[data-page-id]");
    if (!row || !event.dataTransfer) return;
    event.dataTransfer.setData("text/plain", row.dataset.pageId!);
    event.dataTransfer.effectAllowed = "move";
    row.classList.add("is-dragging");
  });
  bench.addEventListener("dragover", (event) => {
    const fold = foldOf(event);
    if (!fold) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
    clearDrop(page);
    fold.classList.add("is-drop");
  });
  bench.addEventListener("dragleave", (event) => {
    const fold = foldOf(event);
    if (!fold) return;
    const next = event.relatedTarget;
    if (next && fold.contains(next as Node)) return;
    fold.classList.remove("is-drop");
  });
  bench.addEventListener("drop", (event) => {
    const fold = foldOf(event);
    clearDrop(page);
    page.els(".pages-doc-row.is-dragging").forEach((node) => node.classList.remove("is-dragging"));
    if (!fold || !event.dataTransfer) return;
    stop(event);
    page.suppressFoldToggleUntil = Date.now() + 400;
    const id = event.dataTransfer.getData("text/plain");
    // A picked document takes the others with it.
    const ids = page.picked.has(id) ? pickedRecords(page).map((record) => record.id) : [id];
    void moveAll(page, ids, fold.dataset.folderId || "").catch((error) => noteFailure(page, error, uiText.text("pages.error.save")));
  });
  bench.addEventListener("dragend", () => {
    clearDrop(page);
    page.els(".pages-doc-row.is-dragging").forEach((node) => node.classList.remove("is-dragging"));
  });
}

/** A press outside an open menu closes it; Escape closes the open menus when no dialog has the key. */
function bindMenus(page: PagesPage) {
  const opts = page.lifetime?.signal ? { signal: page.lifetime.signal } : undefined;
  document.addEventListener("pointerdown", (event) => {
    const hit = event.target as Node | null;
    const target = hit && hit.nodeType === 1 ? hit as HTMLElement : hit && hit.parentElement;
    if (!target) return;
    const { moreMenu, moreButton, createMenu, createMore, moveMenu } = page;
    if (moreMenu && !moreMenu.hidden && !moreMenu.contains(target) && !moreButton?.contains(target)) closeMore(page);
    if (createMenu && !createMenu.hidden && !createMenu.contains(target) && !createMore?.contains(target)) closeCreate(page);
    if (moveMenu && !moveMenu.hidden && !moveMenu.contains(target) && !target.closest("[data-pages-move], [data-pages-move-picked]")) closeMove(page);
  }, opts);
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    if (document.querySelector("dialog[open]")) return;
    const { moreMenu, moreButton, createMenu, moveMenu } = page;
    let handled = false;
    if (moreMenu && !moreMenu.hidden) {
      closeMore(page);
      moreButton?.focus();
      handled = true;
    }
    if (moveMenu && !moveMenu.hidden) {
      closeMove(page);
      handled = true;
    }
    if (createMenu && !createMenu.hidden) {
      closeCreate(page);
      handled = true;
    }
    if (handled) event.preventDefault();
  }, opts);
}

/** Wires every listener of the page and reads the list and the goals. */
export function bindEvents(page: PagesPage) {
  const off = page.host.onRefresh?.(({ signal, target }) => loadList(page, target, signal));
  if (off) page.lifetime?.own(off);
  bindFields(page);
  bindClick(page);
  bindListKeyboard(page);
  bindDrag(page);
  bindMenus(page);
  void loadList(page).catch((error) => {
    if (page.lifetime?.signal?.aborted) return;
    if (!page.workspace.hidden) noteFailure(page, error, uiText.text("pages.error.request"));
    listFailed(page, error, () => loadList(page));
  });
  void loadGoals(page, () => reportFocus(page));
}
