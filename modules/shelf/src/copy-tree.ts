import { createHash, randomBytes } from "node:crypto";
import type { PluginOwnerFilesReader, PluginOwnerFilesWriter } from "@molis-ai/molis-work-contracts/platform/plugin";
import { compareCodeUnits } from "@molis-ai/molis-work-plugin-sdk";
import { SHELF_TEXT_MAX_CHARACTERS } from "./action-schema.js";
import type { ShelfExecutionControl, ShelfItemRecord, ShelfMaterialPorts } from "./contract.js";
import { readShelfCopy, shelfErrors } from "./errors.js";

/** The shelf's one id maker (items, jobs, clipboard entries, shortcuts): a kind prefix, the time and crypto-random bytes. */
export const newId = (prefix: string): string => `${prefix}_${Date.now().toString(36)}_${randomBytes(4).toString("hex")}`;
export const now = (): string => new Date().toISOString();
export const sha256 = (data: Uint8Array | string): string => createHash("sha256").update(data).digest("hex");

/** Folder identity is independent of upload order and filesystem enumeration order. */
export function shelfFolderDigest(files: readonly { relative: string; digest: string }[]): string {
  const hash = createHash("sha256");
  for (const file of [...files].sort((a, b) => compareCodeUnits(a.relative, b.relative))) hash.update(`${file.relative}:${file.digest}\n`);
  return hash.digest("hex");
}

export async function beforeShelfEffect(control?: ShelfExecutionControl): Promise<void> {
  control?.signal?.throwIfAborted();
  control?.assertCurrent?.();
  await control?.beforeEffect?.();
  control?.signal?.throwIfAborted();
  control?.assertCurrent?.();
}

/** The shared Shelf intake buffer limit counts Unicode characters, as the action schemas did. */
export function assertShelfTextBuffer(text: string): void {
  if (text.length <= SHELF_TEXT_MAX_CHARACTERS) return;
  let characters = 0;
  for (let offset = 0; offset < text.length; offset += text.codePointAt(offset)! > 0xffff ? 2 : 1) {
    if (++characters > SHELF_TEXT_MAX_CHARACTERS) {
      throw shelfErrors.too_large("Pasted text exceeds the Shelf character limit", { key: "workbench.shelf.error.text-too-long", args: { limit: SHELF_TEXT_MAX_CHARACTERS } }, { max_characters: SHELF_TEXT_MAX_CHARACTERS });
    }
  }
}

export const clipFingerprint = (kind: "text" | "url", body: string): string => kind === "url" ? `u:${body}` : `t:${sha256(body)}`;

/** A stored relative path (`/`-separated) stays under one top-level folder of the shelf and has no empty, `.` or `..` segment. */
export function safeInside(top: "files" | "jobs", relative: string): string {
  const parts = relative.split("/");
  if (parts[0] !== top || parts.length < 2 || parts.some((part) => !part || part === "." || part === "..")) {
    throw shelfErrors.path_invalid("Deletion path is outside Shelf", { key: "common.error.invalid" });
  }
  return relative;
}

/** A direct child directory (`files/<id>` or `jobs/<id>`), refusing nested paths or traversal segments. */
export function safeShelfChild(top: "files" | "jobs", id: string): string {
  if (!id || id.includes("/") || id.includes("\\") || id.includes("\0") || id === "." || id === "..") {
    throw shelfErrors.path_invalid("Deletion path is outside Shelf", { key: "common.error.invalid" });
  }
  return safeInside(top, `${top}/${id}`);
}

/** Thaws any read-only nodes inside `target` and removes the entire subtree if it exists. */
export function removeShelfTree(writer: PluginOwnerFilesWriter, target: string): boolean {
  if (!writer.stat(target)) return false;
  thawTree(writer, target);
  writer.removeTree(target);
  return true;
}

/** `base/relative` for a relative path kept in the catalog, refusing any segment that could leave `base`. */
export function within(base: string, relative: string): string {
  if (relative.split("/").some((part) => !part || part === "." || part === "..")) throw shelfErrors.path_invalid("Invalid relative path in Shelf", { key: "common.error.invalid" });
  return `${base}/${relative}`;
}

/**
 * `input/` is the frozen source copy the job reads: its files are read-only. Its folders stay writable, so cleanup works even after a
 * cancelled or revoked call, which may write nothing more; what the job reads is checked against its hash before every commit.
 */
export function freezeReadOnly(writer: PluginOwnerFilesWriter, target: string): void {
  const stat = writer.stat(target);
  if (!stat) return;
  if (stat.kind === "directory") {
    for (const entry of writer.list(target)) freezeReadOnly(writer, `${target}/${entry.name}`);
  } else writer.setAccess(target, "readonly");
}

function thawTree(writer: PluginOwnerFilesWriter, target: string): void {
  const stat = writer.stat(target);
  if (!stat) return;
  writer.setAccess(target, "readwrite");
  if (stat.kind !== "directory") return;
  for (const entry of writer.list(target)) thawTree(writer, `${target}/${entry.name}`);
}

export function copyTree(writer: PluginOwnerFilesWriter, source: string, target: string): void {
  const stat = writer.stat(source);
  if (!stat) throw shelfErrors.missing_output("Shelf copy is missing", { key: "workbench.shelf.error.copy-missing" });
  if (stat.kind === "file") {
    writer.copyFile(source, target);
    return;
  }
  writer.mkdir(target);
  for (const entry of writer.list(source)) copyTree(writer, `${source}/${entry.name}`, `${target}/${entry.name}`);
}

/** The event log grows by whole-file replacement: read what is there now, add one line, swap the file in. */
export function appendEvent(writer: PluginOwnerFilesWriter, jobRoot: string, message: string): void {
  const file = `${jobRoot}/events.jsonl`;
  const before = writer.read(file);
  const line = Buffer.from(`${JSON.stringify({ message })}\n`);
  writer.replaceFileAtomic(file, before ? Buffer.concat([Buffer.from(before), line]) : line);
}

/** The platform's answers for an original with nothing to compare: never registered, or no longer there. */
const ORIGINAL_GONE = new Set(["material.original.not_registered", "material.original.missing"]);

/** A file hashes its bytes; a folder hashes every path and file under it. */
export function contentHash(files: PluginOwnerFilesReader, item: Pick<ShelfItemRecord, "kind" | "relative_path">, relative = item.relative_path): string {
  if (item.kind !== "folder") return sha256(readShelfCopy(files, relative));
  const digests: { relative: string; digest: string }[] = [];
  const walk = (directory: string, prefix: string): void => {
    for (const entry of files.list(directory)) {
      const full = `${directory}/${entry.name}`;
      const nested = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.kind === "directory") walk(full, nested);
      else digests.push({ relative: nested, digest: sha256(readShelfCopy(files, full)) });
    }
  };
  walk(relative, "");
  return shelfFolderDigest(digests);
}

/**
 * The original the person handed in is the platform's to read, under the item's id: a copy that has none registered, or whose
 * file is gone, has nothing to compare. Any other refusal stops the job, as a changed file does.
 */
export async function assertOriginsUntouched(
  materials: ShelfMaterialPorts,
  items: readonly Pick<ShelfItemRecord, "kind" | "group" | "item_id" | "origin_hash">[],
  signal?: AbortSignal,
): Promise<void> {
  const read = materials.readOriginal;
  if (!read) return;
  for (const item of items) {
    if (item.kind === "folder" || item.group !== "material") continue;
    const original = await read(item.item_id, { signal }).catch((error: unknown) => {
      if (ORIGINAL_GONE.has((error as { code?: unknown } | null)?.code as string)) return null;
      throw error;
    });
    if (original && sha256(original.bytes) !== item.origin_hash) throw shelfErrors.origin_changed("Original file digest changed", { key: "workbench.shelf.error.original-changed" });
  }
}
