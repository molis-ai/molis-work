import { Fragment, Node, ResolvedPos, Slice } from "prosemirror-model";
import { pagesSchema, safePagesHeadingLevel } from "./schema.js";

const LISTS = new Set(["bullet_list", "ordered_list", "task_list"]);
const ITEMS = new Set(["list_item", "task_item"]);
const WRAPPERS = new Set(["callout", "toggle", "blockquote"]);
const TARGETS = new Set(["paragraph", "heading1", "heading2", "heading3", "code_block", ...LISTS, ...WRAPPERS]);

function children(node: Node): Node[] {
  const result: Node[] = [];
  node.forEach((child) => result.push(child));
  return result;
}

function sameKind(id: string, node: Node): boolean {
  if (id.startsWith("heading")) return node.type.name === "heading" && node.attrs.level === Number(id.at(-1));
  return node.type.name === id;
}

/** A type change carries notes; a change to the same type keeps every attribute. */
export function withNote(node: Node, note: unknown): Node | null {
  if (!note || node.attrs.note === note) return node;
  if (!("note" in node.attrs)) return null;
  const combined = node.attrs.note ? `${String(note)}\n${String(node.attrs.note)}` : String(note);
  return node.type.create({ ...node.attrs, note: combined }, node.content, node.marks);
}

function textBlock(id: string, source: Node): Node {
  if (sameKind(id, source)) return source;
  const type = id === "paragraph" ? pagesSchema.nodes.paragraph : pagesSchema.nodes.heading;
  return type.create({ note: source.attrs.note || "", ...(id === "paragraph" ? {} : { level: Number(id.at(-1)) }) }, source.content);
}

/** Unwrap only the selected container. Descendant blocks keep their own structure. */
function bodyBlocks(source: Node): Node[] | null {
  const name = source.type.name;
  if (source.isTextblock) return [source];
  if (ITEMS.has(name) || WRAPPERS.has(name)) return children(source);
  if (LISTS.has(name)) return children(source).flatMap(children);
  if (name === "horizontal_rule") return [pagesSchema.nodes.paragraph.create({ note: source.attrs.note || "" })];
  return null;
}

function listItems(source: Node, target: "bullet_list" | "ordered_list" | "task_list"): Node[] | null {
  const type = target === "task_list" ? pagesSchema.nodes.task_item : pagesSchema.nodes.list_item;
  const make = (blocks: Node[], original?: Node): Node => {
    const first = blocks[0];
    const content = first?.isTextblock
      ? [textBlock("paragraph", first), ...blocks.slice(1)]
      : [pagesSchema.nodes.paragraph.create(), ...blocks];
    if (original?.type === type) return original;
    return type.create(target === "task_list" ? { checked: original?.attrs.checked ?? false } : null, content);
  };
  if (LISTS.has(source.type.name)) return children(source).map((item) => make(children(item), item));
  if (ITEMS.has(source.type.name)) return [make(children(source), source)];
  const blocks = bodyBlocks(source);
  if (!blocks) return null;
  const groups: Node[][] = [];
  for (const block of blocks) {
    if (block.isTextblock || groups.length === 0) groups.push([block]);
    else groups[groups.length - 1].push(block);
  }
  return groups.map((group) => make(group));
}

/** Code deliberately removes text styling, but never discards non-text content. */
function codeText(source: Node): string | null {
  let safe = true;
  source.descendants((node) => {
    if (node.isInline && !node.isText && node.type.name !== "hard_break") safe = false;
    if (node.isBlock && !node.isTextblock && !LISTS.has(node.type.name) && !ITEMS.has(node.type.name) && !WRAPPERS.has(node.type.name)) safe = false;
    if (node.isAtom && node.isBlock) safe = false;
  });
  if (!safe) return null;
  return source.textBetween(0, source.content.size, "\n", "\n");
}

/**
 * Pure conversion probe used by commands and menus. Unsupported source/target
 * structures return null. Nested blocks are carried intact, never reduced to text.
 */
export function convertedNodes(id: string, sources: readonly Node[]): Node[] | null {
  if (!TARGETS.has(id) || !sources.length) return null;
  if (sources.every((source) => sameKind(id, source))) return [...sources];
  const bodies = sources.map(bodyBlocks);
  if (bodies.some((body) => body == null)) return null;
  const blocks = bodies.flatMap((body) => body!);
  const note = sources.filter((source) => !source.isTextblock).map((source) => String(source.attrs.note || "")).filter(Boolean).join("\n");
  if (id === "code_block") {
    const parts = sources.map(codeText);
    if (parts.some((part) => part == null)) return null;
    const text = parts.join("\n");
    const notes: string[] = [];
    for (const source of sources) {
      if (source.attrs.note) notes.push(String(source.attrs.note));
      source.descendants((node) => { if (node.attrs.note) notes.push(String(node.attrs.note)); });
    }
    return [pagesSchema.nodes.code_block.create({ note: notes.join("\n") }, text ? pagesSchema.text(text) : null)];
  }
  if (LISTS.has(id)) {
    const items = sources.flatMap((source) => listItems(source, id as "bullet_list" | "ordered_list" | "task_list")!);
    return [pagesSchema.nodes[id].create({ note }, items)];
  }
  if (WRAPPERS.has(id)) {
    const content = [...blocks];
    if (id === "toggle" && content[0]?.type !== pagesSchema.nodes.paragraph) {
      if (content[0]?.isTextblock) content[0] = textBlock("paragraph", content[0]);
      else content.unshift(pagesSchema.nodes.paragraph.create());
    }
    return [pagesSchema.nodes[id].create({ note }, content)];
  }
  const result: Node[] = [];
  for (let index = 0; index < sources.length; index += 1) {
    const converted = bodies[index]!.map((block) => block.isTextblock ? textBlock(id, block) : block);
    if (converted.length) {
      const first = withNote(converted[0], sources[index].attrs.note);
      if (!first) return null;
      converted[0] = first;
    }
    result.push(...converted);
  }
  return result;
}

export function convertedBlocks(id: string, source: Node): Node[] | null {
  return convertedNodes(id, [source]);
}

interface FindHit {
  from: number;
  to: number;
}

function foldedTextMap(raw: string, folded: string): { text: string; starts: number[]; ends: number[] } {
  const starts: number[] = [];
  const ends: number[] = [];
  let built = "";
  let offset = 0;
  while (offset < raw.length) {
    const code = raw.codePointAt(offset)!;
    const step = code > 0xffff ? 2 : 1;
    const piece = raw.slice(offset, offset + step).toLowerCase();
    built += piece;
    for (let i = 0; i < piece.length; i += 1) {
      starts.push(offset);
      ends.push(offset + step);
    }
    offset += step;
  }
  return { text: built.length === folded.length ? folded : built, starts, ends };
}

/** Non-overlapping matches inside text nodes. A match does not jump across a line break. */
export function findHits(doc: Node, query: string): FindHit[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [];
  const hits: FindHit[] = [];
  doc.descendants((node, pos) => {
    if (!node.isText || !node.text) return;
    const raw = node.text;
    const folded = raw.toLowerCase();
    if (folded.length === raw.length) {
      let start = 0;
      while (start <= folded.length - needle.length) {
        const at = folded.indexOf(needle, start);
        if (at < 0) break;
        hits.push({ from: pos + at, to: pos + at + needle.length });
        start = at + needle.length;
      }
      return;
    }
    const mapped = foldedTextMap(raw, folded);
    let start = 0;
    while (start <= mapped.text.length - needle.length) {
      const at = mapped.text.indexOf(needle, start);
      if (at < 0) break;
      const end = at + needle.length;
      const validStart = at === 0 || mapped.starts[at] !== mapped.starts[at - 1];
      const validEnd = end === mapped.text.length || mapped.starts[end] !== mapped.starts[end - 1];
      if (validStart && validEnd) {
        hits.push({ from: pos + mapped.starts[at], to: pos + mapped.ends[end - 1] });
        start = end;
      } else {
        start = at + 1;
      }
    }
  });
  return hits;
}

interface FindReplacement {
  from: number;
  to: number;
  /** Null deletes the match. */
  text: Node | null;
}

function textFor(doc: Node, from: number, replacement: string): Node | null {
  if (!replacement) return null;
  const $from = doc.resolve(from);
  const marks = ($from.nodeAfter?.marks ?? $from.marks()).filter((mark) => $from.parent.type.allowsMarkType(mark.type));
  return pagesSchema.text(replacement, marks);
}

/** One match, keeping the marks the parent allows. Null when there is nothing to change. */
export function replaceFindHit(doc: Node, query: string, index: number, replacement: string): FindReplacement | null {
  const hit = findHits(doc, query)[index];
  if (!hit) return null;
  if (doc.textBetween(hit.from, hit.to) === replacement) return null;
  return { from: hit.from, to: hit.to, text: textFor(doc, hit.from, replacement) };
}

/** Every current match, once. A replacement that contains the query is not searched again. */
export function replaceAllFindHits(doc: Node, query: string, replacement: string): Node | null {
  const hits = findHits(doc, query);
  if (!hits.length) return null;
  let next = doc;
  let changed = false;
  for (let index = hits.length - 1; index >= 0; index -= 1) {
    const hit = hits[index];
    if (next.textBetween(hit.from, hit.to) === replacement) continue;
    const text = textFor(next, hit.from, replacement);
    const slice = text ? new Slice(Fragment.from(text), 0, 0) : Slice.empty;
    next = next.replace(hit.from, hit.to, slice);
    changed = true;
  }
  return changed ? next : null;
}

/** Next or previous hit. The search wraps after the last match. */
export function stepFindHit(hits: readonly FindHit[], from: number, direction: 1 | -1): number {
  if (!hits.length) return -1;
  if (direction > 0) {
    const next = hits.findIndex((hit) => hit.from > from);
    return next >= 0 ? next : 0;
  }
  for (let index = hits.length - 1; index >= 0; index -= 1) {
    if (hits[index].to <= from) return index;
  }
  return hits.length - 1;
}

/** What an empty block should whisper, decided by the block itself and by what holds it. */
export function blockPlaceholder($pos: ResolvedPos): string {
  const s = pagesSchema;
  const node = $pos.parent;
  if (!node.isTextblock || node.content.size > 0) return "";
  if (node.type === s.nodes.code_block) return "pages.editor.code";
  if (node.type === s.nodes.heading) return ["pages.editor.heading-1", "pages.editor.heading-2", "pages.editor.heading-3"][safePagesHeadingLevel(node.attrs.level) - 1] ?? "";
  if (node.type !== s.nodes.paragraph) return "";
  const holder = $pos.depth > 0 ? $pos.node($pos.depth - 1) : null;
  if (holder?.type === s.nodes.list_item) return "pages.editor.list-item";
  if (holder?.type === s.nodes.task_item) return "pages.editor.to-do";
  if (holder?.type === s.nodes.callout) return "pages.editor.something-worth-calling-out";
  if (holder?.type === s.nodes.blockquote) return "pages.editor.quote";
  if (holder?.type === s.nodes.toggle) return $pos.index($pos.depth - 1) === 0 ? "pages.editor.toggle-title" : "pages.editor.hidden-inside-the-toggle";
  if (holder?.type === s.nodes.column) return "pages.editor.this-column";
  // Table cells stay bare; a hint in every cell reads as noise rather than help.
  if (holder?.type === s.nodes.table_cell || holder?.type === s.nodes.table_header) return "";
  return "pages.editor.type-to-insert-a-block-or-just-write";
}
