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

/** A stored relative path (`/`-separated) stays under the shelf's `files/` and has no empty, `.` or `..` segment. */
export function safeInside(relative: string): string {
  const parts = relative.split("/");
  if (parts[0] !== "files" || parts.length < 2 || parts.some((part) => !part || part === "." || part === "..")) {
    throw shelfErrors.path_invalid("Deletion path is outside Shelf", { key: "common.error.invalid" });
  }
  return relative;
}

/** A direct child directory (`files/<id>`), refusing nested paths or traversal segments. */
export function safeShelfChild(id: string): string {
  if (!id || id.includes("/") || id.includes("\\") || id.includes("\0") || id === "." || id === "..") {
    throw shelfErrors.path_invalid("Deletion path is outside Shelf", { key: "common.error.invalid" });
  }
  return safeInside(`files/${id}`);
}

/** Removes the entire subtree if it exists. */
export function removeShelfTree(writer: PluginOwnerFilesWriter, target: string): boolean {
  if (!writer.stat(target)) return false;
  writer.removeTree(target);
  return true;
}

/** `base/relative` for a relative path kept in the catalog, refusing any segment that could leave `base`. */
export function within(base: string, relative: string): string {
  if (relative.split("/").some((part) => !part || part === "." || part === "..")) throw shelfErrors.path_invalid("Invalid relative path in Shelf", { key: "common.error.invalid" });
  return `${base}/${relative}`;
}

/** The platform's answers for an original with nothing to compare: never registered, or no longer there. */
const ORIGINAL_GONE = new Set(["material.original.not_registered", "material.original.missing"]);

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
