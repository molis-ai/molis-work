import type { SettingsValues } from "@molis-ai/molis-work-contracts/platform/settings";
import { MATERIAL_FILE_MAX_BYTES } from "@molis-ai/molis-work-contracts/services/conversation-attachments";
import { isAbort, stepOf } from "@molis-ai/molis-work-plugin-sdk/browser";
import { DEFAULT_SHORTCUT_KINDS, type ShelfDeviceSettings, type ShelfItemKind } from "../../contract.js";
import { applyDeviceValues, batchFailure, bufferToBase64, closest, deviceChange, failureCode, post } from "./dom.js";
import { batch, clipById, hasFile, itemById, renderBar, shortcutActions, type Item, type SettingsPatch, type ShelfPage, type SnapshotAnswer } from "./model.js";
import { download, expandShelfStage, flushEdit, paintPreview, showProblem, syncShelfStage } from "./preview.js";
import { applySnapshot } from "./rows.js";

const uiText = globalThis.t;
const COMPOSER_KINDS = ["pdf", "image", "markdown", "text", "website", "url", "file", "folder"] as const;

const readEntries = (reader: FileSystemDirectoryReader): Promise<FileSystemEntry[]> => new Promise((resolve, reject) => {
  const found: FileSystemEntry[] = [];
  const step = () => reader.readEntries((batchEntries) => {
    if (!batchEntries.length) { resolve(found); return; }
    found.push(...batchEntries);
    step();
  }, reject);
  step();
});

const fileOf = (entry: FileSystemFileEntry): Promise<File> => new Promise((resolve, reject) => entry.file(resolve, reject));

async function walkEntry(entry: FileSystemEntry, prefix: string, into: { relative: string; file: File }[]): Promise<void> {
  if (entry.isFile) { into.push({ relative: prefix + entry.name, file: await fileOf(entry as FileSystemFileEntry) }); return; }
  if (!entry.isDirectory) return;
  for (const child of await readEntries((entry as FileSystemDirectoryEntry).createReader())) await walkEntry(child, prefix + entry.name + "/", into);
}

async function admitFolder(page: ShelfPage, entry: FileSystemDirectoryEntry): Promise<SnapshotAnswer> {
  const found: { relative: string; file: File }[] = [];
  for (const child of await readEntries(entry.createReader())) await walkEntry(child, "", found);
  if (!found.length) throw new Error(uiText.text("shelf.admit.empty-folder"));
  if (found.reduce((total, file) => total + file.file.size, 0) > MATERIAL_FILE_MAX_BYTES) throw new Error(uiText.text("shelf.admit.this-folder-is-over-32"));
  const entries = [];
  for (const file of found) entries.push({ relative: file.relative, bytes_base64: bufferToBase64(new Uint8Array(await file.file.arrayBuffer())), mime: file.file.type || "" });
  return post(page, "/folders", { name: entry.name, entries });
}

type Source = File | FileSystemEntry;
async function admitSource(page: ShelfPage, source: Source): Promise<SnapshotAnswer> {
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
        const payload = await admitSource(page, source);
        if (!page.lifetime.alive) return;
        row.remove();
        applySnapshot(page, payload.snapshot, single ? payload.item?.item_id : undefined);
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

export function showAdmissionError(page: ShelfPage, error: unknown): void {
  if (!page.lifetime.alive || isAbort(error)) return;
  expandShelfStage(page, true);
  if (!page.selected) {
    showProblem(page, uiText.text("shelf.admit.could-not-add-material"), error);
    page.stickyHint = molisWorkRequest.text(error, uiText.text("shelf.admit.could-not-add-material"));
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
  if (!clip || !await copyClip(button, clip.body)) return;
  const payload = await post<SnapshotAnswer>(page, "/clipboard", { text: clip.body });
  page.selected = null;
  page.selection.clear();
  page.selClip = payload.clip || (payload.snapshot.clipboard || []).find((item) => item.clip_id === clipId) || clip;
  page.clipSelection = new Set([page.selClip.clip_id]);
  const focused = document.activeElement === button;
  applySnapshot(page, payload.snapshot);
  clipButton(page, clipId)?.replaceWith(button);
  if (focused) button.focus({ preventScroll: true });
}

export async function copyFiles(page: ShelfPage, picked: readonly Item[]): Promise<void> {
  await flushEdit(page);
  const files = picked.map(item => itemById(page, item.item_id)).filter(hasFile);
  const native = page.host.nativeFiles?.copy(files.map((item) => item.relative_path));
  if (native) { await native; sayHint(page, uiText.text("shelf.clips.copied"), 2500); return; }
  for (const item of files) download(page, item);
  sayHint(page, uiText.text("shelf.clips.copy-downloaded-the-desktop-app"));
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
  const pasted = (await (page.host.pickMaterialText ? page.host.pickMaterialText() : navigator.clipboard.readText().catch(() => "")))?.trim();
  if (!pasted || /^file:/i.test(pasted)) return;
  const recorded = await post<SnapshotAnswer>(page, "/clipboard", { text: pasted });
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

/** Submit against the bar shown to the person. A conflict refreshes just that group, keeping their draft open. */
export async function saveSettings(page: ShelfPage, patch: SettingsPatch, expected = page.snapshot.action_bar_revision): Promise<ShelfDeviceSettings> {
  const key = "shelf.action_bar", settings = page.snapshot.settings;
  if (!settings || !expected) throw new Error(uiText.text("shelf.settings.save-failed"));
  const remember = (response: SettingsValues) => {
    const item = response.values[0];
    if (item?.state !== "ok" || item.key !== key) throw new Error(uiText.text("shelf.settings.save-failed"));
    const current = applyDeviceValues(page.snapshot.settings ?? settings, response);
    page.snapshot = { ...page.snapshot, settings: current, action_bar_revision: item.revision };
    return current;
  };
  try {
    return remember(await post<SettingsValues>(page, "/preferences/write", { key, layer: "personal", expected_revision: expected, request_id: crypto.randomUUID(), change: deviceChange(settings, key, patch) }));
  } catch (error) {
    if (failureCode(error) === "shelf.conflict") remember(await post<SettingsValues>(page, "/preferences/read", { keys: [key] }));
    throw error;
  }
}

function composerHtml(): string {
  const names: Record<(typeof COMPOSER_KINDS)[number], string> = {
    pdf: "PDF", image: uiText.text("shelf.composer.images"), markdown: "Markdown", text: uiText.text("shelf.composer.text"),
    website: uiText.text("shelf.composer.web-page"), url: uiText.text("shelf.composer.link"), file: uiText.text("shelf.composer.other-files"), folder: uiText.text("shelf.composer.folder"),
  };
  const kinds = COMPOSER_KINDS.map((id) => '<label><input type="checkbox" name="kind" value="' + id + '"' + (DEFAULT_SHORTCUT_KINDS.includes(id) ? " checked" : "") + ">" + names[id] + "</label>").join("");
  return '<form class="shelf-action-composer" data-shelf-create-action><h2>' + uiText.text("shelf.bar.new-action") + "</h2><p>" + uiText.text("shelf.composer.one-line-about-what-to")
    + "</p><label>" + uiText.text("shelf.composer.name") + '<input class="shelf-action-field" name="name" required placeholder="' + uiText.text("shelf.composer.for-example-extract-contacts") + '"></label><label>'
    + uiText.text("shelf.composer.description") + '<textarea class="shelf-action-field" name="prompt" rows="5" required placeholder="' + uiText.text("shelf.composer.list-every-contact-in-the") + '"></textarea></label><fieldset><legend>'
    + uiText.text("shelf.composer.works-with") + "</legend>" + kinds + '</fieldset><p role="status" data-shelf-create-error></p><div class="shelf-form-actions"><button class="shelf-paper" type="button" data-shelf-create-cancel>'
    + uiText.text("shelf.composer.cancel") + '</button><button class="shelf-primary" type="submit">' + uiText.text("shelf.composer.save-action") + "</button></div></form>";
}

export async function showActionComposer(page: ShelfPage): Promise<void> {
  await flushEdit(page);
  page.editing = false;
  page.composingAction = true;
  page.arranging = false;
  page.stage.classList.remove("is-confirm", "is-run", "is-fail", "is-compare");
  expandShelfStage(page, true);
  page.preview.innerHTML = composerHtml();
  const form = page.preview.querySelector<HTMLFormElement>("[data-shelf-create-action]")!;
  form.dataset.revision = page.snapshot.action_bar_revision ?? "";
  form.dataset.shortcut = crypto.randomUUID();
  page.bar.innerHTML = "";
  page.preview.querySelector<HTMLInputElement>("input[name=name]")?.focus();
}

export async function submitComposer(page: ShelfPage, event: Event): Promise<void> {
  const form = closest(event, "[data-shelf-create-action]") as HTMLFormElement | null;
  if (!form) return;
  event.preventDefault();
  const data = new FormData(form);
  const status = form.querySelector<HTMLElement>("[data-shelf-create-error]");
  const kinds = data.getAll("kind").map(String);
  if (!kinds.length) { if (status) status.textContent = uiText.text("shelf.composer.choose-at-least-one-material"); return; }
  const buttons = [...form.querySelectorAll<HTMLButtonElement>("button")];
  buttons.forEach((button) => { button.disabled = true; });
  try {
    await saveSettings(page, { shortcuts: [...shortcutActions(page).filter(action => action.id !== form.dataset.shortcut), { id: form.dataset.shortcut!, name: String(data.get("name")).trim(), prompt: String(data.get("prompt")).trim(), kinds: kinds as ShelfItemKind[] }] }, form.dataset.revision);
    page.composingAction = false;
    page.stickyHint = uiText.text("shelf.composer.action-added-to-the-bar");
    paintPreview(page);
    syncShelfStage(page);
  } catch (error) {
    if (page.lifetime.alive && status && !isAbort(error)) {
      if (failureCode(error) === "shelf.conflict") form.dataset.revision = page.snapshot.action_bar_revision ?? "";
      molisWorkRequest.show(status, error, uiText.text("shelf.settings.save-failed"));
    }
  } finally {
    buttons.forEach((button) => { button.disabled = false; });
  }
}
