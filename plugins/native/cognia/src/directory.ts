import type { PluginDirectoryService } from "@molis-ai/molis-work-contracts/platform/plugin-directory";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { COGNIA_LIMITS, cogniaErrors, requireCognia, type ImportFile } from "./types.js";
import { fileType, ignoredPath } from "./content.js";
import { SKIP_REASON } from "./import-reasons.js";

/**
 * Read a person-authorized directory through the Host (PRR-03): the Plugin never names an absolute path and never touches
 * `node:fs`. `grant_id` comes from the Host's user-only authorization route; the Host decides the root, symlinks and limits.
 */
export async function scanCogniaDirectory(directory: PluginDirectoryService | undefined, grantId: string, path: string, signal?: AbortSignal): Promise<{ locator: string; name: string; files: ImportFile[] }> {
  requireCognia(directory, "Cognia needs the directory service", { key: "common.error.unavailable" }, cogniaErrors.directory_unavailable);
  const segments = path === "." ? [] : path.split("/").filter(Boolean);
  requireCognia(path === "." || (path.startsWith("/") === false && segments.length > 0 && segments.every(segment => segment !== "." && segment !== ".." && !segment.includes("\\"))),
    "Scan path must be relative to the granted folder", { key: "cognia.error.path-outside-grant" });
  const files: ImportFile[] = [];
  let total = 0;
  const append = (file: ImportFile) => {
    requireCognia(files.length < COGNIA_LIMITS.files, "Import exceeds the file count limit", { key: "cognia.import.too-many" }, cogniaErrors.too_large);
    files.push(file);
  };
  const walk = async (relative: readonly string[]): Promise<void> => {
    let cursor: string | null = null;
    do {
      signal?.throwIfAborted();
      const listing = await directory!.read({ grant_id: grantId, path: relative, kind: "directory", cursor }, signal);
      const tooLarge = listing.outcome === "too-large";
      requireCognia(listing.outcome === "directory", "Could not list the granted folder",
        { key: tooLarge ? "common.error.too-large" : "cognia.error.directory-unreadable" }, tooLarge ? cogniaErrors.too_large : cogniaErrors.directory_unavailable);
      for (const entry of listing.items) {
        signal?.throwIfAborted();
        const filePath = [...relative, entry.name].join("/");
        if (ignoredPath(filePath)) { append({ path: filePath, reason: SKIP_REASON.hidden }); continue; }
        if (entry.kind === "directory") { await walk(entry.path); continue; }
        const type = fileType(filePath);
        if (entry.kind !== "file" || !type) { append({ path: filePath, reason: SKIP_REASON.unsupported }); continue; }
        if ((entry.size ?? 0) > type.limit || total + (entry.size ?? 0) > COGNIA_LIMITS.batch_bytes) { append({ path: filePath, reason: SKIP_REASON.tooLarge }); continue; }
        const read = await directory!.read({ grant_id: grantId, path: entry.path, kind: "bytes", max_bytes: type.limit }, signal);
        if (read.outcome === "bytes") {
          if (total + read.bytes > COGNIA_LIMITS.batch_bytes) {
            append({ path: filePath, reason: SKIP_REASON.tooLarge });
            continue;
          }
          total += read.bytes;
          append({ path: filePath, data: read.data });
          continue;
        }
        append({ path: filePath, reason: read.outcome === "too-large" ? SKIP_REASON.tooLarge : read.outcome === "missing" ? SKIP_REASON.missing : SKIP_REASON.unreadable });
      }
      cursor = listing.next_cursor;
    } while (cursor !== null);
  };
  await walk(segments);
  return { locator: "grant:" + grantId, name: segments.at(-1) ?? (tryUiText("cognia.source.local-folder") ?? "Local folder"), files };
}
