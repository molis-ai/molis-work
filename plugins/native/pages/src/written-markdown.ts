import { Marked, type MarkedToken, type Token, type TokenizerObject, type Tokens } from "marked";
import type { Node } from "prosemirror-model";
import { HtmlConverter, type HtmlNode } from "./html-blocks.js";
import { safePagesHref, safePagesImageSrc } from "./schema-attrs.js";
import { pagesSchema } from "./schema.js";

const TABLE_ROW = /^\|.+\|.+\|$/u;
/** One line that already is a heading, list, to-do, quote, table row, fence, divider, picture or card. */
const STRUCTURE: readonly RegExp[] = [
  /^#{1,3}\s+\S/u, /^[-*]\s+\S/u, /^\d+\.\s+\S/u, /^\[(?: ?|x|X)\]\s+\S/u, /^>(?:$|\s)/u, TABLE_ROW,
  /^```[A-Za-z0-9_+#-]*$/u, /^(?:---|\*\*\*|___)$/u, /^!\[[^\]]*\]\([^)\s]+\)$/u, /^\[[^\]]+\]\([^)\s]+\)$/u,
];

/** Whether a text holds Markdown structure. One that does not is plain text, and stays as it was written. */
export const markdownLooksStructured = (text: string): boolean =>
  text.split(/\r?\n/u).some(line => STRUCTURE.some(pattern => pattern.test(line.trim())));

interface BareTasks { readonly type: "bareTasks"; readonly raw: string; readonly items: ReadonlyArray<{ readonly checked: boolean; readonly tokens: Token[] }> }
interface Card { readonly type: "card"; readonly raw: string; readonly title: string; readonly href: string }

const BARE_TASKS = /^(?:(?:[-*+][ \t]+\[\]|\[[ xX]?\])[ \t]+\S[^\n]*(?:\n|$))+/u;
const CARD = /^\[([^\]\n]+)\]\(([^)\s]+)\)[ \t]*(?:\n|$)/u;
/** Where a line `pattern` matches next starts, so a paragraph above it ends there. */
const nextLine = (src: string, pattern: RegExp): number | undefined => {
  for (let at = src.indexOf("\n"); at >= 0; at = src.indexOf("\n", at + 1)) if (pattern.test(src.slice(at + 1))) return at + 1;
  return undefined;
};

/** One tilde is a range ("3~5 days"); only two strike a text through. */
const rangeTilde: TokenizerObject = { del: src => src.startsWith("~~") ? false : undefined };
/** Markdown as a file holds it, for an import. */
export const fileMarkdown = /* @__PURE__ */ new Marked({ gfm: true, tokenizer: rangeTilde });

/**
 * Markdown as people and models write it into a page. Everything that is not Markdown structure stays as written: a tag or a
 * backslash is text, a line break ends a paragraph, and an address Pages does not open keeps its brackets. A to-do needs no bullet, and a link alone on
 * its line is a card, as Pages writes both.
 */
const written = new Marked({
  gfm: true, breaks: true,
  tokenizer: {
    html: () => undefined, tag: () => undefined, def: () => undefined, escape: () => undefined, code: () => undefined, lheading: () => undefined,
    ...rangeTilde,
  },
  extensions: [{
    name: "bareTasks", level: "block",
    start: src => nextLine(src, BARE_TASKS),
    tokenizer(src) {
      // Inside a list item the box belongs to the list's own syntax.
      if (!this.lexer.state.top) return undefined;
      const raw = BARE_TASKS.exec(src)?.[0];
      if (!raw) return undefined;
      const items = raw.trimEnd().split("\n").map(line => {
        const [, mark, text] = /\[([ xX]?)\][ \t]+(.*)$/u.exec(line)!;
        return { checked: mark!.trim() !== "", tokens: this.lexer.inlineTokens(text!.trimEnd(), []) };
      });
      return { type: "bareTasks", raw, items } satisfies BareTasks;
    },
  }, {
    name: "card", level: "block",
    start: src => nextLine(src, CARD),
    tokenizer(src) {
      const found = CARD.exec(src);
      return found && safePagesHref(found[2]) ? { type: "card", raw: found[0], title: found[1]!, href: found[2]! } satisfies Card : undefined;
    },
  }],
});

const text = (value: string): HtmlNode => ({ tag: "", attrs: {}, children: [], text: value });
const node = (tag: string, children: HtmlNode[] = [], attrs: Record<string, string> = {}): HtmlNode => ({ tag, attrs, children });
const nodes = (tokens: readonly Token[] | undefined): HtmlNode[] => (tokens ?? []).flatMap(token => nodeOf(token as MarkedToken | BareTasks | Card));
const cells = (tag: string, row: readonly Tokens.TableCell[]) => node("tr", row.map(cell => node(tag, nodes(cell.tokens))));

/** What a token is on a page, in the tree a file import reads, so one converter makes the blocks of both. */
function nodeOf(token: MarkedToken | BareTasks | Card): HtmlNode[] {
  switch (token.type) {
    case "heading": return [node("h" + token.depth, nodes(token.tokens))];
    case "paragraph": return [node("p", nodes(token.tokens))];
    case "text": return "tokens" in token && token.tokens ? nodes(token.tokens) : [text(token.text)];
    case "strong": case "em": case "del": return [node(token.type, nodes(token.tokens))];
    case "codespan": return [node("code", [text(token.text)])];
    case "link": return [safePagesHref(token.href) ? node("a", nodes(token.tokens), { href: token.href }) : text(token.raw)];
    case "image": return [safePagesImageSrc(token.href) ? node("img", [], { src: token.href, alt: token.text }) : text(token.raw)];
    case "br": case "hr": return [node(token.type)];
    case "blockquote": return [node("blockquote", nodes(token.tokens))];
    case "code": return [node("pre", [text(token.text)], token.lang ? { "data-language": token.lang } : {})];
    case "list": return [node(token.ordered ? "ol" : "ul", token.items.map(item =>
      node("li", nodes(item.tokens), item.task ? { "data-pages-task": "", "data-checked": String(item.checked === true) } : {})), token.ordered ? { start: String(token.start) } : {})];
    case "table": return [node("table", [cells("th", token.header), ...token.rows.map(row => cells("td", row))])];
    case "bareTasks": return [node("ul", token.items.map(item => node("li", nodes(item.tokens), { "data-pages-task": "", "data-checked": String(item.checked) })))];
    case "card": return [node("a", [text(token.title)], { href: token.href, "data-pages-bookmark": "" })];
    case "space": case "checkbox": return [];
    default: return [text(token.raw)];
  }
}

/** The blocks of a text with Markdown structure, by the same converter a file import uses; null for plain text. */
export function blocksFromMarkdown(markdown: string): Node[] | null {
  if (!markdownLooksStructured(markdown)) return null;
  const root = nodes(written.lexer(markdown.replace(/\r\n?/gu, "\n")));
  const blocks = new HtmlConverter(new Set(), "written").blocks(root).map(block => pagesSchema.nodeFromJSON(block));
  for (const block of blocks) block.check();
  return blocks.length ? blocks : null;
}
