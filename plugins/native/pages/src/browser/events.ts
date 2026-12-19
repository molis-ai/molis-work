import { loadGoals, closeCreate, closeMore, closeMove } from "./menus.js";
import { moveAll } from "./batch.js";
import { pickedRecords, reportFocus } from "./context.js";
import { bindClick } from "./click.js";
import { queueSave } from "./document.js";
import { bindListKeyboard, listFailed, renderList, visibleRecords } from "./list.js";
import { noteFailure } from "./notes.js";
import type { PagesPage } from "./page.js";
import { loadList } from "./library.js";
import { stop } from "./dom.js";

const uiText = globalThis.t;

function bindFields(page: PagesPage) {
  const { titleInput, titleEl, searchInput, goalSelect } = page;
  let beforeTitle: { value: string; start: number } | undefined;
  titleInput.addEventListener("beforeinput", event => {
    beforeTitle = event.isTrusted ? { value: titleInput.value, start: titleInput.selectionStart ?? titleInput.value.length } : undefined;
  });
  titleInput.addEventListener("input", event => {
    const input = beforeTitle !== undefined && event.isTrusted
      ? { before: beforeTitle.value, start: beforeTitle.start, end: titleInput.selectionEnd ?? titleInput.value.length, inserted: event instanceof InputEvent ? event.data : null } : undefined;
    beforeTitle = undefined;
    if (titleEl) titleEl.textContent = titleInput.value || uiText.text("pages.doc.name");
    if (page.editor && page.host.realtime) page.Editor.publishTitle(page.editor, titleInput.value, input);
    queueSave(page);
  });
  titleInput.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" || event.shiftKey || event.isComposing) return;
    if (!page.editor) return;
    event.preventDefault();
    page.Editor.focusStart(page.editor);
  });
  searchInput?.addEventListener("input", () => {
    page.query = searchInput.value || "";
    // What the search leaves out is no longer in hand: nothing is done to a document that cannot be seen.
    const shown = new Set(visibleRecords(page).map((record) => record.id));
    for (const id of page.picked) if (!shown.has(id)) page.picked.delete(id);
    renderList(page);
    reportFocus(page);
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
  document.addEventListener("pointerdown", (event) => {
    const hit = event.target as Node | null;
    const target = hit && hit.nodeType === 1 ? hit as HTMLElement : hit && hit.parentElement;
    if (!target) return;
    const { moreMenu, moreButton, createMenu, createMore, moveMenu } = page;
    if (moreMenu && !moreMenu.hidden && !moreMenu.contains(target) && !moreButton?.contains(target)) closeMore(page);
    if (createMenu && !createMenu.hidden && !createMenu.contains(target) && !createMore?.contains(target)) closeCreate(page);
    if (moveMenu && !moveMenu.hidden && !moveMenu.contains(target) && !target.closest("[data-pages-move]")) closeMove(page);
  });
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
  });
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
