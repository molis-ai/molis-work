import { isCredentialPath } from "@molis-ai/molis-work-contracts/platform/credential-paths";
import type { PluginOwnerFilesWriter } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { ShelfAdmitInput } from "./contract.js";
import { now, saveCatalog, sha256, type CatalogFile, type StoredItem } from "./catalog.js";
import { newId } from "./ids.js";
import { readLocalShelfCatalog } from './files-catalog.js';
import { shelfErrors } from "./errors.js";
import { classify, diskName, mimeFor, previewFor } from "./item-names.js";
import { SAMPLE_PDF_TEXT, createExtractablePdf } from "./pdf.js";

export const SAMPLE_NAME = "试用示例.pdf";

/** Writes the copy (or stores a reference-only row for oversized files, D12) and puts its row first in the catalog. */
export function shelveItem(writer: PluginOwnerFilesWriter, catalog: CatalogFile, input: ShelfAdmitInput, filename: string, bytes: Buffer, preparedPreview?: string | null): StoredItem {
  const kind = classify(filename, input.mime ?? "");
  const itemId = newId("item");
  const sensitive = input.sensitive === true || isCredentialPath(filename);
  const referenceOnly = input.reference_only === true;
  const source = input.artifact_source;
  const provenance = source ? { artifact_source: { ...source, reference: { version_uuid: source.reference.version_uuid } } } : {};
  if (referenceOnly) {
    const sizeBytes = input.size_bytes;
    if (typeof sizeBytes !== "number" || !Number.isSafeInteger(sizeBytes) || sizeBytes <= 0) {
      throw shelfErrors.invalid("仅引用材料缺少有效的文件大小");
    }
    const item: StoredItem = {
      item_id: itemId,
      ...provenance,
      group: "material",
      kind,
      name: filename,
      relative_path: "",
      mime: input.mime || mimeFor(kind, filename),
      size_bytes: sizeBytes,
      origin_hash: "",
      copy_hash: "",
      origin_realpath: null,
      hidden: false,
      created_at: now(),
      source_item_id: null,
      source_item_ids: [],
      job_id: null,
      preview_text: null,
      status: "done",
      failure_reason: null,
      children: [],
      reference_only: true,
      ...(sensitive ? { sensitive: true } : {}),
    };
    catalog.items.unshift(item);
    catalog.seeded_sample = true;
    saveCatalog(writer, catalog);
    return item;
  }
  const relative = `files/${itemId}/${diskName(filename)}`;
  writer.writeFile(relative, bytes, "create");
  const item: StoredItem = {
    item_id: itemId,
    ...provenance,
    group: "material",
    kind,
    name: filename,
    relative_path: relative,
    mime: input.mime || mimeFor(kind, filename),
    size_bytes: bytes.byteLength,
    origin_hash: sha256(bytes),
    copy_hash: sha256(bytes),
    origin_realpath: null,
    hidden: false,
    created_at: now(),
    source_item_id: null,
    source_item_ids: [],
    job_id: null,
    preview_text: sensitive ? null : (preparedPreview ?? previewFor(kind, bytes)),
    status: "done",
    failure_reason: null,
    children: [],
    ...(sensitive ? { sensitive: true } : {}),
  };
  catalog.items.unshift(item);
  catalog.seeded_sample = true;
  saveCatalog(writer, catalog);
  return item;
}

/** Creates the initial personal example before queries run, preserving every existing item. */
export function initializeShelfFiles(writer: PluginOwnerFilesWriter, catalog = readLocalShelfCatalog(writer)): void {
  if (catalog.seeded_sample || catalog.items.length) return;
  const bytes = Buffer.from(createExtractablePdf(SAMPLE_PDF_TEXT));
  shelveItem(writer, catalog, { filename: SAMPLE_NAME, bytes, mime: "application/pdf" }, SAMPLE_NAME, bytes, SAMPLE_PDF_TEXT);
}
