/// <reference lib="dom" />

/** Fields that received typing in this document; a value a script filled in (a loaded setting, a search echo) is not the person's text. */
const typed = new WeakSet<EventTarget>();
let watching = false;

/** Starts noting typed fields in this document; the document's entry calls it once it runs in a page, and later calls change nothing. */
export function watchTypedInputs(): void {
  if (watching) return;
  watching = true;
  document.addEventListener("input", event => { if (event.target) typed.add(event.target); }, true);
}

/**
 * Whether a document holds typed text that a page reload would lose. A field whose owner keeps its text across a reload marks itself
 * (or an ancestor) `data-draft-kept`; search fields, fields the person cannot edit and fields nobody typed into never count.
 */
export function editedInputs(root: ParentNode): boolean {
  for (const field of root.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("textarea, input")) {
    if (field instanceof HTMLInputElement && !["text", "email", "url", "tel", "number", ""].includes(field.getAttribute("type") ?? "")) continue;
    if (!typed.has(field) || field.disabled || field.readOnly || field.closest("[data-draft-kept]")) continue;
    if (field.value !== field.defaultValue) return true;
  }
  return false;
}

/** Whether a view declares an edit it has not saved (`unsaved` in its assistant context, the same declaration an account change asks about). */
export function declaredUnsaved(root: ParentNode): boolean {
  return [...root.querySelectorAll("[data-assistant-context]")].some(node => {
    try { return JSON.parse(node.getAttribute("data-assistant-context") ?? "{}").unsaved === true; } catch { return false; }
  });
}
