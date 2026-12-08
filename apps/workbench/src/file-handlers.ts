import type { PluginFileHandlerDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PluginDirectoryEntry } from "@molis-ai/molis-work-ui-host";
import type { ClientDirectoryEntry } from "./plugin-directory.js";

/**
 * Runtime file-handler lookup and dispatch for Manifest `file_handlers` declarations (S07).
 * Matches by file extension and/or MIME type (including `type/*` wildcards) across all enabled plugins
 * in directory order, without hardcoding any plugin name or file format.
 */

export interface FileHandlerTarget {
  readonly name?: string;
  readonly path?: string;
  readonly extension?: string;
  readonly mime_type?: string;
  readonly content_base64?: string;
  readonly size_bytes?: number;
}

export type FileHandlerMode = "any" | "preview" | "import" | "export";

export interface MatchedFileHandler {
  readonly surface_id: string;
  readonly plugin_uuid: string;
  readonly plugin_name?: string;
  readonly handler: PluginFileHandlerDeclaration;
  readonly matched_by: readonly ("extension" | "mime_type")[];
}

export type FileHandlerDirectoryEntry =
  | Pick<PluginDirectoryEntry, "id" | "plugin_id" | "file_handlers"> & { readonly name?: string }
  | Pick<ClientDirectoryEntry, "id" | "uuid" | "file_handlers">;

/** Extracts a lowercase dotted extension (e.g. `".csv"`) from `extension`, `name`, or `path`. */
export function normalizeFileExtension(file: Pick<FileHandlerTarget, "name" | "path" | "extension">): string | null {
  if (typeof file.extension === "string" && file.extension.trim()) {
    const clean = file.extension.trim().toLowerCase();
    return clean.startsWith(".") ? clean : `.${clean}`;
  }
  const source = typeof file.name === "string" && file.name.trim()
    ? file.name.trim()
    : typeof file.path === "string" && file.path.trim()
      ? file.path.trim()
      : "";
  if (!source) return null;
  const base = source.split(/[\\/]/u).pop() ?? "";
  const dot = base.lastIndexOf(".");
  if (dot <= 0 || dot === base.length - 1) return null;
  return base.slice(dot).toLowerCase();
}

/** Matches an exact MIME type or wildcard subtype pattern (`image/*`) case-insensitively, ignoring MIME parameters (`; charset=...`). */
export function matchesMimePattern(pattern: string, mimeType: string): boolean {
  const cleanPattern = pattern.trim().toLowerCase();
  const cleanMime = mimeType.split(";", 1)[0]?.trim().toLowerCase() ?? "";
  if (!cleanPattern || !cleanMime) return false;
  if (cleanPattern === cleanMime) return true;
  if (cleanPattern.endsWith("/*")) {
    const prefix = cleanPattern.slice(0, -1);
    return cleanMime.startsWith(prefix);
  }
  return false;
}

function supportsMode(handler: PluginFileHandlerDeclaration, mode: FileHandlerMode): boolean {
  if (mode === "preview") return Boolean(handler.preview_view);
  if (mode === "import") return Boolean(handler.import_action);
  if (mode === "export") return Boolean(handler.export_action);
  return Boolean(handler.preview_view || handler.import_action || handler.export_action);
}

/**
 * Returns every plugin `file_handlers` entry matching `file` (by extension and/or MIME type) and `mode`,
 * preserving plugin directory order so the caller can dispatch directly or let the person pick when multiple plugins match.
 */
export function matchFileHandlers(
  directory: readonly FileHandlerDirectoryEntry[],
  file: FileHandlerTarget,
  mode: FileHandlerMode = "any",
): MatchedFileHandler[] {
  const ext = normalizeFileExtension(file);
  const mime = typeof file.mime_type === "string" ? file.mime_type.trim() : "";
  if (!ext && !mime) return [];

  const matches: MatchedFileHandler[] = [];
  for (const entry of directory) {
    const handlers = entry.file_handlers;
    if (!Array.isArray(handlers) || handlers.length === 0) continue;
    const pluginUuid = "plugin_id" in entry ? entry.plugin_id : (entry.uuid ?? entry.id);
    const pluginName = "name" in entry && typeof entry.name === "string" ? entry.name : undefined;

    for (const handler of handlers) {
      if (!supportsMode(handler, mode)) continue;
      const matchedBy: ("extension" | "mime_type")[] = [];
      if (ext && Array.isArray(handler.extensions) && handler.extensions.some((candidate: string) => candidate.toLowerCase() === ext)) {
        matchedBy.push("extension");
      }
      if (mime && Array.isArray(handler.mime_types) && handler.mime_types.some((pattern: string) => matchesMimePattern(pattern, mime))) {
        matchedBy.push("mime_type");
      }
      if (matchedBy.length > 0) {
        matches.push({
          surface_id: entry.id,
          plugin_uuid: pluginUuid,
          ...(pluginName ? { plugin_name: pluginName } : {}),
          handler,
          matched_by: matchedBy,
        });
      }
    }
  }
  return matches;
}

export interface FileHandlerDispatchPorts {
  openView(surfaceId: string, viewId: string, file: FileHandlerTarget): void | Promise<void>;
  invokeAction(pluginUuid: string, capabilityId: string, input: Record<string, unknown>): Promise<unknown>;
}

export interface FileHandlerDispatchResult {
  readonly dispatched: "preview_view" | "import_action" | "export_action";
  readonly match: MatchedFileHandler;
  readonly result?: unknown;
}

/**
 * Dispatches a matched plugin file handler through the workbench's view opener or action gateway.
 * Honors explicit `preferredMode` when given; otherwise prefers `preview_view`, then `import_action`, then `export_action`.
 */
export async function dispatchFileHandler(
  match: MatchedFileHandler,
  file: FileHandlerTarget,
  ports: FileHandlerDispatchPorts,
  preferredMode?: "preview" | "import" | "export",
): Promise<FileHandlerDispatchResult> {
  const { handler } = match;
  const payload: Record<string, unknown> = {
    ...(file.name !== undefined ? { name: file.name } : {}),
    ...(file.path !== undefined ? { path: file.path } : {}),
    ...(file.extension !== undefined ? { extension: file.extension } : {}),
    ...(file.mime_type !== undefined ? { mime_type: file.mime_type } : {}),
    ...(file.content_base64 !== undefined ? { content_base64: file.content_base64 } : {}),
    ...(file.size_bytes !== undefined ? { size_bytes: file.size_bytes } : {}),
  };

  if (preferredMode === "preview" || (!preferredMode && handler.preview_view)) {
    if (!handler.preview_view) throw new Error(`File handler for ${match.surface_id} does not declare preview_view`);
    await ports.openView(match.surface_id, handler.preview_view, file);
    return { dispatched: "preview_view", match };
  }
  if (preferredMode === "import" || (!preferredMode && handler.import_action)) {
    if (!handler.import_action) throw new Error(`File handler for ${match.surface_id} does not declare import_action`);
    const result = await ports.invokeAction(match.plugin_uuid, handler.import_action, payload);
    return { dispatched: "import_action", match, result };
  }
  if (preferredMode === "export" || (!preferredMode && handler.export_action)) {
    if (!handler.export_action) throw new Error(`File handler for ${match.surface_id} does not declare export_action`);
    const result = await ports.invokeAction(match.plugin_uuid, handler.export_action, payload);
    return { dispatched: "export_action", match, result };
  }
  throw new Error(`File handler for ${match.surface_id} declares no dispatch target`);
}
