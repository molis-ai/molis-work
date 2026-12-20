import type { UiFrameBlock } from "@molis-ai/molis-work-contracts/platform/ui";
import { BLOCK_TAG_PATTERN, HELD_CR, markdown } from "./rich-text/markdown.js";
import { safeExternalHref } from "./ui/external-href.js";
import { frameReading } from "./rich-text/reading.js";
import { citationHtml, citationOf, type CitationSource } from "./ui/citations.js";
import sanitizeHtml from "sanitize-html";

import { CONTENT_TAGS as ALLOWED_TAGS, NON_TEXT_TAGS } from "./browser.js";

/** Raw intermediate Markdown parser used to build the shared unprivileged frame runtime; callers must sanitize its output. */
export { markdown as parseMarkdown };

/** What a text may cite, and how each cited source is named for a screen reader. */
export interface RichTextOptions {
  /** A link to a line of one of these sources (`citationOf`) is drawn as the words it supports and their marker. */
  readonly citations?: { readonly sources: readonly (CitationSource | null | undefined)[]; readonly label: (citation: { readonly index: number; readonly line: number }) => string };
}

function sanitizeRichHtml(value: string, citations?: RichTextOptions["citations"]): string {
  return sanitizeHtml(value, {
    allowedTags: [...ALLOWED_TAGS],
    allowedAttributes: {
      // `data-mw-cite` comes only from the transform below, which rebuilds every link's attributes: the text cannot write one.
      a: ["href", "title", "target", "rel", "data-mw-cite"],
      // A fenced block keeps the language it names, so it can be coloured; nothing else rides on class.
      code: ["class"],
      details: ["open"],
      th: ["colspan", "rowspan", "align"],
      td: ["colspan", "rowspan", "align"],
    },
    allowedClasses: { code: ["language-*"] },
    allowedSchemes: ["http", "https"],
    allowedSchemesAppliedToAttributes: ["href"],
    allowProtocolRelative: false,
    allowVulnerableTags: false,
    disallowedTagsMode: "discard",
    enforceHtmlBoundary: false,
    nestingLimit: 30,
    nonTextTags: [...NON_TEXT_TAGS],
    parseStyleAttributes: false,
    // Browsers turn a raw CR in HTML into LF; a fenced block's own CR is written as a reference so it survives.
    textFilter: (text, tagName) => tagName === "code" ? text.replaceAll(HELD_CR, "&#13;") : text.replaceAll(HELD_CR, ""),
    transformTags: {
      a: (tagName, attributes) => {
        const cited = citations && citationOf(attributes.href ?? "", citations.sources);
        const href = cited ? null : safeExternalHref(attributes.href);
        const attribs: Record<string, string> = cited ? { "data-mw-cite": `${cited.index}:${cited.line}` } : {
          ...(href ? { href, target: "_blank", rel: "noopener noreferrer" } : {}),
          ...(attributes.title ? { title: attributes.title } : {}),
        };
        return { tagName, attribs };
      },
    },
  });
}

function decodeTextEntities(value: string): string {
  const named: Record<string, string> = {
    amp: "&",
    apos: "'",
    gt: ">",
    lt: "<",
    nbsp: " ",
    quot: '"',
  };
  return value
    .replace(/&#(?:x([0-9a-f]+)|(\d+));/giu, (entity, hexadecimal: string | undefined, decimal: string | undefined) => {
      const codePoint = Number.parseInt(hexadecimal ?? decimal ?? "", hexadecimal ? 16 : 10);
      if (!Number.isSafeInteger(codePoint) || codePoint < 0 || codePoint > 0x10ffff ||
        (codePoint >= 0xd800 && codePoint <= 0xdfff)) return entity;
      return String.fromCodePoint(codePoint);
    })
    .replace(/&(amp|apos|gt|lt|nbsp|quot);/giu, (entity, name: string) => named[name.toLowerCase()] ?? entity);
}

function fallbackPlainParagraph(value: string): string {
  const text = sanitizeHtml(value, {
    allowedTags: [],
    allowedAttributes: {},
    enforceHtmlBoundary: false,
    nonTextTags: [...NON_TEXT_TAGS],
  }).trim();
  return text ? `<p>${text}</p>` : "";
}

/**
 * Render untrusted text (a feed item, a model's answer, a pasted note) as mixed GFM Markdown and allowlisted HTML.
 * The parser is deliberately not a trust boundary; every result is sanitized. Links keep only http(s) and open in a new tab;
 * with `citations`, a link to a line of a listed source becomes the words it supports and their marker (ui/citations.ts).
 * A fenced block's code is kept exactly (tabs, trailing spaces, LF, CRLF and CR), so what is shown and copied is what was written.
 */
export function renderRichText(value: string | null | undefined, options: RichTextOptions = {}): string {
  const source = String(value ?? "");
  if (!source.trim()) return "";
  try {
    const html = sanitizeRichHtml(markdown(source), options.citations);
    const { citations } = options;
    return citations ? html.replace(/<a data-mw-cite="(\d+):(\d+)">([\s\S]*?)<\/a>/g, (_whole, index: string, line: string, claim: string) => {
      const cited = { index: Number(index), line: Number(line) };
      return citationHtml(claim, cited, citations.label(cited));
    }) : html;
  } catch {
    return fallbackPlainParagraph(source);
  }
}

/** Convert Markdown / HTML into compact visible text for list rows and summaries, cut to `maximumLength` characters. */
export function richPlainText(
  value: string | null | undefined,
  maximumLength = 320,
): string {
  const rendered = renderRichText(value);
  if (!rendered) return "";
  const withoutTags = sanitizeHtml(rendered.replace(BLOCK_TAG_PATTERN, " "), {
    allowedTags: [],
    allowedAttributes: {},
    enforceHtmlBoundary: false,
  });
  const normalized = decodeTextEntities(withoutTags).replace(/\s+/gu, " ").trim();
  const characters = Array.from(normalized);
  return characters.length > maximumLength
    ? `${characters.slice(0, Math.max(0, maximumLength - 1)).join("")}…`
    : normalized;
}

export function renderFrameReading(block: UiFrameBlock): string {
  return frameReading(block, renderRichText);
}
