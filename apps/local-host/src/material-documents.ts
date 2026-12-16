import { format } from "@molis-ai/molis-work-plugin-sdk/ui";
import { documentExtensions } from "@molis-ai/molis-work-contracts/services/materials";
import type { ActionErrorText } from "@molis-ai/molis-work-contracts/platform/actions";
import type { MaterialDocumentBatch, MaterialDocumentOptions, MaterialDocumentReader, MaterialSource, MaterialUpload } from "@molis-ai/molis-work-contracts/services/materials";
import { materialErrors } from "./material-text.js";
import { runMaterialWorker } from "./material-worker.js";

function invalid(message: string, text: ActionErrorText): never { throw materialErrors.invalid_document(message, text); }
function checkCount(sources: readonly unknown[]): void {
  if (!Array.isArray(sources) || !sources.length) invalid("No files selected for import", { key: "workbench.native-files.select-files-you-want-use" });
}
function checkName(name: string): void {
  if (typeof name !== "string" || !name.trim() || name.length > 1024 || /[\u0000-\u001f]/.test(name)) invalid("Invalid import file metadata", { key: "common.error.invalid" });
}
export const readMaterialDocuments: MaterialDocumentReader = async (sources, options = {}) => {
  options.signal?.throwIfAborted(); checkCount(sources);
  for (const source of sources) checkName(source.file_name);
  const result = await runMaterialWorker<MaterialDocumentBatch>("material-documents-worker.js", { sources }, options, "Document");
  // Only the calling process has the reader’s language for the list of supported types.
  if (!result.documents.length) throw materialErrors.extraction_failed("No supported documents to import",
    { key: "workbench.material.error.import-types", args: { types: format.list.text(documentExtensions) } });
  return result;
};

/** Validate transport before allocating decoded bytes and before transferring to the parser worker. */
export async function readMaterialUploads(uploads: readonly MaterialUpload[], options: MaterialDocumentOptions = {}): Promise<MaterialDocumentBatch> {
  options.signal?.throwIfAborted(); checkCount(uploads);
  const sources: MaterialSource[] = [];
  for (const upload of uploads) {
    checkName(upload?.file_name);
    if (typeof upload.data_base64 !== "string") invalid("Invalid import file metadata", { key: "common.error.invalid" });
    if (upload.data_base64.length % 4 || !/^[A-Za-z0-9+/]*={0,2}$/.test(upload.data_base64)) invalid("Invalid upload base64", { key: "workbench.material.error.invalid-upload", args: { name: upload.file_name } });
    const bytes = Buffer.from(upload.data_base64, "base64");
    if (bytes.toString("base64") !== upload.data_base64) invalid("Invalid upload base64", { key: "workbench.material.error.invalid-upload", args: { name: upload.file_name } });
    sources.push({ file_name: upload.file_name, bytes });
  }
  return readMaterialDocuments(sources, options);
}
