/// <reference lib="dom" />

import { firstComposition } from "./composer-rules.js";

/** Which stored keys are a shared input's unsent text: the account page clears them on leave and asks first (`account-transition.ts`). */
export { composerDraftInner, composerDraftKey } from "./composer-rules.js";

// The language script runs in the head. Later bundles (account, composer) need the
// same record of edits made while they were downloading, scoped to this document.
const typed = Symbol.for("molis-work:typed-inputs");
type WatchedDocument = Document & { [typed]?: WeakSet<EventTarget> };

/** Starts noting typed fields in this document; the document's entry calls it once it runs in a page, and later calls change nothing. */
export function watchTypedInputs(): void {
  const page = document as WatchedDocument;
  if (page[typed]) return;
  const fields = new WeakSet<EventTarget>();
  page[typed] = fields;
  page.addEventListener("input", event => { if (event.target) fields.add(event.target); }, true);
  page.addEventListener("compositionend", firstComposition, true);
}

/** A value filled by a script alone (a loaded setting, a search echo) is not a typed edit. */
export function editedInput(field: HTMLInputElement | HTMLTextAreaElement): boolean {
  return (field.ownerDocument as WatchedDocument)[typed]?.has(field) === true && field.value !== field.defaultValue;
}

/**
 * Whether a document holds typed text that a page reload would lose. A field whose owner keeps its text across a reload marks itself
 * (or an ancestor) `data-draft-kept`; search fields, fields the person cannot edit and fields nobody typed into never count.
 */
export function editedInputs(root: ParentNode): boolean {
  for (const field of root.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("textarea, input")) {
    if (field instanceof HTMLInputElement && !["text", "email", "url", "tel", "number", ""].includes(field.getAttribute("type") ?? "")) continue;
    if (editedInput(field) && !field.disabled && !field.readOnly && !field.closest("[data-draft-kept]")) return true;
  }
  return false;
}

/** Whether a view declares an edit it has not saved (`unsaved` in its assistant context, the same declaration an account change asks about). */
export function declaredUnsaved(root: ParentNode): boolean {
  const contexts = [...root.querySelectorAll("[data-assistant-context]")];
  if ("getAttribute" in root) contexts.push(root as Element);
  return contexts.some(node => {
    try { return JSON.parse(node.getAttribute("data-assistant-context") ?? "{}").unsaved === true; } catch { return false; }
  });
}
