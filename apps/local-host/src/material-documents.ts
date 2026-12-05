import type { MaterialDocumentBatch, MaterialDocumentOptions, MaterialDocumentReader, MaterialSource, MaterialUpload } from "@molis-ai/molis-work-contracts/services/materials";
import { materialErrors } from "./material-text.js";
import { runMaterialWorker } from "./material-worker.js";

function invalid(message: string): never { throw materialErrors.invalid_document(message); }
function checkCount(sources: readonly unknown[]): void {
  if (!Array.isArray(sources) || !sources.length) invalid("请选择需要导入的文件");
}
function checkName(name: string): void {
  if (typeof name !== "string" || !name.trim() || name.length > 1024 || /[\u0000-\u001f]/.test(name)) invalid("导入文件信息无效");
}
export const readMaterialDocuments: MaterialDocumentReader = async (sources, options = {}) => {
  options.signal?.throwIfAborted(); checkCount(sources);
  for (const source of sources) checkName(source.file_name);
  return runMaterialWorker("material-documents-worker.js", { sources }, options, "文档");
};

/** Validate transport before allocating decoded bytes and before transferring to the parser worker. */
export async function readMaterialUploads(uploads: readonly MaterialUpload[], options: MaterialDocumentOptions = {}): Promise<MaterialDocumentBatch> {
  options.signal?.throwIfAborted(); checkCount(uploads);
  const sources: MaterialSource[] = [];
  for (const upload of uploads) {
    checkName(upload?.file_name);
    if (typeof upload.data_base64 !== "string") invalid("导入文件信息无效");
    if (upload.data_base64.length % 4 || !/^[A-Za-z0-9+/]*={0,2}$/.test(upload.data_base64)) invalid(`${upload.file_name}：上传文件编码无效`);
    const bytes = Buffer.from(upload.data_base64, "base64");
    if (bytes.toString("base64") !== upload.data_base64) invalid(`${upload.file_name}：上传文件编码无效`);
    sources.push({ file_name: upload.file_name, bytes });
  }
  return readMaterialDocuments(sources, options);
}
