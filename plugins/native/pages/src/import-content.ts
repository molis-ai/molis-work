import { materialFormatOf } from "@molis-ai/molis-work-contracts/services/materials";
import type { MaterialDocumentBatch } from "@molis-ai/molis-work-contracts/services/materials";
import { isActionError } from "@molis-ai/molis-work-plugin-sdk";
import type { ActionError } from "@molis-ai/molis-work-plugin-sdk";
import type { PagesBody } from "./contract.js";
import { Parser } from "htmlparser2";
import { marked } from "marked";
import { imageAlt, readPagesText as localized, safePagesHref, safePagesImageSrc, safePagesLanguage } from "./schema-attrs.js";
import { pagesErrors, parsePagesBody } from "./document.js";
import { pagesNodeJSON, pagesSchema } from "./schema.js";

type PagesImportFormat = "markdown" | "html" | "text" | "csv";
interface ConvertedPagesImport {
  title: string;
  body: PagesBody;
  warnings: string[];
}

/** Bound parser work independently of the existing serialized document limit. */
export const MAX_IMPORT_CONTENT_BYTES = 1_000_000;
const MAX_NODES = 30_000;
const MAX_DEPTH = 80;
const MAX_TABLE_CELLS = 10_000;
const SKIPPED = new Set(["script", "style", "head", "title", "meta", "link", "base", "template"]);
const BLOCKS = new Set(["p", "div", "article", "section", "main", "header", "footer", "aside", "address", "figure", "figcaption", "h1", "h2", "h3", "h4", "h5", "h6", "ul", "ol", "li", "blockquote", "pre", "hr", "table", "details", "summary", "dl", "dt", "dd"]);
const MEDIA = new Set(["img", "iframe", "embed", "object", "video", "audio", "svg", "canvas"]);
const MARK_ORDER = ["strong", "em", "underline", "strike", "code", "link"];
type ImportMark = { type: string; attrs?: Record<string, string> };
type ImportNode = { type: string; attrs?: Record<string, string | number | boolean>; text?: string; content?: ImportNode[]; marks?: ImportMark[] };
type HtmlNode = { tag: string; attrs: Record<string, string>; children: HtmlNode[]; text?: string };

export type PagesImportMode = "import" | "document";

export function convertImportContent(input: { name: string; format: PagesImportFormat; content: string }, options: { mode?: PagesImportMode } = {}): ConvertedPagesImport {
  const mode = options.mode ?? "import";
  // File imports have a name. The Markdown action can also supply an untitled body.
  const name = input.name || "Markdown";
  if (typeof input.content !== "string" || !input.content.trim()) throw pagesErrors.invalid("Empty import body", { key: "pages.error.import-empty", args: { name } });
  // Document mode relies on the action's Unicode character limit and `parsePagesBody`'s serialized body limit.
  if (mode === "import" && new TextEncoder().encode(input.content).length > MAX_IMPORT_CONTENT_BYTES) {
    throw pagesErrors.invalid("Import body exceeds the byte limit", { key: "pages.error.import-too-large", args: { name, limit: MAX_IMPORT_CONTENT_BYTES / 1_000_000 } });
  }
  const warnings = new Set<string>();
  let title = fileTitle(input.name);
  let blocks: ImportNode[];
  if (input.format === "text") {
    blocks = input.content.replace(/^\uFEFF/u, "").replace(/\r\n?/gu, "\n").split(/\n[\t ]*\n/gu)
      .filter((part) => part.trim()).map((part) => paragraph(lines(part)));
  } else if (input.format === "csv") {
    blocks = [csvTable(input.content, warnings, name)];
  } else if (input.format === "markdown" || input.format === "html") {
    const html = input.format === "markdown" ? marked.parse(input.content, { async: false, gfm: true }) : input.content;
    const root = parseHtml(html, name);
    const heading = find(root, (node) => node.tag === "h1" && htmlText(node).trim().length > 0);
    const htmlTitle = find(root, (node) => node.tag === "title" && htmlText(node).trim().length > 0);
    // HTML whitespace as a reader sees it (one space per run), the same rule `inline` applies to the body's text.
    title = (heading ? htmlText(heading) : htmlTitle ? htmlText(htmlTitle) : title).replace(/\s+/gu, " ").trim();
    blocks = new HtmlConverter(warnings, name, mode).blocks(root.children);
  } else {
    throw pagesErrors.invalid("Unsupported document format", { key: "pages.error.import-format", args: { name } });
  }
  if (!blocks.length || !blocks.some(hasContent)) throw pagesErrors.invalid("No importable blocks", { key: "pages.error.import-no-content", args: { name } });
  // Decision 91: deriving `title` from a leading `<h1>` never removes that heading block from `body`.
  const body = parsePagesBody({ type: "doc", content: blocks });
  try {
    const document = pagesSchema.nodeFromJSON(body);
    document.check();
    return { title, body: parsePagesBody(pagesNodeJSON(document)), warnings: [...warnings] };
  } catch (error) {
    if (isActionError(error)) throw error;
    throw pagesErrors.invalid("Cannot convert document to an editable body", { key: "pages.error.import-structure", args: { name } });
  }
}

class HtmlConverter {
  constructor(private readonly warnings: Set<string>, private readonly name: string, private readonly mode: PagesImportMode) {}

  blocks(nodes: HtmlNode[], marks: ImportMark[] = [], allowImageBlocks = this.mode === "document"): ImportNode[] {
    const result: ImportNode[] = [];
    let pending: ImportNode[] = [];
    const flush = () => {
      const inline = trimInline(pending);
      if (inline.length) result.push(paragraph(inline));
      pending = [];
    };
    for (const node of nodes) {
      if (SKIPPED.has(node.tag)) {
        if (node.tag === "script") this.warnings.add(localized("pages.import.warning.script-ignored", "Scripts were ignored; importing never runs scripts or fetches external resources."));
        continue;
      }
      if (allowImageBlocks && node.tag === "img") {
        const src = safePagesImageSrc(node.attrs.src || "");
        if (src) {
          flush();
          result.push({ type: "image", attrs: { src, alt: node.attrs.alt || node.attrs.title || imageAlt(src) } });
          continue;
        }
      }
      if (MEDIA.has(node.tag)) {
        pending.push(...this.media(node, marks));
        continue;
      }
      if (!BLOCKS.has(node.tag) && !containsBlock(node)) {
        pending.push(...this.inline(node, marks));
        continue;
      }
      flush();
      const inherited = this.elementMarks(node, marks);
      if (/^h[1-6]$/u.test(node.tag)) {
        const level = Number(node.tag[1]);
        if (level > 3) this.warnings.add(localized("pages.import.warning.heading-downgraded", "Headings levels 4–6 were converted to level 3 headings."));
        result.push({ type: "heading", attrs: { level: Math.min(level, 3) }, content: trimInline(this.inlines(node.children, inherited)) });
      } else if (node.tag === "ul" || node.tag === "ol") {
        result.push(...this.list(node, allowImageBlocks));
      } else if (node.tag === "pre") {
        const code = node.children.find((child) => child.tag === "code");
        const classLanguage = (code?.attrs.class || node.attrs.class || "").match(/(?:^|\s)(?:language|lang)-([^\s]+)/u)?.[1];
        const originalLanguage = node.attrs["data-language"] || classLanguage || "";
        const language = safePagesLanguage(originalLanguage);
        if (originalLanguage && !language) this.warnings.add(localized("pages.import.warning.unsupported-code-lang", "Some code languages are not supported by the editor; those blocks were kept as plain text."));
        const text = htmlText(node).replace(/\n$/u, "");
        result.push({ type: "code_block", attrs: { language }, ...(text ? { content: [{ type: "text", text }] } : {}) });
      } else if (node.tag === "blockquote") {
        const content = this.blocks(node.children, inherited, allowImageBlocks);
        if (content.length) result.push({ type: "blockquote", content });
      } else if (node.tag === "hr") {
        result.push({ type: "horizontal_rule" });
      } else if (node.tag === "table") {
        result.push(...this.table(node));
      } else if (node.tag === "p" || node.tag === "summary" || node.tag === "dt" || node.tag === "dd") {
        const content = this.blocks(node.children, inherited, allowImageBlocks);
        result.push(...(content.length ? content : [paragraph([])]));
      } else {
        if (node.tag === "details") this.warnings.add(localized("pages.import.warning.details-expanded", "Collapsed sections were expanded on import."));
        const content = this.blocks(node.children, inherited, allowImageBlocks);
        if (node.tag === "a") {
          const note = this.unresolvedLink(node.attrs.href?.trim() || "");
          if (note.length) {
            const last = content.at(-1);
            if (last?.type === "paragraph" || last?.type === "heading") last.content = [...(last.content || []), ...note];
            else content.push(paragraph(note));
          }
        }
        result.push(...content);
      }
    }
    flush();
    return result;
  }

  private inlines(nodes: HtmlNode[], marks: ImportMark[] = []): ImportNode[] {
    return nodes.flatMap((node) => this.inline(node, marks));
  }

  private inline(node: HtmlNode, marks: ImportMark[]): ImportNode[] {
    if (node.text !== undefined) {
      const text = node.text.replace(/\s+/gu, " ");
      return text ? [{ type: "text", text, ...(marks.length ? { marks } : {}) }] : [];
    }
    if (SKIPPED.has(node.tag) || isCheckbox(node)) {
      if (node.tag === "script") this.warnings.add(localized("pages.import.warning.script-ignored", "Scripts were ignored; importing never runs scripts or fetches external resources."));
      return [];
    }
    if (node.tag === "br") return [{ type: "hard_break" }];
    if (MEDIA.has(node.tag)) return this.media(node, marks);
    const nextMarks = this.elementMarks(node, marks);
    const content = this.inlines(node.children, nextMarks);
    if (node.tag === "a") {
      const target = node.attrs.href?.trim();
      content.push(...this.unresolvedLink(target || ""));
      if (target && !content.length && this.safeLink(target)) {
        content.push({ type: "text", text: target, marks: nextMarks });
      }
    }
    return content;
  }

  private unresolvedLink(target: string): ImportNode[] {
    if (!target || this.safeLink(target)) return [];
    if (isRelative(target)) {
      this.warnings.add(localized("pages.import.warning.relative-link", "This document contains relative links or local attachment paths. The original paths were kept; relink them after import."));
      return [{ type: "text", text: localized("pages.import.relative-path", " ({path})", { path: displayPath(target) }) }];
    }
    this.warnings.add(localized("pages.import.warning.unsafe-link", "Unsafe or unsupported links were removed; link text was kept."));
    return [];
  }

  private elementMarks(node: HtmlNode, inherited: ImportMark[]): ImportMark[] {
    let marks = [...inherited];
    const markTags: Record<string, string> = { strong: "strong", b: "strong", em: "em", i: "em", u: "underline", s: "strike", del: "strike", strike: "strike", code: "code" };
    const additions: ImportMark[] = markTags[node.tag] ? [{ type: markTags[node.tag] }] : [];
    const style = node.attrs.style || "";
    if (/(?:^|;)\s*font-weight\s*:\s*(?:bold|[6-9]00)\b/iu.test(style)) additions.push({ type: "strong" });
    if (/(?:^|;)\s*font-style\s*:\s*italic\b/iu.test(style)) additions.push({ type: "em" });
    if (/(?:^|;)\s*text-decoration(?:-line)?\s*:[^;]*\bunderline\b/iu.test(style)) additions.push({ type: "underline" });
    if (/(?:^|;)\s*text-decoration(?:-line)?\s*:[^;]*\bline-through\b/iu.test(style)) additions.push({ type: "strike" });
    if (node.tag === "a") {
      const href = this.safeLink(node.attrs.href || "");
      if (href) additions.push({ type: "link", attrs: { href } });
    }
    for (const mark of additions) marks = [...marks.filter((other) => other.type !== mark.type), mark];
    return marks.sort((a, b) => MARK_ORDER.indexOf(a.type) - MARK_ORDER.indexOf(b.type));
  }

  private safeLink(target: string): string {
    if (this.mode === "document") return safePagesHref(target);
    // Export-relative targets must never become application routes or guessed domains.
    if (!/^(?:https?:|mailto:)/iu.test(target.trim()) || /[\u0000-\u001f\u007f]/u.test(target)) return "";
    return safePagesHref(target);
  }

  private media(node: HtmlNode, marks: ImportMark[]): ImportNode[] {
    const label = node.tag === "img"
      ? localized("pages.import.image-label", "Image: {label}", { label: node.attrs.alt || node.attrs.title || localized("pages.import.image-untitled", "Untitled image") })
      : localized("pages.import.embed-label", "Embedded content: {label}", { label: node.attrs.title || node.tag });
    const target = node.attrs.src || node.attrs.data || node.children.find((child) => child.tag === "source")?.attrs.src || "";
    const href = this.safeLink(target);
    this.warnings.add(localized("pages.import.warning.media-placeholder", "Images, audio, video, and embeds cannot be displayed directly yet; they were turned into links or visible placeholders, and attachment files were not saved."));
    if (href) return [{ type: "text", text: `[${label}]`, marks: [...marks.filter((mark) => mark.type !== "link"), { type: "link", attrs: { href } }] }];
    if (target && isRelative(target)) {
      this.warnings.add(localized("pages.import.warning.relative-link", "This document contains relative links or local attachment paths. The original paths were kept; relink them after import."));
      return [{ type: "text", text: localized("pages.import.media-relative-unimported", "[{label} ({path}, not imported)]", { label, path: displayPath(target) }) }];
    }
    return [{ type: "text", text: localized("pages.import.media-unimported", "[{label}, not imported]", { label }) }];
  }

  private list(node: HtmlNode, allowImageBlocks: boolean): ImportNode[] {
    const results: ImportNode[] = [];
    const items = node.children.filter((child) => child.tag === "li");
    let position = Math.max(1, Number.parseInt(node.attrs.start || "1", 10) || 1);
    for (const item of items) {
      const checkbox = find(item, isCheckbox, new Set(["ul", "ol"]));
      const isTask = !!checkbox || item.attrs["data-pages-task"] !== undefined;
      const type = isTask ? "task_list" : node.tag === "ol" ? "ordered_list" : "bullet_list";
      const content = this.blocks(item.children, [], allowImageBlocks);
      if (content[0]?.type !== "paragraph") content.unshift(paragraph([]));
      const checked = checkbox
        ? checkbox.attrs.checked !== undefined || /(?:^|\s)checkbox-on(?:\s|$)/u.test(checkbox.attrs.class || "")
        : item.attrs["data-checked"] === "true";
      const listItem: ImportNode = { type: isTask ? "task_item" : "list_item", ...(isTask ? { attrs: { checked } } : {}), content };
      const last = results.at(-1);
      if (last?.type === type) last.content!.push(listItem);
      else results.push({ type, ...(type === "ordered_list" ? { attrs: { order: position } } : {}), content: [listItem] });
      position++;
    }
    return results;
  }

  private table(node: HtmlNode): ImportNode[] {
    const results: ImportNode[] = [];
    const caption = node.children.find((child) => child.tag === "caption");
    if (caption) results.push(...this.blocks(caption.children));
    const rows: HtmlNode[] = [];
    const collectRows = (parent: HtmlNode) => {
      for (const child of parent.children) {
        if (child.tag === "tr") rows.push(child);
        else if (child.tag !== "table") collectRows(child);
      }
    };
    collectRows(node);
    const content: ImportNode[] = rows.map((row) => {
      const cells = row.children.filter((child) => child.tag === "td" || child.tag === "th");
      return { type: "table_row", content: cells.map((cell) => {
        if (Number(cell.attrs.colspan || "1") > 1 || Number(cell.attrs.rowspan || "1") > 1) {
          this.warnings.add(localized("pages.import.warning.merged-cells", "Merged table cells were split into regular cells. Content was kept; adjust the layout manually."));
        }
        const blocks = this.blocks(cell.children, [], false);
        if (blocks.some((block) => block.type !== "paragraph")) this.warnings.add(localized("pages.import.warning.cell-blocks-flattened", "Lists, headings, or nested tables inside table cells were converted to paragraphs. Text and links were kept."));
        return { type: cell.tag === "th" ? "table_header" : "table_cell", content: blocks.length ? blocks.flatMap(flattenParagraphs) : [paragraph([])] };
      }) };
    }).filter((row) => row.content!.length > 0);
    if (content.length) {
      const width = Math.max(...content.map((row) => row.content!.length));
      if (width * content.length > MAX_TABLE_CELLS) throw tableTooLarge(this.name);
      for (const row of content) while (row.content!.length < width) row.content!.push({ type: "table_cell", content: [paragraph([])] });
      results.push({ type: "table", content });
    }
    return results;
  }
}

function parseHtml(html: string, name: string): HtmlNode {
  const root: HtmlNode = { tag: "", attrs: {}, children: [] };
  const stack = [root];
  let count = 0;
  const append = (node: HtmlNode) => {
    if (++count > MAX_NODES) throw pagesErrors.invalid("Import exceeds the node limit", { key: "pages.error.import-complex", args: { name } });
    stack.at(-1)!.children.push(node);
  };
  const parser = new Parser({
    onopentag(tag, attrs) {
      const node = { tag, attrs, children: [] };
      append(node);
      stack.push(node);
      if (stack.length > MAX_DEPTH) throw pagesErrors.invalid("Import exceeds the nesting limit", { key: "pages.error.import-depth", args: { name } });
    },
    ontext(text) { append({ tag: "", attrs: {}, children: [], text }); },
    onclosetag() { if (stack.length > 1) stack.pop(); },
  }, { decodeEntities: true, lowerCaseTags: true, lowerCaseAttributeNames: true });
  parser.end(html);
  return root;
}

function tableTooLarge(name: string): ActionError {
  return pagesErrors.invalid("Imported table exceeds the cell limit", { key: "pages.error.import-table-size", args: { name, limit: MAX_TABLE_CELLS } });
}

function csvTable(content: string, warnings: Set<string>, name: string): ImportNode {
  const rows: string[][] = [];
  let row: string[] = [];
  let value = "";
  let quoted = false;
  let closed = false;
  let cells = 0;
  const pushCell = () => {
    if (++cells > MAX_TABLE_CELLS) throw tableTooLarge(name);
    row.push(value);
    value = "";
    closed = false;
  };
  const input = content.replace(/^\uFEFF/u, "");
  for (let index = 0; index < input.length; index++) {
    const char = input[index];
    if (quoted) {
      if (char === '"' && input[index + 1] === '"') { value += '"'; index++; }
      else if (char === '"') { quoted = false; closed = true; }
      else value += char;
    } else if (char === ",") pushCell();
    else if (char === "\n" || char === "\r") {
      pushCell();
      rows.push(row);
      row = [];
      if (char === "\r" && input[index + 1] === "\n") index++;
    } else if (char === '"' && value.length === 0 && !closed) quoted = true;
    else if (closed && !/[\t ]/u.test(char)) throw pagesErrors.invalid("Unexpected character after closing CSV quote", { key: "pages.error.csv-after-quote", args: { name } });
    else if (!closed) value += char;
  }
  if (quoted) throw pagesErrors.invalid("Unclosed CSV quote", { key: "pages.error.csv-open-quote", args: { name } });
  if (value || row.length || closed) { pushCell(); rows.push(row); }
  if (!rows.some((entry) => entry.some((cell) => cell.trim()))) throw pagesErrors.invalid("CSV has no nonempty cells", { key: "pages.error.import-no-content", args: { name } });
  const width = Math.max(...rows.map((entry) => entry.length));
  if (width * rows.length > MAX_TABLE_CELLS) throw tableTooLarge(name);
  if (rows.some((entry) => entry.length !== width)) warnings.add(localized("pages.import.warning.csv-uneven-rows", "CSV rows had different column counts; missing cells were padded as empty."));
  return { type: "table", content: rows.map((entry, index) => ({ type: "table_row", content: Array.from({ length: width }, (_, column) => ({
    type: index === 0 ? "table_header" : "table_cell", content: [paragraph(lines(entry[column] || ""))],
  })) })) };
}

function fileTitle(name: string): string {
  let filename = String(name || "").split(/[\\/]/u).at(-1) || "";
  try { filename = decodeURIComponent(filename); } catch { /* Preserve malformed percent escapes literally. */ }
  const format = materialFormatOf(filename)?.document;
  if (format && format !== "archive") filename = filename.slice(0, filename.lastIndexOf("."));
  return filename
    .replace(/[ _-]+(?:[a-f0-9]{32}|[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})$/iu, "").trim();
}
/** Decode labels only; URL validation and link marks always use the original target. */
function displayPath(target: string): string {
  try { return decodeURIComponent(target); } catch { return target; }
}
function paragraph(content: ImportNode[]): ImportNode { return { type: "paragraph", ...(content.length ? { content } : {}) }; }
function lines(text: string): ImportNode[] {
  return text.split(/\r\n?|\n/u).flatMap((line, index) => [...(index ? [{ type: "hard_break" }] : []), ...(line ? [{ type: "text", text: line }] : [])]);
}
function trimInline(nodes: ImportNode[]): ImportNode[] {
  const result = [...nodes];
  while (result[0]?.type === "text") {
    const first = { ...result[0], text: result[0].text!.trimStart() };
    if (first.text) { result[0] = first; break; }
    result.shift();
  }
  while (result.at(-1)?.type === "text") {
    const last = { ...result.at(-1)!, text: result.at(-1)!.text!.trimEnd() };
    if (last.text) { result[result.length - 1] = last; break; }
    result.pop();
  }
  return result;
}
function isRelative(target: string): boolean { return !!target && !/^[a-z][\w+.-]*:/iu.test(target) && !/[\u0000-\u001f\u007f]/u.test(target); }
function isCheckbox(node: HtmlNode): boolean { return (node.tag === "input" && node.attrs.type?.toLowerCase() === "checkbox") || /(?:^|\s)checkbox-(?:on|off)(?:\s|$)/u.test(node.attrs.class || ""); }
function containsBlock(node: HtmlNode): boolean { return node.children.some((child) => BLOCKS.has(child.tag) || containsBlock(child)); }
function htmlText(node: HtmlNode): string { return node.text ?? node.children.filter((child) => child.tag !== "script" && child.tag !== "style").map((child) => child.tag === "br" ? "\n" : htmlText(child)).join(""); }
function find(node: HtmlNode, predicate: (node: HtmlNode) => boolean, skip = new Set<string>()): HtmlNode | undefined {
  if (predicate(node)) return node;
  for (const child of node.children) {
    if (skip.has(child.tag)) continue;
    const found = find(child, predicate, skip);
    if (found) return found;
  }
  return undefined;
}
function flattenParagraphs(node: ImportNode): ImportNode[] {
  if (["paragraph", "heading", "code_block"].includes(node.type)) return [paragraph(node.content || [])];
  if (node.type === "horizontal_rule") return [paragraph([{ type: "text", text: "——" }])];
  return node.content?.flatMap(flattenParagraphs) || [];
}
function hasContent(node: ImportNode): boolean { return !!node.text?.trim() || node.type === "horizontal_rule" || node.type === "image" || !!node.content?.some(hasContent); }

export interface PreparedPagesImportDocument { key: string; name: string; title: string; body: PagesBody; warnings: string[] }
export interface PreparedPagesImport { documents: PreparedPagesImportDocument[]; warnings: string[] }

/** Host owns archive/DOCX parsing; Pages owns editor structure, titles and degradation rules. */
export function preparePagesImport(materials: MaterialDocumentBatch): PreparedPagesImport {
  return { warnings: materials.warnings, documents: materials.documents.map((document, index) => {
    if (document.coverage.truncated) throw pagesErrors.invalid("Extracted document was truncated", {
      key: "pages.error.import-truncated", args: { name: document.name },
    });
    const converted = convertImportContent(document);
    return { key: `document-${index + 1}`, name: document.name, title: converted.title, body: converted.body,
      warnings: [...new Set([...document.coverage.issues, ...converted.warnings])] };
  }) };
}
