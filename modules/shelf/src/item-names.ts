import { cutHead } from "@molis-ai/molis-work-plugin-sdk/whole-units";
import { fileText } from "@molis-ai/molis-work-plugin-sdk/file-text";
import { materialFormatOf } from "@molis-ai/molis-work-contracts/services/materials";
import { editableFile } from "./action-schema.js";
import path from "node:path";
import type { ShelfItemKind } from "./contract.js";

export function isEditableShelfItem(item: { kind: ShelfItemKind; name: string }): boolean {
  return editableFile(item.kind, item.name);
}

/**
 * An item's stored name: the file's or folder's own name, in full. Only its last path segment is kept, because a name never
 * carries a folder (C-03); nothing else is cut or rewritten. The copy on disk goes by `diskName`.
 */
export function itemName(value: string): string {
  const base = path.basename(value).trim();
  return base && base !== "." && base !== ".." ? base : "untitled";
}

/** A filesystem name segment holds at most 255 bytes (L5). */
const DISK_NAME_BYTES = 255;

/**
 * The name the copy has on disk, which the person never sees: `/`, `\` and NUL become `_` (C-03), and a name over the
 * filesystem's 255 bytes (L5) is cut between whole characters, keeping a short trailing extension. The item keeps its full `name`.
 */
export function diskName(name: string): string {
  const flat = name.replace(/[/\\\0]/gu, "_");
  const base = flat && flat !== "." && flat !== ".." ? flat : "untitled";
  if (Buffer.byteLength(base, "utf8") <= DISK_NAME_BYTES) return base;
  const extension = /\.[A-Za-z0-9]{1,10}$/u.exec(base)?.[0] ?? "";
  let room = DISK_NAME_BYTES - extension.length;
  let stem = "";
  for (const character of base.slice(0, base.length - extension.length)) {
    room -= Buffer.byteLength(character, "utf8");
    if (room < 0) break;
    stem += character;
  }
  return stem + extension;
}

/** Folder entries stay inside the folder: no absolute paths, no `..`. */
export function safeRelative(value: string): string {
  const parts = String(value ?? "")
    .split("/")
    .map((part) => part.trim())
    .filter((part) => part && part !== "." && part !== "..");
  return parts.map((part) => part.replaceAll("\0", "").replaceAll("\\", "_")).join("/");
}

/** Compare whole segments. A path cannot name both a file and a directory,
 * even when a sibling such as "a-b" would sort between "a" and "a/b". */
export function validFolderPaths(entries: readonly { relative: string }[]): boolean {
  const sorted: string[] = [];
  for (const { relative } of entries) {
    if (!relative || relative.length > 1000 || /[\\\0]/u.test(relative)
      || relative.split("/").some(part => !part || part === "." || part === ".." || part.length > 255 || /^[A-Za-z]:/u.test(part))) return false;
    sorted.push(relative + "/");
  }
  sorted.sort();
  return sorted.every((path, index) => !index || !path.startsWith(sorted[index - 1]!));
}

export function classify(filename: string, mime: string): ShelfItemKind {
  const format = materialFormatOf(filename);
  if (mime === "application/pdf" || format?.extractor === "pdf") return "pdf";
  if (mime.startsWith("image/") || format?.extractor === "image") return "image";
  if (mime === "text/x-shelf-website") return "website";
  if (mime === "text/uri-list" || mime === "text/x-uri" || filename.toLowerCase().endsWith(".url")) return "url";
  if (format?.document === "markdown" || mime === "text/markdown") return "markdown";
  // Browsers call an RTF `text/rtf`: its bytes are markup, for the platform's reader to take the text out of.
  if (format?.office) return "file";
  if (mime.startsWith("text/") || format?.document === "text") return "text";
  return "file";
}

/**
 * The kind of a copy whose bytes are here. A name no format claims (`LICENSE`, `Dockerfile`, `movie.srt`) goes by what the file holds: the
 * platform's text reader takes text in the encodings `fileText` knows, and so does this.
 */
export function copyKind(filename: string, mime: string, bytes: Uint8Array): ShelfItemKind {
  const kind = classify(filename, mime);
  if (kind !== "file" || materialFormatOf(filename)) return kind;
  return fileText(bytes) === null ? kind : "text";
}

export function mimeFor(kind: ShelfItemKind, filename: string, supplied?: string): string {
  if (supplied && (kind !== "file" || supplied !== "application/octet-stream")) return supplied;
  if (kind === "pdf") return "application/pdf";
  if (kind === "markdown") return "text/markdown";
  if (kind === "text") return "text/plain";
  if (kind === "url") return "text/uri-list";
  if (kind === "website") return "text/x-shelf-website";
  if (kind === "image") {
    const mime = materialFormatOf(filename)?.mime;
    // R8 format fallback: Shelf represents an image with no known format as JPEG.
    return mime?.startsWith("image/") ? mime : "image/jpeg";
  }
  const format = materialFormatOf(filename);
  if (kind === "file" && format?.office && format.mime) return format.mime;
  return "application/octet-stream";
}

export function previewFor(kind: ShelfItemKind, bytes: Buffer): string | null {
  if (kind !== "text" && kind !== "markdown" && kind !== "url" && kind !== "website") return null;
  const text = fileText(bytes);
  return text === null ? null : cutHead(text, 20_000);
}

export function resultKind(name: string): ShelfItemKind {
  const format = materialFormatOf(name);
  if (format?.document === "markdown") return "markdown";
  if (format?.document === "text" || format?.mime === "application/json") return "text";
  if (format?.extractor === "image" || format?.extractor === "pdf") return format.extractor;
  return "file";
}

export function resultMime(name: string): string {
  const kind = resultKind(name);
  return kind === "file" ? mimeFor(kind, name) : materialFormatOf(name)?.mime ?? mimeFor(kind, name);
}

/** DropAgent `JobWorkspace.uniqueURL` / `ResultRecord.uniqueTitle`: never overwrite a name already taken. */
export function uniqueName(preferred: string, taken: (candidate: string) => boolean): string {
  const base = preferred.replace(/\.[^.]+$/u, "");
  const extension = path.extname(preferred);
  let candidate = preferred;
  let index = 2;
  while (taken(candidate)) {
    candidate = `${base}-${index}${extension}`;
    index += 1;
  }
  return candidate;
}
