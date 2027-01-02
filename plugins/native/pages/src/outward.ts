import type { Node } from "prosemirror-model";
import { pagesSchema } from "./schema.js";
import { isPictureRef } from "./picture-refs.js";
import { EMPTY_PAGES_BODY, safePagesHref } from "./schema-attrs.js";

/** Attributes that only mean something inside Molis Work: a block's private note, its identity, and the document a card points at. */
const INTERNAL_ATTRIBUTES = new Set(["note", "id", "copy_of", "page_id"]);

function outward(json: unknown): unknown {
  if (Array.isArray(json)) return json.map(outward);
  if (!json || typeof json !== "object") return json;
  const { attrs, marks, content, ...rest } = json as { attrs?: Record<string, unknown>; marks?: { type: string; attrs?: Record<string, unknown> }[]; content?: unknown };
  const kept = marks?.filter(mark => mark.type !== "comment" && (mark.type !== "link" || webAddress(mark.attrs?.href)));
  const visible = attrs && Object.fromEntries(Object.entries(attrs).filter(([name]) => !INTERNAL_ATTRIBUTES.has(name)));
  if (visible && "type" in json) {
    if (json.type === "bookmark") visible.href = webAddress(visible.href);
    if (json.type === "image" && isPictureRef(visible.src)) visible.src = "";
  }
  return { ...rest,
    ...(visible ? { attrs: visible } : {}),
    ...(kept?.length ? { marks: kept } : {}),
    ...(content === undefined ? {} : { content: outward(content) }) };
}

/**
 * The document as it may leave in a file: its words and formatting. Comments, block notes, identities and in-app addresses are taken out
 * here, once, so no writer below can carry one by accident. A body the schema does not know is refused (`RangeError`), never written in part.
 */
export function outwardDocument(body: unknown): Node {
  const written = (body as { content?: unknown[] } | null)?.content?.length ? body : EMPTY_PAGES_BODY;
  const doc = pagesSchema.nodeFromJSON(outward(written));
  doc.check();
  return doc;
}

/** An address that works outside this computer; `/…` and `#…` only lead somewhere inside the workbench. */
export function webAddress(value: unknown): string {
  const href = safePagesHref(value);
  return /^(?:https?|mailto):/u.test(href) ? href : "";
}
