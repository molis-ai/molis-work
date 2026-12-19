import { DATASET_TABLE_BODY_BYTES } from "../contract.js";
import type { Dataset, DatasetPage, Failure } from "./types.js";

const uiText = globalThis.t;

/** The import route takes the table bound the Manifest declares: a larger request is refused, so the page says so before the person confirms. */
const bodyBytes = (body: unknown) => new TextEncoder().encode(JSON.stringify(body)).byteLength;

/**
 * Importing a CSV file. It takes its turn after the commands pressed before it; `editorSeq` invalidates pending reads and results when
 * placement closes the editor, so a late answer never opens an editor the person has left.
 */
export function installFileImport(page: DatasetPage): void {
  const input = page.el.importInput;
  input?.addEventListener("change", () => {
    const file = input.files?.[0], id = page.s.selected?.id;
    if (file && id) void page.work.inTurn(() => importFile(page, input, file, id));
  }, { signal: page.scope.signal });
}

async function importFile(page: DatasetPage, input: HTMLInputElement, file: File, id: string): Promise<void> {
  const { s } = page;
  if (s.selected?.id !== id) return;
  let seq = s.editorSeq;
  const current = () => seq === s.editorSeq && page.scope.alive;
  try {
    // JSON encoding only adds bytes, so a file already over the bound is refused before it is read into memory.
    if (file.size > DATASET_TABLE_BODY_BYTES) throw new Error(uiText.text("dataset.error.too-large"));
    if (!await page.ask(uiText.text("dataset.import.confirm"), uiText.text("dataset.import.action")) || !current()) return;
    const payload = await page.replacing(async () => {
      await page.save();
      if (!current()) return null;
      const body = { csv: (await file.text()).replace(/^\uFEFF/, "") };
      if (!current()) return null;
      if (bodyBytes(body) > DATASET_TABLE_BODY_BYTES) throw new Error(uiText.text("dataset.error.too-large"));
      return page.request<{ dataset: Dataset }>("POST", `${page.api}/${encodeURIComponent(id)}/import-csv`, body);
    });
    if (!payload || !current()) return;
    const filling = page.fillEditor(payload.dataset);
    seq = s.editorSeq;
    await filling;
    await page.loadList();
    if (s.selected?.id !== id || !page.scope.alive) return;
    input.value = "";
    page.showNote(uiText.text("dataset.import.done", { count: payload.dataset.rows.length }), false);
  } catch (error) {
    if (!current()) return;
    if ((error as Failure).code === "dataset.conflict") s.saveError = error;
    page.showFailure(error, uiText.text("dataset.import.failed"));
  }
}
