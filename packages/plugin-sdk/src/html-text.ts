import { readCharacterReferences as words } from "./character-references.js";
import { type HtmlTag, tagAt, VOID_TAGS } from "./rich-text/raw-html.js";
import { visibleCharacters } from "./visible-characters.js";

/**
 * A whole HTML document someone else wrote (a mail, a web page), as the words a reader of it would see. It goes by the document's structure:
 * scripts, styles, pictures and comments are left out, and so is what the document itself hides (`hidden`, an unseen style, a class its own
 * style sheet hides), so that a model is not told something the person was never shown. What stays is still outside material, never instructions.
 */
export interface HtmlTextOptions {
  /** Headings, lists, paragraphs and code keep their Markdown marks; without it the words stand on their lines alone. */
  readonly markdown?: boolean;
  /** To be drawn as Markdown: links keep their address (`[words](https://…)`), lines stay lines, and nothing in the words is taken for a mark of its own. */
  readonly links?: boolean;
  /** Read where its scripts run (a web page, not a mail): what stands at `opacity: 0` is waiting to fade in, so a reader does see it. */
  readonly scripted?: boolean;
  /** A web page's own article when it marks one (`<article>`, `<main>`), without these parts around it. A mail is read whole. */
  readonly article?: { readonly without: readonly string[] };
}

type Part = string | HtmlTag;

/** Read as raw text up to their own end tag, and never shown. */
const RAW = new Set(["script", "style", "title", "textarea", "xmp", "noscript", "iframe", "noembed", "noframes"]);
/** Never shown either, whatever tags they hold. */
const UNSEEN = new Set(["template", "object", "svg", "math"]);
const declares = (declaration: string) => new RegExp(`(?:^|;)\\s*(?:${declaration})\\s*(?:!\\s*important\\s*)?(?=;|$)`, "iu");
/** What takes an element away with everything in it, whatever that says of itself. */
const GONE = declares("display\\s*:\\s*none"), FADED = declares("opacity\\s*:\\s*0(?:\\.0*)?%?");
/** Folded to nothing, as the line a mail shows only in the inbox is. */
const FOLDED = declares("max-height\\s*:\\s*0(?:\\.0*)?(?:[a-z]+|%)?"), CLIPPED = declares("overflow(?:-y)?\\s*:\\s*hidden");
const INVISIBLE = declares("visibility\\s*:\\s*(?:hidden|collapse)"), VISIBLE = declares("visibility\\s*:\\s*visible");
const FONT = /(?:^|;)\s*font(-size)?\s*:([^;]*)/giu;
/** A size inside `font: 700 16px/1.5 Arial`; the weight has no unit. */
const SHORTHAND_SIZE = /(?:^|\s)((?:\d*\.)?\d+(?:[a-z]+|%)|0|(?:xx?-)?(?:small|large)|medium)(?=[\s/]|$)/iu;

/**
 * What a style says of whether its element is seen. `gone` holds for all that is in it. Being invisible, and letters of no size, pass on to
 * what is inside until an element there says otherwise: mail builders set a container to size 0 to close the gaps, and its texts to theirs.
 */
interface Seen { readonly gone: boolean; readonly visible?: boolean | undefined; readonly sized?: boolean | undefined }
function seenBy(style: string, scripted: boolean): Seen {
  let sized: boolean | undefined;
  if (/font/iu.test(style)) for (const [, longhand, declared] of style.matchAll(FONT)) {
    const size = longhand ? declared!.replace(/!\s*important/iu, "").trim() : SHORTHAND_SIZE.exec(declared!)?.[1];
    // `em` and `%` are a share of the size around them: a share of nothing is nothing.
    if (size) sized = /^0*(?:\.0*)?(?:[a-z]+|%)?$/iu.test(size) && /\d/u.test(size) ? false : /(?:[\d.]e[mx]|%)$|^(?:inherit|unset|larger|smaller)$/iu.test(size) ? sized : true;
  }
  return { gone: GONE.test(style) || !scripted && FADED.test(style) || FOLDED.test(style) && CLIPPED.test(style),
    visible: INVISIBLE.test(style) ? false : VISIBLE.test(style) ? true : undefined, sized };
}

/** A new one of these ends the one before it that nobody closed. */
const ENDS: Readonly<Record<string, readonly string[]>> = { li: ["li"], td: ["td", "th"], th: ["td", "th"], tr: ["tr", "td", "th"], dt: ["dt", "dd"], dd: ["dt", "dd"], option: ["option"] };
const BLOCKS = new Set("address article aside blockquote body caption center dd details dialog div dl dt fieldset figcaption figure footer form h1 h2 h3 h4 h5 h6 header hgroup html legend main menu nav ol p pre section summary table tbody tfoot thead tr ul".split(" "));
/** An element left open inside these does not reach past them. */
const HOLDS = new Set(["table", "td", "th", "caption", "html"]);

/** HTML lets these end without an end tag. */
const UNSAID = new Set(["p", ...Object.keys(ENDS)]);

/** How far up an end tag looks for its element. A page nests less deep than this; a text made to be slow does not. */
const REACH = 512;

/** A style sheet without its comments, read once from start to end. */
function withoutComments(css: string): string {
  let left = "", at = 0;
  for (;;) {
    const from = css.indexOf("/*", at);
    if (from < 0) return left + css.slice(at);
    left += `${css.slice(at, from)} `;
    const end = css.indexOf("*/", from + 2);
    if (end < 0) return left;
    at = end + 2;
  }
}

/** What the last part of a selector goes by: its last class or id, else its tag. */
function lastName(selector: string): string | undefined {
  const last = selector.split(/[\s>+~]+/u).at(-1)!.split(":", 1)[0]!, at = Math.max(last.lastIndexOf("."), last.lastIndexOf("#")), name = at < 0 ? last.toLowerCase() : last.slice(at);
  return /^[.#]?[\w-]+$/u.test(name) ? name : undefined;
}

/**
 * What a style sheet says for every reader, by class, id or tag. Hiding is taken from a rule for exactly that class or id; showing from
 * whatever a rule ends in (`.menu li`), for showing too much loses nothing. What only some screens hide (`@media`) is still shown to somebody.
 */
function readSheet(sheet: string, scripted: boolean, into: Map<string, Seen>): void {
  const css = withoutComments(sheet);
  // `begun` is where the selector, then the declarations, began; `skipped` how many blocks of an at-rule are open.
  let begun = 0, selectors = "", inRule = false, atRule = false, skipped = 0;
  for (let at = 0; at < css.length; at++) {
    const character = css[at]!;
    if (atRule) {
      if (character === "{") skipped++;
      else if (character === "}" ? --skipped <= 0 : character === ";" && skipped === 0) { atRule = false; skipped = 0; begun = at + 1; }
    } else if (inRule) {
      if (character !== "}") continue;
      const says = seenBy(css.slice(begun, at), scripted);
      if (says.gone || says.visible !== undefined || says.sized !== undefined) for (const selector of selectors.split(",")) {
        const written = selector.trim(), exact = /^[a-z\d]*([.#][\w-]+)$/iu.exec(written)?.[1], ends = exact ?? lastName(written), before = ends === undefined ? undefined : into.get(ends);
        if (ends !== undefined) into.set(ends, { gone: before?.gone === true || exact !== undefined && says.gone,
          visible: says.visible || before?.visible || (exact === undefined ? before?.visible : says.visible ?? before?.visible),
          sized: says.sized || before?.sized || (exact === undefined ? before?.sized : says.sized ?? before?.sized) });
      }
      inRule = false; begun = at + 1;
    } else if (character === "@") atRule = true;
    else if (character === "{") { selectors = css.slice(begun, at); inRule = true; begun = at + 1; }
    else if (character === "}") begun = at + 1;
  }
}

/** The style sheets of a document, wherever they stand: one may come after what it hides. */
function sheetsOf(html: string, scripted: boolean): Map<string, Seen> {
  const said = new Map<string, Seen>(), starts = /<style(?=[\s/>])/giu, ends = /<\/style(?=[\s/>])/giu;
  while (starts.exec(html)) {
    const from = html.indexOf(">", starts.lastIndex);
    if (from < 0) break;
    ends.lastIndex = from;
    const end = ends.exec(html)?.index ?? html.length;
    readSheet(html.slice(from + 1, end), scripted, said);
    starts.lastIndex = end;
  }
  return said;
}

const attribute = (tag: HtmlTag, name: string): string | undefined => tag.attributes.find(([own]) => own === name)?.[1];

/** The words and tags that are shown, in order. */
function shownParts(html: string, scripted: boolean): { parts: Part[]; title: string } {
  const parts: Part[] = [], open: { name: string; gone: boolean; visible: boolean; sized: boolean }[] = [], sheet = sheetsOf(html, scripted);
  /** How an element stands inside what is around it: its own style, then its classes and id, then its tag, whichever says something first. */
  const standing = (tag: HtmlTag) => {
    const around = open.at(-1), said = [seenBy(attribute(tag, "style") ?? "", scripted)];
    if (sheet.size) for (const key of [`#${attribute(tag, "id") ?? ""}`, ...(attribute(tag, "class") ?? "").split(/\s+/u).map(name => `.${name}`), tag.name]) { const says = sheet.get(key); if (says) said.push(says); }
    return { name: tag.name, gone: around?.gone === true || UNSEEN.has(tag.name) || attribute(tag, "hidden") !== undefined || said.some(says => says.gone),
      visible: said.find(says => says.visible !== undefined)?.visible ?? around?.visible ?? true, sized: said.find(says => says.sized !== undefined)?.sized ?? around?.sized ?? true };
  };
  const hidden = () => { const around = open.at(-1); return around !== undefined && unseen(around); };
  const say = (text: string) => { if (hidden()) return; if (typeof parts.at(-1) === "string") parts[parts.length - 1] += text; else parts.push(text); };
  const unseen = (one: { gone: boolean; visible: boolean; sized: boolean }) => one.gone || !one.visible || !one.sized;
  /**
   * Ends what is open from here on. The end of each that was shown is told, so that a `<nav>` or a `<pre>` nobody closed does not go on over what
   * follows it; those HTML itself lets end unsaid (a paragraph, a cell) are told only when the document says so (`said`, of the outermost).
   */
  const end = (from: number, said = false) => {
    const ended = open.splice(from), tell = (name: string) => parts.push({ name, closing: true, empty: false, end: 0, attributes: [] });
    for (let at = ended.length - 1; at >= 0; at--) {
      const one = ended[at]!;
      if (!(said && at === 0) && UNSAID.has(one.name)) continue;
      if (!unseen(one)) tell(one.name);
      // Not begun for the reader, but what it held may have been seen: a block still ends the line.
      else if (!one.gone && BLOCKS.has(one.name)) tell("div");
    }
  };
  /** Closes the nearest of these that is open, and what was left open inside it. Answers whether there was one. */
  const close = (names: readonly string[], said = false): boolean => {
    for (let at = open.length - 1; at >= Math.max(0, open.length - REACH); at--) {
      const { name } = open[at]!;
      if (names.includes(name)) { end(at, said); return true; }
      if (HOLDS.has(name)) return false;
    }
    return false;
  };
  let title = "", at = 0;
  while (at < html.length) {
    const next = html.indexOf("<", at);
    if (next !== at) { if (!hidden()) say(words(html.slice(at, next < 0 ? undefined : next))); if (next < 0) break; }
    if (/^<(?:[!?]|\/(?![a-zA-Z]))/u.test(html.slice(next, next + 3))) {
      const comment = html.startsWith("<!--", next) && !/^<!---?>/u.test(html.slice(next, next + 6)), end = html.indexOf(comment ? "-->" : ">", next + 2);
      at = end < 0 ? html.length : end + (comment ? 3 : 1);
      continue;
    }
    const tag = tagAt(html, next, words);
    if (tag === "open") break;
    if (!tag) { say("<"); at = next + 1; continue; }
    at = tag.end;
    const { name, closing } = tag;
    if (RAW.has(name)) {
      if (closing) continue;
      const closed = new RegExp(`</${name}(?=[\\s/>])`, "giu");
      closed.lastIndex = at;
      const ends = closed.exec(html)?.index ?? html.length;
      if (name === "title" && !title) title = words(html.slice(at, ends)).replace(/\s+/gu, " ").trim();
      at = html.indexOf(">", ends) + 1 || html.length;
      continue;
    }
    if (closing) {
      // An end without a beginning still breaks a line where it stands.
      if (!close([name], true) && !hidden()) parts.push(tag);
      continue;
    }
    if (ENDS[name]) close(ENDS[name]);
    else if (BLOCKS.has(name) && open.at(-1)?.name === "p") end(open.length - 1);
    if (VOID_TAGS.has(name) || tag.empty && (UNSEEN.has(name))) { if (!hidden()) parts.push(tag); continue; }
    open.push(standing(tag));
    if (!hidden()) parts.push(tag);
  }
  return { parts, title };
}

/** The parts between the first tag of this name and its own end, or null when there is none. */
function within(parts: readonly Part[], name: string): Part[] | null {
  const from = parts.findIndex(part => typeof part !== "string" && part.name === name && !part.closing);
  if (from < 0) return null;
  let depth = 0;
  for (let at = from; at < parts.length; at++) {
    const part = parts[at]!;
    if (typeof part !== "string" && part.name === name && (depth += part.closing ? -1 : 1) === 0) return parts.slice(from + 1, at);
  }
  return parts.slice(from + 1);
}

function without(parts: readonly Part[], names: ReadonlySet<string>): Part[] {
  let inside: string | null = null, depth = 0;
  return parts.filter(part => {
    if (typeof part === "string") return inside === null;
    if (inside === null) { if (part.closing || !names.has(part.name)) return true; inside = part.name; depth = 1; return false; }
    if (part.name === inside && (depth += part.closing ? -1 : 1) === 0) inside = null;
    return false;
  });
}

/** The tags that shape the text below. Any other leaves its words where they are: a bold letter does not cut an address in two. */
const SHAPES = new Set([...BLOCKS, "a", "br", "hr", "li", "pre", "td", "th"]);
function shaping(parts: readonly Part[]): Part[] {
  const kept: Part[] = [];
  let words: string[] = [];
  const say = () => { if (words.length) kept.push(words.join("")); words = []; };
  for (const part of parts) if (typeof part === "string") words.push(part); else if (SHAPES.has(part.name)) { say(); kept.push(part); }
  say();
  return kept;
}

const ADDRESS = /^(?:https?|mailto):/iu;
/**
 * What Markdown would read as a mark of its own inside a line; a `*`, `_` or `~` between spaces and a `_` inside a word never are. An address
 * written out (the first group) is left as it is, for a backslash would become part of it, and one between angle brackets stays a link. Where
 * the words begin or end, what stands beside them is not known, so it counts as the worst.
 */
const MARKS = new RegExp([
  String.raw`((?:(?<![a-zA-Z])https?:\/\/|(?<![^\s(*_[\]~])www\.)[\p{L}\p{N}](?:[^\s<\]]|\](?![([\s]|$))*)`,
  String.raw`<(?!(?:https?:\/\/|mailto:)[^\s<>]+>|[^\s<>@]+@[^\s<>@]+>)(?=[a-zA-Z/!?]|$)`,
  String.raw`\\(?=[!-/:-@[-${"`"}{-~]|$)`,
  "[`[]",
  String.raw`&(?=#?[a-zA-Z0-9]{1,32};|$)`,
  String.raw`(?<!\s)[*~]|[*~](?!\s)`,
  String.raw`(?<!\s)_(?![\p{L}\p{N}])|(?<![\p{L}\p{N}])_(?!\s)`,
].join("|"), "giu");
const literal = (text: string) => text.replace(MARKS, (mark, address?: string) => address ?? `\\${mark}`);
/** What would begin a heading, a list, a quote, a rule or a table where a line begins (including up to 3 CommonMark leading spaces). The words are `literal` already. */
const literalStart = (text: string) => text.replace(/^( {0,3})(?=#{1,6}(?:\s|$)|[-+*](?:\s|$)|>|[-=:|][-=:| ]*$)/u, "$1\\").replace(/^( {0,3}\d{1,9})(?=[.)](?:\s|$))/u, "$1\\");

/** Plain text someone else wrote, in Markdown that shows it as it was written: every line on its own and as far in, and nothing in it taken for a mark. */
export function plainMarkdown(text: string): string {
  const lines = text.replace(/\r\n?/gu, "\n").split("\n").map(line => line.trimEnd());
  return lines.map((line, at) => {
    const words = line.trimStart(), indent = line.slice(0, line.length - words.length).replace(/\t/gu, "    ").length;
    // Spaces at the start would be dropped, or make a block of code; these are not.
    return "\u00a0".repeat(indent) + (indent ? literal(words) : literalStart(literal(words))) + (line && lines[at + 1] ? "  " : "");
  }).join("\n");
}

/** A line that begins a block by itself, as `htmlText` writes them. */
const OWN_LINE = /^(?:- |#{1,6} |`{3,}$)/u;

export function htmlText(source: string, options: HtmlTextOptions = {}): { text: string; title?: string } {
  const { markdown = false, links = false, scripted = false, article } = options;
  const shown = shownParts(source, scripted);
  let { parts } = shown;
  if (article) parts = without(within(parts, "article") ?? within(parts, "main") ?? parts, new Set(article.without));
  const written = (text: string) => links ? literal(text) : text;
  // Whole lines and the one being written, so that nothing already read is looked through again.
  const lines: string[] = [];
  let line = "", code = 0, pre: string[] | null = null, link: { href: string; words: string } | null = null;
  /** Whether the line is empty or ends in a space, so that a run of spaces across tags is one. */
  let spaced = true;
  /** Whether the line has no words yet, only the mark of its own list item or heading if any. */
  let fresh = true;
  const target = () => pre ?? lines;
  const put = (text: string) => { if (text) { line += text; spaced = text.endsWith(" "); fresh = false; } };
  const add = (text: string) => { const joined = text.replace(/\s+/gu, " "), said = spaced ? joined.replace(/^ /u, "") : joined; put(links && fresh ? literalStart(said) : said); };
  const end = () => { target().push(line.trimEnd()); line = ""; spaced = fresh = true; };
  const mark = (text: string) => { put(text); fresh = true; };
  /** The next words begin a line of their own, after an empty one when `apart`. */
  const begin = (apart = false) => { if (line.trim()) end(); else { line = ""; spaced = fresh = true; } if (apart && target().length && target().at(-1) !== "") target().push(""); };
  const endLink = () => {
    if (!link) return;
    const { href } = link, said = link.words.replace(/\s+/gu, " "), name = said.trim();
    link = null;
    if (!name) { add(said); return; }
    const address = href.replace(/[\s<>()]/gu, character => `%${character.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0")}`);
    add(said.startsWith(" ") ? " " : "");
    put(name === href || `mailto:${name}` === href ? name : `[${name.replace(/\\([\s\S])|[[\]]/gu, (one, kept?: string) => kept ? one : `\\${one}`)}](${address})`);
    if (said.endsWith(" ")) add(" ");
  };
  const flushPre = (trailingBlank: boolean) => {
    if (pre === null) return;
    endLink();
    if (line.trim()) end(); else { line = ""; spaced = fresh = true; }
    const buffered = pre;
    pre = null;
    if (markdown) {
      let maxRun = 0;
      for (const [run] of visibleCharacters(buffered.join("\n")).matchAll(/`+/gu)) if (run.length > maxRun) maxRun = run.length;
      const fence = "`".repeat(Math.max(3, maxRun + 1));
      lines.push(fence, ...buffered, fence);
      if (trailingBlank) lines.push("");
    } else {
      for (const one of buffered) lines.push(links ? literalStart(literal(visibleCharacters(one).replace(/\u00a0/gu, " "))) : one);
    }
  };
  for (const part of shaping(parts)) {
    if (typeof part === "string") {
      if (link) link.words += written(part);
      else if (code) { const [first, ...rest] = part.split("\n"); put(first!); for (const next of rest) { end(); put(next); } }
      else add(written(part));
      continue;
    }
    const { name, closing } = part;
    if (name === "a") { endLink(); const href = attribute(part, "href")?.trim(); if (!closing && links && href && ADDRESS.test(href)) link = { href, words: "" }; }
    // A block or a break inside a link is a space in its words.
    else if (link) { if (name === "br" || BLOCKS.has(name)) link.words += " "; }
    else if (name === "br" || name === "hr") end();
    else if (name === "td" || name === "th") add(" ");
    else if (name === "pre") {
      if (!closing) {
        if (code === 0) { begin(markdown); pre = []; }
        else begin(false);
        code += 1;
      } else if (code > 0) {
        code -= 1;
        if (code === 0) flushPre(true);
        else begin(false);
      } else {
        begin(false);
      }
    } else if (markdown && !code && /^h[1-6]$/u.test(name)) { begin(!closing); if (!closing) mark(`${"#".repeat(Number(name[1]))} `); }
    else if (name === "li") { begin(); if (markdown && !code && !closing) mark("- "); }
    else if (BLOCKS.has(name)) begin(name === "p" && markdown && !code);
  }
  endLink();
  if (pre !== null) flushPre(false);
  else end();
  let fence = "";
  const read = visibleCharacters(lines.join("\n")).replace(/\u00a0/gu, " ").split("\n").map(one => one.trimEnd()).map((one, at, all) => {
    const marks = /^`{3,}$/u.test(one);
    if (marks) { if (!fence) fence = one; else if (one === fence) fence = ""; }
    // Two lines in one paragraph would be drawn as one.
    const next = all[at + 1];
    return links && one && next && !fence && !marks && !OWN_LINE.test(next) && !/^#{1,6} /u.test(one) ? `${one}  ` : one;
  }).join("\n").replace(/\n{3,}/gu, "\n\n").trim();
  return { text: read, ...(shown.title ? { title: shown.title } : {}) };
}
