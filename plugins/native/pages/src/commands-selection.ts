import { Fragment, Node, ResolvedPos } from "prosemirror-model";
import { Command, EditorState, NodeSelection, TextSelection, Transaction } from "prosemirror-state";
import { dragRows, spanRoots } from "./reorder.js";
import { exitCode, selectAll } from "prosemirror-commands";
import { pagesSchema } from "./schema.js";
import { safePagesHref, safePagesLanguage } from "./schema-attrs.js";

// Positions, selections, and menu navigation; no editing command dependencies.


export function blockPos(doc: Node, index: number): number {
  let pos = 0;
  for (let i = 0; i < index; i += 1) pos += doc.child(i).nodeSize;
  return pos;
}

/** Caret position at the start of the first text, for leaving the page title. */
export function docStart(doc: Node): number {
  let found = -1;
  doc.descendants((node, pos) => {
    if (found >= 0) return false;
    if (!node.isTextblock) return;
    found = pos + 1;
    return false;
  });
  if (found >= 0) return Math.min(found, doc.content.size);
  return TextSelection.near(doc.resolve(0), 1).from;
}

/** Triple-click selects the whole text block, hard breaks included. A click on an atom selects that block. */
export function tripleClickSelection(doc: Node, pos: number): { from: number; to: number; atom: boolean } | null {
  const clamped = Math.max(0, Math.min(pos, doc.content.size));
  const $pos = doc.resolve(clamped);
  const after = $pos.nodeAfter;
  if (after?.isAtom && after.isBlock) return { from: clamped, to: clamped + after.nodeSize, atom: true };
  for (let depth = $pos.depth; depth > 0; depth -= 1) {
    const node = $pos.node(depth);
    if (node.isTextblock) return { from: $pos.start(depth), to: $pos.end(depth), atom: false };
  }
  return null;
}

export function topBlockRange($pos: ResolvedPos): { from: number; to: number; index: number; node: Node } | null {
  if ($pos.depth < 1) return null;
  return { from: $pos.before(1), to: $pos.after(1), index: $pos.index(0), node: $pos.node(1) };
}

export function caretAt(tr: { doc: Node }, pos: number, bias: 1 | -1 = 1) {
  return TextSelection.near(tr.doc.resolve(Math.min(Math.max(pos, 0), tr.doc.content.size)), bias);
}

export function rowUnderSelection(state: EditorState): number {
  const pos = state.selection.from;
  let hit = -1;
  for (const row of dragRows(state.doc)) {
    const node = state.doc.nodeAt(row.pos);
    if (node && pos >= row.pos && pos < row.pos + node.nodeSize) hit = row.pos;
  }
  return hit;
}

export const LIST_PARENT = new Set(["bullet_list", "ordered_list", "task_list"]);

export interface SlashSession {
  from: number;
  to: number;
  query: string;
  rowPos: number;
  /** The slash token is the whole row, so the chosen block takes its place. */
  replacesRow: boolean;
}

function insideTable($pos: ResolvedPos): boolean {
  for (let depth = $pos.depth; depth > 0; depth -= 1) {
    const name = $pos.node(depth).type.name;
    if (name === "table" || name === "table_row" || name === "table_cell" || name === "table_header") return true;
  }
  return false;
}

/**
 * The `/query` in front of the caret. Works in nested paragraphs, not only the
 * top of the document. Code and table cells stay literal.
 */
/** What a slash or mention menu should do with a key. `hold` eats the key so Enter does not split the line. */
export function menuKey(key: string, count: number): "choose" | "next" | "prev" | "close" | "hold" | "pass" {
  if (key === "Escape") return "close";
  if (key === "ArrowDown") return count > 0 ? "next" : "hold";
  if (key === "ArrowUp") return count > 0 ? "prev" : "hold";
  if (key === "Enter" || key === "Tab") return count > 0 ? "choose" : "hold";
  return "pass";
}

/** Escape closes a link, comment, note, or writing pop without applying it. */
export function popEscape(open: boolean, key: string): boolean {
  return open && key === "Escape";
}

/** Block-menu keys. A number is the next highlighted button. `null` leaves the key to the editor. */
export function blockMenuKey(
  index: number,
  count: number,
  key: string,
  nested = false,
  opens = false,
): number | "run" | "close" | "back" | "stay" | null {
  if (key === "Escape") return "close";
  if (count <= 0) return null;
  if (key === "ArrowLeft") return nested ? "back" : "stay";
  if (key === "ArrowRight") return opens ? "run" : "stay";
  if (key === "Enter") return "run";
  if (key === "ArrowDown") return index < 0 ? 0 : (index + 1) % count;
  if (key === "ArrowUp") return index < 0 ? count - 1 : (index - 1 + count) % count;
  return null;
}

/** Pointer moved onto a menu row. The same row, or a row that is not in the menu, stays put. */
export function hoverMenuIndex(current: number, next: number, count: number): number | null {
  if (!Number.isInteger(next) || next < 0 || next >= count || next === current) return null;
  return next;
}

/** Cmd or Ctrl and slash opens the block menu. A plain slash still types. Shift and Alt leave the key alone. */
export function blockMenuShortcut(key: string, mod: boolean, alt: boolean, shift: boolean): boolean {
  return mod && !alt && !shift && key === "/";
}

/** The drag row that holds `pos`, so a keyboard block menu opens on the caret's block. */
export function blockMenuTarget(doc: Node, pos: number): number | null {
  let hit: number | null = null;
  for (const row of dragRows(doc)) {
    const node = doc.nodeAt(row.pos);
    if (node && pos >= row.pos && pos < row.pos + node.nodeSize) hit = row.pos;
  }
  return hit;
}

/** The slash or mention token to remove when the menu closes because the caret left it. Typing stays. */
export function dismissedMenuRange(
  wasOpen: boolean,
  stillOpen: boolean,
  docChanged: boolean,
  token: { from: number; to: number } | null,
  selectionFrom: number,
  selectionTo: number,
): { from: number; to: number } | null {
  if (!wasOpen || stillOpen || docChanged || !token || token.from >= token.to) return null;
  if (selectionFrom <= token.to && selectionTo >= token.from) return null;
  return { from: token.from, to: token.to };
}

/** Where the grip sits. A hovered row wins; otherwise it follows the caret. */
export function handleAnchor(hoverPos: number, caretPos: number): { pos: number; followingCaret: boolean } | null {
  if (hoverPos >= 0) return { pos: hoverPos, followingCaret: false };
  if (caretPos >= 0) return { pos: caretPos, followingCaret: true };
  return null;
}

/** Mouse hover sticks until the caret moves. A selection change sends the grip back to the caret. */
export function hoverPosAfter(prev: number, selectionChanged: boolean, metaPos: number | undefined): number {
  if (typeof metaPos === "number") return metaPos;
  if (selectionChanged) return -1;
  return prev;
}

/** Move a block span by one row. `extend` keeps the anchor; otherwise the span collapses onto the new row. At the end, the span stays. */
export function blockSpanStep(
  doc: Node,
  anchor: number,
  head: number,
  direction: -1 | 1,
  extend: boolean,
): { anchor: number; head: number } | null {
  const rows = dragRows(doc);
  const headIndex = rows.findIndex((row) => row.pos === head);
  if (headIndex < 0) return null;
  const next = rows[headIndex + direction];
  if (!next) return { anchor, head };
  return { anchor: extend ? anchor : next.pos, head: next.pos };
}

/** Shift+arrow from a fully selected block starts a span with the neighbor. A caret or a partial selection stays in the text. */
export function blockSpanFromSelection(
  doc: Node,
  from: number,
  to: number,
  direction: -1 | 1,
): { anchor: number; head: number } | null {
  if (from === to) return null;
  let covered: number | null = null;
  for (const row of dragRows(doc)) {
    const node = doc.nodeAt(row.pos);
    if (!node) continue;
    const start = node.isTextblock ? row.pos + 1 : row.pos;
    const end = node.isTextblock ? row.pos + node.nodeSize - 1 : row.pos + node.nodeSize;
    if (from === start && to === end) covered = row.pos;
  }
  if (covered == null) return null;
  return blockSpanStep(doc, covered, covered, direction, true);
}

/** A text selection that covers whole blocks becomes the same span as Shift+arrow. A partial block stays text. */
export function blockSpanFromRange(doc: Node, from: number, to: number): { anchor: number; head: number } | null {
  if (from >= to) return null;
  const rows = dragRows(doc);
  const covered: Array<{ pos: number; size: number }> = [];
  for (const row of rows) {
    const node = doc.nodeAt(row.pos);
    if (!node) continue;
    const hasChild = rows.some((other) => other.pos > row.pos && other.pos < row.pos + node.nodeSize);
    const range = node.isTextblock || (!node.isAtom && !hasChild)
      ? textRange(node, row.pos)
      : { start: row.pos, end: row.pos + node.nodeSize };
    if (to <= range.start || from >= range.end) continue;
    if (from <= range.start && to >= range.end) {
      covered.push({ pos: row.pos, size: node.nodeSize });
      continue;
    }
    if (node.isTextblock || node.isAtom || !hasChild) return null;
  }
  const outer = covered.filter((row) => !covered.some((other) => row.pos > other.pos && row.pos < other.pos + other.size));
  if (outer.length < 2) return null;
  return { anchor: outer[0].pos, head: outer[outer.length - 1].pos };
}

/** Shift-click moves the span head to the row under `pos`, among the anchor's siblings.
 * A click inside a nested block lands on the ancestor that shares that parent.
 * A click that would leave those siblings, or a position that is not a row, stays put. */
export function blockSpanToRow(doc: Node, anchor: number, pos: number): { anchor: number; head: number } | null {
  const rows = dragRows(doc);
  const origin = rows.find((row) => row.pos === anchor);
  if (!origin) return null;
  let target = blockMenuTarget(doc, pos);
  const seen = new Set<number>();
  while (target != null && !seen.has(target)) {
    seen.add(target);
    const row = rows.find((item) => item.pos === target);
    if (!row) return null;
    if (row.parentPos === origin.parentPos && row.indent === origin.indent) return { anchor, head: target };
    let parent: number | null = null;
    for (const item of rows) {
      if (item.pos === target) break;
      const node = doc.nodeAt(item.pos);
      if (node && target > item.pos && target < item.pos + node.nodeSize) parent = item.pos;
    }
    target = parent;
  }
  return null;
}

function textRange(node: Node, pos: number): { start: number; end: number } {
  if (node.isTextblock) return { start: pos + 1, end: pos + node.nodeSize - 1 };
  let start = -1;
  let end = -1;
  node.descendants((child, offset) => {
    if (!child.isTextblock) return;
    const at = pos + 1 + offset;
    const childStart = at + 1;
    const childEnd = at + child.nodeSize - 1;
    if (start < 0 || childStart < start) start = childStart;
    if (childEnd > end) end = childEnd;
    return false;
  });
  if (start < 0) return { start: pos, end: pos + node.nodeSize };
  return { start, end };
}

/** More than one block is in the span, so delete and duplicate must take the whole group. */
export function spanIsGroup(doc: Node, anchor: number, head: number): boolean {
  if (anchor < 0 || head < 0 || anchor === head) return false;
  return spanRoots(doc, anchor, head).length > 1;
}

export function slashSession(state: EditorState): SlashSession | null {
  const { $from, empty } = state.selection;
  if (!empty) return null;
  const parent = $from.parent;
  if (!parent.isTextblock || parent.type.spec.code || insideTable($from)) return null;
  const before = parent.textBetween(0, $from.parentOffset, "\n", "\ufffc");
  const matched = /\/([^\s/]*)$/u.exec(before);
  if (!matched || (matched.index > 0 && !/\s/u.test(before.charAt(matched.index - 1)))) return null;
  const query = matched[1] ?? "";
  let fromOffset = matched.index;
  if (fromOffset > 0 && /\s/u.test(before.charAt(fromOffset - 1))) fromOffset -= 1;
  const from = $from.start() + fromOffset;
  const to = $from.pos;
  const rowPos = rowUnderSelection(state);
  const row = rowPos >= 0 ? state.doc.nodeAt(rowPos) : null;
  if (!row) return null;
  return {
    from,
    to,
    query,
    rowPos,
    replacesRow: from === $from.start() && to === $from.end() && row.textContent === parent.textContent,
  };
}

/** Rows a text selection actually covers. A caret covers none, so the single-block commands stay in charge. */
export function coveredRows(state: EditorState) {
  const { from, to } = state.selection;
  if (from === to) return [];
  const rows = dragRows(state.doc);
  if (state.selection instanceof NodeSelection) return rows.filter((row) => row.pos === from);
  const covered = new Set<number>();
  state.doc.nodesBetween(from, to, (node, pos) => {
    if (!node.isTextblock && !(node.isBlock && node.isAtom)) return;
    const at = node.isTextblock ? pos + 1 : pos;
    let deepest: number | null = null;
    for (const row of rows) {
      const block = state.doc.nodeAt(row.pos);
      if (block && at >= row.pos && at < row.pos + block.nodeSize) deepest = row.pos;
    }
    if (deepest != null) covered.add(deepest);
    return false;
  });
  return rows.filter((row) => covered.has(row.pos));
}

/** The drag row around `pos`. `strict` skips a row that starts exactly at `pos`, so a selected block can climb to its parent. */
function rowContaining(doc: Node, pos: number, strict: boolean): number | null {
  let hit: number | null = null;
  for (const row of dragRows(doc)) {
    const node = doc.nodeAt(row.pos);
    if (!node) continue;
    const end = row.pos + node.nodeSize;
    const contains = strict ? row.pos < pos && end > pos : pos >= row.pos && pos < end;
    if (contains) hit = row.pos;
  }
  return hit;
}

function selectRow(state: EditorState, dispatch: ((tr: Transaction) => void) | undefined, pos: number): boolean {
  if (dispatch) dispatch(state.tr.setSelection(NodeSelection.create(state.doc, pos)));
  return true;
}

/** Mod-A grabs the current block first, then the container around it, and only then the whole document. */
export const selectBlockThenAll: Command = (state, dispatch) => {
  const selection = state.selection;
  if (selection instanceof NodeSelection) {
    const parent = rowContaining(state.doc, selection.from, true);
    if (parent == null) return selectAll(state, dispatch);
    return selectRow(state, dispatch, parent);
  }
  if (!selection.$from.parent.isTextblock) return selectAll(state, dispatch);
  const start = selection.$from.start();
  const end = selection.$from.end();
  const covers = start === end || (selection.from <= start && selection.to >= end);
  if (!covers) {
    if (dispatch) dispatch(state.tr.setSelection(TextSelection.create(state.doc, start, end)));
    return true;
  }
  const parent = rowContaining(state.doc, selection.$from.before(selection.$from.depth), true);
  if (parent == null) return selectAll(state, dispatch);
  return selectRow(state, dispatch, parent);
};

/** Escape selects the row under the caret. A second press selects the container around that row. */
export const selectEnclosingBlock: Command = (state, dispatch) => {
  if (state.selection instanceof NodeSelection) {
    const parent = rowContaining(state.doc, state.selection.from, true);
    if (parent == null) return false;
    return selectRow(state, dispatch, parent);
  }
  const row = rowContaining(state.doc, state.selection.from, false);
  if (row == null) return false;
  return selectRow(state, dispatch, row);
};

// Caret movement and code editing at block and document boundaries.


/**
 * Enter on a code block's empty last line steps out into a paragraph and
 * removes that blank line. A line that still has code stays inside the block.
 */
export const leaveEmptyCodeLine: Command = (state, dispatch) => {
  const { $from, empty } = state.selection;
  if (!empty || !$from.parent.type.spec.code) return false;
  const text = $from.parent.textContent;
  if ($from.parentOffset !== text.length) return false;
  const lineStart = text.lastIndexOf("\n") + 1;
  if (text.slice(lineStart).length > 0) return false;
  const paragraph = pagesSchema.nodes.paragraph.create();
  const blockPos = $from.before();
  const $block = state.doc.resolve(blockPos);
  if (lineStart === 0) {
    if (!$block.parent.canReplace($block.index(), $block.index() + 1, Fragment.from(paragraph))) return false;
    if (!dispatch) return true;
    const tr = state.tr.replaceWith(blockPos, $from.after(), paragraph);
    dispatch(tr.setSelection(TextSelection.near(tr.doc.resolve(Math.min(blockPos + 1, tr.doc.content.size)))).scrollIntoView());
    return true;
  }
  if (!$block.parent.canReplace($block.index() + 1, $block.index() + 1, Fragment.from(paragraph))) return false;
  if (!dispatch) return true;
  const tr = state.tr.delete($from.pos - 1, $from.pos);
  const block = tr.doc.nodeAt(blockPos);
  if (!block) return false;
  const at = blockPos + block.nodeSize;
  tr.insert(at, paragraph);
  dispatch(tr.setSelection(TextSelection.near(tr.doc.resolve(at + 1))).scrollIntoView());
  return true;
};

/** Tab inside a code block inserts two spaces instead of indenting a list. */
export const insertCodeIndent: Command = (state, dispatch) => {
  const { $from, empty } = state.selection;
  if (!empty || !$from.parent.type.spec.code) return false;
  if (dispatch) dispatch(state.tr.insertText("  ").scrollIntoView());
  return true;
};

/** Shift-Tab inside a code block removes up to two spaces before the caret. */
export const removeCodeIndent: Command = (state, dispatch) => {
  const { $from, empty } = state.selection;
  if (!empty || !$from.parent.type.spec.code || $from.parentOffset === 0) return false;
  const size = Math.min(2, $from.parentOffset);
  const before = $from.parent.textBetween($from.parentOffset - size, $from.parentOffset);
  const spaces = before.match(/ +$/)?.[0].length ?? 0;
  if (!spaces) return false;
  if (dispatch) dispatch(state.tr.delete($from.pos - spaces, $from.pos).scrollIntoView());
  return true;
};

/** ArrowDown at the end of a code block steps out, adding a paragraph when nothing follows. */
export const leaveCodeDown: Command = (state, dispatch) => {
  const { $from, empty } = state.selection;
  if (!empty || !$from.parent.type.spec.code) return false;
  if ($from.parentOffset !== $from.parent.content.size) return false;
  const after = $from.after();
  if (after < state.doc.content.size) {
    if (dispatch) dispatch(state.tr.setSelection(TextSelection.near(state.doc.resolve(after), 1)).scrollIntoView());
    return true;
  }
  return exitCode(state, dispatch);
};

/** ArrowUp at the start of a code block steps into the previous block. */
export const leaveCodeUp: Command = (state, dispatch) => {
  const { $from, empty } = state.selection;
  if (!empty || !$from.parent.type.spec.code) return false;
  if ($from.parentOffset !== 0) return false;
  const before = $from.before();
  if (before <= 0) return false;
  if (dispatch) dispatch(state.tr.setSelection(TextSelection.near(state.doc.resolve(before), -1)).scrollIntoView());
  return true;
};

/** ArrowDown at the end of the document opens an empty paragraph. A block that still has something after it stays put. */
export function continuePastEnd(state: EditorState): Transaction | null {
  const doc = state.doc;
  const last = doc.lastChild;
  if (!last) return null;
  const lastFrom = doc.content.size - last.nodeSize;
  const selection = state.selection;
  if (selection instanceof NodeSelection) {
    if (selection.from !== lastFrom) return null;
  } else {
    const { $from, empty } = selection;
    if (!empty || !$from.parent.isTextblock || $from.parentOffset !== $from.parent.content.size) return null;
    if ($from.pos < lastFrom) return null;
    if (doc.textBetween($from.after(), doc.content.size, "", "\uFFFC").length > 0) return null;
    let blocksAfter = false;
    doc.nodesBetween($from.after(), doc.content.size, (node, pos) => {
      if (pos >= $from.after() && node.isBlock) blocksAfter = true;
    });
    if (blocksAfter) return null;
  }
  const at = doc.content.size;
  const tr = state.tr.insert(at, pagesSchema.nodes.paragraph.create());
  return tr.setSelection(TextSelection.create(tr.doc, at + 1)).scrollIntoView();
}

/** ArrowUp at the start of the document opens an empty paragraph above. A block that still has something before it stays put. */
export function continueBeforeStart(state: EditorState): Transaction | null {
  const doc = state.doc;
  const first = doc.firstChild;
  if (!first) return null;
  const selection = state.selection;
  if (selection instanceof NodeSelection) {
    if (selection.from !== 0) return null;
  } else {
    const { $from, empty } = selection;
    if (!empty || !$from.parent.isTextblock || $from.parentOffset !== 0) return null;
    if ($from.pos > first.nodeSize) return null;
    const before = $from.before();
    if (doc.textBetween(0, before, "", "\uFFFC").length > 0) return null;
    let blocksBefore = false;
    doc.nodesBetween(0, before, (node, pos) => {
      if (pos < before && pos + node.nodeSize <= before && node.isBlock) blocksBefore = true;
    });
    if (blocksBefore) return null;
  }
  const tr = state.tr.insert(0, pagesSchema.nodes.paragraph.create());
  return tr.setSelection(TextSelection.create(tr.doc, 1)).scrollIntoView();
}

/**
 * A click in the empty space under the last block lands in an empty paragraph there.
 * If that paragraph already exists, the caret moves into it and no second one is added.
 */
export function focusBelowContent(state: EditorState): Transaction | null {
  const last = state.doc.lastChild;
  if (!last) return null;
  const paragraph = pagesSchema.nodes.paragraph;
  if (last.type === paragraph && last.content.size === 0) {
    const pos = state.doc.content.size - 1;
    if (state.selection instanceof TextSelection && state.selection.empty && state.selection.from === pos) return null;
    return state.tr.setSelection(TextSelection.create(state.doc, pos)).scrollIntoView();
  }
  const at = state.doc.content.size;
  const tr = state.tr.insert(at, paragraph.create());
  return tr.setSelection(TextSelection.create(tr.doc, at + 1)).scrollIntoView();
}

/** Arrow toward an image, rule, or other atom selects that block instead of skipping it. */
export function selectNeighborAtom(state: EditorState, direction: -1 | 1): Transaction | null {
  const { $from, empty } = state.selection;
  if (!empty || !$from.parent.isTextblock || $from.depth < 1) return null;
  const atEdge = direction < 0 ? $from.parentOffset === 0 : $from.parentOffset === $from.parent.content.size;
  if (!atEdge) return null;
  const depth = $from.depth;
  const container = $from.node(depth - 1);
  const next = $from.index(depth - 1) + direction;
  if (next < 0 || next >= container.childCount) return null;
  const sibling = container.child(next);
  if (!sibling.isAtom) return null;
  const pos = direction < 0 ? $from.before(depth) - sibling.nodeSize : $from.after(depth);
  try {
    return state.tr.setSelection(NodeSelection.create(state.doc, pos)).scrollIntoView();
  } catch {
    return null;
  }
}

// Markdown input shortcuts that turn typed text into document structure.


/** Turn `**text**`, `*text*`, `` `text` ``, or `~~text~~` into the matching mark and drop the markers. */
export function markdownWrapMark(
  state: EditorState,
  start: number,
  end: number,
  open: string,
  close: string,
  markName: "strong" | "em" | "code" | "strike",
) {
  if (start >= end) return null;
  const $start = state.doc.resolve(start);
  if ($start.parent.type.spec.code || !$start.parent.isTextblock) return null;
  const text = state.doc.textBetween(start, end);
  if (!text.startsWith(open) || !text.endsWith(close)) return null;
  if (text.length <= open.length + close.length) return null;
  const inner = text.slice(open.length, text.length - close.length);
  if (!inner.trim() || (open === "*" && (inner.startsWith("*") || inner.endsWith("*")))) return null;
  const from = start + open.length;
  const to = end - close.length;
  const mark = pagesSchema.marks[markName].create();
  const tr = state.tr.delete(to, end).delete(start, from);
  tr.addMark(tr.mapping.map(from), tr.mapping.map(to), mark);
  return tr;
}

/** Turn `[label](url)` into a link, or link a bare `https://…` once a space is typed after it. */
export function markdownLink(state: EditorState, start: number, end: number) {
  if (start >= end) return null;
  const parent = state.doc.resolve(start).parent;
  if (parent.type.spec.code || !parent.isTextblock) return null;
  const text = state.doc.textBetween(start, end);
  const wrapped = /^\[([^\]]+)\]\(([^)\s]+)\)$/u.exec(text);
  if (wrapped) {
    const href = safePagesHref(wrapped[2]);
    if (!href) return null;
    const tr = state.tr.delete(start, end);
    tr.insert(start, pagesSchema.text(wrapped[1], [pagesSchema.marks.link.create({ href })]));
    return tr;
  }
  const bare = /^(https?:\/\/\S+) $/u.exec(text);
  if (!bare) return null;
  const href = safePagesHref(bare[1]);
  if (!href) return null;
  return state.tr.addMark(start, start + bare[1].length, pagesSchema.marks.link.create({ href }));
}

/** `[ ] `, `[] `, or `[x] ` at the start of a paragraph becomes a to-do. Words after the marker stay. */
export function markdownTask(state: EditorState, start: number, end: number): Transaction | null {
  const $start = state.doc.resolve(start);
  const parent = $start.parent;
  if (parent.type !== pagesSchema.nodes.paragraph || $start.parentOffset !== 0 || $start.depth < 1) return null;
  const marker = parent.textBetween(0, end - $start.start());
  const checked = /^\[(?:x|X)\] $/u.test(marker);
  const open = /^\[\] $/u.test(marker) || /^\[ \] $/u.test(marker);
  if (!checked && !open) return null;
  const paragraph = pagesSchema.nodes.paragraph.create(null, parent.content.cut(end - $start.start()));
  const item = pagesSchema.nodes.task_item.create({ checked }, paragraph);
  const list = pagesSchema.nodes.task_list.create(null, item);
  const container = $start.node($start.depth - 1);
  const index = $start.index($start.depth - 1);
  if (!container.canReplace(index, index + 1, Fragment.from(list))) return null;
  const tr = state.tr.replaceWith($start.before(), $start.after(), list);
  return tr.setSelection(TextSelection.create(tr.doc, Math.min($start.before() + 3, tr.doc.content.size)));
}

const MARKDOWN_DIVIDER = /^(?:---|___|\*\*\*)$/u;
const MARKDOWN_FENCE = /^```([A-Za-z0-9_+#-]*)?$/u;

/**
 * A paragraph that is only `---`, `***`, `___`, or a ``` fence becomes that block.
 * The fence's language tag is folded through the same allowlist as the code menu.
 */
export function markdownBlock(state: EditorState, start: number, end?: number) {
  const $start = state.doc.resolve(start);
  const parent = $start.parent;
  if (parent.type !== pagesSchema.nodes.paragraph || $start.depth < 1) return null;
  const container = $start.node($start.depth - 1);
  const index = $start.index($start.depth - 1);
  if (end != null && $start.parentOffset === 0 && parent.textBetween(0, end - $start.start()) === "> ") {
    const paragraph = pagesSchema.nodes.paragraph.create(null, parent.content.cut(end - $start.start()));
    const quote = pagesSchema.nodes.blockquote.create(null, paragraph);
    if (!container.canReplace(index, index + 1, Fragment.from(quote))) return null;
    const tr = state.tr.replaceWith($start.before(), $start.after(), quote);
    return tr.setSelection(TextSelection.create(tr.doc, Math.min($start.before() + 2, tr.doc.content.size)));
  }
  if (end != null && $start.parentOffset === 0) {
    const marker = parent.textBetween(0, end - $start.start());
    if (MARKDOWN_DIVIDER.test(marker)) {
      const paragraph = pagesSchema.nodes.paragraph.create(null, parent.content.cut(end - $start.start()));
      const rule = pagesSchema.nodes.horizontal_rule.create();
      const fragment = Fragment.from([rule, paragraph]);
      if (!container.canReplace(index, index + 1, fragment)) return null;
      const tr = state.tr.replaceWith($start.before(), $start.after(), fragment);
      const caret = Math.min($start.before() + rule.nodeSize + 1, tr.doc.content.size);
      return tr.setSelection(TextSelection.create(tr.doc, caret));
    }
    const fence = MARKDOWN_FENCE.exec(marker);
    if (fence) {
      const codeText = parent.textBetween(end - $start.start(), parent.content.size);
      const language = safePagesLanguage(fence[1] ?? "");
      const code = codeText
        ? pagesSchema.nodes.code_block.create({ language }, pagesSchema.text(codeText))
        : pagesSchema.nodes.code_block.create({ language });
      if (!container.canReplace(index, index + 1, Fragment.from(code))) return null;
      const tr = state.tr.replaceWith($start.before(), $start.after(), code);
      return tr.setSelection(TextSelection.create(tr.doc, Math.min($start.before() + 1, tr.doc.content.size)));
    }
  }
  const text = parent.textContent;
  if (MARKDOWN_DIVIDER.test(text)) {
    const rule = pagesSchema.nodes.horizontal_rule.create();
    const paragraph = pagesSchema.nodes.paragraph.create();
    const fragment = Fragment.from([rule, paragraph]);
    if (!container.canReplace(index, index + 1, fragment)) return null;
    const tr = state.tr.replaceWith($start.before(), $start.after(), fragment);
    const caret = Math.min($start.before() + rule.nodeSize + 1, tr.doc.content.size);
    return tr.setSelection(TextSelection.create(tr.doc, caret));
  }
  if (/^>\s$/u.test(text)) {
    const quote = pagesSchema.nodes.blockquote.create(null, pagesSchema.nodes.paragraph.create());
    if (!container.canReplace(index, index + 1, Fragment.from(quote))) return null;
    const tr = state.tr.replaceWith($start.before(), $start.after(), quote);
    return tr.setSelection(TextSelection.create(tr.doc, Math.min($start.before() + 2, tr.doc.content.size)));
  }
  const fence = MARKDOWN_FENCE.exec(text);
  if (!fence) return null;
  const code = pagesSchema.nodes.code_block.create({ language: safePagesLanguage(fence[1] ?? "") });
  if (!container.canReplace(index, index + 1, Fragment.from(code))) return null;
  const tr = state.tr.replaceWith($start.before(), $start.after(), code);
  return tr.setSelection(TextSelection.create(tr.doc, $start.before() + 1));
}
