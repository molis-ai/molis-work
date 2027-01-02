import { Fragment, Mark, Node, Slice } from "prosemirror-model";
import { bookmarkLabel, cardText, imageAlt, mentionTitle, readPagesText as localized, safePagesBookmarkTitle, safePagesHref, safePagesImageCaption, safePagesImageSrc, safePagesLanguage, safePagesTone } from "./schema-attrs.js";
import { nodeFromUnknown, pagesSchema, safePagesHeadingLevel } from "./schema.js";
import { EditorState, NodeSelection, TextSelection } from "prosemirror-state";
import { blocksFromMarkdown } from "./written-markdown.js";
import { withNote } from "./convert.js";

/** `localImages` writes the bytes of a picture kept in the document; `asSeen` leaves out the marks inside a line. */
interface Writing { readonly localImages?: boolean; readonly asSeen?: boolean; readonly draft?: boolean }

// A table consumes the escape before each pipe, then Markdown reads inline escapes and HTML breaks.
function cellText(text: string): string {
  return text.replace(/\\|<(?=br[\s/>])/giu, "\\$&");
}

function inlineToMarkdown(node: Node, writing: Writing, cell = false): string {
  if (node.isText) {
    let text = node.text ?? "";
    if (writing.asSeen) return text;
    const names = new Set(node.marks.map((mark) => mark.type.name));
    if (names.has("code")) {
      const code = (part: string) => part && `\`${part.replaceAll("`", "\\`")}\``;
      if (!cell) return code(text);
      // Backticks keep every backslash literally. Keep the pair in its own code run so it cannot end a column.
      return text.split(/\r\n?|\n/u).map(line => line.split("\\|").map(code).join("<code>&#92;&#124;</code>")).join("<br>");
    }
    if (cell) text = cellText(text);
    if (names.has("strike")) text = `~~${text}~~`;
    if (names.has("strong") && names.has("em")) text = `***${text}***`;
    else if (names.has("strong")) text = `**${text}**`;
    else if (names.has("em")) text = `*${text}*`;
    if (names.has("underline")) text = `<u>${text}</u>`;
    const link = node.marks.find((mark) => mark.type.name === "link");
    const href = link ? safePagesHref(link.attrs.href) : "";
    if (href) text = `[${text}](${href.replaceAll("(", "%28").replaceAll(")", "%29")})`;
    return text;
  }
  if (node.type.name === "hard_break") return "\n";
  if (node.type.name === "page_mention") {
    const title = node.attrs.page_id ? mentionTitle(node) : String(node.attrs.title || localized("pages.media.mention-fallback", "Document reference"));
    return "@" + (cell ? cellText(title) : title);
  }
  let out = "";
  node.forEach((child) => {
    out += inlineToMarkdown(child, writing, cell);
  });
  return out;
}

function indentLines(text: string, indent: number): string {
  const pad = "  ".repeat(indent);
  return text.split("\n").map((line) => (line ? pad + line : line)).join("\n");
}

function taskMarker(item: Node): string {
  return item.attrs.checked ? "- [x] " : "- [ ] ";
}

function listToMarkdown(node: Node, indent: number, writing: Writing): string {
  const lines: string[] = [];
  node.forEach((item, _offset, index) => {
    const marker = node.type.name === "ordered_list"
      ? `${Number(node.attrs.order || 1) + index}. `
      : node.type.name === "task_list"
        ? taskMarker(item)
        : "- ";
    const first = item.firstChild ? inlineToMarkdown(item.firstChild, writing) : "";
    lines.push(`${"  ".repeat(indent)}${marker}${first}`);
    for (let child = 1; child < item.childCount; child += 1) {
      const nested = blockToMarkdown(item.child(child), indent + 1, writing);
      if (writing.draft || nested) lines.push(nested);
    }
  });
  return lines.join("\n");
}

function blockToMarkdown(node: Node, indent: number, writing: Writing): string {
  const name = node.type.name;
  const card = cardText(node);
  if (card.length) return indentLines(card.join("\n"), indent);
  if (name === "heading") return indentLines(`${"#".repeat(safePagesHeadingLevel(node.attrs.level))} ${inlineToMarkdown(node, writing)}`, indent);
  if (name === "paragraph") return indentLines(inlineToMarkdown(node, writing), indent);
  // A grip selection carries individual tasks. Keep their existing plain text and add only the checkbox.
  if (name === "task_item") return indentLines(taskMarker(node) + node.textContent, indent);
  if (name === "bullet_list" || name === "ordered_list" || name === "task_list") return listToMarkdown(node, indent, writing);
  if (name === "blockquote" || name === "callout") {
    const inner = nodesToMarkdown(childrenOf(node), writing);
    return inner.split("\n").map((line) => `${"  ".repeat(indent)}> ${line}`).join("\n");
  }
  if (name === "code_block") {
    const lang = safePagesLanguage(node.attrs.language);
    return indentLines(`\`\`\`${lang}\n${node.textContent}\n\`\`\``, indent);
  }
  if (name === "horizontal_rule") return indentLines("---", indent);
  if (name === "image") {
    const src = safePagesImageSrc(node.attrs.src);
    const alt = String(node.attrs.alt || localized("pages.media.image", "Image"));
    const image = !src || src.startsWith("picture:") || (src.startsWith("data:") && !writing.localImages) ? `![${alt}]` : `![${alt}](${src})`;
    const caption = safePagesImageCaption(node.attrs.caption);
    return indentLines(caption ? image + "\n\n" + caption : image, indent);
  }
  if (name === "bookmark") {
    const href = safePagesHref(node.attrs.href);
    const title = safePagesBookmarkTitle(node.attrs.title) || bookmarkLabel(href) || href || localized("pages.media.link", "Link");
    return indentLines(href ? `[${title}](${href})` : title, indent);
  }
  if (name === "table") return indentLines(tableToMarkdown(node, writing), indent);
  if (name === "column_list" || name === "column" || name === "toggle") return nodesToMarkdown(childrenOf(node), writing);
  return indentLines(node.textContent, indent);
}

function childrenOf(node: Node): Node[] {
  const children: Node[] = [];
  node.forEach((child) => children.push(child));
  return children;
}

function tableToMarkdown(node: Node, writing: Writing): string {
  if (!node.childCount || !node.child(0).childCount) return "";
  const rows: string[] = [];
  node.forEach((row) => {
    const cells: string[] = [];
    row.forEach((cell) => {
      const text = childrenOf(cell).map(child => inlineToMarkdown(child, writing, !writing.asSeen)).join("<br>");
      // Keep a hard break or a pasted newline inside its cell, like the boundary between two paragraphs.
      cells.push(text.replaceAll("|", "\\|").replace(/\r\n?|\n/gu, "<br>"));
    });
    rows.push(`| ${cells.join(" | ")} |`);
  });
  const sep = `| ${Array.from({ length: node.child(0).childCount }, () => "---").join(" | ")} |`;
  return [rows[0], sep, ...rows.slice(1)].join("\n");
}

/**
 * Text for a model, the clipboard or a file. Headings, lists, tasks, and code keep their markers. A picture kept inside the document
 * is only named, because its bytes are of no use to a reader of text; `localImages` writes them, for the file a person takes away.
 */
export function nodesToMarkdown(nodes: readonly Node[], writing: Writing = {}): string {
  return nodes.map((node) => blockToMarkdown(node, 0, writing)).filter((text) => writing.draft || text.trim()).join("\n\n");
}

/** A tag from pasted HTML, without the browser document. */
export interface PasteLeaf {
  tag: string;
  href?: string;
  src?: string;
  /** This item is a to-do, not a plain list row. */
  task?: boolean;
  checked?: boolean;
  /** The list element itself is a to-do list. */
  tasks?: boolean;
  /** Design-system tone id for the text colour, already checked. */
  ink?: string;
  /** Design-system tone id for the background. A plain `mark` with no id becomes yellow. */
  wash?: string;
  /** This anchor is a bookmark card, not an inline link. */
  bookmark?: boolean;
  alt?: string;
  children: Array<PasteLeaf | string>;
}

const BLOCK_TAGS = new Set([
  "p", "div", "h1", "h2", "h3", "h4", "h5", "h6", "ul", "ol", "li",
  "blockquote", "pre", "hr", "table", "section", "article", "header",
  "figure", "tr", "thead", "tbody",
]);

/** A picture a document can show, alone or in a link or a span around nothing else. */
const standsAsPicture = (node: PasteLeaf): boolean => node.tag === "img" ? safePagesImageSrc(node.src) !== ""
  : !textOf(node.children).trim() && node.children.some(child => typeof child !== "string" && standsAsPicture(child));

function isBlock(node: PasteLeaf | string): node is PasteLeaf {
  return typeof node !== "string" && (BLOCK_TAGS.has(node.tag) || standsAsPicture(node));
}

function textOf(nodes: Array<PasteLeaf | string>): string {
  return nodes.map((node) => (typeof node === "string" ? node : textOf(node.children))).join("");
}

function withMark(marks: readonly Mark[], mark: Mark): Mark[] {
  return marks.some((item) => item.type === mark.type) ? [...marks] : [...marks, mark];
}

function marksFor(node: PasteLeaf, marks: readonly Mark[]): Mark[] {
  let next = [...marks];
  if (node.tag === "strong" || node.tag === "b") next = withMark(next, pagesSchema.marks.strong.create());
  else if (node.tag === "em" || node.tag === "i") next = withMark(next, pagesSchema.marks.em.create());
  else if (node.tag === "s" || node.tag === "strike" || node.tag === "del") next = withMark(next, pagesSchema.marks.strike.create());
  else if (node.tag === "code") next = withMark(next, pagesSchema.marks.code.create());
  else if (node.tag === "u") next = withMark(next, pagesSchema.marks.underline.create());
  else if (node.tag === "a") {
    const href = safePagesHref(node.href);
    if (href) next = withMark(next, pagesSchema.marks.link.create({ href }));
  }
  const ink = safePagesTone(node.ink);
  if (ink) next = withMark(next, pagesSchema.marks.font_color.create({ tone: ink }));
  const wash = safePagesTone(node.wash) || (node.tag === "mark" ? "yellow" : "");
  if (wash) next = withMark(next, pagesSchema.marks.highlight.create({ tone: wash }));
  return next;
}

function inlineNodes(nodes: Array<PasteLeaf | string>, marks: readonly Mark[]): Node[] {
  const out: Node[] = [];
  for (const node of nodes) {
    if (typeof node === "string") {
      const value = node.replaceAll("\u00a0", " ");
      if (value) out.push(marks.length ? pagesSchema.text(value, marks) : pagesSchema.text(value));
      continue;
    }
    if (node.tag === "script" || node.tag === "style") continue;
    if (node.tag === "br") {
      out.push(pagesSchema.nodes.hard_break.create());
      continue;
    }
    out.push(...inlineNodes(node.children, marksFor(node, marks)));
  }
  return out;
}

function paragraphFrom(nodes: Array<PasteLeaf | string>): Node | null {
  const content = inlineNodes(nodes, []);
  if (!content.some((node) => node.type === pagesSchema.nodes.hard_break || Boolean(node.text?.trim()))) return null;
  return pagesSchema.nodes.paragraph.create(null, content);
}

function itemFrom(node: PasteLeaf, task: boolean): Node {
  const inner = blocksFromPaste(node.children) ?? [];
  const blocks = inner[0]?.type === pagesSchema.nodes.paragraph ? inner : [pagesSchema.nodes.paragraph.create(), ...inner];
  const content = blocks.length ? blocks : [pagesSchema.nodes.paragraph.create()];
  if (task) return pagesSchema.nodes.task_item.create({ checked: Boolean(node.checked) }, content);
  return pagesSchema.nodes.list_item.create(null, content);
}

function cellFrom(node: PasteLeaf, header: boolean): Node {
  const blocks = blocksFromPaste(node.children) ?? [];
  // A cell holds paragraphs only, so a picture in it is left out.
  const words = blocks.filter((block) => block.type !== pagesSchema.nodes.image);
  const paragraphs = words.every((block) => block.type === pagesSchema.nodes.paragraph) && words.length
    ? words
    : [paragraphFrom(node.children) ?? pagesSchema.nodes.paragraph.create()];
  const type = header ? pagesSchema.nodes.table_header : pagesSchema.nodes.table_cell;
  return type.create(null, paragraphs);
}

function tableFrom(node: PasteLeaf): Node | null {
  const matrix: Node[][] = [];
  const collect = (el: PasteLeaf) => {
    if (el.tag !== "tr") {
      el.children.forEach((child) => {
        if (typeof child !== "string") collect(child);
      });
      return;
    }
    const cells: Node[] = [];
    el.children.forEach((child) => {
      if (typeof child !== "string" && (child.tag === "td" || child.tag === "th")) cells.push(cellFrom(child, child.tag === "th"));
    });
    if (cells.length) matrix.push(cells);
  };
  collect(node);
  if (!matrix.length) return null;
  const width = Math.max(...matrix.map((row) => row.length));
  const rows = matrix.map((cells) => {
    while (cells.length < width) cells.push(pagesSchema.nodes.table_cell.create(null, pagesSchema.nodes.paragraph.create()));
    return pagesSchema.nodes.table_row.create(null, cells);
  });
  return pagesSchema.nodes.table.create(null, rows);
}

function blockFrom(node: PasteLeaf): Node[] {
  if (node.tag === "script" || node.tag === "style") return [];
  if (node.tag === "hr") return [pagesSchema.nodes.horizontal_rule.create()];
  if (node.tag === "img") {
    const src = safePagesImageSrc(node.src);
    if (!src) return [];
    return [pagesSchema.nodes.image.create({ src, alt: node.alt || imageAlt(src) })];
  }
  if (node.tag === "a" && node.bookmark) {
    const href = safePagesHref(node.href);
    if (!href) return [];
    const title = safePagesBookmarkTitle(textOf(node.children)) || bookmarkLabel(href);
    return [pagesSchema.nodes.bookmark.create({ href, title })];
  }
  if (node.tag === "pre") {
    const value = textOf(node.children).replace(/^\n/u, "").replace(/\n$/u, "");
    return [pagesSchema.nodes.code_block.create(null, value ? pagesSchema.text(value) : undefined)];
  }
  if (node.tag === "ul" || node.tag === "ol") {
    const task = node.tag === "ul" && (node.tasks || node.children.some((child) => typeof child !== "string" && child.task));
    const items = node.children.flatMap((child) => (typeof child !== "string" && child.tag === "li" ? [itemFrom(child, task)] : []));
    if (!items.length) return [];
    if (node.tag === "ol") return [pagesSchema.nodes.ordered_list.create({ order: 1 }, items)];
    if (task) return [pagesSchema.nodes.task_list.create(null, items)];
    return [pagesSchema.nodes.bullet_list.create(null, items)];
  }
  if (node.tag === "table") {
    const table = tableFrom(node);
    return table ? [table] : [];
  }
  if (node.tag === "blockquote") {
    const inner = blocksFromPaste(node.children) ?? [];
    return [pagesSchema.nodes.blockquote.create(null, inner.length ? inner : [pagesSchema.nodes.paragraph.create()])];
  }
  const level = /^h([1-6])$/u.exec(node.tag);
  if (level) {
    const content = inlineNodes(node.children, []);
    if (!content.length) return [];
    return [pagesSchema.nodes.heading.create({ level: Math.min(3, Number(level[1])) }, content)];
  }
  if (node.children.some(isBlock)) return blocksFromPaste(node.children) ?? [];
  const paragraph = paragraphFrom(node.children);
  return paragraph ? [paragraph] : [];
}

/** Turn a small HTML tree into blocks. Scripts and unsafe links are dropped. */
export function blocksFromPaste(nodes: Array<PasteLeaf | string>): Node[] | null {
  const blocks: Node[] = [];
  const bucket: Array<PasteLeaf | string> = [];
  const flush = () => {
    while (typeof bucket.at(-1) === "string" && !(bucket.at(-1) as string).trim()) bucket.pop();
    if (!bucket.length) return;
    const paragraph = paragraphFrom(bucket);
    bucket.length = 0;
    if (paragraph) blocks.push(paragraph);
  };
  let index = 0;
  while (index < nodes.length) {
    const node = nodes[index];
    if (typeof node === "string") {
      // The space between two words of one line is theirs; the space before the first is only the page's layout.
      if (node.trim() || bucket.length) bucket.push(node);
      index += 1;
      continue;
    }
    if (node.tag === "a" && node.bookmark) {
      flush();
      blocks.push(...blockFrom(node));
      index += 1;
      continue;
    }
    if (node.tag === "li") {
      flush();
      const items: PasteLeaf[] = [];
      while (index < nodes.length) {
        const current = nodes[index];
        if (typeof current === "string") {
          if (!current.trim()) {
            index += 1;
            continue;
          }
          break;
        }
        if (current.tag !== "li") break;
        items.push(current);
        index += 1;
      }
      const task = items.some((item) => item.task);
      const built = items.map((item) => itemFrom(item, task));
      blocks.push((task ? pagesSchema.nodes.task_list : pagesSchema.nodes.bullet_list).create(null, built));
      continue;
    }
    if (!isBlock(node)) {
      bucket.push(node);
      index += 1;
      continue;
    }
    flush();
    blocks.push(...blockFrom(node));
    index += 1;
  }
  flush();
  return blocks.length ? blocks : null;
}

/** Paste HTML blocks into an empty paragraph, or one paragraph's words into the current selection. */
export function pasteHtml(state: EditorState, nodes: Array<PasteLeaf | string>) {
  const blocks = blocksFromPaste(nodes);
  if (!blocks?.length) return null;
  const { $from, from, to, empty } = state.selection;
  if ($from.parent.type.spec.code) return null;
  if (!empty || !$from.parent.isTextblock || $from.parent.content.size > 0 || $from.depth < 1) {
    if (blocks.length !== 1 || blocks[0].type !== pagesSchema.nodes.paragraph || !$from.sameParent(state.selection.$to) || !$from.parent.isTextblock) return null;
    const tr = state.tr.replaceWith(from, to, blocks[0].content);
    const end = Math.min(from + blocks[0].content.size, tr.doc.content.size);
    return tr.setSelection(TextSelection.near(tr.doc.resolve(end), -1));
  }
  return fillEmptyBlock(state, blocks);
}

/** Blocks that should replace a multi-block selection. Plain text stays paragraphs, one per line. */
export function nodesForSpanPaste(text: string, plain: boolean): Node[] | null {
  if (!plain) {
    const structured = blocksFromMarkdown(text);
    if (structured) return structured;
  }
  const normalized = text.replace(/\r\n/gu, "\n");
  if (!normalized) return null;
  return normalized.split("\n").map((line) => (
    line ? pagesSchema.nodes.paragraph.create(null, pagesSchema.text(line)) : pagesSchema.nodes.paragraph.create()
  ));
}

/** Replace the empty paragraph under the cursor. A non-empty line, or a parent that cannot hold the blocks, keeps the default paste. */
export function pasteMarkdown(state: EditorState, text: string) {
  const blocks = blocksFromMarkdown(text);
  if (!blocks) return null;
  const { empty, $from } = state.selection;
  if (!empty || !$from.parent.isTextblock || $from.parent.content.size > 0 || $from.depth < 1) return null;
  return fillEmptyBlock(state, blocks);
}

/** The first pasted block takes the place of the blank line and keeps its note. */
function fillEmptyBlock(state: EditorState, blocks: Node[]) {
  const { $from } = state.selection;
  const first = withNote(blocks[0], $from.parent.attrs.note);
  if (!first) return null;
  const container = $from.node($from.depth - 1);
  const index = $from.index($from.depth - 1);
  const fragment = Fragment.from(blocks).replaceChild(0, first);
  if (!container.canReplace(index, index + 1, fragment)) return null;
  const tr = state.tr.replaceWith($from.before(), $from.after(), fragment);
  const caret = Math.min($from.before() + 1, tr.doc.content.size);
  return tr.setSelection(TextSelection.near(tr.doc.resolve(caret), 1));
}

/**
 * A lone safe URL becomes a bookmark when it replaces an empty paragraph.
 * Over a selection it links those words. Inside a sentence it inserts a link.
 * Code blocks and script URLs stay untouched.
 */
export function pasteUrl(state: EditorState, raw: string) {
  const trimmed = raw.trim();
  if (!trimmed || /\s/u.test(trimmed)) return null;
  const href = safePagesHref(trimmed);
  if (!href) return null;
  const { from, to, empty, $from } = state.selection;
  if ($from.parent.type.spec.code) return null;
  const mark = pagesSchema.marks.link.create({ href });
  if (!empty) {
    if (!$from.sameParent(state.selection.$to)) return null;
    const tr = state.tr.removeMark(from, to, pagesSchema.marks.link);
    tr.addMark(from, to, mark);
    return tr;
  }
  if (!$from.parent.isTextblock) return null;
  if ($from.parent.content.size === 0 && $from.parent.type === pagesSchema.nodes.paragraph && $from.depth >= 1) {
    const image = safePagesImageSrc(href);
    const note = $from.parent.attrs.note;
    const card = image
      ? pagesSchema.nodes.image.create({ src: image, alt: imageAlt(image), note })
      : pagesSchema.nodes.bookmark.create({ href, title: bookmarkLabel(href), note });
    const at = $from.before();
    const $at = state.doc.resolve(at);
    if ($at.parent.canReplace($at.index(), $at.index() + 1, Fragment.from(card))) {
      const tr = state.tr.replaceWith(at, $from.after(), card);
      return tr.setSelection(NodeSelection.create(tr.doc, at));
    }
  }
  const tr = state.tr.replaceWith(from, from, pagesSchema.text(href, [mark]));
  return tr.setSelection(TextSelection.create(tr.doc, from + href.length));
}

/** Paste the words only. Markdown and web formatting stay as characters. The first line keeps the style at the caret. */
export function pastePlain(state: EditorState, raw: string) {
  const text = raw.replace(/\r\n?/gu, "\n");
  if (!text) return null;
  const { from, to, $from, $to } = state.selection;
  if (!$from.sameParent($to) || !$from.parent.isTextblock) return null;
  if ($from.parent.type.spec.code) return state.tr.insertText(text, from, to);
  const lines = text.split("\n");
  const marks = $from.marks().filter((mark) => mark.type.name !== "link" && mark.type.name !== "comment");
  const blocks = lines.map((line, index) => pagesSchema.nodes.paragraph.create(
    null,
    line ? pagesSchema.text(line, index === 0 ? marks : []) : null,
  ));
  const tr = state.tr.replaceSelection(new Slice(Fragment.from(blocks), 1, 1));
  return tr.setStoredMarks(marks);
}

/** An unsaved draft keeps the writer's indentation, trailing whitespace and blank paragraphs. Exports trim the edges. */
export function documentMarkdown(body: unknown, { draft = false } = {}): string {
  const text = nodesToMarkdown(nodeFromUnknown(body).content.content, { draft });
  return draft ? text : text.trim();
}

/**
 * A document as it is read, searched and quoted: its headings, lists and tables stay what they are, and a line holds the words a person sees
 * in it. A mark in the middle of a sentence would hide the sentence from whoever looks for it.
 */
export const documentText = (body: unknown): string => nodesToMarkdown(nodeFromUnknown(body).content.content, { asSeen: true }).trim();
