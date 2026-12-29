import type { ArtifactReference } from "@molis-ai/molis-work-contracts/modules/artifacts";
import { isAbort, stepOf } from "@molis-ai/molis-work-plugin-sdk/browser";
import { admitFiles, copyFiles, saveSettings, showAdmissionError } from "./admit.js";
import { benchClick } from "./bench.js";
import { arranged, bindDragReorder, closest, post, read } from "./dom.js";
import { beginSelection, actionOrder, clipById, itemById, renderBar, syncShelfLayout, type ShelfPage, type SnapshotAnswer } from "./model.js";
import { expandShelfStage, flushEdit, focusEditor, paintPreview, saveCopy, startEdit, syncShelfContext, syncShelfStage, turnSlide } from "./preview.js";
import { applySnapshot, stopEdit, paintLists, setMultiMode, updateFoot } from "./rows.js";
import { cancelJob, runJob } from "./run.js";

const uiText = globalThis.t;

function repaintSelection(page: ShelfPage): void {
  page.listTop = page.directory.querySelector(".shelf-side-scroll")!.scrollTop;
  paintLists(page);
  paintPreview(page);
  syncShelfStage(page);
  page.bench.querySelector<HTMLElement>("[data-shelf-collapse]")?.focus({ preventScroll: true });
}

function openSelection(page: ShelfPage): void {
  page.returnTo = undefined;
  page.stickyHint = "";
  page.editing = false;
  page.selectedChild = null;
  page.pending = null;
  page.compare = false;
  page.compareSourceId = null;
  // A document that could not be read answers with the reason as its text: opening it again asks again.
  page.documents.clear();
  repaintSelection(page);
}

export async function selectChild(page: ShelfPage, itemId: string, relative: string): Promise<void> {
  const request = beginSelection(page);
  await flushEdit(page);
  if (request !== page.selectionRequest || !page.lifetime.alive) return;
  page.editing = false;
  page.selClip = null;
  const folder = itemById(page, itemId);
  if (!folder) return;
  if (page.multiMode) setMultiMode(page, false);
  page.clipSelection.clear();
  page.selected = folder;
  // The folder locates the child for reading. It was never picked for a batch.
  page.selection.clear();
  page.selectedChild = { item_id: itemId, relative };
  page.pending = null;
  page.compare = false;
  repaintSelection(page);
}

export async function selectItem(page: ShelfPage, id: string): Promise<void> {
  const request = beginSelection(page);
  await flushEdit(page);
  if (request !== page.selectionRequest || !page.lifetime.alive) return;
  const item = itemById(page, id);
  if (!item) return;
  if (!page.selection.has(id)) page.selection = new Set([id]);
  page.selected = item;
  page.selClip = null;
  page.clipSelection.clear();
  openSelection(page);
}

export async function selectClip(page: ShelfPage, id: string): Promise<void> {
  const request = beginSelection(page);
  await flushEdit(page);
  if (request !== page.selectionRequest || !page.lifetime.alive) return;
  if (!page.clipSelection.has(id)) page.clipSelection = new Set([id]);
  page.selClip = clipById(page, id) ?? null;
  page.selected = null;
  page.selection.clear();
  openSelection(page);
}

const anchors = new WeakMap<Element, string>();
const idOf = (row: HTMLElement) => row.dataset.shelfItem ?? row.dataset.shelfClip!;
const optionRows = (list: Element) => [...list.querySelectorAll<HTMLElement>("[role=option]:not([data-shelf-child])")];

export function pick(page: ShelfPage, row: HTMLElement, how: "toggle" | "range" | "all" | "clear", start = row): void {
  beginSelection(page);
  const list = row.parentElement!;
  const rows = optionRows(list);
  const id = idOf(row);
  const clips = !!row.dataset.shelfClip;
  let chosen = clips ? page.clipSelection : page.selection;
  if (how === "range") {
    const anchor = rows.find(entry => idOf(entry) === anchors.get(list)) ?? start;
    anchors.set(list, idOf(anchor));
    const a = rows.indexOf(anchor), b = rows.indexOf(row);
    chosen = new Set(rows.slice(Math.min(a, b), Math.max(a, b) + 1).map(idOf));
  } else {
    anchors.set(list, id);
    if (how === "all") chosen = new Set(rows.map(idOf));
    else if (how === "clear") { chosen.clear(); anchors.delete(list); setMultiMode(page, false); }
    else {
      if (!clips && page.selected?.group !== row.dataset.shelfGroup) chosen.clear();
      if (chosen.has(id)) chosen.delete(id);
      else chosen.add(id);
    }
  }
  const current = chosen.has(id) ? id : chosen.values().next().value;
  if (page.bench.dataset.expanded === "true") {
    expandShelfStage(page, false);
    page.preview.replaceChildren();
    page.documentReads.abort();
    page.zooms.splice(0).forEach(zoom => zoom.dispose());
    page.documents.clear();
  }
  page.selectedChild = null;
  page.selection = clips ? new Set() : chosen;
  page.clipSelection = clips ? chosen : new Set();
  page.selected = !clips && current ? itemById(page, current) ?? null : null;
  page.selClip = clips && current ? clipById(page, current) ?? null : null;
  syncShelfContext(page);
  for (const entry of page.directory.querySelectorAll<HTMLElement>("[role=option]")) {
    const on = entry.parentElement === list && !entry.dataset.shelfChild && chosen.has(idOf(entry));
    entry.classList.toggle("is-on", on);
    entry.setAttribute("aria-selected", String(on));
  }
  updateFoot(page);
  row.focus({ preventScroll: true });
}

export function listKey(page: ShelfPage, event: KeyboardEvent): void {
  if (event.isComposing || event.defaultPrevented || event.altKey || !(event.target instanceof HTMLElement)) return;
  const row = event.target.closest<HTMLElement>("[role=option]");
  if (!row) return;
  const key = event.key;
  if (key === "ArrowRight" || key === "ArrowLeft") {
    const controls = [row, ...row.querySelectorAll<HTMLElement>("button:not([aria-disabled=true])")];
    const next = controls[controls.indexOf(event.target) + (key === "ArrowRight" ? 1 : -1)];
    if (next) { event.preventDefault(); next.focus(); }
    return;
  }
  if (event.target !== row) return;
  if (key === "Enter" || (row.dataset.shelfChild && key === " ")) {
    event.preventDefault();
    if (!event.repeat) { setMultiMode(page, false); row.click(); }
    return;
  }
  if (row.dataset.shelfChild) return;
  if (event.shiftKey && (key === "ArrowUp" || key === "ArrowDown")) {
    event.preventDefault();
    const rows = optionRows(row.parentElement!);
    const next = rows[rows.indexOf(row) + (key === "ArrowDown" ? 1 : -1)];
    if (next) { pick(page, next, "range", row); next.scrollIntoView({ block: "nearest" }); }
    return;
  }
  const how = key === " " ? "toggle" : key === "Escape" ? "clear" : (event.ctrlKey || event.metaKey) && key.toLowerCase() === "a" ? "all" : null;
  if (!how) return;
  event.preventDefault();
  event.stopPropagation();
  if (!event.repeat) pick(page, row, how);
}

export function installArrange(page: ShelfPage): void {
  bindDragReorder({
    container: page.bar,
    selector: "[data-shelf-act-slot]",
    listen: (target, name, cb) => page.lifetime.listen(target, name, cb),
    canStart: () => page.arranging,
    initialOrder: () => [...actionOrder(page)],
    onStart: (row) => { page.dragSlot = row.dataset.shelfActSlot || ""; },
    reflow: (list, move) => window.molisReflow!(list, move),
    onDrop: async (order) => {
      page.dragSlot = "";
      page.dragOrder = null;
      try { await saveSettings(page, now => ({ action_order: arranged(order, now.action_order) })); }
      catch (error) { if (!page.lifetime.alive) return; if (!isAbort(error)) page.stickyHint = { error }; }
      renderBar(page, page.lastBarKind);
    },
    onCancel: () => { page.dragSlot = ""; page.dragOrder = null; renderBar(page, page.lastBarKind); },
  });
}

export function installMaterial(page: ShelfPage): void {
  const { bench, lifetime } = page;
  const dialog = bench.querySelector<HTMLDialogElement>("[data-shelf-material-dialog]");
  const status = bench.querySelector<HTMLElement>("[data-shelf-material-status]");
  const refresh = bench.querySelector<HTMLElement>("[data-shelf-material-refresh]");
  const save = bench.querySelector<HTMLButtonElement>("[data-shelf-material-save]");
  const body = bench.querySelector<HTMLElement>("[data-shelf-material-body]");
  const destination = bench.querySelector<HTMLElement>("[data-shelf-material-destination]");
  if (!dialog || !status || !save || !body || !destination) return;
  lifetime.listen(dialog, "close", () => { page.materialTicket++; page.materialPreview = null; });
  lifetime.listen(bench.querySelector("[data-shelf-material-close]"), "click", () => dialog.close());
  const open = async () => {
    if (!page.selected || !page.projectPrefix) return;
    const id = page.selected.item_id, ticket = ++page.materialTicket;
    page.materialPreview = null;
    if (refresh) refresh.hidden = false;
    save.disabled = true;
    status.textContent = uiText.text("shelf.material.reading-the-full-text");
    body.textContent = "";
    destination.textContent = "";
    if (!dialog.open) dialog.showModal();
    try {
      await flushEdit(page);
      await page.editWrites;
      const data = await read<{ fingerprint: string; project_title: string; payload: { title: string; text: string } }>(page, "/items/" + encodeURIComponent(id) + "/project-material", uiText.text("shelf.material.could-not-read-the-material"));
      if (ticket !== page.materialTicket) return;
      page.materialPreview = { id, fingerprint: data.fingerprint };
      destination.textContent = data.project_title + " / " + data.payload.title;
      body.textContent = data.payload.text;
      status.textContent = uiText.text("shelf.material.review-the-text-before-saving");
      save.disabled = false;
    } catch (error) {
      if (page.lifetime.alive && ticket === page.materialTicket && !isAbort(error)) {
        if (refresh) refresh.hidden = stepOf(error) === "retry";
        molisWorkRequest.show(status, error, uiText.text("shelf.material.could-not-read-the-material"), { retry: open });
      }
    }
  };
  lifetime.listen(bench.querySelector("[data-shelf-project-material]"), "click", open);
  lifetime.listen(refresh, "click", open);
  lifetime.listen(bench.querySelector("[data-shelf-material-form]"), "submit", async (event) => {
    event.preventDefault();
    const current = page.materialPreview;
    if (!current || save.disabled) return;
    const ticket = page.materialTicket;
    save.disabled = true;
    status.textContent = uiText.text("shelf.material.saving");
    try {
      const result = await post<{ version: number }>(page, "/items/" + encodeURIComponent(current.id) + "/project-material", { expected_fingerprint: current.fingerprint });
      if (ticket === page.materialTicket) status.textContent = uiText.text("shelf.material.saved-to-project-knowledge", { version: result.version });
    } catch (error) {
      if (!page.lifetime.alive || ticket !== page.materialTicket) return;
      if (!isAbort(error)) molisWorkRequest.show(status, error, undefined, { retry_save: () => save.click() });
      save.disabled = false;
    }
  });
}

export function installResult(page: ShelfPage): void {
  const { bench, lifetime } = page;
  const q = <T extends HTMLElement>(selector: string) => bench.querySelector<T>(selector);
  const dialog = q<HTMLDialogElement>("[data-shelf-result-dialog]");
  const openButton = q<HTMLButtonElement>("[data-shelf-receive-open]");
  const select = q<HTMLSelectElement>("[data-shelf-result-choice]");
  const body = q("[data-shelf-result-body]");
  const status = q("[data-shelf-result-status]");
  const refresh = q("[data-shelf-result-refresh]");
  const receive = q<HTMLButtonElement>("[data-shelf-result-receive]");
  if (!dialog || !openButton || !select || !body || !status || !receive) return;
  openButton.hidden = !page.projectPrefix;
  let ticket = 0;
  let choices: { title: string; reference: ArtifactReference; version: number }[] = [];
  let current: { text: string; fingerprint: string; source: { reference: ArtifactReference } } | null = null;
  const failed = (token: number, error: unknown, retry: () => void) => {
    if (lifetime.alive && token === ticket && !isAbort(error)) molisWorkRequest.show(status, error, uiText.text("shelf.result.could-not-read-result"), { retry });
  };
  const preview = async () => {
    const candidate = choices[Number(select.value)], token = ++ticket;
    current = null;
    receive.disabled = true;
    body.textContent = "";
    if (!candidate) { status.textContent = uiText.text("shelf.result.no-saved-reports-or-changes"); return; }
    status.textContent = uiText.text("shelf.material.reading-the-full-text");
    try {
      const value = await read<{ text: string; fingerprint: string; source: { reference: ArtifactReference } }>(page, "/project-result?version_uuid=" + encodeURIComponent(candidate.reference.version_uuid), uiText.text("shelf.result.could-not-read-result"));
      if (token !== ticket) return;
      current = value;
      body.textContent = value.text;
      receive.disabled = false;
      status.textContent = uiText.text("shelf.result.receive-a-personal-shelf-copy");
    } catch (error) { failed(token, error, preview); }
  };
  const loadChoices = async () => {
    const token = ++ticket;
    current = null;
    receive.disabled = true;
    if (refresh) refresh.hidden = false;
    select.disabled = true;
    body.textContent = "";
    status.textContent = uiText.text("shelf.result.reading-project-results");
    try {
      await flushEdit(page);
      const value = await read<{ results: typeof choices }>(page, "/project-results", uiText.text("shelf.result.could-not-read-result"));
      if (token !== ticket) return;
      choices = value.results;
      select.replaceChildren(...choices.map((item, index) => {
        const option = document.createElement("option");
        option.value = String(index);
        option.textContent = item.title + " · v" + item.version;
        return option;
      }));
      select.disabled = !choices.length;
      await preview();
    } catch (error) {
      if (refresh && token === ticket && stepOf(error) === "retry") refresh.hidden = true;
      failed(token, error, loadChoices);
    }
  };
  lifetime.listen(openButton, "click", () => { dialog.showModal(); void loadChoices(); });
  lifetime.listen(q("[data-shelf-result-close]"), "click", () => dialog.close());
  lifetime.listen(refresh, "click", () => { void loadChoices(); });
  lifetime.listen(dialog, "close", () => { ticket++; current = null; });
  lifetime.listen(select, "change", () => { void preview(); });
  lifetime.listen(q("[data-shelf-result-form]"), "submit", async (event) => {
    event.preventDefault();
    if (!current || receive.disabled) return;
    const value = current, token = ticket;
    receive.disabled = true;
    status.textContent = uiText.text("shelf.result.receiving-result");
    try {
      const result = await post<SnapshotAnswer>(page, "/project-result", { reference: value.source.reference, expected_fingerprint: value.fingerprint });
      const active = token === ticket;
      if (active) dialog.close();
      applySnapshot(page, result.snapshot, active ? result.item?.item_id : undefined);
    } catch (error) {
      if (lifetime.alive && token === ticket) { if (!isAbort(error)) molisWorkRequest.show(status, error); receive.disabled = false; }
    }
  });
}

async function toggleCompare(page: ShelfPage): Promise<void> {
  if (!page.selected || page.selected.group !== "result") return;
  await flushEdit(page);
  page.compare = !page.compare;
  page.compareSourceId = page.compare ? page.selected.source_item_id : null;
  paintPreview(page);
}

function typedInEditor(page: ShelfPage, event: Event): void {
  const editor = closest(event, "[data-shelf-editor]") as HTMLTextAreaElement | null;
  if (!editor || !page.editing) return;
  const text = editor.value;
  page.editDraft = text;
  const itemId = page.editBase?.id;
  if (page.editTimer) page.lifetime.clearTimeout(page.editTimer);
  page.editTimer = page.lifetime.timeout(() => {
    page.editTimer = 0;
    saveCopy(page, itemId, text).catch(() => undefined);
  }, 400);
}

export function installControls(page: ShelfPage): void {
  const { lifetime, bench, preview, fileInput } = page;
  const on = (selector: string) => bench.querySelector<HTMLElement>(selector);
  const menu = on("[data-shelf-more-menu]")!;
  lifetime.listen(menu, "toggle", () => {
    if (!menu.matches(":popover-open")) return;
    const trigger = on("[data-shelf-more]")!.getBoundingClientRect();
    const maxTop = innerHeight - menu.offsetHeight - 6;
    menu.style.bottom = "auto";
    menu.style.top = Math.max(6, Math.min(maxTop, trigger.bottom + 5 <= maxTop ? trigger.bottom + 5 : trigger.top - menu.offsetHeight - 5)) + "px";
    menu.scrollTop = 0;
  });
  lifetime.listen(bench, "click", (event) => benchClick(page, event));
  lifetime.listen(on("[data-shelf-run]"), "click", () => runJob(page));
  lifetime.listen(on("[data-shelf-cancel]"), "click", () => cancelJob(page));
  lifetime.listen(preview, "input", (event) => typedInEditor(page, event));
  lifetime.listen(on("[data-shelf-back]"), "click", () => { page.pending = null; paintPreview(page); });
  lifetime.listen(on("[data-shelf-compare]"), "click", () => toggleCompare(page));
  lifetime.listen(on("[data-shelf-edit]"), "click", async () => {
    if (!page.editing) { await startEdit(page); return; }
    try { await stopEdit(page); } catch { focusEditor(page); }
  });
  lifetime.listen(on("[data-shelf-copy-file]"), "click", async () => {
    if (!page.selected) return;
    try { await copyFiles(page, [page.selected]); }
    catch (error) { if (!lifetime.alive) return; if (!isAbort(error)) page.stickyHint = { error }; renderBar(page, page.lastBarKind); }
  });
  lifetime.listen(on("[data-shelf-prev]"), "click", () => turnSlide(page, -1));
  lifetime.listen(on("[data-shelf-next]"), "click", () => turnSlide(page, 1));
  lifetime.listen(on("[data-shelf-enlarge]"), "click", () => {
    bench.classList.add("is-reading");
    syncShelfLayout(page);
    on("[data-shelf-collapse]")?.focus({ preventScroll: true });
  });
  lifetime.listen(preview, "click", event => {
    if (closest(event, "[data-shelf-document]") && !closest(event, "a,button") && !window.getSelection()?.toString()) {
      bench.querySelector<HTMLButtonElement>("[data-shelf-enlarge]")?.click();
    }
  });
  lifetime.listen(fileInput, "change", async () => {
    if (!fileInput) return;
    const files = [...(fileInput.files || [])];
    try { if (files.length) await admitFiles(page, files); }
    catch (error) { if (lifetime.alive) showAdmissionError(page, error); }
    finally { fileInput.value = ""; }
  });
}
