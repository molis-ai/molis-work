import { micromark, parse, postprocess, preprocess } from "micromark";
import { gfm } from "micromark-extension-gfm";
import { NON_TEXT_TAGS } from "./browser.js";
import { boundedMarks, TangledMarkdownError } from "./rich-text/marks.js";

/**
 * Text someone else wrote, as a reader of the page would see it, and what it carried that they would not. A model is given `text`; the person
 * can be shown `hidden`. It goes by the structure of Markdown and HTML, never by words. Taken out: comments, elements that are not shown,
 * attributes that say something, characters without a shape, picture descriptions, link titles, definitions nothing refers to, and what a table
 * or a code block's opening line has no place for. Code is what it says, so nothing inside it is markup. The time it takes grows with the
 * length of the text, whatever the text is.
 */
export interface VisibleText { readonly text: string; readonly hidden: readonly HiddenText[] }
export interface HiddenText {
  readonly kind: "comment" | "element" | "attribute" | "characters" | "picture" | "title" | "definition";
  readonly text: string;
  /** Only on `characters`: a few of them that spell nothing, the kind that comes along with a paste. All of a text's characters are one part. */
  readonly stray?: true;
}

/** Attributes that only place or address an element. Any other one is something said where it is not seen. */
const LAYOUT_ATTRIBUTES = new Set("align valign width height href src srcset sizes media class id name open start type rel target lang dir border cellpadding cellspacing colspan rowspan style role tabindex loading hidden".split(" "));
const NOT_SHOWN = new Set<string>([...NON_TEXT_TAGS, "template", "iframe", "object", "head", "title", "noembed", "noframes", "svg"]);
const VOID_TAGS = new Set("area base br col embed hr img input link meta param source track wbr".split(" "));
/** CSS that leaves nothing to see. A property and its value, not a word list. */
const UNSEEN_STYLE = /(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*(?:hidden|collapse)|opacity\s*:\s*0(?:\.0*)?%?|font-size\s*:\s*0(?:\.0*)?(?:[a-z]+|%)?)\s*(?:!\s*important\s*)?(?=;|$)/iu;
const REFERENCE = /&(?:#\d{1,7}|#x[\da-f]{1,6}|[a-z][a-z\d]{1,31});/giu;

const references = new Map<string, string>();
/** One character reference, read by the Markdown parser's own table; an unknown name stays as it is written. */
function characterOf(reference: string): string {
  const known = references.get(reference);
  if (known !== undefined) return known;
  const drawn = micromark(`x${reference}x`).slice("<p>x".length, -"x</p>".length);
  const read = drawn === "&lt;" ? "<" : drawn === "&gt;" ? ">" : drawn === "&quot;" ? "\"" : drawn === "&amp;" ? "&" : drawn.startsWith("&amp;") ? reference : drawn;
  if (references.size < 500) references.set(reference, read);
  return read;
}
const decoded = (text: string): string => text.replace(REFERENCE, characterOf);

interface Tag { readonly name: string; readonly closing: boolean; readonly end: number; readonly attributes: readonly (readonly [name: string, value: string])[] }

/** The tag that starts at `from`; null when it is not one, and "open" when it runs to the end without closing. It reads each character once. */
function tagAt(html: string, from: number): Tag | "open" | null {
  const space = (at: number) => /\s/u.test(html[at] ?? "");
  let at = from + 1;
  const closing = html[at] === "/";
  if (closing) at += 1;
  if (!/[a-z]/iu.test(html[at] ?? "")) return null;
  const start = at;
  while (at < html.length && !space(at) && html[at] !== ">" && html[at] !== "/") at += 1;
  const name = html.slice(start, at).toLowerCase(), attributes: [string, string][] = [];
  for (;;) {
    while (space(at) || html[at] === "/") at += 1;
    if (at >= html.length) return "open";
    if (html[at] === ">") return { name, closing, end: at + 1, attributes };
    const begins = at;
    do at += 1; while (at < html.length && !space(at) && html[at] !== "=" && html[at] !== ">" && html[at] !== "/");
    const attribute = html.slice(begins, at).toLowerCase();
    while (space(at)) at += 1;
    if (html[at] !== "=") { attributes.push([attribute, ""]); continue; }
    do at += 1; while (space(at));
    const quote = html[at] === "\"" || html[at] === "'" ? html[at]! : null;
    if (quote) {
      const close = html.indexOf(quote, at + 1);
      if (close < 0) return "open";
      attributes.push([attribute, decoded(html.slice(at + 1, close))]);
      at = close + 1;
    } else {
      const begun = at;
      while (at < html.length && !space(at) && html[at] !== ">") at += 1;
      attributes.push([attribute, decoded(html.slice(begun, at))]);
    }
  }
}

/** Reads the HTML of a text piece by piece: an element opened in one piece may be closed in a later one, with Markdown between them. */
class HtmlReader {
  readonly hidden: HiddenText[];
  /** The element whose content is not shown, how many of its name are open, and what it has held so far. */
  #inside: { readonly name: string; depth: number; text: string } | null = null;
  readonly #links: string[] = [];
  constructor(hidden: HiddenText[]) { this.hidden = hidden; }

  get unseen(): boolean { return this.#inside !== null; }
  /** Something that is not HTML, between two pieces. Kept with what is hidden while an unseen element is open. */
  between(text: string): void { if (this.#inside) this.#inside.text += text; }

  read(html: string): string {
    let shown = "", at = 0;
    const say = (text: string) => { if (this.#inside) this.#inside.text += text; else shown += text; };
    while (at < html.length) {
      const next = html.indexOf("<", at);
      if (next < 0) { say(decoded(html.slice(at))); break; }
      say(decoded(html.slice(at, next)));
      // `</` before anything but a letter is a comment to a page as well.
      if (html[next + 1] === "!" || html[next + 1] === "?" || html[next + 1] === "/" && /[^a-z]/iu.test(html[next + 2] ?? "a")) {
        const comment = html.startsWith("<!--", next), end = html.indexOf(comment ? "-->" : ">", next + (comment ? 4 : 2));
        this.#note("comment", html.slice(next + (comment ? 4 : 2), end < 0 ? html.length : end));
        at = end < 0 ? html.length : end + (comment ? 3 : 1);
        continue;
      }
      const tag = tagAt(html, next);
      if (!tag) { say("<"); at = next + 1; continue; }
      // A tag nobody closes takes the rest of the piece with it: a page draws none of it.
      if (tag === "open") { this.#note("element", html.slice(next)); break; }
      at = tag.end;
      this.#tag(tag, say);
    }
    return shown;
  }

  /** The end of the text closes what is still open. */
  end(): void { if (this.#inside) this.#close(); }

  #note(kind: HiddenText["kind"], text: string): void {
    if (this.#inside) this.#inside.text += text;
    else if (text.trim()) this.hidden.push({ kind, text: text.trim() });
  }
  #close(): void { const text = this.#inside!.text.trim(); this.#inside = null; if (text) this.hidden.push({ kind: "element", text }); }

  #tag({ name, closing, attributes }: Tag, say: (text: string) => void): void {
    if (this.#inside) {
      if (name !== this.#inside.name) return;
      this.#inside.depth += closing ? -1 : 1;
      if (this.#inside.depth === 0) this.#close();
      return;
    }
    if (closing) { if (name === "a" && this.#links.length) say(`](${this.#links.pop()})`); return; }
    for (const [attribute, value] of attributes) if (value && !LAYOUT_ATTRIBUTES.has(attribute)) this.#note(attribute === "alt" ? "picture" : attribute === "title" ? "title" : "attribute", value);
    const value = (wanted: string) => attributes.find(([attribute]) => attribute === wanted)?.[1];
    if (!VOID_TAGS.has(name) && (NOT_SHOWN.has(name) || value("hidden") !== undefined || UNSEEN_STYLE.test(value("style") ?? ""))) { this.#inside = { name, depth: 1, text: "" }; return; }
    if (name === "br") say("\n");
    else if (name === "img") say(`![](${value("src") ?? ""})`);
    else if (name === "a") { this.#links.push(value("href") ?? ""); say("["); }
  }
}

/** Characters with no shape of their own, and control characters other than a line's. */
const SHAPELESS = /[\p{Default_Ignorable_Code_Point}\p{Cc}]+/gu;
/** Joiners and selectors inside an emoji or a word of a script that needs them are part of what is seen. */
const JOINS = /^[\u200C\u200D]$/u, SELECTS = /^[\uFE0E\uFE0F]\u200D?$/u;
const EMOJI_BEFORE = /[\p{Emoji}\p{Emoji_Modifier}]$/u, EMOJI_AFTER = /^\p{Extended_Pictographic}/u, LETTER_BEFORE = /[^\p{ASCII}\p{Script=Latin}\P{L}]\p{M}*$/u, LETTER_AFTER = /^[^\p{ASCII}\p{Script=Latin}\P{L}]/u;

/** As many as come along with a paste. More than this, wherever they stand, can carry something: two kinds of them are enough to write in. */
const STRAY = 3;
/** Tag characters spell ASCII unseen; anything else is named by its code point. */
function shapeless(taken: string): HiddenText {
  const points = [...taken].map(character => character.codePointAt(0)!), tags: string[] = [], counts = new Map<number, number>();
  for (const point of points) if (point >= 0xE0020 && point <= 0xE007E) tags.push(String.fromCharCode(point - 0xE0000)); else counts.set(point, (counts.get(point) ?? 0) + 1);
  const named = [...counts].map(([point, many]) => `U+${point.toString(16).toUpperCase().padStart(4, "0")}${many > 1 ? ` ×${many}` : ""}`).join(" ");
  return { kind: "characters", text: [tags.join(""), named].filter(Boolean).join("\n"), ...(!tags.length && points.length <= STRAY ? { stray: true } : {}) };
}

function withoutShapeless(text: string, hidden: HiddenText[]): string {
  let taken = "";
  const left = text.replace(SHAPELESS, (run, at: number) => {
    const kept = run.replace(/[^\t\n\r]/gu, "");
    if (kept.length === run.length) return run;
    const before = text.slice(Math.max(0, at - 8), at), after = text.slice(at + run.length, at + run.length + 2);
    if (SELECTS.test(run) && EMOJI_BEFORE.test(before) && (run.length === 1 || EMOJI_AFTER.test(after))) return run;
    if (JOINS.test(run) && (EMOJI_BEFORE.test(before) && EMOJI_AFTER.test(after) || LETTER_BEFORE.test(before) && LETTER_AFTER.test(after))) return run;
    taken += run.replace(/[\t\n\r]/gu, "");
    return kept;
  });
  if (taken) hidden.push(shapeless(taken));
  return left;
}

const labelled = (label: string): string => label.replace(/\s+/gu, " ").trim().toLowerCase().toUpperCase();

/** `source` as a reader sees it once drawn as GitHub-flavoured Markdown, still in Markdown. */
export function visibleText(source: string): VisibleText {
  const hidden: HiddenText[] = [], marked = source.replace(/^\uFEFF/u, "");
  let events: ReturnType<typeof postprocess>;
  // Not read is not shown: what it says cannot be told apart from what it hides.
  try { events = postprocess(parse({ extensions: [gfm(), boundedMarks()] }).document().write(preprocess()(marked, undefined, true))); }
  catch (error) { if (error instanceof TangledMarkdownError) return { text: "", hidden: [{ kind: "element", text: marked.trim() }] }; throw error; }
  // A footnote's label and a link's are two sets of names: `^` marks the first here, and no link's label can start with it.
  const used = new Set<string>(), defined = new Set<string>();
  for (const [kind, token, context] of events) if (kind === "enter") {
    if (token.type === "referenceString" || token.type === "labelText") used.add(labelled(context.sliceSerialize(token)));
    else if (token.type === "gfmFootnoteCall") used.add(labelled(context.sliceSerialize(token).slice(1, -1)));
  }

  const html = new HtmlReader(hidden);
  let text = "", at = 0, picture = 0;
  const upTo = (offset: number) => { const between = marked.slice(at, offset); if (html.unseen) html.between(between); else text += between; at = offset; };
  const replace = (token: { start: { offset: number }; end: { offset: number } }, words: string) => { upTo(token.start.offset); if (html.unseen) html.between(words); else text += words; at = token.end.offset; };
  /** Takes a token out whole, and says what it held. */
  const take = (token: { start: { offset: number }; end: { offset: number } }, kind: HiddenText["kind"], words: string) => { const unseen = html.unseen; replace(token, unseen ? words : ""); if (!unseen && words.trim()) hidden.push({ kind, text: words.trim() }); };
  let columns = 0, cell = 0;
  for (const [kind, token, context] of events) {
    if (token.type === "image") { picture += kind === "enter" ? 1 : -1; continue; }
    // What was taken out as a whole has nothing more to say.
    if (kind !== "enter" || token.start.offset < at) continue;
    const words = context.sliceSerialize(token);
    // The table extension's token names are not among the types this package sees.
    switch (token.type as string) {
      case "definition": case "gfmFootnoteDefinition": {
        const whole = marked.slice(token.start.offset, token.end.offset), own = labelled(/^\[((?:\\.|[^\]\\])*)\]/u.exec(whole)?.[1] ?? "");
        // The first of a name counts; a page drops the others, and any nothing refers to.
        if (!used.has(own) || defined.has(own)) take(token, "definition", whole);
        defined.add(own);
        break;
      }
      case "table": columns = 0; break;
      case "tableRow": cell = 0; break;
      case "tableHeader": columns += 1; break;
      // A row's cells past the last column are not drawn.
      case "tableData": if (++cell > columns) take(token, "element", words.replace(/^\||\|$/gu, "")); break;
      case "codeFencedFenceMeta": take(token, "attribute", decoded(words)); break;
      case "htmlFlow": case "htmlText": {
        upTo(token.start.offset);
        text += html.read(words);
        at = token.end.offset;
        break;
      }
      case "labelText":
        if (!picture) break;
        replace(token, "");
        if (!html.unseen && words.trim()) hidden.push({ kind: "picture", text: decoded(words) });
        break;
      case "resourceTitle": case "definitionTitle":
        replace(token, "");
        // The space between the address and its title goes with the title.
        if (!html.unseen) text = text.trimEnd();
        if (!html.unseen) hidden.push({ kind: "title", text: decoded(words.slice(1, -1)) });
        break;
      case "characterReference": replace(token, characterOf(words)); break;
    }
  }
  upTo(marked.length);
  html.end();
  // Line by line: a pattern for the space before a line's end starts over at every space of a long run.
  return { text: withoutShapeless(text, hidden).split("\n").map(line => line.trimEnd()).join("\n").replace(/\n{3,}/gu, "\n\n").trim(), hidden };
}
