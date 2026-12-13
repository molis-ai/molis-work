import type { InferActionInput } from "@molis-ai/molis-work-contracts/platform/actions";
import type { ShelfRecipeId } from "./contract.js";

export const id = { type: "string", minLength: 1, maxLength: 200 } as const;
/** Shared physical limit for text intake, in Unicode code points. */
export const SHELF_TEXT_MAX_CHARACTERS = 2_000_000;
const textBuffer = `A single paste exceeding ${SHELF_TEXT_MAX_CHARACTERS} Unicode characters is refused.`;
const nullableText = { type: ["string", "null"] } as const;

export const admitInput = {
  type: "object",
  properties: {
    text: { type: "string", title: "文字", description: textBuffer }, title: { type: "string", title: "标题" },
    filename: { type: "string", maxLength: 500, title: "文件名" }, bytes_base64: { type: "string", maxLength: 128 * 1024 * 1024, title: "文件内容（Base64）" }, mime: { type: "string", maxLength: 200, title: "文件类型" },
    sensitive: { type: "boolean", title: "敏感文件标记" },
    reference_only: { type: "boolean", title: "仅保存引用" },
    size_bytes: { type: "integer", minimum: 0, title: "文件大小（字节）" },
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
export type ShelfRunJobInput = InferActionInput<ReturnType<typeof jobInput>>;

export const clipInput = {
  type: "object",
  properties: { text: { type: "string", description: textBuffer }, concealed: { type: "boolean" },
    types: { type: "array", maxItems: 50, items: { type: "string", maxLength: 200 } } },
  required: ["text"],
} as const;
export type ShelfClipboardOptions = Omit<InferActionInput<typeof clipInput>, "text">;
