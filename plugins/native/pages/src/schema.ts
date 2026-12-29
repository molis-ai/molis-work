import { MarkSpec, Node, NodeSpec, Schema } from "prosemirror-model";
import { heldPictures, pictureAddress } from "./picture-refs.js";
import type { PagesBody } from "./contract.js";
import { EMPTY_PAGES_BODY, bookmarkLabel, calloutIconFor, cardDom, imageAlt, inlineLeafText, readPagesText as localized, safePagesBookmarkTitle, safePagesCalloutIcon, safePagesCalloutTone, safePagesHref, safePagesImageCaption, safePagesImageSrc, safePagesImageWidth, safePagesLanguage, safePagesTone } from "./schema-attrs.js";

const MIN_COLUMN_WIDTH = 80;
const MAX_COLUMN_WIDTH = 640;
const MIN_COLUMN_SHARE = 0.2;
const MAX_COLUMN_SHARE = 8;

/** Relative width of one column in a side-by-side layout. Missing values share the row equally. */
export function safePagesColumnShare(value: unknown): number {
  const raw = typeof value === "number" ? value : Number(String(value ?? "").trim());
  if (!Number.isFinite(raw) || raw <= 0) return 1;
  return Math.max(MIN_COLUMN_SHARE, Math.min(MAX_COLUMN_SHARE, Math.round(raw * 100) / 100));
}

/** Preview and commit both respect each column's bounds and the initial total. */
export function adjustedColumnShares(left: number, right: number, delta: number): [number, number] {
  const total = left + right;
  const min = Math.max(MIN_COLUMN_SHARE, total - MAX_COLUMN_SHARE);
  const max = Math.min(MAX_COLUMN_SHARE, total - MIN_COLUMN_SHARE);
  const share = safePagesColumnShare(Math.max(min, Math.min(max, left + delta)));
  return [share, safePagesColumnShare(total - share)];
}

function columnTracks(node: Node): string {
  const tracks: string[] = [];
  node.forEach((column) => tracks.push(`${safePagesColumnShare(column.attrs.width)}fr`));
  return tracks.join(" ");
}

/** Pixel width for one table column. Zero lets the column share the row. */
export function safePagesColumnWidth(value: unknown): number {
  const raw = typeof value === "number" ? value : Number(String(value ?? "").trim());
  if (!Number.isFinite(raw) || raw <= 0) return 0;
  return Math.max(MIN_COLUMN_WIDTH, Math.min(MAX_COLUMN_WIDTH, Math.round(raw)));
}

function cellDom(tag: "td" | "th", node: Node): [string, Record<string, string>, number] {
  const width = safePagesColumnWidth(node.attrs.colwidth);
  const attrs: Record<string, string> = {};
  if (width) {
    attrs.style = `width: ${width}px`;
    attrs["data-pages-colwidth"] = String(width);
  }
  return [tag, attrs, 0];
}

/** Heading level supported by Pages (h1–h3). Non-integer or out-of-range values clamp safely to 1..3. */
export function safePagesHeadingLevel(value: unknown): 1 | 2 | 3 {
  const raw = typeof value === "number"
    ? value
    : typeof value === "string" && /^\s*[+-]?\d+\s*$/u.test(value)
      ? Number(value)
      : Number.NaN;
  if (!Number.isInteger(raw)) return 1;
  if (raw <= 1) return 1;
  if (raw >= 3) return 3;
  return 2;
}

const pictureOf = (img: Element | null) => safePagesImageSrc(pictureAddress(img));

const NOTE = { note: { default: "" } };

function noted(attrs: NodeSpec["attrs"] = {}): NodeSpec["attrs"] {
  return { ...NOTE, ...attrs };
}

function domAttrs(node: Node, extra: Record<string, string> = {}): Record<string, string> {
  if (node.attrs.note) extra["data-pages-note"] = String(node.attrs.note);
  return extra;
}

const nodes = {
  doc: { content: "block+" } satisfies NodeSpec,
  paragraph: {
    content: "inline*",
    group: "block",
    attrs: noted(),
    parseDOM: [{ tag: "p" }],
    toDOM: (node) => ["p", domAttrs(node), 0],
  } satisfies NodeSpec,
  heading: {
    attrs: noted({
      level: {
        default: 1,
        validate(value: unknown) {
          if (value !== 1 && value !== 2 && value !== 3) {
            throw new RangeError(`Invalid heading level: ${String(value)}`);
          }
        },
      },
    }),
    content: "inline*",
    group: "block",
    defining: true,
    parseDOM: [
      { tag: "h1", attrs: { level: 1 } },
      { tag: "h2", attrs: { level: 2 } },
      { tag: "h3", attrs: { level: 3 } },
    ],
    toDOM: (node) => [`h${safePagesHeadingLevel(node.attrs.level)}`, domAttrs(node), 0],
  } satisfies NodeSpec,
  bullet_list: {
    content: "list_item+",
    group: "block",
    attrs: noted(),
    parseDOM: [{ tag: "ul" }],
    toDOM: (node) => ["ul", domAttrs(node), 0],
  } satisfies NodeSpec,
  ordered_list: {
    attrs: noted({ order: { default: 1 } }),
    content: "list_item+",
    group: "block",
    parseDOM: [{ tag: "ol", getAttrs: (dom) => ({ order: Number((dom as HTMLElement).getAttribute("start") ?? "1") || 1 }) }],
    toDOM: (node) => node.attrs.order === 1 ? ["ol", domAttrs(node), 0] : ["ol", domAttrs(node, { start: String(node.attrs.order) }), 0],
  } satisfies NodeSpec,
  list_item: {
    content: "paragraph block*",
    parseDOM: [{ tag: "li" }],
    toDOM: () => ["li", 0],
    defining: true,
  } satisfies NodeSpec,
  task_list: {
    content: "task_item+",
    group: "block",
    attrs: noted(),
    parseDOM: [{ tag: "ul[data-pages-tasks]", priority: 60 }],
    toDOM: (node) => ["ul", domAttrs(node, { "data-pages-tasks": "1", class: "pages-task-list" }), 0],
  } satisfies NodeSpec,
  task_item: {
    attrs: { checked: { default: false } },
    content: "paragraph block*",
    defining: true,
    parseDOM: [{
      tag: "li[data-pages-task]", priority: 60,
      getAttrs: (dom) => ({ checked: (dom as HTMLElement).getAttribute("data-checked") === "true" }),
    }],
    toDOM: (node) => ["li", {
      "data-pages-task": "1",
      "data-checked": node.attrs.checked ? "true" : "false",
      class: "pages-task-item" + (node.attrs.checked ? " is-checked" : ""),
    }, 0],
  } satisfies NodeSpec,
  callout: {
    attrs: noted({ tone: { default: "cyan" }, icon: { default: "" } }),
    content: "block+",
    group: "block",
    defining: true,
    parseDOM: [{
      tag: "aside[data-pages-callout]",
      getAttrs: (dom) => ({
        tone: (dom as HTMLElement).getAttribute("data-pages-callout") || "cyan",
        icon: safePagesCalloutIcon((dom as HTMLElement).getAttribute("data-pages-icon")),
      }),
    }],
    toDOM: (node) => ["aside", domAttrs(node, {
      "data-pages-callout": safePagesCalloutTone(node.attrs.tone),
      "data-pages-icon": calloutIconFor(node.attrs.icon, node.attrs.tone),
      class: "pages-callout",
    }), 0],
  } satisfies NodeSpec,
  code_block: {
    content: "text*",
    marks: "",
    group: "block",
    code: true,
    defining: true,
    attrs: noted({ language: { default: "" } }),
    parseDOM: [{
      tag: "pre",
      preserveWhitespace: "full",
      getAttrs: (dom) => ({ language: safePagesLanguage((dom as HTMLElement).getAttribute("data-language")) }),
    }],
    toDOM: (node) => ["pre", domAttrs(node, { "data-language": safePagesLanguage(node.attrs.language), class: "pages-code" }), ["code", 0]],
  } satisfies NodeSpec,
  toggle: {
    attrs: noted({ open: { default: true } }),
    content: "paragraph block*",
    group: "block",
    defining: true,
    parseDOM: [{
      tag: "details[data-pages-toggle]",
      getAttrs: (dom) => ({ open: (dom as HTMLElement).hasAttribute("open") }),
    }],
    toDOM: (node) => ["details", domAttrs(node, {
      "data-pages-toggle": "1",
      class: "pages-toggle",
      ...(node.attrs.open ? { open: "open" } : {}),
    }), 0],
  } satisfies NodeSpec,
  blockquote: {
    content: "block+",
    group: "block",
    defining: true,
    attrs: noted(),
    parseDOM: [{ tag: "blockquote" }],
    toDOM: (node) => ["blockquote", domAttrs(node, { class: "pages-quote" }), 0],
  } satisfies NodeSpec,
  horizontal_rule: {
    group: "block",
    attrs: noted(),
    parseDOM: [{ tag: "hr" }],
    toDOM: (node) => ["hr", domAttrs(node, { class: "pages-hr" })],
  } satisfies NodeSpec,
  column: {
    content: "block+",
    isolating: true,
    attrs: { width: { default: 1 } },
    parseDOM: [{
      tag: "div[data-pages-column]",
      getAttrs: (dom) => ({ width: safePagesColumnShare((dom as HTMLElement).getAttribute("data-pages-column-share")) }),
    }],
    toDOM: (node) => ["div", {
      class: "pages-column",
      "data-pages-column": "1",
      "data-pages-column-share": String(safePagesColumnShare(node.attrs.width)),
    }, 0],
  } satisfies NodeSpec,
  column_list: {
    group: "block",
    content: "column column+",
    attrs: noted(),
    parseDOM: [{ tag: "div[data-pages-columns]" }],
    toDOM: (node) => ["div", domAttrs(node, {
      class: "pages-columns",
      "data-pages-columns": "1",
      style: `grid-template-columns: ${columnTracks(node)}`,
    }), 0],
  } satisfies NodeSpec,
  image: {
    group: "block",
    atom: true,
    selectable: true,
    attrs: noted({ src: { default: "" }, alt: { default: "" }, width: { default: 0 }, caption: { default: "" } }),
    parseDOM: [{
      tag: "figure[data-pages-image]",
      priority: 70,
      getAttrs: (dom) => {
        const el = dom as HTMLElement;
        const img = el.querySelector("img");
        const src = pictureOf(img);
        return {
          src,
          alt: img?.getAttribute("alt") || imageAlt(src),
          width: safePagesImageWidth(img?.getAttribute("data-pages-width")),
          caption: safePagesImageCaption(el.querySelector("figcaption")?.textContent),
        };
      },
    }, {
      tag: "img[data-pages-image]",
      priority: 60,
      getAttrs: (dom) => {
        const el = dom as HTMLElement;
        const src = pictureOf(el);
        return {
          src,
          alt: el.getAttribute("alt") || imageAlt(src),
          width: safePagesImageWidth(el.getAttribute("data-pages-width")),
          caption: safePagesImageCaption(el.getAttribute("data-pages-caption")),
        };
      },
    }],
    toDOM: (node) => {
      const src = safePagesImageSrc(node.attrs.src);
      const alt = String(node.attrs.alt || imageAlt(src) || localized("pages.media.image", "Image"));
      const width = safePagesImageWidth(node.attrs.width);
      const caption = safePagesImageCaption(node.attrs.caption);
      const sized: Record<string, string> = { class: "pages-image" };
      if (width) {
        sized.style = `width: ${width}px`;
        sized["data-pages-width"] = String(width);
      }
      if (caption) sized["data-pages-caption"] = caption;
      const media = !src
        ? ["div", domAttrs(node, { ...sized, class: "pages-image is-broken" }), alt] as const
        : ["img", domAttrs(node, { ...sized, ...(src.startsWith("picture:") ? { "data-pages-picture": src, ...(heldPictures.has(src) ? { src: heldPictures.get(src)! } : {}) } : { src }), alt, "data-pages-image": "1" })] as const;
      if (!caption) return media;
      return ["figure", domAttrs(node, { class: "pages-image-frame", "data-pages-image": "1" }), media, ["figcaption", { class: "pages-image-caption" }, caption]];
    },
  } satisfies NodeSpec,
  bookmark: {
    group: "block",
    atom: true,
    selectable: true,
    attrs: noted({ href: { default: "" }, title: { default: "" } }),
    parseDOM: [{
      tag: "a[data-pages-bookmark]",
      priority: 60,
      getAttrs: (dom) => {
        const el = dom as HTMLElement;
        const href = safePagesHref(el.getAttribute("href"));
        return { href, title: safePagesBookmarkTitle(el.querySelector("strong")?.textContent) || bookmarkLabel(href) };
      },
    }],
    toDOM: (node) => {
      const href = safePagesHref(node.attrs.href);
      const title = safePagesBookmarkTitle(node.attrs.title) || bookmarkLabel(href) || localized("pages.media.link", "Link");
      if (!href) return ["div", domAttrs(node, { class: "pages-bookmark" }), title];
      return ["a", domAttrs(node, {
        class: "pages-bookmark",
        href,
        "data-pages-bookmark": "1",
        rel: "noreferrer noopener",
        target: "_blank",
      }), ["strong", title], ["span", href]];
    },
  } satisfies NodeSpec,
  toc: {
    group: "block",
    atom: true,
    selectable: true,
    attrs: noted(),
    parseDOM: [{ tag: "nav[data-pages-toc]" }],
    toDOM: (node) => ["nav", domAttrs(node, { class: "pages-toc", "data-pages-toc": "1" })],
  } satisfies NodeSpec,
  table: {
    content: "table_row+",
    group: "block",
    isolating: true,
    attrs: noted(),
    parseDOM: [{ tag: "table" }],
    toDOM: (node) => ["table", domAttrs(node, { class: "pages-table" }), ["tbody", 0]],
  } satisfies NodeSpec,
  table_row: {
    content: "(table_cell | table_header)+",
    parseDOM: [{ tag: "tr" }],
    toDOM: () => ["tr", 0],
  } satisfies NodeSpec,
  table_cell: {
    content: "paragraph+",
    isolating: true,
    attrs: { colwidth: { default: 0 } },
    parseDOM: [{ tag: "td", getAttrs: (dom) => ({ colwidth: safePagesColumnWidth((dom as HTMLElement).getAttribute("data-pages-colwidth")) }) }],
    toDOM: (node) => cellDom("td", node),
  } satisfies NodeSpec,
  table_header: {
    content: "paragraph+",
    isolating: true,
    attrs: { colwidth: { default: 0 } },
    parseDOM: [{ tag: "th", getAttrs: (dom) => ({ colwidth: safePagesColumnWidth((dom as HTMLElement).getAttribute("data-pages-colwidth")) }) }],
    toDOM: (node) => cellDom("th", node),
  } satisfies NodeSpec,
  page_ref: {
    group: "block",
    atom: true,
    selectable: true,
    attrs: noted({ page_id: { default: "" }, title: { default: "" } }),
    parseDOM: [{
      tag: "article[data-pages-ref]",
      getAttrs: (dom) => ({
        page_id: (dom as HTMLElement).getAttribute("data-pages-ref") || "",
        title: (dom as HTMLElement).getAttribute("data-title") || "",
      }),
    }],
    toDOM: (node) => cardDom(node, domAttrs(node, {
      class: "pages-card pages-card--ref",
      "data-pages-ref": String(node.attrs.page_id),
      "data-title": String(node.attrs.title),
    })),
  } satisfies NodeSpec,
  task_card: {
    group: "block",
    atom: true,
    selectable: true,
    attrs: noted({
      title: { default: "" },
      description: { default: "" },
      status: { default: "todo" },
      due: { default: "" },
    }),
    parseDOM: [{
      tag: "article[data-pages-task-card]",
      getAttrs: (dom) => {
        const el = dom as HTMLElement;
        return {
          title: el.getAttribute("data-title") || "",
          description: el.getAttribute("data-description") || "",
          status: el.getAttribute("data-status") || "todo",
          due: el.getAttribute("data-due") || "",
        };
      },
    }],
    toDOM: (node) => cardDom(node, domAttrs(node, {
      class: "pages-card pages-card--task",
      "data-pages-task-card": "1",
      "data-title": String(node.attrs.title),
      "data-description": String(node.attrs.description),
      "data-status": String(node.attrs.status),
      "data-due": String(node.attrs.due),
    })),
  } satisfies NodeSpec,
  event_card: {
    group: "block",
    atom: true,
    selectable: true,
    attrs: noted({ title: { default: "" }, at: { default: "" } }),
    parseDOM: [{
      tag: "article[data-pages-event]",
      getAttrs: (dom) => ({
        title: (dom as HTMLElement).getAttribute("data-title") || "",
        at: (dom as HTMLElement).getAttribute("data-at") || "",
      }),
    }],
    toDOM: (node) => cardDom(node, domAttrs(node, {
      class: "pages-card pages-card--event",
      "data-pages-event": "1",
      "data-title": String(node.attrs.title),
      "data-at": String(node.attrs.at),
    })),
  } satisfies NodeSpec,
  calendar: {
    group: "block",
    atom: true,
    selectable: true,
    attrs: noted(),
    parseDOM: [{ tag: "div[data-pages-calendar]" }],
    toDOM: (node) => ["div", domAttrs(node, { class: "pages-calendar", "data-pages-calendar": "1" })],
  } satisfies NodeSpec,
  text: { group: "inline" } satisfies NodeSpec,
  hard_break: {
    inline: true,
    group: "inline",
    selectable: false,
    parseDOM: [{ tag: "br" }],
    toDOM: () => ["br"],
  } satisfies NodeSpec,
  page_mention: {
    inline: true,
    group: "inline",
    atom: true,
    selectable: true,
    attrs: { page_id: { default: "" }, title: { default: "" } },
    parseDOM: [{
      tag: "span[data-pages-mention]",
      getAttrs: (dom) => ({
        page_id: (dom as HTMLElement).getAttribute("data-pages-mention") || "",
        title: (dom as HTMLElement).textContent || "",
      }),
    }],
    toDOM: (node) => ["span", {
      class: "pages-mention",
      "data-pages-mention": String(node.attrs.page_id),
    }, String(node.attrs.title || "")],
  } satisfies NodeSpec,
};

const marks = {
  strong: { parseDOM: [{ tag: "strong" }, { tag: "b" }], toDOM: () => ["strong", 0] } satisfies MarkSpec,
  em: { parseDOM: [{ tag: "em" }, { tag: "i" }], toDOM: () => ["em", 0] } satisfies MarkSpec,
  underline: { parseDOM: [{ tag: "u" }], toDOM: () => ["u", 0] } satisfies MarkSpec,
  strike: { parseDOM: [{ tag: "s" }, { tag: "del" }], toDOM: () => ["s", 0] } satisfies MarkSpec,
  code: { code: true, parseDOM: [{ tag: "code" }], toDOM: () => ["code", 0] } satisfies MarkSpec,
  font_color: {
    attrs: { tone: { default: "" } },
    parseDOM: [{
      tag: "span[data-pages-ink]",
      getAttrs: (dom) => ({ tone: safePagesTone((dom as HTMLElement).getAttribute("data-pages-ink")) }),
    }],
    toDOM: (mark) => {
      const tone = safePagesTone(mark.attrs.tone);
      return tone ? ["span", { class: "pages-ink", "data-pages-ink": tone }, 0] : ["span", {}, 0];
    },
  } satisfies MarkSpec,
  highlight: {
    attrs: { tone: { default: "" } },
    parseDOM: [{
      tag: "mark[data-pages-wash]",
      getAttrs: (dom) => ({ tone: safePagesTone((dom as HTMLElement).getAttribute("data-pages-wash")) }),
    }],
    toDOM: (mark) => {
      const tone = safePagesTone(mark.attrs.tone);
      return tone ? ["mark", { class: "pages-wash", "data-pages-wash": tone }, 0] : ["span", {}, 0];
    },
  } satisfies MarkSpec,
  link: {
    attrs: { href: { default: "" } },
    inclusive: false,
    parseDOM: [{
      tag: "a[href]",
      getAttrs: (dom) => ({ href: safePagesHref((dom as HTMLElement).getAttribute("href")) }),
    }],
    toDOM: (mark) => {
      const href = safePagesHref(mark.attrs.href);
      return href
        ? ["a", { class: "pages-link", href, rel: "noreferrer noopener", target: "_blank" }, 0]
        : ["span", { class: "pages-link" }, 0];
    },
  } satisfies MarkSpec,
  comment: {
    attrs: { id: { default: "" }, text: { default: "" } },
    inclusive: false,
    excludes: "",
    parseDOM: [{
      tag: "mark[data-pages-comment]",
      getAttrs: (dom) => ({
        id: (dom as HTMLElement).getAttribute("data-pages-comment") || "",
        text: (dom as HTMLElement).getAttribute("data-comment") || "",
      }),
    }],
    toDOM: (mark) => ["mark", {
      class: "pages-comment",
      "data-pages-comment": String(mark.attrs.id),
      "data-comment": String(mark.attrs.text),
      title: String(mark.attrs.text),
    }, 0],
  } satisfies MarkSpec,
};

/**
 * Every block may carry its identity (`id`) and, on a copy a save kept because two writers changed one block, the block it
 * copies (`copy_of`): a save made on an older read then merges by block instead of replacing the document (roadmap item 75).
 * Values are set on top-level blocks only, by the editor (`editor-block-ids.ts`) and the store (`withBlockIds`). They are not
 * written to the DOM, so Markdown, HTML and the clipboard never carry them, and a pasted block is given a new one.
 */
const BLOCK_IDENTITY = {
  id: { default: null, validate: "string|null" },
  copy_of: { default: null, validate: "string|null" },
} satisfies NodeSpec["attrs"];

function identified<T extends Record<string, NodeSpec>>(specs: T): T {
  return Object.fromEntries(Object.entries(specs).map(([name, spec]) => {
    if (spec.group !== "block") return [name, spec];
    const parseDOM = !spec.attrs?.note ? spec.parseDOM : spec.parseDOM?.map((rule) => ({
      ...rule,
      getAttrs(dom: HTMLElement) {
        const attrs = rule.getAttrs ? rule.getAttrs(dom) : rule.attrs;
        return attrs === false ? false : { ...attrs, note: dom.getAttribute("data-pages-note") ?? "" };
      },
    }));
    return [name, { ...spec, parseDOM, attrs: { ...spec.attrs, ...BLOCK_IDENTITY } }];
  })) as T;
}

export const pagesSchema = new Schema({ nodes: identified(nodes), marks });

/** A node's JSON as Pages writes it: a block's `id` and `copy_of` only when it has them, so an unset identity adds nothing. */
export function pagesNodeJSON(node: Node): Record<string, unknown> {
  return withoutUnsetIdentity(node.toJSON()) as Record<string, unknown>;
}

function withoutUnsetIdentity(json: unknown): unknown {
  if (!json || typeof json !== "object") return json;
  const { attrs, content, ...rest } = json as { attrs?: Record<string, unknown>; content?: unknown };
  const kept = attrs && Object.fromEntries(Object.entries(attrs).filter(([key, value]) => !((key === "id" || key === "copy_of") && value === null)));
  return { ...rest, ...(kept ? { attrs: kept } : {}), ...(Array.isArray(content) ? { content: content.map(withoutUnsetIdentity) } : {}) };
}

/** The side panel and the stored quote use the same marked words. Preserve
 * paragraph boundaries, including empty paragraphs, without copying unmarked text. */
export function pageAnnotations(body: PagesBody): Map<string, { text: string; excerpt: string }> {
  const marks = new Map<string, { text: string; excerpt: string }>();
  const lastBlock = new Map<string, number>();
  let block = 0;
  const visit = (value: unknown): void => {
    if (!value || typeof value !== "object") return;
    const node = value as {
      type: string; text?: string; attrs?: Node["attrs"]; content?: unknown[];
      marks?: Array<{ type: string; attrs?: { id?: string; text?: string } }>;
    };
    if (pagesSchema.nodes[node.type]?.isTextblock) block++;
    for (const mark of node.marks ?? []) if (mark.type === "comment" && mark.attrs?.id) {
      const id = mark.attrs.id;
      const separator = "\n".repeat(block - (lastBlock.get(id) ?? block));
      const words = node.text ?? inlineLeafText(node.type, node.attrs);
      const excerpt = (marks.get(id)?.excerpt ?? "") + separator + words;
      marks.set(id, { text: String(mark.attrs.text ?? ""), excerpt });
      lastBlock.set(id, block);
    }
    node.content?.forEach(visit);
  };
  visit(body);
  return marks;
}

export function emptyDoc(): unknown {
  return pagesNodeJSON(pagesSchema.nodeFromJSON(EMPTY_PAGES_BODY));
}

export function nodeFromUnknown(value: unknown) {
  try {
    return pagesSchema.nodeFromJSON(value ?? EMPTY_PAGES_BODY);
  } catch {
    // Unrecognized blocks stay in storage. The editor checks the original document separately before enabling writes.
    const content = (value as { content?: unknown } | null)?.content;
    if (!Array.isArray(content)) return pagesSchema.nodeFromJSON(EMPTY_PAGES_BODY);
    const blocks = content.map(raw => {
      try {
        const block = pagesSchema.nodeFromJSON(raw);
        block.check();
        if (block.isBlock && pagesSchema.topNodeType.contentMatch.matchType(block.type)) return block;
      } catch { /* Preserve readable text in the read-only projection. */ }
      const text: string[] = [];
      const visit = (part: unknown) => {
        if (!part || typeof part !== "object") return;
        const node = part as { text?: unknown; content?: unknown };
        if (typeof node.text === "string") text.push(node.text);
        if (Array.isArray(node.content)) node.content.forEach(visit);
      };
      visit(raw);
      return pagesSchema.node("paragraph", null, pagesSchema.text("… " + text.join(" ")));
    });
    return blocks.length ? pagesSchema.node("doc", null, blocks) : pagesSchema.nodeFromJSON(EMPTY_PAGES_BODY);
  }
}
