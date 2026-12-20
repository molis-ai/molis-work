import { isAbort, statusOf } from "@molis-ai/molis-work-plugin-sdk/browser";
import { datasetDisplayTitle } from "../display-title.js";
import type { ArtifactReference } from "@molis-ai/molis-work-contracts/modules/artifacts";
import { datasetContent } from "../contract.js";
import type { Dataset, DatasetPage } from "./types.js";

const uiText = globalThis.t;

type Reply = { dataset: Dataset };
const urlOf = (page: DatasetPage, id: string, tail = "") => `${page.api}/${encodeURIComponent(id)}${tail}`;

/** Stores the open table before another takes its place. When it can't be stored the person decides; false when they stay. */
async function leaveEditing(page: DatasetPage): Promise<boolean> {
  if (!page.s.selected) return true;
  // Don't retry an already-failed save when the user hasn't typed again since it failed; ask directly.
  if (page.s.saveError && !page.s.saveRun) {
    return page.ask(uiText.text("dataset.dialog.discard-confirm"), uiText.text("dataset.dialog.discard"));
  }
  try { await page.save(); return true; }
  catch (error) {
    page.showSaveFailure(error);
    return page.ask(uiText.text("dataset.dialog.discard-confirm"), uiText.text("dataset.dialog.discard"));
  }
}

/** Reads the open table again, asking first when what is typed would be lost. Also how a write whose outcome is not known is checked. */
export async function reload(page: DatasetPage): Promise<void> {
  const { s } = page;
  const seq = s.editorSeq;
  clearTimeout(s.saveTimer);
  if (s.saveRun) await s.saveRun.catch(() => {});
  if (!page.scope.alive || seq !== s.editorSeq) return;
  if (page.unsaved() && !await page.ask(uiText.text("dataset.dialog.reload-confirm"), uiText.text("dataset.action.reload"))) return;
  if (!page.scope.alive || seq !== s.editorSeq || !s.selected) return;
  const id = s.selected.id, edits = s.editRev;
  const payload = await page.request<Reply>("GET", urlOf(page, id));
  // Typed on, or moved to another table, while it was being read: that stays.
  if (!page.scope.alive || seq !== s.editorSeq || s.selected?.id !== id || s.editRev !== edits) return;
  await page.fillEditor(payload.dataset);
  await page.loadList();
}

export async function createTable(page: DatasetPage): Promise<void> {
  if (!await leaveEditing(page)) return;
  const left = page.s.editRev;
  const payload = await page.request<Reply>("POST", page.api, {});
  await page.loadList();
  // Typed on in the table still open while the new one was made: that is stored before it gives way.
  if (page.s.editRev !== left && !await leaveEditing(page)) return;
  await page.fillEditor(payload.dataset);
  page.placed({ verb: "created", title: datasetDisplayTitle(payload.dataset), object: { kind: "dataset", id: payload.dataset.id } });
}

export async function openTable(page: DatasetPage, id: string, signal?: AbortSignal, quiet = false): Promise<void> {
  const seq = page.s.editorSeq;
  let payload: Reply;
  try { payload = await page.request<Reply>("GET", urlOf(page, id), undefined, signal); }
  catch (error) {
    page.scope.assertCurrent(signal);
    const status = statusOf(error);
    if (status === 404 || status === 403) {
      page.el.bench.dispatchEvent(new CustomEvent("molis-work:item-unreadable", { bubbles: true, detail: { itemId: id } }));
      if (quiet && status === 404) return;
    }
    throw error;
  }
  page.scope.assertCurrent(signal);
  // The table now open stays editable while the other one is read, so it is stored and left only once that one is here.
  if (page.s.editorSeq !== seq || !await leaveEditing(page)) return;
  page.scope.assertCurrent(signal);
  if (page.s.editorSeq === seq) await page.fillEditor(payload.dataset);
}

export async function backToList(page: DatasetPage): Promise<void> {
  const seq = page.s.editorSeq;
  if (!await leaveEditing(page) || !page.scope.alive || seq !== page.s.editorSeq) return;
  page.closeEditor();
  await page.loadList();
}

/** A pin leaves the editor's read version and any later edits alone. */
export async function pinFixed(page: DatasetPage): Promise<void> {
  const { s } = page;
  const id = s.selected!.id;
  await page.save();
  if (!page.scope.alive) return;
  const payload = await page.request<Reply & { artifact: ArtifactReference; ordinal: number }>("POST", urlOf(page, id, "/promote"), {});
  page.scope.assertCurrent();
  page.placed({ verb: "versioned", title: datasetDisplayTitle(payload.dataset), object: { kind: "dataset", id }, artifact: payload.artifact,
    note: uiText.text("dataset.fixed.done-note", { version: payload.ordinal }) });
  await page.loadList();
}

/**
 * Adds a column from the prompt box: by its name, or named by the model. The table stays open to typing meanwhile, and may no longer be
 * the one open when the answer comes; its list row is then all that changes.
 */
export async function generateColumn(page: DatasetPage, withModel: boolean): Promise<void> {
  const { el, s } = page;
  const table = s.selected!, prompt = el.aiPrompt.value;
  await page.save();
  if (!page.scope.alive || s.selected?.id !== table.id) return;
  // The same ask sent again is the same request: one key until the column is added, so a column already added is not added twice.
  const ask = JSON.stringify([table.id, withModel, prompt]), key = s.columnAsks.get(ask) ?? crypto.randomUUID();
  s.columnAsks.set(ask, key);
  let payload: Reply;
  try { payload = await page.request<Reply>("POST", urlOf(page, table.id, withModel ? "/generate-ai-column" : "/generate-column"), { prompt }, undefined, key); }
  catch (error) {
    if (s.selected?.id === table.id || isAbort(error)) throw error;
    page.host.showToast(uiText.text("dataset.ai.failed-elsewhere", { title: datasetDisplayTitle(table) }), true);
    return;
  }
  s.columnAsks.delete(ask);
  page.scope.assertCurrent();
  if (el.aiPrompt.value === prompt) el.aiPrompt.value = "";
  if (s.selected?.id === table.id) {
    page.showNote("");
    // Edits made while the column was being named go first. The Host keeps both, so that save can already bring the column.
    if (s.saveRun || page.unsaved()) await page.save().catch(page.showSaveFailure);
    if (s.read?.id === table.id && payload.dataset.version > s.read.version) page.bringIn(payload.dataset);
    showNewColumns(page, table);
  }
  await page.loadList();
}

/** The columns that were not there before: washed once and, unless the person is writing in the table, brought into view. */
function showNewColumns({ el, land }: DatasetPage, before: Dataset): void {
  const known = new Set(before.columns.map(column => column.id));
  const added = [...el.tableEl.querySelectorAll<HTMLElement>("[data-dataset-column]")].filter(cell => !known.has(cell.dataset.columnId ?? ""));
  added.forEach(land);
  if (!el.tableEl.contains(document.activeElement)) added.at(-1)?.scrollIntoView({ block: "nearest", inline: "nearest" });
}

export async function importPasted(page: DatasetPage): Promise<void> {
  const { el, s } = page;
  const seq = s.editorSeq;
  if (!await page.ask(uiText.text("dataset.import.confirm"), uiText.text("dataset.import.action"))) return;
  if (!page.scope.alive || seq !== s.editorSeq || !s.selected) return;
  const id = s.selected.id, csv = el.csvInput.value;
  const payload = await page.replacing(async () => {
    await page.save();
    if (!page.scope.alive || seq !== s.editorSeq) return null;
    return page.request<Reply>("POST", urlOf(page, id, "/import-csv"), { csv });
  });
  if (!payload || !page.scope.alive || seq !== s.editorSeq || s.selected?.id !== id) return;
  await page.fillEditor(payload.dataset);
  page.scope.assertCurrent();
  if (el.csvInput.value === csv) el.csvInput.value = "";
  page.showNote(uiText.text("dataset.import.done", { count: payload.dataset.rows.length }));
  await page.loadList();
}

export function chooseImportFile(page: DatasetPage): void {
  const input = page.el.importInput;
  if (!input) return;
  input.value = "";
  input.click();
}

const download = (page: DatasetPage, filename: string, text: string, type: string) => {
  page.scope.assertCurrent();
  return page.host.download(new Blob([text], { type }), filename);
};

export async function exportCsv(page: DatasetPage): Promise<void> {
  const { s } = page;
  const seq = s.editorSeq;
  await page.save();
  if (!page.scope.alive || seq !== s.editorSeq || !s.selected) return;
  const target = s.selected;
  const payload = await page.request<{ csv?: string }>("GET", urlOf(page, target.id, "/export"));
  if (!page.scope.alive || seq !== s.editorSeq || s.selected?.id !== target.id) return;
  await download(page, datasetDisplayTitle(target) + ".csv", "\ufeff" + (payload.csv || ""), "text/csv;charset=utf-8");
  page.placed({ verb: "exported", title: datasetDisplayTitle(target), file: { name: datasetDisplayTitle(target) + ".csv", format: uiText.text("dataset.export.csv-format", { count: (target.rows || []).length }) } });
}

export async function exportJson(page: DatasetPage): Promise<void> {
  const { s } = page;
  const seq = s.editorSeq;
  await page.save();
  if (!page.scope.alive || seq !== s.editorSeq || !s.selected) return;
  await download(page, datasetDisplayTitle(s.selected) + ".json", JSON.stringify(datasetContent(s.selected), null, 2), "application/json");
  page.placed({ verb: "exported", title: datasetDisplayTitle(s.selected), file: { name: datasetDisplayTitle(s.selected) + ".json", format: uiText.text("dataset.export.json-format") } });
}

export async function saveVersion(page: DatasetPage): Promise<void> {
  const { el, s } = page;
  const seq = s.editorSeq;
  await page.save();
  if (!page.scope.alive || seq !== s.editorSeq || !s.selected) return;
  const id = s.selected.id, note = el.versionNote.value;
  await page.request("POST", urlOf(page, id, "/versions"), { note });
  page.scope.assertCurrent();
  if (seq !== s.editorSeq || s.selected?.id !== id) return;
  if (el.versionNote.value === note) el.versionNote.value = "";
  await page.loadVersions(id);
  if (!page.scope.alive || seq !== s.editorSeq || s.selected?.id !== id) return;
  page.land(el.versionsEl.firstElementChild);
  page.showNote(uiText.text("dataset.version.saved"));
}

export async function rollBack(page: DatasetPage, versionId: string | undefined): Promise<void> {
  const { s } = page;
  const seq = s.editorSeq;
  if (!await page.ask(uiText.text("dataset.dialog.rollback-confirm"), uiText.text("dataset.version.rollback"))) return;
  if (!page.scope.alive || seq !== s.editorSeq || !s.selected) return;
  const id = s.selected.id;
  const payload = await page.replacing(async () => {
    await page.save();
    if (!page.scope.alive || seq !== s.editorSeq) return null;
    return page.request<Reply>("POST", urlOf(page, id, "/rollback"), { version_id: versionId });
  });
  if (!payload || !page.scope.alive || seq !== s.editorSeq || s.selected?.id !== id) return;
  await page.fillEditor(payload.dataset);
  page.showNote(uiText.text("dataset.version.rolled-back"));
  await page.loadList();
}

export async function deleteTable(page: DatasetPage): Promise<void> {
  const { el, s } = page;
  const seq = s.editorSeq, table = s.selected!;
  const same = () => page.scope.alive && seq === s.editorSeq && s.selected?.id === table.id;
  if (!await page.ask(uiText.text("dataset.dialog.delete-confirm", { title: datasetDisplayTitle({ ...table, title: el.titleInput.value }) }), uiText.text("dataset.action.delete"), async () => {
    if (!same()) return;
    clearTimeout(s.saveTimer);
    if (s.saveRun) await s.saveRun.catch(() => {});
    if (same()) await page.request("POST", urlOf(page, table.id, "/delete"), {});
  })) return;
  if (same()) page.closeEditor();
  if (page.scope.alive) await page.loadList();
}
