import { compile } from "micromark";
import { gfm, gfmHtml } from "micromark-extension-gfm";
import { BLOCK_TAG_PATTERN, HELD_CR, frameReading } from "./rich-text/reading.js";
import { parseEvents, TangledMarkdownError, type MarkdownEvents } from "./rich-text/parse.js";
import { settledHtml } from "./rich-text/raw-html.js";
import type { UiFrameBlock } from "@molis-ai/molis-work-contracts/platform/ui";
import { escapeHtml, mailHref, safeExternalHref } from "./ui/html.js";
import { citationHtml, citationOf, citedPositionsBy, type CitationSource } from "./ui/citations.js";
import sanitizeHtml from "sanitize-html";
import { CONTENT_TAGS as ALLOWED_TAGS, NON_TEXT_TAGS } from "./browser.js";

const LEADING_INVISIBLE_PATTERN = /^[\u200B\u200C\u200D\u200E\u200F\uFEFF]+/u;

type Event = MarkdownEvents[number];

type Token = Event[1];

type HtmlExtension = NonNullable<NonNullable<Parameters<typeof compile>[0]>["htmlExtensions"]>[number];

/** GFM as before, without footnotes (Marked never read them). */
const SYNTAX = [gfm(), { disable: { null: ["gfmFootnoteDefinition", "gfmFootnoteCall", "gfmPotentialFootnoteCall"] } }];
type SyntaxExtension = Parameters<typeof parseEvents>[1][number];
type Tokenizer = (effects: { enter(type: string): void; exit(type: string): void; consume(code: number | null): void }, ok: State, nok: State) => State;
type State = (code: number | null) => State | undefined;
const construct = (tokenize: Tokenizer) => ({ tokenize });
const OPEN = 91, CLOSE = 93, MARK = 33;
/** The bar inside `[[target|words]]` rides through the parser as this noncharacter: a table would end its cell there. */
const HELD_BAR = "\uFDD0";

/** `[[target]]`, `[[target|words]]` and the embed `![[target]]`, on one line. */
const wikiLink = construct((effects, ok, nok) => {
  let filled = false;
  const inside: State = code => {
    if (code === null || code < -2 || code === OPEN || code === CLOSE && !filled) return nok(code);
    effects.consume(code);
    if (code === CLOSE) return end => { if (end !== CLOSE) return nok(end); effects.consume(end); effects.exit("wikiLink"); return ok; };
    filled = true;
    return inside;
  };
  const second: State = code => { if (code !== OPEN) return nok(code); effects.consume(code); return inside; };
  const first: State = code => { if (code !== OPEN) return nok(code); effects.consume(code); return second; };
  return code => { effects.enter("wikiLink"); if (code === OPEN) return first(code); effects.consume(code); return first; };
});
const WIKI_LINK = { text: { [OPEN]: wikiLink, [MARK]: wikiLink } } as unknown as SyntaxExtension;
const WIKI_HTML = { exit: { wikiLink(this: Compiling, token: Token) {
  const [target, words] = this.sliceSerialize(token).replace(/^!?\[\[|\]\]$/g, "").split(/\\?\uFDD0/u);
  this.tag(`<a href="${this.encode(target!)}">`); this.raw(this.encode(words || target!)); this.tag("</a>");
} } } as unknown as HtmlExtension;
type Compiling = { sliceSerialize(token: Token): string; encode(value: string): string; tag(html: string): void; raw(html: string): void };

/**
 * A page that draws its links gets a picture as a link to it, under its words. Links do not nest: a picture or a wiki link inside another
 * link leaves only what it says.
 */
function picturesAsLinks(events: readonly Event[]): void {
  const open: { token: { type: string }; holds: boolean }[] = [];
  for (const [kind, event] of events) {
    const token = event as { type: string };
    if (token.type === "wikiLink" && open.length) token.type = "data";
    if (token.type !== "link" && token.type !== "image") continue;
    if (kind === "enter") { open.push({ token, holds: false }); continue; }
    const { holds } = open.pop()!, outer = open.at(-1);
    if (outer) outer.holds = true;
    else if (!holds) token.type = "link";
  }
}

/** Nothing is read as HTML or as the address of another line's `[words]`: a person's `<your name>` or `[1]: see below` is what they typed (`RichTextOptions.as_written`). */
const AS_WRITTEN = { disable: { null: ["htmlFlow", "htmlText", "definition"] } };
const NO_PICTURES = { disable: { null: ["labelStartImage"] } };

/**
 * The code a fenced block holds, exactly as written: each line's own text and line ending, without the container prefixes and fence
 * indentation the parser took. The line ending right after the opening fence is structure, and so is one before a closing fence or
 * before the container that ends an open block; an open block that runs to the end keeps the last real line ending, even one the
 * parser left outside its token.
 */
function fencedSources(events: readonly Event[], source: string): Map<Token, string> {
  const found = new Map<Token, string>();
  let open: { token: Token; fences: number; parts: string[]; endings: boolean[]; separated: boolean; depth: number } | null = null;
  for (const [kind, token, context] of events) {
    if (token.type === "codeFenced") {
      if (kind === "enter") { open = { token, fences: 0, parts: [], endings: [], separated: false, depth: 0 }; continue; }
      if (!open) continue;
      const { parts, endings } = open;
      if (open.fences >= 2) { if (endings.at(-1)) { parts.pop(); endings.pop(); } }
      else {
        const rest = source.slice(token.end.offset);
        if (/^(?:\r\n|\r|\n)?$/u.test(rest)) { if (open.separated && rest) parts.push(rest); }
        else if (endings.at(-1) && !/^[\r\n]/u.test(rest)) parts.pop();
      }
      found.set(token, parts.join(""));
      open = null;
      continue;
    }
    if (!open) continue;
    // Only the block's own children count: a fence's info string or a container prefix inside it is not code.
    if (kind === "enter") open.depth += 1; else { open.depth -= 1; continue; }
    if (open.depth !== 1) continue;
    if (token.type === "codeFencedFence") open.fences += 1;
    else if (token.type === "lineEnding") {
      if (!open.separated) { open.separated = true; continue; }
      open.parts.push(context.sliceSerialize(token)); open.endings.push(true);
    } else if (token.type === "codeFlowValue") { open.parts.push(context.sliceSerialize(token)); open.endings.push(false); }
  }
  return found;
}

/** Fenced blocks are drawn from `fencedSources`; raw HTML is left whole for the sanitizer to judge (no GFM tag filter). */
function richHtml(sources: Map<Token, string>): HtmlExtension {
  return {
    enter: {
      codeFenced() { this.lineEndingIfNeeded(); this.tag("<pre><code"); this.setData("fencesCount", 0); this.buffer(); },
    },
    exit: {
      codeFenced(token) {
        const drawn = this.resume(), language = drawn.slice(0, drawn.indexOf(">") + 1);
        this.tag(language);
        // A lone CR is drawn as a space by browsers; a <br> after it shows the line it ends and adds nothing to the text.
        this.raw(this.encode(sources.get(token) ?? "").replace(/\r(?!\n)/gu, HELD_CR + "<br>").replace(/\r/gu, HELD_CR));
        this.tag("</code></pre>");
        this.setData("flowCodeSeenData"); this.setData("fencesCount"); this.setData("slurpOneLineEnding");
      },
      htmlFlowData(token) { this.raw(this.encode(this.sliceSerialize(token))); },
      htmlTextData(token) { this.raw(this.encode(this.sliceSerialize(token))); },
    },
  };
}

/**
 * A task's box is written as a character. GFM's own `<input>` would be dropped by the sanitizer together with what it says, and a
 * control in read text takes presses that do nothing.
 */
const box = (mark: string): NonNullable<HtmlExtension["exit"]>["codeFenced"] => function () { this.raw(mark); };
const TASK_BOXES = {
  enter: { taskListCheck: box("") },
  exit: { taskListCheck: box(""), taskListCheckValueChecked: box("☑"), taskListCheckValueUnchecked: box("☐") },
} as HtmlExtension;

/** Intermediate parser output only. Each target applies its own content sanitizer. */
function markdown(value: string, { as_written, links }: { as_written?: boolean; links?: boolean } = {}): string {
  const text = value.replace(LEADING_INVISIBLE_PATTERN, "");
  if (!text.trim()) return "";
  const source = links ? text.replace(/\[\[[^[\]\n]+\]\]/g, link => link.replaceAll("|", HELD_BAR)) : text;
  const extensions = [...SYNTAX, ...(as_written ? [AS_WRITTEN, ...(links ? [] : [NO_PICTURES])] : []), ...(links ? [WIKI_LINK] : [])];
  const events = parseEvents(source, extensions);
  if (links) picturesAsLinks(events);
  const html = compile({ allowDangerousHtml: true, allowDangerousProtocol: links, htmlExtensions: [gfmHtml(), TASK_BOXES, WIKI_HTML, richHtml(fencedSources(events, source))] })(events);
  const whole = links ? html.replace(/<img src="[^"]*" alt="([^"]*)"[^>]*>/g, "$1").replaceAll(HELD_BAR, "|") : html;
  return events.some(([, token]) => (token.type as string) === "htmlFlow" || (token.type as string) === "htmlText") ? settledHtml(whole) : whole;
}

/** Raw intermediate Markdown parser used to build the shared unprivileged frame runtime; callers must sanitize its output. */
export { markdown as parseMarkdown };

/** What a text may cite, and how each cited source is named for a screen reader. */
export interface RichTextOptions {
  /** The person's own words (a note): angle brackets and pictures stay as they typed them, and a mail address can be a link. */
  readonly as_written?: boolean;
  /**
   * Draws the text's links, for a page that knows where they lead: a Markdown link or picture, an address written out and `[[target]]`
   * or `[[target|words]]`, which only then are links. `target` is what the text says, unchecked; `words` is cleaned HTML. The answer goes in as it is.
   */
  readonly link?: (target: string, words: string) => string;
  /** A link to a line of one of these sources (`citationOf`) is drawn as the words it supports and their marker. */
  readonly citations?: { readonly sources: readonly (CitationSource | null | undefined)[]; readonly label: (citation: { readonly index: number; readonly line: number }) => string };
}

function sanitizeRichHtml(value: string, { citations, as_written, link }: RichTextOptions): string {
  return sanitizeHtml(value, {
    allowedTags: [...ALLOWED_TAGS],
    allowedAttributes: {
      // The `data-mw-` marks come only from the transform below, which rebuilds every link's attributes: the text cannot write one.
      a: ["href", "title", "target", "rel", "data-mw-cite", "data-mw-link"],
      // A fenced block keeps the language it names, so it can be coloured; nothing else rides on class.
      code: ["class"],
      details: ["open"],
      ol: ["start"],
      th: ["colspan", "rowspan", "align"],
      td: ["colspan", "rowspan", "align"],
    },
    allowedClasses: { code: ["language-*"] },
    allowedSchemes: ["http", "https", ...(as_written ? ["mailto"] : [])],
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
        if (link && !cited) return { tagName, attribs: { "data-mw-link": attributes.href ?? "" } };
        const href = cited ? null : safeExternalHref(attributes.href) ?? (as_written ? mailHref(attributes.href) : null);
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
    const { citations, link } = options, cleaned = sanitizeRichHtml(markdown(source, { as_written: options.as_written, links: Boolean(link) }), options);
    const html = link ? cleaned.replace(/<a data-mw-link(?:="([^"]*)")?>([\s\S]*?)<\/a>/g, (_whole, target: string | undefined, words: string) => link(decodeTextEntities(target ?? ""), words)) : cleaned;
    return citations ? html.replace(/<a data-mw-cite="(\d+):(\d+)">([\s\S]*?)<\/a>/g, (_whole, index: string, line: string, claim: string) => {
      const cited = { index: Number(index), line: Number(line) };
      return citationHtml(claim, cited, citations.label(cited));
    }) : html;
  } catch (error) {
    // Not read at all, it is shown as it is written, as a page shows it (`browser/rich-text.ts`).
    if (error instanceof TangledMarkdownError) return `<p>${escapeHtml(source)}</p>`;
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

/** Which of `sources` these replies cite, by position: exactly the links `renderRichText` draws as markers. */
export const citedPositions = citedPositionsBy(renderRichText);
