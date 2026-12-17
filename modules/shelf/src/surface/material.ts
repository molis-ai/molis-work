import { createHash } from "node:crypto";
import type { ShelfItemRecord, ShelfTextMaterial } from "../contract.js";
import { isEditableShelfItem, shelfErrors } from "../index.js";

/** Read full current bytes, never the shortened preview or original import hash. */
export function shelfTextMaterial(file: { item: ShelfItemRecord; bytes: Buffer }) {
  const { item, bytes } = file;
  if (item.hidden || item.status !== "done" || !item.relative_path) throw shelfErrors.invalid("Material removed or has no readable content", { key: "workbench.shelf.error.material-unreadable" });
  if (!isEditableShelfItem(item)) throw shelfErrors.not_text("Project material needs an extracted text copy", { key: "workbench.shelf.error.extract-first" });
  let text: string;
  try { text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes); }
  catch { throw shelfErrors.not_text("Material is not UTF-8 text", { key: "workbench.shelf.error.convert-to-text" }); }
  if (text.includes("\0")) throw shelfErrors.not_text("Material contains binary data", { key: "workbench.shelf.error.convert-to-text" });
  const payload: ShelfTextMaterial = { title: item.name, text,
    content_hash: createHash("sha256").update(bytes).digest("hex"),
    source: { item_id: item.item_id, kind: item.kind, group: item.group, source_item_ids: [...item.source_item_ids], job_id: item.job_id, ...(item.artifact_source ? { artifact: structuredClone(item.artifact_source) } : {}) } };
  const fingerprint = createHash("sha256").update(JSON.stringify(payload)).digest("hex");
  return { payload, fingerprint };
}
