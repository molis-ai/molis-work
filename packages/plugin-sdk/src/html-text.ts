import { type HtmlTag, tagAt } from "./rich-text/raw-html.js";
import { decoded, visibleCharacters, VOID_TAGS } from "./visible-text.js";

/**
 * A whole HTML document someone else wrote (a mail, a web page), as the words a reader of it would see. It goes by the document's structure:
 * scripts, styles, pictures and comments are left out, and so is what the document itself hides (`hidden`, an unseen style, a class its own
 * style sheet hides), so that a model is not told something the person was never shown. What stays is still outside material, never instructions.
 */
export interface HtmlTextOptions {
  /** Headings, lists, paragraphs and code keep their Markdown marks; without it the words stand on their lines alone. */
  readonly markdown?: boolean;
  /** Links keep their address (`[words](https://…)`), and a `<` in the words is written so that Markdown does not read it as a tag. */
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

const NUMBERED = /&#(?:x([\da-f]+)|(\d+));?/giu;
/** Old mail numbers the marks of Windows' own page (`&#146;` is ’), and a browser reads them so. */
const windows = new TextDecoder("windows-1252");
/** Character references as a page reads them: numbers here, since a mail may write every character as one, and names by the shared table. */
const words = (text: string): string => decoded(text.includes("&#") ? text.replace(NUMBERED, (whole: string, hex: string | undefined, decimal: string | undefined) => {
  const point = hex ? parseInt(hex, 16) : Number(decimal);
  if (point >= 0x80 && point <= 0x9f) return windows.decode(Uint8Array.of(point));
  // A number that is no character stays as it was written.
  if (point === 0 || point > 0x10ffff || (point >= 0xd800 && point <= 0xdfff)) return whole;
  // An ampersand made here is only that: it does not begin another reference.
  return point === 0x26 ? "&amp;" : String.fromCodePoint(point);
}) : text);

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
  const hidden = () => { const around = open.at(-1); return around !== undefined && (around.gone || !around.visible || !around.sized); };
  const say = (text: string) => { if (hidden()) return; if (typeof parts.at(-1) === "string") parts[parts.length - 1] += text; else parts.push(text); };
  /** Closes the nearest of these that is open, and what was left open inside it. */
  const close = (names: readonly string[]) => {
    for (let at = open.length - 1; at >= Math.max(0, open.length - REACH); at--) {
      const { name } = open[at]!;
      if (names.includes(name)) { open.length = at; return; }
      if (HOLDS.has(name)) return;
    }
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
      const end = new RegExp(`</${name}(?=[\\s/>])`, "giu");
      end.lastIndex = at;
      const ends = end.exec(html)?.index ?? html.length;
      if (name === "title" && !title) title = words(html.slice(at, ends)).replace(/\s+/gu, " ").trim();
      at = html.indexOf(">", ends) + 1 || html.length;
      continue;
    }
    if (closing) {
      const shown = !hidden();
      close([name]);
      // The end of what was shown; the end of a hidden element is not.
      if (shown) parts.push(tag);
      continue;
    }
    if (ENDS[name]) close(ENDS[name]);
    else if (BLOCKS.has(name) && open.at(-1)?.name === "p") open.pop();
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

const ADDRESS = /^(?:https?|mailto):/iu;

export function htmlText(source: string, options: HtmlTextOptions = {}): { text: string; title?: string } {
  const { markdown = false, links = false, scripted = false, article } = options;
  const shown = shownParts(source, scripted);
  let { parts } = shown;
  if (article) parts = without(within(parts, "article") ?? within(parts, "main") ?? parts, new Set(article.without));
  const written = (text: string) => links ? text.replace(/<(?=[a-zA-Z/!?])/gu, "\\<") : text;
  // Whole lines and the one being written, so that nothing already read is looked through again.
  const lines: string[] = [];
  let line = "", code = 0, link: { href: string; words: string } | null = null;
  /** Whether the line is empty or ends in a space, so that a run of spaces across tags is one. */
  let spaced = true;
  const put = (text: string) => { if (text) { line += text; spaced = text.endsWith(" "); } };
  const add = (text: string) => { const joined = text.replace(/\s+/gu, " "); put(spaced ? joined.replace(/^ /u, "") : joined); };
  const end = () => { lines.push(line.trimEnd()); line = ""; spaced = true; };
  /** The next words begin a line of their own, after an empty one when `apart`. */
  const begin = (apart = false) => { if (line.trim()) end(); else { line = ""; spaced = true; } if (apart && lines.length && lines.at(-1) !== "") lines.push(""); };
  const endLink = () => {
    if (!link) return;
    const { href } = link, said = link.words.replace(/\s+/gu, " "), name = said.trim();
    link = null;
    if (!name) { add(said); return; }
    const address = href.replace(/[\s<>()]/gu, character => `%${character.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0")}`);
    add(said.startsWith(" ") ? " " : "");
    put(name === href || `mailto:${name}` === href ? name : `[${name.replace(/[[\]]/gu, "\\$&")}](${address})`);
    if (said.endsWith(" ")) add(" ");
  };
  for (const part of parts) {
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
      begin(markdown && !closing);
      if (!closing || code > 0) { code += closing ? -1 : 1; if (markdown) { line = "```"; end(); if (closing) lines.push(""); } }
    } else if (markdown && /^h[1-6]$/u.test(name)) { begin(!closing); if (!closing) put(`${"#".repeat(Number(name[1]))} `); }
    else if (name === "li") { begin(); if (markdown && !closing) put("- "); }
    else if (BLOCKS.has(name)) begin(name === "p" && markdown);
  }
  endLink();
  end();
  const read = visibleCharacters(lines.join("\n")).replace(/\u00a0/gu, " ").split("\n").map(one => one.trimEnd()).join("\n").replace(/\n{3,}/gu, "\n\n").trim();
  return { text: read, ...(shown.title ? { title: shown.title } : {}) };
}
