import { messageOf } from "@molis-ai/molis-work-plugin-sdk/browser";
import { DATASET_TABLE_BODY_BYTES } from "../contract.js";
import type { Dataset, DatasetPage, Failure } from "./types.js";

const uiText = globalThis.t;

/** The import route takes the table bound the Manifest declares: a larger request is refused, so the page says so before the person confirms. */
const bodyBytes = (body: unknown) => new TextEncoder().encode(JSON.stringify(body)).byteLength;

/**
 * Importing a CSV file. It holds the same command lock as pasted CSV; `editorSeq` invalidates pending reads and results when
 * placement closes the editor, so a late answer never opens an editor the person has left.
 */
export function installFileImport(page: DatasetPage): void {
  const { el, s } = page;
  const input = el.importInput;
  input?.addEventListener("change", async () => {
    const file = input.files?.[0];
    if (!file || !s.selected || s.busy) return;
    page.setBusy(true);
    let seq = s.editorSeq;
    const current = () => seq === s.editorSeq && page.scope.alive;
    try {
      // JSON encoding only adds bytes, so a file already over the bound is refused before it is read into memory.
      if (file.size > DATASET_TABLE_BODY_BYTES) throw new Error(uiText.text("dataset.error.too-large"));
      if (!await page.ask(uiText.text("dataset.import.confirm"), uiText.text("dataset.import.action"))) return;
      if (!current()) return;
      const target = await page.save();
      if (!current() || !target) return;
      const text = (await file.text()).replace(/^\uFEFF/, "");
      if (!current()) return;
      const body = { csv: text, expected_version: target.version };
      if (bodyBytes(body) > DATASET_TABLE_BODY_BYTES) throw new Error(uiText.text("dataset.error.too-large"));
      const payload = await page.request<{ dataset: Dataset }>("POST", `${page.api}/${encodeURIComponent(target.id)}/import-csv`, body);
      if (!current()) return;
      const filling = page.fillEditor(payload.dataset);
      seq = s.editorSeq;
      await filling;
      await page.loadList();
      if (s.selected?.id !== target.id || !page.scope.alive) return;
      input.value = "";
      page.showNote(uiText.text("dataset.import.done", { count: (payload.dataset.rows || []).length }), false);
    } catch (error) {
      if (current()) {
        if ((error as Failure).code === "dataset.conflict") s.saveError = error;
        page.showNote(messageOf(error) || uiText.text("dataset.import.failed"), true);
      }
    } finally { page.setBusy(false); }
  }, { signal: page.scope.signal });
}
