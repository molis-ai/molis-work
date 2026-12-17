import { Fragment, Slice, type Node } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import type { PagesLanding, PagesQuote } from "./action-schema.js";
import { pagesErrors } from "./error.js";
import { safePagesHref } from "./link.js";
import { pagesNodeJSON, pagesSchema } from "./schema.js";

/** One paragraph per line, a blank line an empty paragraph, as written; only blank lines at either end are dropped. Spaces stay: " and more" at a cursor keeps its space. */
function paragraphs(text: string): Node[] {
  return text.replace(/\r\n?/gu, "\n").replace(/^\n+|\n+$/gu, "").split("\n").map(line => pagesSchema.nodes.paragraph.create(null, line ? pagesSchema.text(line) : null));
}

function sourceLine(source: PagesQuote["source"]): Node {
  const href = source.url ? safePagesHref(source.url) : "";
  const title = pagesSchema.text(source.title, href ? [pagesSchema.marks.link.create({ href })] : []);
  return pagesSchema.nodes.paragraph.create(null, [pagesSchema.text("— "), title]);
}

/** The position after the document's last block, where a landing whose positions went stale is put. */
export function documentEnd(body: unknown): number {
  try { return pagesSchema.nodeFromJSON(body).content.size; } catch { throw pagesErrors.invalid("Cannot parse the document for text placement", { key: "common.error.invalid" }); }
}

/**
 * Putting what the person has in hand into a document at the place they left in it (specs/context-program §21.8 step 4):
 * at the cursor (or the end), over the selected text, or as a quote with where it came from. Plain text only, the same
 * way the preview shows it; nothing here reads a model. Positions are the editor's, valid only for the version the
 * caller read, which the action compares before calling this. Refuses positions outside the document or that do not fit the mode.
 */
export function landPagesText(body: unknown, write: PagesLanding): unknown {
  let doc: Node;
  try { doc = pagesSchema.nodeFromJSON(body); } catch { throw pagesErrors.invalid("Cannot parse the document for text placement", { key: "common.error.invalid" }); }
  const from = Math.min(write.anchor, write.head), to = Math.max(write.anchor, write.head);
  if (to > doc.content.size) throw pagesErrors.invalid("Text position is outside the document", { key: "pages.error.position-outside" });
  if (write.mode === "replace" && from === to) throw pagesErrors.invalid("Replacement requires a selection", { key: "pages.error.selection-required" });
  if (write.mode !== "replace" && from !== to) throw pagesErrors.invalid("Insertion requires a cursor", { key: "pages.error.cursor-required" });
  if (!write.text.trim()) throw pagesErrors.invalid("No text to place", { key: "pages.error.placement-empty" });
  if (write.mode === "quote" && !write.source.title.trim()) throw pagesErrors.invalid("Missing quote source title", { key: "pages.error.quote-source" });
  const tr = EditorState.create({ doc }).tr;
  try {
    if (write.mode === "quote") tr.replaceRangeWith(from, to, pagesSchema.nodes.blockquote.create(null, [...paragraphs(write.text), sourceLine(write.source)]));
    // Open on both sides, as a paste is: one line joins the paragraph at the cursor, more lines split it.
    else tr.replaceRange(from, to, new Slice(Fragment.from(paragraphs(write.text)), 1, 1));
  } catch {
    throw pagesErrors.invalid("Cannot place text at this position", { key: "pages.error.position-invalid" });
  }
  return pagesNodeJSON(tr.doc);
}
