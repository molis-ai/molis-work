import { renderBar } from "./bar.js";
import { isAbort, stepOf } from "@molis-ai/molis-work-plugin-sdk/browser";
import { bufferToBase64 } from "./dom.js";
import { expandShelfStage } from "./preview.js";
import { showProblem } from "./panes.js";
import { post } from "./request.js";
import { applySnapshot } from "./snapshot.js";
import type { ShelfPage, SnapshotAnswer } from "./types.js";

const uiText = globalThis.t;

const FOLDER_LIMIT = 32 * 1024 * 1024;

const readEntries = (reader: FileSystemDirectoryReader): Promise<FileSystemEntry[]> => new Promise((resolve, reject) => {
  const found: FileSystemEntry[] = [];
  const step = () => reader.readEntries((batch) => {
    if (!batch.length) { resolve(found); return; }
    found.push(...batch);
    step();
  }, reject);
  step();
});

const fileOf = (entry: FileSystemFileEntry): Promise<File> => new Promise((resolve, reject) => entry.file(resolve, reject));

interface Found { relative: string; file: File }

async function walkEntry(entry: FileSystemEntry, prefix: string, into: Found[]): Promise<void> {
  if (entry.isFile) {
    into.push({ relative: prefix + entry.name, file: await fileOf(entry as FileSystemFileEntry) });
    return;
  }
  if (!entry.isDirectory) return;
  for (const child of await readEntries((entry as FileSystemDirectoryEntry).createReader())) await walkEntry(child, prefix + entry.name + "/", into);
}

async function admitFolder(page: ShelfPage, entry: FileSystemDirectoryEntry): Promise<SnapshotAnswer> {
  const found: Found[] = [];
  for (const child of await readEntries(entry.createReader())) await walkEntry(child, "", found);
  if (!found.length) throw new Error(uiText.text("shelf.admit.empty-folder"));
  if (found.reduce((total, file) => total + file.file.size, 0) > FOLDER_LIMIT) throw new Error(uiText.text("shelf.admit.this-folder-is-over-32"));
  const entries = [];
  for (const file of found) entries.push({ relative: file.relative, bytes_base64: bufferToBase64(new Uint8Array(await file.file.arrayBuffer())), mime: file.file.type || "" });
  return post(page, "/folders", { name: entry.name, entries });
}

type Source = File | FileSystemEntry;

async function admit(page: ShelfPage, source: Source): Promise<SnapshotAnswer> {
  if ("isDirectory" in source && source.isDirectory) return admitFolder(page, source as FileSystemDirectoryEntry);
  const file = source instanceof File ? source : await fileOf(source as FileSystemFileEntry);
  return post(page, "/items", { filename: file.name, mime: file.type, bytes_base64: bufferToBase64(new Uint8Array(await file.arrayBuffer())) });
}

/** One line per drop target. Successful files take their place in the list. Only a failed line keeps its original file for retry. */
export async function admitFiles(page: ShelfPage, files: readonly Source[]): Promise<void> {
  const container = page.bench.querySelector<HTMLElement>("[data-shelf-admissions]")!;
  const single = files.length === 1;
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
        const payload = await admit(page, source);
        if (!page.lifetime.alive) return;
        row.remove();
        applySnapshot(page, payload.snapshot, single ? payload.item?.item_id : undefined);
      } catch (error) {
        if (!page.lifetime.alive) return;
        if (isAbort(error)) { row.remove(); return; }
        status.className = "shelf-read-error";
        molisWorkRequest.show(status, error, uiText.text("shelf.admit.could-not-add-material"), { retry: run });
        // A failed line always keeps its file for another try; the view already offers it when the failure's own step is a retry.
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

export function showAdmissionError(page: ShelfPage, error: unknown): void {
  if (!page.lifetime.alive || isAbort(error)) return;
  expandShelfStage(page, true);
  // The bar always says why (SYS-15); with nothing selected the preview shows it too, and only one of the two draws its controls.
  if (!page.selected) {
    showProblem(page, uiText.text("shelf.admit.could-not-add-material"), error);
    page.stickyHint = molisWorkRequest.text(error, uiText.text("shelf.admit.could-not-add-material"));
  } else page.stickyHint = { error };
  renderBar(page, page.lastBarKind);
}
