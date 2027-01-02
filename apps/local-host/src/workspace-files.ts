import { constants as bufferConstants } from "node:buffer";
import { StringDecoder } from "node:string_decoder";
import { constants, promises as fs } from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";
import { ActionError, errorCode } from "@molis-ai/molis-work-contracts/platform/actions";
import { fileText } from "@molis-ai/molis-work-plugin-sdk/file-text";
import type { ProjectWorkspaceRef } from "@molis-ai/molis-work-contracts/modules/projects";
import type { WorkspaceFileCheck } from "@molis-ai/molis-work-service-materials";
import { parseFilePath, type WorkspaceFileQuery, type WorkspaceFileResult } from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";

/** Optional host path authorization passed by the Host so every workspace read/list/window/check enforces UPS `C-03` before opening disk entries. */
export interface WorkspaceFileReadOptions {
  /**
   * Invoked with the resolved canonical path and `workspace_id` before any file/directory is opened
   * (and before returning `missing` for an absent entry inside the root, avoiding credential existence oracles).
   * Throwing `ActionError` propagates the exact refusal; returning `false` refuses as `{ outcome: "denied" }`.
   */
  readonly authorizePath?: (resourcePath: string, workspaceId: string) => boolean | void;
}
const inside = (root: string, value: string) => value === root || value.startsWith(root + path.sep);

type ResolvedTarget =
  | { readonly kind: "found"; readonly path: string }
  | { readonly kind: "missing"; readonly path: string }
  | { readonly kind: "denied" };

/**
 * Resolves `segments` under a linked folder's canonical `root`: refuses a replaced `root`, any symlink segment, or any
 * real path leaving `root`; returns the canonical real path when present, or the canonical-ancestor candidate path when
 * absent so `authorizePath` can enforce `C-03` before returning `missing`.
 */
async function resolveTargetInside(root: string, segments: readonly string[]): Promise<ResolvedTarget> {
  // A replaced directory or a symlink is not the directory the user linked.
  if (!path.isAbsolute(root) || await fs.realpath(root) !== root) return { kind: "denied" };
  let current = root;
  for (let index = 0; index < segments.length; index += 1) {
    const next = path.join(current, segments[index]!);
    try {
      if ((await fs.lstat(next)).isSymbolicLink()) return { kind: "denied" };
      current = next;
    } catch (error) {
      const code = errorCode(error);
      if (code === "ENOENT" || code === "ENOTDIR") {
        const base = await fs.realpath(current);
        if (!inside(root, base)) return { kind: "denied" };
        const candidate = path.resolve(base, ...segments.slice(index));
        return inside(root, candidate) ? { kind: "missing", path: candidate } : { kind: "denied" };
      }
      throw error;
    }
  }
  const real = await fs.realpath(current);
  return inside(root, real) ? { kind: "found", path: real } : { kind: "denied" };
}

function authorizeResolved(resolved: ResolvedTarget, workspaceId: string, options?: WorkspaceFileReadOptions): "found" | "missing" | "denied" {
  if (resolved.kind === "denied") return "denied";
  if (options?.authorizePath?.(resolved.path, workspaceId) === false) return "denied";
  return resolved.kind;
}

function probeFailure(error: unknown): { outcome: "missing" | "denied" | "unsupported" } {
  if (error instanceof ActionError) throw error;
  const code = errorCode(error);
  if (code === "ENOENT" || code === "ENOTDIR") return { outcome: "missing" };
  if (["EACCES", "EPERM", "ELOOP"].includes(code ?? "")) return { outcome: "denied" };
  return { outcome: "unsupported" };
}

/**
 * Whether a file is there, its size, and with `hash` its fingerprint, under the checks `readWorkspaceFile` makes (the folder's real path,
 * each segment by `lstat`, `O_NOFOLLOW`, and optional Host UPS `C-03` path check). The bytes are hashed a chunk at a time. A concurrent change invalidates the comparison. Called only after the caller was found to be allowed to read the folder.
 */
export async function checkWorkspaceFile(
  query: { workspace_id: string; path: readonly string[] },
  workspaces: readonly ProjectWorkspaceRef[],
  hash: boolean,
  options?: WorkspaceFileReadOptions,
): Promise<WorkspaceFileCheck> {
  const segments = parseFilePath(query.path);
  const workspace = workspaces.find(item => item.workspace_id === query.workspace_id && item.realpath_verified);
  if (!workspace) return { outcome: "denied" };
  try {
    const resolved = await resolveTargetInside(workspace.canonical_path, segments);
    const status = authorizeResolved(resolved, workspace.workspace_id, options);
    if (status === "denied") return { outcome: "denied" };
    if (status === "missing") return { outcome: "missing" };
    const target = (resolved as Extract<ResolvedTarget, { kind: "found" }>).path;
    const file = await fs.open(target, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const before = await file.stat();
      if (!before.isFile()) return { outcome: "unsupported" };
      if (!hash) return { outcome: "file", size: before.size, fingerprint: null };
      const digest = createHash("sha256"), chunk = Buffer.alloc(64 * 1024);
      let used = 0;
      while (used < before.size) {
        const { bytesRead } = await file.read(chunk, 0, Math.min(chunk.length, before.size - used), used);
        if (!bytesRead) return { outcome: "changed" };
        digest.update(chunk.subarray(0, bytesRead));
        used += bytesRead;
      }
      const after = await file.stat(), named = await fs.lstat(target);
      const again = await resolveTargetInside(workspace.canonical_path, segments);
      if (named.isSymbolicLink() || again.kind !== "found" || again.path !== target) return { outcome: "denied" };
      if (after.ino !== named.ino || after.dev !== named.dev || before.size !== after.size
        || before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs) return { outcome: "changed" };
      return { outcome: "file", size: used, fingerprint: digest.digest("hex") };
    } finally { await file.close(); }
  } catch (error) {
    return probeFailure(error);
  }
}

/**
 * A mark that changes when the file does, and when it last changed or came to be at its place: told by its entry alone, without opening it, under
 * the checks `readWorkspaceFile` makes.
 */
export async function workspaceFileMark(
  query: { workspace_id: string; path: readonly string[] },
  workspaces: readonly ProjectWorkspaceRef[],
  options?: WorkspaceFileReadOptions,
): Promise<{ readonly outcome: "file"; readonly mark: string; readonly changed_at: string } | { readonly outcome: "missing" | "denied" | "unsupported" }> {
  const segments = parseFilePath(query.path);
  const workspace = workspaces.find(item => item.workspace_id === query.workspace_id && item.realpath_verified);
  if (!workspace) return { outcome: "denied" };
  try {
    const resolved = await resolveTargetInside(workspace.canonical_path, segments), status = authorizeResolved(resolved, workspace.workspace_id, options);
    if (status !== "found") return { outcome: status };
    // Not followed again: a path swapped for a link after it was resolved is not the file.
    const seen = await fs.lstat((resolved as Extract<ResolvedTarget, { kind: "found" }>).path, { bigint: true });
    if (!seen.isFile()) return { outcome: "unsupported" };
    return { outcome: "file", mark: `${seen.size}:${seen.mtimeNs}:${seen.ino}`, changed_at: new Date(Number(seen.mtimeMs > seen.ctimeMs ? seen.mtimeMs : seen.ctimeMs)).toISOString() };
  } catch (error) {
    return probeFailure(error);
  }
}

/** Read-only adapter; Projects remains the owner of the live workspace membership. */
export async function readWorkspaceFile(
  query: WorkspaceFileQuery,
  workspaces: readonly ProjectWorkspaceRef[],
  options?: WorkspaceFileReadOptions,
): Promise<WorkspaceFileResult> {
  const segments = parseFilePath(query.path, query.kind === "directory");
  if (query.kind !== "directory" && query.kind !== "text" && query.kind !== "bytes") throw new ActionError("actions.input_invalid", "Invalid workspace file read mode", { text_key: "common.error.invalid" });
  const workspace = workspaces.find(item => item.workspace_id === query.workspace_id && item.realpath_verified);
  if (!workspace) return { outcome: "denied" };
  const root = workspace.canonical_path;
  try {
    const resolved = await resolveTargetInside(root, segments);
    const status = authorizeResolved(resolved, workspace.workspace_id, options);
    if (status === "denied") return { outcome: "denied" };
    if (status === "missing") return { outcome: "missing" };
    const target = (resolved as Extract<ResolvedTarget, { kind: "found" }>).path;
    if (query.kind === "directory") {
      if (!(await fs.lstat(target)).isDirectory()) return { outcome: "unsupported" };
      const entries: Extract<WorkspaceFileResult, { outcome: "directory" }>["entries"][number][] = [];
      const directory = await fs.opendir(target);
      for await (const entry of directory) {
        // Refuse names the public segment contract cannot address.
        try { parseFilePath([...segments, entry.name]); } catch { continue; }
        entries.push({ name: entry.name, path: [...segments, entry.name],
          kind: entry.isDirectory() ? "directory" : entry.isFile() ? "file" : "other" });
      }
      if (await fs.realpath(root) !== root || !inside(root, await fs.realpath(target))) return { outcome: "denied" };
      entries.sort((a, b) => Number(b.kind === "directory") - Number(a.kind === "directory") || a.name.localeCompare(b.name));
      return { outcome: "directory", entries, truncated: false };
    }
    const file = await fs.open(target, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const before = await file.stat();
      if (!before.isFile()) return { outcome: "unsupported" };
      if (query.max_bytes !== undefined && before.size > query.max_bytes) return { outcome: "too-large", bytes: before.size, limit: query.max_bytes };
      const byteLimit = Math.floor(bufferConstants.MAX_STRING_LENGTH / 4) * 3;
      if (query.kind === "bytes" && before.size > byteLimit) return { outcome: "too-large", bytes: before.size, limit: byteLimit };
      const chunk = Buffer.alloc(Math.min(WORKSPACE_WINDOW_BYTES, before.size));
      const hash = createHash("sha256"), parts: string[] = [];
      const base64 = query.kind === "bytes" ? new StringDecoder("base64") : null;
      const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
      let used = 0, units = 0, binary = false, invalid = false;
      const append = (part: string) => {
        units += part.length;
        if (units <= bufferConstants.MAX_STRING_LENGTH) parts.push(part);
        else parts.length = 0;
      };
      while (used < before.size) {
        const { bytesRead } = await file.read(chunk, 0, Math.min(chunk.length, before.size - used), used);
        if (!bytesRead) return { outcome: "changed" };
        used += bytesRead;
        const bytes = chunk.subarray(0, bytesRead);
        hash.update(bytes);
        if (base64) append(base64.write(bytes));
        else if (binary || bytes.includes(0)) { binary = true; parts.length = 0; }
        else if (!invalid && units <= bufferConstants.MAX_STRING_LENGTH) {
          try { append(utf8.decode(bytes, { stream: true })); }
          catch { invalid = true; parts.length = 0; }
        }
      }
      const after = await file.stat(), named = await fs.lstat(target);
      const again = await resolveTargetInside(root, segments);
      if (named.isSymbolicLink() || again.kind !== "found" || again.path !== target) return { outcome: "denied" };
      if (after.ino !== named.ino || after.dev !== named.dev || before.size !== after.size
        || before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs) return { outcome: "changed" };
      const fingerprint = hash.digest("hex");
      if (base64) { parts.push(base64.end()); return { outcome: "bytes", data: parts.join(""), bytes: used, fingerprint }; }
      if (binary) return { outcome: "binary", fingerprint };
      if (invalid) return { outcome: "unsupported", fingerprint };
      try { append(utf8.decode()); } catch { return { outcome: "unsupported", fingerprint }; }
      if (units > bufferConstants.MAX_STRING_LENGTH) return { outcome: "too-large", bytes: used, limit: bufferConstants.MAX_STRING_LENGTH };
      return { outcome: "text", text: parts.join(""), fingerprint, mode: after.mode & 0o100 ? "100755" : "100644" };
    } finally { await file.close(); }
  } catch (error) {
    if (error instanceof ActionError) throw error;
    const code = errorCode(error);
    if (code === "ENOENT" || code === "ENOTDIR") return { outcome: "missing" };
    if (["EACCES", "EPERM", "ELOOP"].includes(code ?? "")) return { outcome: "denied" };
    if (code === "ENXIO" || code === "EISDIR") return { outcome: "unsupported" };
    throw new ActionError("actions.unavailable", "Workspace file read failed", { cause: error, text_key: "workbench.workspace-files.error.read-failed" });
  }
}

/** A caller reading text incrementally can continue with the returned file position. */
export const WORKSPACE_WINDOW_BYTES = 256 * 1024;
/** Where the next window of a file starts, and the file it was read from (device, inode, size, change times): any change ends the reading. */
export interface WorkspaceWindowPosition { offset: number; utf16: number; observed: string }
export type WorkspaceWindowResult =
  | { outcome: "window"; text: string; start: number; size: number; observed: string; next: WorkspaceWindowPosition | null }
  | { outcome: "binary" | "unsupported" | "missing" | "denied" | "changed" };

/** How many of `bytes` end on a whole UTF-8 character: a window never cuts one, so its text is exactly what the file holds there. */
function wholeCharacters(bytes: Buffer): number {
  let end = bytes.length, lead = end - 1;
  while (lead >= 0 && lead > end - 4 && (bytes[lead]! & 0xc0) === 0x80) lead -= 1;
  if (lead < 0) return end;
  const first = bytes[lead]!, width = first < 0x80 ? 1 : first >= 0xf0 ? 4 : first >= 0xe0 ? 3 : first >= 0xc0 ? 2 : 1;
  if (lead + width > end) end = lead;
  return end;
}

type WideEncoding = "utf-16le" | "utf-16be";
/** UTF-16 says so in a file's first two bytes, whichever window of it is read. */
async function wideEncoding(file: fs.FileHandle): Promise<WideEncoding | null> {
  const mark = Buffer.alloc(2);
  if ((await file.read(mark, 0, 2, 0)).bytesRead < 2) return null;
  return mark[0] === 0xff && mark[1] === 0xfe ? "utf-16le" : mark[0] === 0xfe && mark[1] === 0xff ? "utf-16be" : null;
}
/** The same for text in UTF-16: two bytes a unit, and a pair of units kept together. */
function wholeWideCharacters(bytes: Buffer, encoding: WideEncoding): number {
  const end = bytes.length - bytes.length % 2, unit = end < 2 ? 0 : encoding === "utf-16le" ? bytes.readUInt16LE(end - 2) : bytes.readUInt16BE(end - 2);
  return unit >= 0xd800 && unit <= 0xdbff ? end - 2 : end;
}

/** The same for text in GB18030, whose characters are found only from a whole one on: where a window starts. */
function wholeChineseCharacters(bytes: Buffer): number {
  let end = 0;
  while (end < bytes.length) {
    const trail = bytes[end + 1], width = bytes[end]! < 0x80 ? 1 : trail === undefined ? 0 : trail >= 0x30 && trail <= 0x39 ? 4 : 2;
    if (!width || end + width > bytes.length) break;
    end += width;
  }
  return end;
}

/**
 * One window of a text file from `from` (or its start), under the checks `readWorkspaceFile` makes, each window again: the folder's real
 * path, every segment by `lstat`, `O_NOFOLLOW`, optional Host UPS `C-03` path check, and the file before and after the read. A window starts where the last one ended and
 * belongs to the same file only while its device, inode, size and change times are those `from` was read with; otherwise `changed`.
 * Called only after the caller was found to be allowed to read the folder.
 */
export async function readWorkspaceWindow(
  query: { workspace_id: string; path: readonly string[] },
  from: WorkspaceWindowPosition | null,
  workspaces: readonly ProjectWorkspaceRef[],
  options?: WorkspaceFileReadOptions,
): Promise<WorkspaceWindowResult> {
  const segments = parseFilePath(query.path);
  const workspace = workspaces.find(item => item.workspace_id === query.workspace_id && item.realpath_verified);
  if (!workspace) return { outcome: "denied" };
  const root = workspace.canonical_path;
  try {
    const resolved = await resolveTargetInside(root, segments);
    const status = authorizeResolved(resolved, workspace.workspace_id, options);
    if (status === "denied") return { outcome: "denied" };
    if (status === "missing") return { outcome: "missing" };
    const target = (resolved as Extract<ResolvedTarget, { kind: "found" }>).path;
    const file = await fs.open(target, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const before = await file.stat();
      if (!before.isFile()) return { outcome: "unsupported" };
      const observed = `${before.dev}:${before.ino}:${before.size}:${before.mtimeMs}:${before.ctimeMs}`, offset = from?.offset ?? 0;
      if ((from && from.observed !== observed) || offset > before.size) return { outcome: "changed" };
      const bytes = Buffer.alloc(Math.min(WORKSPACE_WINDOW_BYTES, before.size - offset));
      let used = 0;
      while (used < bytes.length) {
        const read = await file.read(bytes, used, bytes.length - used, offset + used);
        if (!read.bytesRead) break;
        used += read.bytesRead;
      }
      const after = await file.stat(), named = await fs.lstat(target);
      const again = await resolveTargetInside(root, segments);
      if (named.isSymbolicLink() || again.kind !== "found" || again.path !== target) return { outcome: "denied" };
      if (after.ino !== named.ino || after.dev !== named.dev || used !== bytes.length || `${after.dev}:${after.ino}:${after.size}:${after.mtimeMs}:${after.ctimeMs}` !== observed) return { outcome: "changed" };
      const last = offset + used >= before.size, wide = await wideEncoding(file);
      if (!wide && bytes.includes(0)) return { outcome: "binary" };
      let kept = last ? used : wholeCharacters(bytes), text: string | null;
      if (wide) {
        kept = last ? used : wholeWideCharacters(bytes, wide);
        try { text = new TextDecoder(wide, { fatal: true, ignoreBOM: offset > 0 }).decode(bytes.subarray(0, kept)); } catch { text = null; }
      } else try { text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes.subarray(0, kept)); }
      catch { kept = last ? used : wholeChineseCharacters(bytes); text = fileText(bytes.subarray(0, kept)); }
      if (text === null) return { outcome: "unsupported" };
      const start = from?.utf16 ?? 0, end = offset + kept;
      return { outcome: "window", text, start, size: before.size, observed, next: end < before.size ? { offset: end, utf16: start + text.length, observed } : null };
    } finally { await file.close(); }
  } catch (error) {
    return probeFailure(error);
  }
}
