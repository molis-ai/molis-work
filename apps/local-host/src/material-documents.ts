import { documentExtensions } from "@molis-ai/molis-work-contracts/services/materials";
import type { ActionErrorText } from "@molis-ai/molis-work-contracts/platform/actions";
import type { MaterialDocumentBatch, MaterialDocumentOptions, MaterialDocumentReader, MaterialSource, MaterialUpload } from "@molis-ai/molis-work-contracts/services/materials";
import { materialErrors } from "./material-text.js";
import { runMaterialWorker } from "./material-worker.js";
import { listArg, textArgs } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { DocumentWorkerWarning, RawMaterialDocumentBatch } from "./material-documents-parser.js";
import { readWorkbenchText } from "@molis-ai/molis-work-host-base";

function formatDocumentWarning(warning: DocumentWorkerWarning): string {
  switch (warning.kind) {
    case "nested-archive": return readWorkbenchText("workbench.material.warning.nested-archive", undefined, textArgs({ name: warning.name }));
    case "unsupported-file": return readWorkbenchText("workbench.material.warning.unsupported-file", undefined, textArgs({ name: warning.name }));
    case "docx-images": return readWorkbenchText("workbench.material.warning.docx-images", undefined, textArgs({ count: String(warning.count) }));
    case "word-note": return readWorkbenchText("workbench.material.warning.word-note", undefined, textArgs({ message: warning.message }));
    case "empty-body": return readWorkbenchText("workbench.material.warning.empty-body");
    case "ignored-metadata": return readWorkbenchText("workbench.material.warning.ignored-metadata", undefined, textArgs({ name: warning.name, count: String(warning.count) }));
  }
}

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
  const raw = await runMaterialWorker<RawMaterialDocumentBatch>("material-documents-worker.js", { sources }, options, "Document");
  const result: MaterialDocumentBatch = {
    documents: raw.documents.map(doc => ({
      ...doc,
      coverage: { ...doc.coverage, issues: [...new Set(doc.coverage.issues.map(formatDocumentWarning))] },
    })),
    warnings: raw.warnings.map(formatDocumentWarning),
  };
  // Only the calling process has the reader’s language for the list of supported types.
  if (!result.documents.length) throw materialErrors.extraction_failed("No supported documents to import",
    { key: "workbench.material.error.import-types", args: { types: listArg(documentExtensions) } });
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
