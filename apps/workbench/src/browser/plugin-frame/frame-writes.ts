import type { FrameDown, FrameUp } from "./types.js";

export type FrameRefusal = Extract<FrameDown, { type: "frame-refused" }>;

// A storage refusal is a DOMException of the window that owns the storage; read its message without trusting this realm's Error.
const reason = (error: unknown): string => typeof error === "object" && error !== null && typeof (error as { message?: unknown }).message === "string" ? (error as { message: string }).message : String(error);

/**
 * What a framed page declared as its Assistant context (`data-assistant-context`), stamped with the plugin that said it.
 * The platform sets no size on it (P1-10): the page owns how much it says. A value that is not a JSON object is answered
 * to the page as a refusal instead of being dropped without a word.
 */
export function frameAssistantContext(value: Extract<FrameUp, { type: "context" }>["value"], pluginId: string): { context: string | null; refusal?: FrameRefusal } {
  if (typeof value !== "string") return { context: null };
  let parsed: unknown;
  try { parsed = JSON.parse(value); } catch (error) {
    return { context: null, refusal: { type: "frame-refused", of: "context", code: "workbench.frame_context_invalid", message: reason(error) } };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { context: null, refusal: { type: "frame-refused", of: "context", code: "workbench.frame_context_invalid", message: "data-assistant-context must be a JSON object" } };
  }
  return { context: JSON.stringify({ ...parsed, plugin_id: pluginId }) };
}

/**
 * Writes one key of a framed page's storage under its own prefix. The platform sets no size on the key or the value
 * (P1-10); when the browser refuses the write (its storage quota, storage turned off), the page is answered with the
 * refusal and the value that is actually kept, so its own copy does not drift from what is stored.
 */
export function writeFrameStorage(storageOf: () => Pick<Storage, "getItem" | "setItem" | "removeItem">, prefix: string, message: Extract<FrameUp, { type: "storage" }>): FrameRefusal | null {
  const { area, key, value } = message;
  let storage: Pick<Storage, "getItem" | "setItem" | "removeItem"> | undefined;
  try {
    storage = storageOf();
    if (value === null) storage.removeItem(prefix + key);
    else if (typeof value === "string") storage.setItem(prefix + key, value);
    else throw new TypeError("a stored value must be a string or null");
    return null;
  } catch (error) {
    let current: string | null = null;
    try { current = storage?.getItem(prefix + key) ?? null; } catch { /* Storage is unavailable: nothing is kept. */ }
    return { type: "frame-refused", of: "storage", code: "workbench.frame_storage_write_failed", message: reason(error), area, key, current };
  }
}
