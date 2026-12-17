import { statusOf } from "@molis-ai/molis-work-plugin-sdk/browser";
import { datasetDisplayTitle } from "../display-title.js";
import type { ArtifactReference } from "@molis-ai/molis-work-contracts/modules/artifacts";
import { datasetContent } from "../contract.js";
import type { Dataset, DatasetPage } from "./types.js";

const uiText = globalThis.t;

type Reply = { dataset: Dataset };
const urlOf = (page: DatasetPage, id: string, tail = "") => `${page.api}/${encodeURIComponent(id)}${tail}`;

/** Reads the table again, asking first when what is typed would be lost. */
export async function reload(page: DatasetPage): Promise<void> {
  const { s } = page;
  const seq = s.editorSeq;
  clearTimeout(s.saveTimer);
  if (s.saveRun) await s.saveRun.catch(() => {});
  if (!page.scope.alive || seq !== s.editorSeq) return;
  if ((s.saveError || s.editRev > s.savedRev) && !await page.ask(uiText.text("dataset.dialog.reload-confirm"), uiText.text("dataset.action.reload"))) return;
  if (!page.scope.alive || seq !== s.editorSeq || !s.selected) return;
  const id = s.selected.id;
  const payload = await page.request<Reply>("GET", urlOf(page, id));
  if (!page.scope.alive || seq !== s.editorSeq || s.selected?.id !== id) return;
  await page.fillEditor(payload.dataset);
  await page.loadList();
}

export async function createTable(page: DatasetPage): Promise<void> {
  await page.save();
  const payload = await page.request<Reply>("POST", page.api, {});
  await page.loadList();
  await page.fillEditor(payload.dataset);
  page.placed({ verb: "created", title: datasetDisplayTitle(payload.dataset), object: { kind: "dataset", id: payload.dataset.id } });
}

export async function openTable(page: DatasetPage, id: string, signal?: AbortSignal, quiet = false): Promise<void> {
  const seq = page.s.editorSeq;
  await page.save();
  page.scope.assertCurrent(signal);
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
  if (page.s.editorSeq !== seq) return;
  await page.fillEditor(payload.dataset);
}

export async function backToList(page: DatasetPage): Promise<void> {
  const seq = page.s.editorSeq;
  await page.save();
  if (!page.scope.alive || seq !== page.s.editorSeq) return;
  page.closeEditor();
  await page.loadList();
}

/** A pin leaves the editor's read version and any later edits alone. */
export async function pinFixed(page: DatasetPage, wanted: string): Promise<void> {
  const { s } = page;
  const id = wanted || s.selected?.id;
  if (!id) return;
  if (s.selected && s.selected.id === id) await page.save();
  if (!page.scope.alive) return;
  const payload = await page.request<Reply & { artifact: ArtifactReference; ordinal: number }>("POST", urlOf(page, id, "/promote"), {});
  page.scope.assertCurrent();
  page.placed({ verb: "versioned", title: datasetDisplayTitle(payload.dataset), object: { kind: "dataset", id }, artifact: payload.artifact,
    note: uiText.text("dataset.fixed.done-note", { version: payload.ordinal }) });
  await page.loadList();
}

/** Adds a column from the prompt box: by its name, or named by the model. */
export async function generateColumn(page: DatasetPage, withModel: boolean): Promise<void> {
  const { el, s } = page;
  const seq = s.editorSeq;
  await page.save();
  if (!page.scope.alive || seq !== s.editorSeq || !s.selected) return;
  const id = s.selected.id, prompt = el.aiPrompt.value;
  // The same ask sent again is the same request: one key until the column is added, so a column already added is not added twice.
  const fingerprint = JSON.stringify([id, withModel, prompt]);
  if (s.columnAttempt?.fingerprint !== fingerprint) s.columnAttempt = { fingerprint, key: crypto.randomUUID() };
  const payload = await page.request<Reply>("POST", urlOf(page, id, withModel ? "/generate-ai-column" : "/generate-column"), { prompt },
    undefined, s.columnAttempt.key);
  s.columnAttempt = null;
  if (!page.scope.alive || seq !== s.editorSeq || s.selected?.id !== id) return;
  await page.fillEditor(payload.dataset);
  page.scope.assertCurrent();
  el.aiPrompt.value = "";
  await page.loadList();
}

export async function importPasted(page: DatasetPage): Promise<void> {
  const { el, s } = page;
  const seq = s.editorSeq;
  if (!await page.ask(uiText.text("dataset.import.confirm"), uiText.text("dataset.import.action"))) return;
  if (!page.scope.alive || seq !== s.editorSeq) return;
  await page.save();
  if (!page.scope.alive || seq !== s.editorSeq || !s.selected) return;
  const id = s.selected.id;
  const payload = await page.request<Reply>("POST", urlOf(page, id, "/import-csv"), { csv: el.csvInput.value });
  if (!page.scope.alive || seq !== s.editorSeq || s.selected?.id !== id) return;
  await page.fillEditor(payload.dataset);
  page.scope.assertCurrent();
  el.csvInput.value = "";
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
  const id = s.selected.id;
  await page.request("POST", urlOf(page, id, "/versions"), { note: el.versionNote.value });
  page.scope.assertCurrent();
  if (seq !== s.editorSeq || s.selected?.id !== id) return;
  el.versionNote.value = "";
  await page.loadVersions(id);
  if (!page.scope.alive || seq !== s.editorSeq || s.selected?.id !== id) return;
  page.showNote(uiText.text("dataset.version.saved"), false);
}

export async function rollBack(page: DatasetPage, versionId: string | undefined): Promise<void> {
  const { s } = page;
  const seq = s.editorSeq;
  await page.save();
  if (!page.scope.alive || seq !== s.editorSeq || !s.selected) return;
  const id = s.selected.id;
  const payload = await page.request<Reply>("POST", urlOf(page, id, "/rollback"), { version_id: versionId });
  if (!page.scope.alive || seq !== s.editorSeq || s.selected?.id !== id) return;
  await page.fillEditor(payload.dataset);
  page.showNote(uiText.text("dataset.version.rolled-back"), false);
  await page.loadList();
}

export async function deleteTable(page: DatasetPage): Promise<void> {
  const { s } = page;
  const seq = s.editorSeq;
  if (!await page.ask(uiText.text("dataset.dialog.delete-confirm"), uiText.text("dataset.action.delete"))) return;
  if (!page.scope.alive || seq !== s.editorSeq) return;
  await page.save();
  if (!page.scope.alive || seq !== s.editorSeq || !s.selected) return;
  const id = s.selected.id;
  await page.request("POST", urlOf(page, id, "/delete"), {});
  if (!page.scope.alive) return;
  if (seq === s.editorSeq && s.selected?.id === id) page.closeEditor();
  await page.loadList();
}
