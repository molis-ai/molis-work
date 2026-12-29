import { SURFACE_CARRY_OUT_EVENT, type SurfaceCarryOut } from "@molis-ai/molis-work-contracts/services/contextual";
import { isAbort } from "@molis-ai/molis-work-plugin-sdk/browser";
import { clearShelfSelection } from "./bench.js";
import { admitFiles, admitSource, copySelection, copyShelfItem, joinClips, makeClipCurrent, shelveClipboard, showAdmissionError } from "./admit.js";
import { listKey, pick, selectChild, selectClip, selectItem } from "./controls.js";
import { closest, post } from "./dom.js";
import { hasFile, itemById, items, renderBar, stageBusy, type ShelfPage, type SnapshotAnswer } from "./model.js";
import { putClick } from "./put.js";
import { applySnapshot, paintLists, setMultiMode } from "./rows.js";

const uiText = globalThis.t;

/** The directory's own menu and list controls; true when the click was one of them. */
async function controlClick(page: ShelfPage, event: Event, sideMenu: HTMLElement | null): Promise<boolean> {
  const hideMenu = () => { if (sideMenu) sideMenu.hidden = true; };
  if (closest(event, "[data-shelf-side-more]")) {
    event.preventDefault();
    if (sideMenu) {
      sideMenu.hidden = !sideMenu.hidden;
      if (!sideMenu.hidden) sideMenu.querySelector<HTMLElement>("[role=menuitem]")?.focus();
    }
    return true;
  }
  if (closest(event, "[data-shelf-pick]")) {
    event.preventDefault();
    hideMenu();
    page.fileInput?.click();
    return true;
  }
  if (closest(event, "[data-shelf-paste-clip]")) {
    event.preventDefault();
    hideMenu();
    try { await shelveClipboard(page); }
    catch (error) { showAdmissionError(page, error); }
    return true;
  }
  const tab = closest(event, "[data-shelf-tab]")?.dataset.shelfTab;
  if (tab === "materials" || tab === "results" || tab === "clipboard") {
    if (page.tab === tab) return true;
    page.tab = tab;
    if (page.search) page.search.value = "";
    setMultiMode(page, false);
    clearShelfSelection(page);
    page.directory.querySelector(".shelf-side-scroll")!.scrollTop = 0;
    return true;
  }
  if (closest(event, "[data-shelf-multi]")) {
    event.preventDefault();
    hideMenu();
    clearShelfSelection(page);
    setMultiMode(page, !page.multiMode);
    return true;
  }
  if (closest(event, "[data-shelf-note]")) {
    hideMenu();
    page.bench.querySelector<HTMLDialogElement>("[data-shelf-note-dialog]")!.showModal();
    return true;
  }
  if (closest(event, "[data-shelf-copy-batch],[data-shelf-join-batch]")) {
    try {
      if (page.selClip) await joinClips(page, [...page.clipSelection]);
      else await copySelection(page);
    } catch (error) { showAdmissionError(page, error); }
    return true;
  }
  if (closest(event, "[data-shelf-sample]")) {
    event.preventDefault();
    hideMenu();
    try {
      const payload = await post<SnapshotAnswer>(page, "/sample");
      applySnapshot(page, payload.snapshot, payload.item?.item_id);
    } catch (error) {
      showAdmissionError(page, error);
    }
    return true;
  }
  if (closest(event, "[data-shelf-clip-more]")) {
    event.preventDefault();
    page.clipExpanded = !page.clipExpanded;
    if (!page.clipExpanded) clearShelfSelection(page);
    else paintLists(page);
    return true;
  }
  return false;
}

/** One of a row's own buttons (hide, delete, join, copy). */
async function rowOperation(page: ShelfPage, event: Event, action: HTMLElement, row: HTMLElement): Promise<void> {
  event.preventDefault();
  event.stopPropagation();
  if (action.getAttribute("aria-disabled") === "true") return;
  const { shelfItem, shelfClip } = row.dataset;
  const id = shelfItem || shelfClip || "";
  const what = action.dataset.shelfRowAction ?? action.dataset.shelfFileAction;
  const item = shelfItem && itemById(page, shelfItem);
  if (what === "delete" && !await page.host.confirm({
    title: shelfItem ? uiText.text("shelf.rows.delete-copy-prompt", { name: row.dataset.shelfName! }) : uiText.text("shelf.rows.delete-clips", { count: 1 }),
    ...(item ? { body: item.reference_only ? uiText.text("shelf.rows.delete-reference")
      : item.status === "failed" ? uiText.text("shelf.rows.delete-failure")
      : item.sensitive ? uiText.text("shelf.rows.delete-sensitive")
      : item.group === "result" ? uiText.text("shelf.rows.delete-copy-result") : uiText.text("shelf.rows.delete-copy-material") } : {}),
    tone: "danger", confirmLabel: action.getAttribute("aria-label") ?? action.textContent!,
  })) return;
  const change = async (path: string) => applySnapshot(page, (await post<SnapshotAnswer>(page, path)).snapshot);
  try {
    if (what === "hide" && shelfItem) await change("/items/" + encodeURIComponent(id) + "/hide");
    else if (what === "delete" && shelfItem) await change("/items/" + encodeURIComponent(id) + "/delete");
    else if (what === "delete" && shelfClip) await change("/clipboard/" + encodeURIComponent(id) + "/delete");
    else if (what === "join" && shelfClip) await joinClips(page, page.clipSelection.has(id) && page.clipSelection.size > 1 ? [...page.clipSelection] : [id]);
    else if (what === "copy") await (shelfItem ? copyShelfItem(page, id) : makeClipCurrent(page, id, action));
  } catch (error) {
    showAdmissionError(page, error, uiText.text("shelf.request.shelf-request-failed"));
  }
}

async function directoryClick(page: ShelfPage, event: Event): Promise<void> {
  const sideMenu = page.directory.querySelector<HTMLElement>("[data-shelf-side-menu]");
  if (sideMenu && !closest(event, "[data-shelf-side-more], [data-shelf-side-menu]")) sideMenu.hidden = true;
  if (stageBusy(page) || page.editing) return;
  const fileAction = closest(event, "[data-shelf-file-action]");
  if (fileAction) {
    const current = page.directory.querySelector<HTMLElement>(".shelf-row[aria-expanded=true]");
    page.bench.querySelector<HTMLElement>("[data-shelf-more-menu]:popover-open")?.hidePopover();
    if (current) await rowOperation(page, event, fileAction, current);
    return;
  }
  if (closest(event, "[data-shelf-stage-workspace]")) return;
  if (await controlClick(page, event, sideMenu) || await putClick(page, event)) return;
  const action = closest(event, "[data-shelf-row-action]");
  const row = closest(event, "[data-shelf-item], [data-shelf-clip]");
  if (action && row) { await rowOperation(page, event, action, row); return; }
  const mouse = event as MouseEvent;
  if (mouse.detail > 1) return;
  if (row && mouse.detail <= 1 && !mouse.shiftKey && !mouse.metaKey && !mouse.ctrlKey && !page.multiMode &&
      page.bench.dataset.expanded === "true" && row.getAttribute("aria-expanded") === "true" &&
      !(row.dataset.shelfKind === "folder" && closest(event, ".shelf-glyph"))) {
    page.bench.querySelector<HTMLButtonElement>("[data-shelf-collapse]")?.click();
    return;
  }
  if (row?.dataset.shelfChild) { await selectChild(page, row.dataset.shelfItem ?? "", row.dataset.shelfChild); return; }
  if (row && (mouse.shiftKey || mouse.metaKey || mouse.ctrlKey || page.multiMode)) {
    pick(page, row, mouse.shiftKey ? "range" : "toggle");
    return;
  }
  if (row?.dataset.shelfItem) {
    const item = itemById(page, row.dataset.shelfItem);
    if (item?.kind === "folder" && closest(event, ".shelf-glyph")) {
      if (page.selectedChild?.item_id === item.item_id) clearShelfSelection(page);
      if (page.openFolders.has(item.item_id)) page.openFolders.delete(item.item_id);
      else page.openFolders.add(item.item_id);
      paintLists(page);
      return;
    }
    await selectItem(page, row.dataset.shelfItem);
  }
  if (row?.dataset.shelfClip) await selectClip(page, row.dataset.shelfClip);
}

/** Double-clicking an item opens its file; the browser previews it in the side panel's file tab, never a new tab. */
function openItem(page: ShelfPage, id: string): void {
  const item = itemById(page, id);
  if (!item || !hasFile(item)) return;
  const opened = page.host.nativeFiles?.open(item.relative_path);
  if (opened) { opened.catch((error) => showAdmissionError(page, error, uiText.text("shelf.request.shelf-request-failed"))); return; }
  const detail = { tab: "files", target: { subject: { kind: "shelf_item", id: item.item_id }, title: item.name }, focus: true };
  document.dispatchEvent(new CustomEvent("molis:side-open", { detail, cancelable: true }));
}

async function directoryDoubleClick(page: ShelfPage, event: Event): Promise<void> {
  const itemRow = closest(event, "[data-shelf-item]");
  if (itemRow?.dataset.shelfItem && !itemRow.dataset.shelfChild && !closest(event, "[data-shelf-row-action]")) {
    event.preventDefault();
    openItem(page, itemRow.dataset.shelfItem);
    return;
  }
  const row = closest(event, "[data-shelf-clip]");
  if (!row?.dataset.shelfClip || closest(event, "[data-shelf-row-action]")) return;
  event.preventDefault();
  try {
    await makeClipCurrent(page, row.dataset.shelfClip, row.querySelector<HTMLElement>("[data-shelf-row-action=copy]")!);
  } catch (error) {
    showAdmissionError(page, error, uiText.text("shelf.request.shelf-request-failed"));
  }
}

/** Rows dragged to the edge of the window go on as a real AppKit drag, so Finder and upload fields take the files themselves. */
function carryOut(page: ShelfPage, event: Event): void {
  const native = page.host.nativeFiles, named = (event as CustomEvent<SurfaceCarryOut>).detail.items.map((item) => item.id);
  // All that are picked go with one of them, also more than the workbench itself would carry.
  const ids = named.length > 1 && page.selection.has(named[0]!) ? page.selection : new Set(named);
  const takeaway = native ? items(page).filter((item) => ids.has(item.item_id) && hasFile(item)) : [];
  // A failed run has nothing to hand over: the row stays in the workbench's hand.
  if (!native || !takeaway.length) return;
  event.preventDefault();
  native.drag(takeaway.map((item) => item.relative_path), takeaway.map((item) => item.item_id))
    .catch((error) => { if (!isAbort(error)) page.stickyHint = { error }; renderBar(page, page.lastBarKind); });
}

async function findLocalFiles(page: ShelfPage): Promise<void> {
  const native = page.host.nativeFiles;
  if (!native?.pick) return;
  try {
    const files = await native.pick((page.search?.value || "").trim());
    if (!page.lifetime.alive || !files.length) return;
    await admitFiles(page, files);
    if (page.search) page.search.value = "";
    paintLists(page);
  } catch (error) {
    // A rejected search has no file to open. Keep the field available for another trusted click.
    if (!page.lifetime.alive || isAbort(error)) return;
    page.stickyHint = { error };
    renderBar(page, page.lastBarKind);
  }
}

export function installDirectory(page: ShelfPage): void {
  const { lifetime, directory, search } = page;
  lifetime.listen(page.bench.querySelector<HTMLElement>("[data-shelf-open-file]"), "click", () => {
    if (page.selected && !page.selClip && page.host.nativeFiles) openItem(page, page.selected.item_id);
  });
  const dialog = page.bench.querySelector<HTMLDialogElement>("[data-shelf-note-dialog]")!;
  lifetime.listen(dialog.querySelector("[data-shelf-note-close]"), "click", () => dialog.close());
  lifetime.listen(dialog, "submit", async event => {
    event.preventDefault();
    const field = dialog.querySelector("textarea")!, save = dialog.querySelector<HTMLButtonElement>("[type=submit]")!;
    const errorLine = dialog.querySelector<HTMLElement>("[role=alert]")!;
    if (save.disabled) return;
    if (!field.value.trim()) { field.focus(); return; }
    save.disabled = field.readOnly = errorLine.hidden = true;
    try {
      // A note containing just a link is still a text file. The paste route would fetch the linked page.
      const saved = await admitSource(page, new File([field.value], uiText.text("shelf.ui.note-name") + ".txt", { type: "text/plain" }));
      field.value = "";
      const active = dialog.open;
      dialog.close();
      applySnapshot(page, saved.snapshot, active ? saved.item?.item_id : undefined);
    } catch (error) {
      if (!isAbort(error)) { errorLine.hidden = false; molisWorkRequest.show(errorLine, error); }
    } finally { save.disabled = field.readOnly = false; }
  });
  lifetime.listen(directory, "click", (event) => directoryClick(page, event));
  lifetime.listen(directory, "dblclick", (event) => directoryDoubleClick(page, event));
  lifetime.listen(directory, SURFACE_CARRY_OUT_EVENT, (event) => carryOut(page, event));
  lifetime.listen(directory, "keydown", (event) => {
    const key = event as KeyboardEvent;
    listKey(page, key);
    if (key.key !== "Escape" || key.defaultPrevented || key.isComposing || key.altKey || key.ctrlKey || key.metaKey || key.shiftKey) return;
    const menu = directory.querySelector<HTMLElement>("[data-shelf-side-menu]");
    if (!menu || menu.hidden) return;
    key.preventDefault(); key.stopPropagation(); menu.hidden = true;
    directory.querySelector<HTMLButtonElement>("[data-shelf-side-more]")?.focus();
  });
  lifetime.listen(search, "input", () => {
    clearShelfSelection(page);
    if (page.findTimer) lifetime.clearTimeout(page.findTimer);
    page.findTimer = lifetime.timeout(() => { void findLocalFiles(page); }, 220);
  });
}
