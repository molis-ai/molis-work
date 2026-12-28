import type { InferActionInput } from "@molis-ai/molis-work-contracts/platform/actions";
import { materialFormatOf } from "@molis-ai/molis-work-contracts/services/materials";
import { cutWithEllipsis } from "@molis-ai/molis-work-plugin-sdk/whole-units";
import type { ShelfClipboardRecord, ShelfItemKind, ShelfMethodRecipe, ShelfRecipeId } from "./contract.js";

export const id = { type: "string", minLength: 1, maxLength: 200 } as const;
/** Shared physical limit for text intake, in Unicode code points. */
export const SHELF_TEXT_MAX_CHARACTERS = 2_000_000;
export const SHORTCUT_PREFIX = "shortcut:";
/** R8: bound one folder before any file contents are read. */
export const SHELF_FOLDER_MAX_ENTRIES = 10_000;
const textBuffer = `A single paste exceeding ${SHELF_TEXT_MAX_CHARACTERS} Unicode characters is refused.`;
const nullableText = { type: ["string", "null"] } as const;

export const admitInput = {
  type: "object",
  properties: {
    text: { type: "string", title: "Text", title_text: { key: "shelf.field.text" }, description: textBuffer }, title: { type: "string", title: "Title", title_text: { key: "shelf.field.title" } },
    filename: { type: "string", maxLength: 500, title: "File name", title_text: { key: "shelf.field.filename" } }, bytes_base64: { type: "string", maxLength: 128 * 1024 * 1024, title: "File content (Base64)", title_text: { key: "shelf.field.bytes" } }, mime: { type: "string", maxLength: 200, title: "File type", title_text: { key: "shelf.field.mime" } },
    sensitive: { type: "boolean", title: "Marked as sensitive", title_text: { key: "shelf.field.sensitive" } },
    reference_only: { type: "boolean", title: "Keep a reference only", title_text: { key: "shelf.field.reference-only" } },
    size_bytes: { type: "integer", minimum: 0, title: "File size (bytes)", title_text: { key: "shelf.field.size" } },
  },
  required: [],
} as const;
/** The input of `shelf.items.admit`: a text or a file copy. A link in the text is kept as a link; fetching its page is `shelf.items.capture`'s. */
export type ShelfAdmitActionInput = InferActionInput<typeof admitInput>;

export const jobInput = <const R extends readonly ShelfRecipeId[]>(recipes: R) => ({
  type: "object",
  properties: { recipe: { type: "string", enum: recipes }, item_id: id, item_ids: { type: "array", minItems: 1, maxItems: 50, items: id },
    option_id: nullableText, shortcut_id: nullableText },
  required: ["recipe"], anyOf: [{ required: ["item_id"] }, { required: ["item_ids"] }],
} as const);
/** What the person has in the editor, saved or not, and the materials to run it on. */
export const tryInput = <const K extends readonly ShelfItemKind[], const M extends readonly ShelfMethodRecipe[]>(kinds: K, methods: M) => ({
  type: "object",
  properties: {
    prompt: { type: "string", minLength: 1 }, name: { type: "string" }, replaces: { type: "string", enum: methods },
    kinds: { type: "array", items: { type: "string", enum: kinds } },
    item_ids: { type: "array", minItems: 1, maxItems: 50, items: id }, option_id: nullableText,
  },
  required: ["prompt", "item_ids"],
} as const);
export type ShelfTryRecipeInput = InferActionInput<ReturnType<typeof tryInput<readonly ShelfItemKind[], readonly ShelfMethodRecipe[]>>>;
export type ShelfRunJobInput = InferActionInput<ReturnType<typeof jobInput>>;

export const clipInput = {
  type: "object",
  properties: { text: { type: "string", description: textBuffer }, concealed: { type: "boolean" },
    types: { type: "array", maxItems: 50, items: { type: "string", maxLength: 200 } } },
  required: ["text"],
} as const;
export type ShelfClipboardOptions = Omit<InferActionInput<typeof clipInput>, "text">;

export function editableFile(kind: string, name: string): boolean {
  if (kind === "pdf" || kind === "image" || kind === "folder" || kind === "url" || kind === "website") return false;
  const format = materialFormatOf(name);
  if (format?.extractor === "html") return false;
  return kind === "markdown" || kind === "text" || format?.extractor === "text"
    || format?.extractor === "data" || format?.editable_source === true;
}

/** `报价.pdf` + 「摘要」 → `报价-摘要.md`, shared by backend job steps and the browser confirmation sheet. */
export function shortcutOutputName(sourceName: string, actionName: string, fallbackAction = "action"): string {
  const base = String(sourceName || "").replace(/\.[^.]+$/u, "") || "output";
  const action = String(actionName || "").replace(/[\\/:*?"<>|]/gu, "").trim() || fallbackAction;
  return `${base}-${action}.md`;
}

export function shortcutIdFromSlot(slot: string): string | null {
  if (!slot.startsWith(SHORTCUT_PREFIX)) return null;
  const value = slot.slice(SHORTCUT_PREFIX.length);
  return value || null;
}

/** Split a filename into `[stem, ext]` so long stems truncate while extensions stay visible; URLs stay whole. */
export function splitDisplayFilename(name: string): readonly [string, string] | null {
  const match = name.includes("://") ? null : name.match(/^(.+?)(\.[A-Za-z0-9]{1,8})$/);
  return match && match[1].length >= 2 ? [match[1], match[2]] : null;
}

export function isConcealedClipboard(types: readonly string[] = []): boolean {
  return types.some((type) => /org\.nspasteboard\.(concealedtype|autogeneratedtype|transienttype)/iu.test(type));
}

export function isFileUrl(text: string): boolean {
  if (!/^file:\/\/\S+$/iu.test(text)) return false;
  try { return new URL(text).protocol === "file:"; }
  catch { return false; }
}

export function isHttpUrl(text: string): boolean {
  try {
    const address = text.trim();
    // A paste can be a link followed by private notes. URL would fold newlines into the request path.
    if (/[\s\p{Cc}]/u.test(address)) return false;
    const protocol = new URL(address).protocol;
    return (protocol === "http:" || protocol === "https:") && address.slice(0, protocol.length + 2).toLowerCase() === protocol + "//";
  } catch {
    return false;
  }
}

/**
 * How a clip is named where it is listed: a link by its site, a text by its opening words on one line. Display only (decision 91):
 * the clip keeps the copied text whole and stores no title cut from it; opening the clip shows all of it.
 */
export function clipLabel(clip: Pick<ShelfClipboardRecord, "kind" | "body">): string {
  if (clip.kind === "url") {
    try {
      const host = new URL(clip.body).hostname;
      if (host) return host;
    } catch {
      /* named by its text */
    }
  }
  return cutWithEllipsis(clip.body.replace(/\s+/gu, " ").trim(), 40, { prefixLength: 40, trimEnd: true });
}
