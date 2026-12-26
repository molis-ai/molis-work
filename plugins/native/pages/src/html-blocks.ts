import { carriesPicture } from "./picture-refs.js";
import { imageAlt, readPagesText as localized, safePagesHref, safePagesImageSrc, safePagesLanguage } from "./schema-attrs.js";

export const MAX_TABLE_CELLS = 10_000;
const SKIPPED = new Set(["script", "style", "head", "title", "meta", "link", "base", "template"]);
const BLOCKS = new Set(["p", "div", "article", "section", "main", "header", "footer", "aside", "address", "figure", "figcaption", "h1", "h2", "h3", "h4", "h5", "h6", "ul", "ol", "li", "blockquote", "pre", "hr", "table", "details", "summary", "dl", "dt", "dd"]);
const MEDIA = new Set(["img", "iframe", "embed", "object", "video", "audio", "svg", "canvas"]);
const MARK_ORDER = ["strong", "em", "underline", "strike", "code", "link"];
type ImportMark = { type: string; attrs?: Record<string, string> };
export type ImportNode = { type: string; attrs?: Record<string, string | number | boolean>; text?: string; content?: ImportNode[]; marks?: ImportMark[] };
export type HtmlNode = { tag: string; attrs: Record<string, string>; children: HtmlNode[]; text?: string };
/** Ends an import that is over a limit. Text written into a page has its own bound and gives none. */
export type Refuse = (limit: "nodes" | "depth" | "cells") => never;

/** `import`: a file or a web page. `document`: Markdown an Agent gives for a document. `written`: text typed, pasted or drafted here (`written-markdown.ts`). */
export type PagesImportMode = "import" | "document" | "written";

/** Turns a parsed page into the blocks of a document. What an import had to change is added to `warnings`; `refuse` ends one over a limit. */
export class HtmlConverter {
  constructor(private readonly warnings: Set<string>, private readonly mode: PagesImportMode, private readonly refuse?: Refuse) {}

  /**
   * `pictures`: every picture a document can hold; in a file being imported, only one that came along whole, since importing fetches
   * nothing; none inside a table cell.
   */
  blocks(nodes: HtmlNode[], marks: ImportMark[] = [], pictures: "any" | "whole" | "none" = this.mode === "import" ? "whole" : "any"): ImportNode[] {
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
      if (node.tag === "img" && pictures !== "none") {
        const src = pictures === "any" || carriesPicture(node.attrs.src) ? safePagesImageSrc(node.attrs.src || "") : "";
        if (src) {
          flush();
          result.push({ type: "image", attrs: { src, alt: node.attrs.alt || node.attrs.title || imageAlt(src) } });
          continue;
        }
      }
      if (this.mode === "written") {
        if (node.tag === "br") { flush(); continue; }
        if (node.attrs["data-pages-bookmark"] !== undefined) {
          flush();
          result.push({ type: "bookmark", attrs: { href: safePagesHref(node.attrs.href), title: htmlText(node) } });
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
        result.push(...this.list(node, pictures));
      } else if (node.tag === "pre") {
        const code = node.children.find((child) => child.tag === "code");
        const classLanguage = (code?.attrs.class || node.attrs.class || "").match(/(?:^|\s)(?:language|lang)-([^\s]+)/u)?.[1];
        const originalLanguage = node.attrs["data-language"] || classLanguage || "";
        const language = safePagesLanguage(originalLanguage);
        if (originalLanguage && !language) this.warnings.add(localized("pages.import.warning.unsupported-code-lang", "Some code languages are not supported by the editor; those blocks were kept as plain text."));
        const text = htmlText(node).replace(/\n$/u, "");
        result.push({ type: "code_block", attrs: { language }, ...(text ? { content: [{ type: "text", text }] } : {}) });
      } else if (node.tag === "blockquote") {
        const content = this.blocks(node.children, inherited, pictures);
        if (content.length) result.push({ type: "blockquote", content });
      } else if (node.tag === "hr") {
        result.push({ type: "horizontal_rule" });
      } else if (node.tag === "table") {
        result.push(...this.table(node));
      } else if (node.tag === "p" || node.tag === "summary" || node.tag === "dt" || node.tag === "dd") {
        const content = this.blocks(node.children, inherited, pictures);
        result.push(...(content.length ? content : [paragraph([])]));
      } else {
        if (node.tag === "details") this.warnings.add(localized("pages.import.warning.details-expanded", "Collapsed sections were expanded on import."));
        const content = this.blocks(node.children, inherited, pictures);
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
      const text = this.mode === "written" ? node.text : node.text.replace(/\s+/gu, " ");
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
    if (this.mode !== "import") return safePagesHref(target);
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

  private list(node: HtmlNode, pictures: "any" | "whole" | "none"): ImportNode[] {
    const results: ImportNode[] = [];
    const items = node.children.filter((child) => child.tag === "li");
    let position = Math.max(1, Number.parseInt(node.attrs.start || "1", 10) || 1);
    for (const item of items) {
      const checkbox = find(item, isCheckbox, new Set(["ul", "ol"]));
      const isTask = !!checkbox || item.attrs["data-pages-task"] !== undefined;
      const type = isTask ? "task_list" : node.tag === "ol" ? "ordered_list" : "bullet_list";
      const content = this.blocks(item.children, [], pictures);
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
        const blocks = this.blocks(cell.children, [], "none");
        if (blocks.some((block) => block.type !== "paragraph")) this.warnings.add(localized("pages.import.warning.cell-blocks-flattened", "Lists, headings, or nested tables inside table cells were converted to paragraphs. Text and links were kept."));
        return { type: cell.tag === "th" ? "table_header" : "table_cell", content: blocks.length ? blocks.flatMap(flattenParagraphs) : [paragraph([])] };
      }) };
    }).filter((row) => row.content!.length > 0);
    if (content.length) {
      const width = Math.max(...content.map((row) => row.content!.length));
      if (width * content.length > MAX_TABLE_CELLS) this.refuse?.("cells");
      for (const row of content) while (row.content!.length < width) row.content!.push({ type: "table_cell", content: [paragraph([])] });
      results.push({ type: "table", content });
    }
    return results;
  }
}

/** Decode labels only; URL validation and link marks always use the original target. */
function displayPath(target: string): string {
  try { return decodeURIComponent(target); } catch { return target; }
}
export function paragraph(content: ImportNode[]): ImportNode { return { type: "paragraph", ...(content.length ? { content } : {}) }; }
export function lines(text: string): ImportNode[] {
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
export function htmlText(node: HtmlNode): string { return node.text ?? node.children.filter((child) => child.tag !== "script" && child.tag !== "style").map((child) => child.tag === "br" ? "\n" : htmlText(child)).join(""); }
export function find(node: HtmlNode, predicate: (node: HtmlNode) => boolean, skip = new Set<string>()): HtmlNode | undefined {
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
export function hasContent(node: ImportNode): boolean { return !!node.text?.trim() || node.type === "horizontal_rule" || node.type === "image" || !!node.content?.some(hasContent); }
