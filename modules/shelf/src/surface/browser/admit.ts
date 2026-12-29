import type { SettingsValues } from "@molis-ai/molis-work-contracts/platform/settings";
import { MATERIAL_FILE_MAX_BYTES } from "@molis-ai/molis-work-contracts/services/conversation-attachments";
import { isAbort, stepOf } from "@molis-ai/molis-work-plugin-sdk/browser";
import { SHELF_FOLDER_MAX_ENTRIES, isFileUrl } from "../../action-schema.js";
import type { ShelfDeviceSettings } from "../../contract.js";
import { applyDeviceValues, batchFailure, bufferToBase64, deviceChange, post } from "./dom.js";
import { beginSelection, batch, clipById, hasFile, itemById, renderBar, type Item, type SettingsPatch, type ShelfPage, type SnapshotAnswer } from "./model.js";
import { expandShelfStage, flushEdit, saveCopies, showProblem } from "./preview.js";
import { applySnapshot, followElsewhere, load } from "./rows.js";

const uiText = globalThis.t;

const readEntries = (reader: FileSystemDirectoryReader, signal: AbortSignal): Promise<FileSystemEntry[]> => new Promise((resolve, reject) => {
  const found: FileSystemEntry[] = [];
  const step = () => reader.readEntries((batchEntries) => {
    if (signal.aborted) { reject(signal.reason); return; }
    if (!batchEntries.length) { resolve(found); return; }
    found.push(...batchEntries);
    step();
  }, reject);
  step();
});

const fileOf = (entry: FileSystemFileEntry): Promise<File> => new Promise((resolve, reject) => entry.file(resolve, reject));

async function walkEntry(entry: FileSystemEntry, prefix: string, into: { relative: string; file: File }[], signal: AbortSignal): Promise<void> {
  signal.throwIfAborted();
  if (entry.isFile) {
    if (into.length >= SHELF_FOLDER_MAX_ENTRIES) throw new Error(uiText.text("shelf.error.folder-file-count", { limit: SHELF_FOLDER_MAX_ENTRIES }));
    into.push({ relative: prefix + entry.name, file: await fileOf(entry as FileSystemFileEntry) });
    return;
  }
  if (!entry.isDirectory) return;
  for (const child of await readEntries((entry as FileSystemDirectoryEntry).createReader(), signal)) await walkEntry(child, prefix + entry.name + "/", into, signal);
}

async function admitFolder(page: ShelfPage, entry: FileSystemDirectoryEntry): Promise<SnapshotAnswer> {
  const found: { relative: string; file: File }[] = [];
  const { signal } = page.lifetime;
  for (const child of await readEntries(entry.createReader(), signal)) await walkEntry(child, "", found, signal);
  if (!found.length) throw new Error(uiText.text("shelf.admit.empty-folder"));
  if (found.reduce((total, file) => total + file.file.size, 0) > MATERIAL_FILE_MAX_BYTES) throw new Error(uiText.text("shelf.admit.this-folder-is-over-32"));
  const entries = [];
  for (const file of found) {
    signal.throwIfAborted();
    entries.push({ relative: file.relative, bytes_base64: bufferToBase64(new Uint8Array(await file.file.arrayBuffer())), mime: file.file.type || "" });
  }
  signal.throwIfAborted();
  return post(page, "/folders", { name: entry.name, entries });
}

type Source = File | FileSystemEntry;
export async function admitSource(page: ShelfPage, source: Source): Promise<SnapshotAnswer> {
  if ("isDirectory" in source && source.isDirectory) return admitFolder(page, source as FileSystemDirectoryEntry);
  const file = source instanceof File ? source : await fileOf(source as FileSystemFileEntry);
  page.lifetime.assertCurrent();
  if (file.size > MATERIAL_FILE_MAX_BYTES) throw new Error(uiText.text("shelf.error.file-too-large", { limit: MATERIAL_FILE_MAX_BYTES / 1024 / 1024 }));
  const bytes = await file.arrayBuffer();
  page.lifetime.assertCurrent();
  return post(page, "/items", { filename: file.name, mime: file.type, bytes_base64: bufferToBase64(new Uint8Array(bytes)) });
}

/** One line per drop target. Successful files take their place in the list. Only a failed line keeps its original file for retry. */
export async function admitFiles(page: ShelfPage, files: readonly Source[]): Promise<void> {
  const container = page.bench.querySelector<HTMLElement>("[data-shelf-admissions]")!;
  const single = files.length === 1;
  const request = beginSelection(page);
  const tasks = files.map(source => {
    const row = document.createElement("div");
    const name = document.createElement("span");
    name.textContent = source.name;
    name.translate = false;
    const status = document.createElement("span");
    row.append(name, status);
    container.append(row);
    async function run() {
      status.className = "mw-loading";
      status.textContent = uiText.text("shelf.panes.reading-this-file");
      try {
        const before = page.snapshot;
        const payload = await admitSource(page, source);
        if (!page.lifetime.alive) return;
        row.remove();
        const open = single && page.selectionRequest === request && !page.editing && !page.editLoading ? payload.item?.item_id : undefined;
        if (before === page.snapshot) applySnapshot(page, payload.snapshot, open);
        else {
          // Concurrent drops can finish in either order. Read the completed list without submitting again.
          if (open) page.wantedId = open;
          await load(page, page.lifetime.signal);
        }
      } catch (error) {
        if (!page.lifetime.alive) return;
        if (isAbort(error)) { row.remove(); return; }
        status.className = "shelf-read-error";
        molisWorkRequest.show(status, error, uiText.text("shelf.admit.could-not-add-material"), { retry: run });
        if (stepOf(error) === "retry") return;
        const retry = document.createElement("button");
        retry.type = "button";
        retry.className = "mw-btn mw-btn--ghost mw-btn--sm";
        retry.textContent = uiText.text("common.control.retry");
        retry.onclick = run;
        status.append(" ", retry);
      }
    }
    return run;
  });
  for (const run of tasks) {
    if (!page.lifetime.alive) return;
    await run();
  }
}

export function showAdmissionError(page: ShelfPage, error: unknown, title = uiText.text("shelf.admit.could-not-add-material")): void {
  if (!page.lifetime.alive || isAbort(error)) return;
  expandShelfStage(page, true);
  if (!page.selected) {
    showProblem(page, title, error);
    page.stickyHint = molisWorkRequest.text(error, title);
  } else page.stickyHint = { error };
  renderBar(page, page.lastBarKind);
}

function sayHint(page: ShelfPage, text: string, ms?: number): void {
  page.stickyHint = text;
  renderBar(page, page.lastBarKind);
  if (!ms) return;
  page.lifetime.timeout(() => {
    if (page.stickyHint !== text) return;
    page.stickyHint = "";
    renderBar(page, page.lastBarKind);
  }, ms);
}

const clipButton = (page: ShelfPage, id: string): HTMLElement | null =>
  page.directory.querySelector(`[data-shelf-clip="${CSS.escape(id)}"] [data-shelf-row-action=copy]`);
const copyClip = (button: HTMLElement, text: string): Promise<boolean> =>
  window.molisCopy!(button, text, { done: uiText.text("shelf.clips.copied"), failed: uiText.text("shelf.clips.could-not-copy") });

export async function makeClipCurrent(page: ShelfPage, clipId: string, button: HTMLElement): Promise<void> {
  const clip = clipById(page, clipId);
  if (!clip) return;
  // The menu is shared by every clip. Only its row owns the transient copy state.
  const menu = button.dataset.shelfFileAction === "copy";
  const row = menu ? clipButton(page, clipId) : button;
  if (!row) return;
  const request = beginSelection(page);
  const current = () => page.selectionRequest === request && row.isConnected && (!menu || page.selClip?.clip_id === clipId);
  const copied = await copyClip(row, clip.body);
  if (!page.lifetime.alive) return;
  if (menu && current()) {
    sayHint(page, copied ? uiText.text("shelf.clips.copied") : uiText.text("shelf.clips.could-not-copy"), 2500);
  }
  if (!copied || !clipById(page, clipId)) return;
  const payload = await post<SnapshotAnswer>(page, "/clipboard", { text: clip.body });
  if (!page.lifetime.alive) return;
  // A different preview, selection or copy owns the page now. Refresh the clipboard marker without taking that selection.
  if (!current()) return followElsewhere(page);
  page.selected = null;
  page.selection.clear();
  page.selClip = payload.clip || (payload.snapshot.clipboard || []).find((item) => item.clip_id === clipId) || clip;
  page.clipSelection = new Set([page.selClip.clip_id]);
  const focused = document.activeElement === row;
  applySnapshot(page, payload.snapshot);
  clipButton(page, clipId)?.replaceWith(row);
  if (focused) row.focus({ preventScroll: true });
}

export async function copyFiles(page: ShelfPage, picked: readonly Item[]): Promise<void> {
  await flushEdit(page);
  const files = picked.map(item => itemById(page, item.item_id)).filter(hasFile);
  if (!page.host.nativeFiles && files.some(file => file.kind === "folder")) throw new Error(uiText.text("shelf.preview.download-folder"));
  const native = page.host.nativeFiles?.copy(files.map((item) => item.relative_path));
  if (native) { await native; sayHint(page, uiText.text("shelf.clips.copied"), 2500); return; }
  if (files.length && await saveCopies(page, files)) sayHint(page, uiText.text("shelf.files.download-started"));
}

export async function copyShelfItem(page: ShelfPage, id: string): Promise<void> {
  const item = itemById(page, id);
  if (item) await copyFiles(page, [item]);
}

export async function joinClips(page: ShelfPage, ids: readonly string[]): Promise<void> {
  let lastId = "", done = 0, next = page.snapshot;
  try {
    for (const id of ids) {
      const payload = await post<SnapshotAnswer>(page, "/clipboard/" + encodeURIComponent(id) + "/material");
      lastId = payload.item?.item_id || lastId;
      next = payload.snapshot;
      done += 1;
    }
  } catch (error) {
    if (done && !isAbort(error)) throw batchFailure(done, error);
    throw error;
  } finally {
    if (done) { page.selClip = null; page.clipSelection = new Set(); applySnapshot(page, next, lastId); }
  }
}

export async function shelveClipboard(page: ShelfPage): Promise<void> {
  const pasted = (await (page.host.pickMaterialText ? page.host.pickMaterialText() : navigator.clipboard.readText()))?.trim();
  if (!pasted || isFileUrl(pasted)) return;
  const recorded = await post<SnapshotAnswer>(page, "/clipboard", { text: pasted });
  if (!recorded.clip) { applySnapshot(page, recorded.snapshot); return; }
  page.snapshot = recorded.snapshot;
  const admitted = await post<SnapshotAnswer>(page, "/items", { text: pasted }, "text");
  applySnapshot(page, admitted.snapshot, admitted.item?.item_id);
}

export async function copySelection(page: ShelfPage): Promise<void> {
  if (page.selClip) {
    const button = clipButton(page, page.selClip.clip_id);
    if (button) await copyClip(button, page.selClip.body);
    return;
  }
  const picked = batch(page).filter(hasFile);
  if (picked.length) await copyFiles(page, picked);
}

const BAR = "shelf.action_bar";
const barFailed = () => uiText.text("shelf.settings.save-failed");

function rememberBar(page: ShelfPage, response: SettingsValues): ShelfDeviceSettings {
  const item = response.values[0], { settings } = page.snapshot;
  if (!settings || item?.state !== "ok" || item.key !== BAR) throw new Error(barFailed());
  const current = applyDeviceValues(settings, response);
  page.snapshot = { ...page.snapshot, settings: current, action_bar_revision: item.revision };
  return current;
}

/** The bar as it is kept now. Another page may have changed it, Settings › Shelf most of all. */
export const readBar = async (page: ShelfPage): Promise<ShelfDeviceSettings> => rememberBar(page, await post<SettingsValues>(page, "/preferences/read", { keys: [BAR] }));

/** Changes one thing on the bar as it is kept now: the last write wins, so one made from what this page once read would undo another page's. */
export async function saveSettings(page: ShelfPage, change: (now: ShelfDeviceSettings) => SettingsPatch): Promise<ShelfDeviceSettings> {
  const now = await readBar(page);
  return rememberBar(page, await post<SettingsValues>(page, "/preferences/write", {
    key: BAR, layer: "personal", expected_revision: page.snapshot.action_bar_revision, request_id: crypto.randomUUID(), change: deviceChange(now, BAR, change(now)),
  }));
}
