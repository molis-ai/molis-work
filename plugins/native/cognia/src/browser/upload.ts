import { COGNIA_LIMITS, fileType, ignoredPath } from "../import-file-type.js";
import { SKIP_REASON } from "../import-reasons.js";

/** One file of an uploaded folder, as the preview route takes it: its data, or the reason it is left out. */
export interface UploadedFile { path: string; data?: string; reason?: string }
/** A folder dropped on the page, by its name. A folder inside it that is left out whole stands as one path with no file. */
export interface DroppedFolder { readonly name: string; readonly files: readonly { readonly path: string; readonly file: File | null }[] }

function skipReason(path: string, size: number, total: number): string {
  const type = fileType(path);
  if (ignoredPath(path)) return SKIP_REASON.hidden;
  if (!type) return SKIP_REASON.unsupported;
  if (size > type.limit || total + size > COGNIA_LIMITS.batch_bytes) return SKIP_REASON.tooLarge;
  return "";
}

async function encode(file: File): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = "";
  for (let i = 0; i < bytes.length; i += 16384) binary += String.fromCharCode(...bytes.subarray(i, i + 16384));
  return btoa(binary);
}

/** Reads a dropped folder for the preview: files beyond the limits are left out with a reason, never cut. `tooMany` is the words for a folder with more files than a batch takes. */
export async function uploadFiles(folder: DroppedFolder, tooMany: string, signal?: AbortSignal): Promise<UploadedFile[]> {
  if (folder.files.length > COGNIA_LIMITS.files) throw new Error(tooMany);
  let total = 0;
  const result: UploadedFile[] = [];
  for (const { path, file } of folder.files) {
    signal?.throwIfAborted();
    if (!file) { result.push({ path, reason: SKIP_REASON.hidden }); continue; }
    const reason = skipReason(path, file.size, total);
    if (reason) { result.push({ path, reason }); continue; }
    total += file.size;
    try { result.push({ path, data: await encode(file) }); } catch { result.push({ path, reason: SKIP_REASON.unreadable }); }
  }
  return result;
}

/** The folder a directory field took, with the paths inside it. What an import never reads (`.git`, caches) counts as one path, however much is in it. */
export function droppedFolder(files: readonly File[]): DroppedFolder {
  const inside = new Map<string, File | null>();
  for (const file of files) {
    const parts = file.webkitRelativePath.split("/").slice(1), path = parts.join("/") || file.name;
    const skipped = parts.findIndex((_, index) => ignoredPath(parts.slice(0, index + 1).join("/")));
    if (skipped < 0) inside.set(path, file); else inside.set(parts.slice(0, skipped + 1).join("/"), null);
  }
  return { name: files[0]?.webkitRelativePath.split("/")[0] ?? "", files: Array.from(inside, ([path, file]) => ({ path, file })) };
}
