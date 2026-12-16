import { keepFailure } from "./api.js";
import { native } from "./files.js";
import type { Page, Progress } from "./state.js";
import type { Render } from "./types.js";
import type { Uploads } from "./uploads.js";

type Item = { entry: FileSystemEntry | null; file: File | null };
export function bindDrop(
  root: HTMLElement,
  page: Page,
  progress: Progress,
  { acceptUpload }: Uploads,
  render: Render,
  save: () => Promise<unknown>,
) {
  // Files and folders dragged onto the sources are taken like the ones picked (BLIND-16): files join 「选择文件」; a folder, in the web
  // page, is the folder source with its paths kept (the desktop app reads folders where they are, so there its files join the files).
  const dropped = async (items: Item[]) => {
    const files: File[] = [],
      folder: File[] = [];
    const read = (entry: FileSystemEntry) => new Promise<File>((resolve, reject) => (entry as FileSystemFileEntry).file(resolve, reject));
    const walk = async (entry: FileSystemEntry, into: File[]): Promise<void> => {
      if (entry.isFile) {
        const file = await read(entry);
        Object.defineProperty(file, "webkitRelativePath", { value: entry.fullPath.replace(/^\//, "") });
        into.push(file);
        return;
      }
      const reader = (entry as FileSystemDirectoryEntry).createReader();
      for (
        let batch = await new Promise<FileSystemEntry[]>((resolve, reject) => reader.readEntries(resolve, reject));
        batch.length;
        batch = await new Promise<FileSystemEntry[]>((resolve, reject) => reader.readEntries(resolve, reject))
      ) {
        for (const child of batch) await walk(child, into);
      }
    };
    // An item with no entry (a browser that gives none) is still its file.
    for (const { entry, file } of items) {
      if (entry?.isDirectory) await walk(entry, native ? files : folder);
      else if (entry) files.push(await read(entry));
      else if (file) files.push(file);
    }
    if (folder.length) await acceptUpload({ dataset: { upload: "directory" }, files: folder });
    if (files.length) await acceptUpload({ dataset: { upload: "files" }, files });
    return folder.length + files.length > 0;
  };
  window.molisDropZone?.(".ob-sources", (on) => document.querySelector(".ob-sources")?.toggleAttribute("data-dropping", on));
  root.addEventListener("dragover", (e) => {
    if (!(e.target as Element).closest?.(".ob-sources") || page.busy || !e.dataTransfer?.types?.includes("Files")) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "copy";
  });
  root.addEventListener("drop", async (e) => {
    if (!(e.target as Element).closest?.(".ob-sources") || page.busy || !e.dataTransfer?.types?.includes("Files")) return;
    e.preventDefault();
    // The items are read now: the drop's list is gone once this handler waits.
    const items = [...e.dataTransfer.items]
      .filter((item) => item.kind === "file")
      .map((item) => ({ entry: item.webkitGetAsEntry?.() || null, file: item.getAsFile() }));
    let changed = false;
    try {
      page.busy = true;
      render();
      changed = await dropped(items);
      if (changed) await save();
    } catch (failure) {
      page.error = keepFailure(failure);
    } finally {
      page.busy = false;
      progress.counting = null;
      render();
    }
  });
}
