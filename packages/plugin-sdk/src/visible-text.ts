import { gfm, micromark } from "./parsers/markdown.js";
import { CONTENT_TAGS, NON_TEXT_TAGS } from "./browser.js";
import { parseEvents, TangledMarkdownError, type MarkdownEvents } from "./rich-text/parse.js";
import { tagAt, VOID_TAGS, type HtmlTag } from "./rich-text/raw-html.js";
import { withoutShapeless } from "./visible-characters.js";

export { visibleCharacters } from "./visible-characters.js";

/**
 * Text someone else wrote, as a reader of the page would see it, and what it carried that they would not. A model is given `text`; the person
 * can be shown `hidden`. It goes by the structure of Markdown and HTML, never by words. Taken out: comments, elements that are not shown,
 * attributes that say something, characters without a shape, picture descriptions, link titles, definitions nothing refers to, and what a table
 * or a code block's opening line has no place for. Code is what it says, so nothing inside it is markup. A text made so that reading it takes
 * far more work than its length explains is not read: all of it is `hidden`.
 */
export interface VisibleText { readonly text: string; readonly hidden: readonly HiddenText[] }
export interface HiddenText {
  readonly kind: "comment" | "element" | "attribute" | "characters" | "picture" | "title" | "definition";
  readonly text: string;
  /** Only on `characters`: a few of them that spell nothing, the kind that comes along with a paste. All of a text's characters are one part. */
  readonly stray?: true;
}

const REL_TOKENS = new Set(["noopener", "noreferrer", "nofollow", "ugc"]);
const NOT_SHOWN = new Set<string>([...NON_TEXT_TAGS, "template", "iframe", "object", "head", "title", "noembed", "noframes", "svg"]);
/** Standard HTML tags GitHub or a browser recognises as structure rather than stripped unknown markup. */
const KNOWN_HTML_TAGS = new Set<string>([
  ...CONTENT_TAGS, ...VOID_TAGS, ...NOT_SHOWN,
  "b", "i", "s", "u", "ins", "strike", "small", "big", "tt", "samp", "var", "mark", "q", "cite", "dfn", "abbr",
  "ruby", "rp", "rt", "bdi", "bdo", "span", "div", "section", "header", "footer", "nav", "main", "aside", "article",
  "figure", "figcaption", "dl", "dt", "dd", "picture", "caption", "colgroup", "tfoot", "center", "font", "nobr",
]);
// One-way security floor (decision 90): a fenced block's info string is never drawn on GitHub, only used for syntax highlighting.
// Only known short language tags pass through unseen; any other info string is stripped and reported as a hidden attribute.
const FENCE_LANGUAGES = new Set((
  "abap ada agda apache applescript asciidoc asm astro awk bash bat batch bazel bicep bzl c c# c++ caddy cairo cc cfg cjs clj clojure cljs cmake cmd cobol coffee coffeescript conf console coq cpp cr crystal cs csharp css csv cts cu cuda cue cxx cypher cython d dart diff docker dockerfile dot dotenv ebnf edn ejs elixir elm env erl erlang ex exs f# fish fortran fs fsharp fstar gcode gdscript geojson gherkin gitattributes gitconfig gitignore gleam glsl gnuplot go golang gql gradle graphql groovy h haml handlebars haskell hbs hcl hex hlsl hpp hs htm html http https haxe hx idris ini java javascript jinja jinja2 jl jq js json json5 jsonc jsonl jsonnet jsp jsx julia just kdl kotlin kt kts latex lean less liquid lisp llvm log lua make makefile markdown math matlab md mdx mermaid meson metal mjs ml mojo mts mustache mysql nasm ndjson nginx nim nix nroff objc objective-c objective-c++ ocaml octave odin opencl openscad org pascal patch perl pgsql php pl plain plaintext plist plsql pony postgres postgresql powershell prisma prolog properties proto protobuf ps1 pug puppet purescript purs pwsh py pycon pyi python python3 r racket razor rb reg regex regexp res rescript rkt ron rs rst ruby rust sass scala scheme scss sed sh shell slim smalltalk smarty smt smt2 sol solidity sparql sql sqlite starlark stata stl suggestion sv svelte svg swift systemverilog tcl tex text tf terraform thrift tla toml topojson ts tsql tsv tsx ttl turtle twig txt typescript vala vb vba vbnet verilog vhdl vim vue vyper wasm wat wgsl xml xslt yaml yml yul zig zsh"
).split(" "));
/** Attributes that only place or address an element, restricted to their layout grammar. Any other one is hidden text. */
function isLayoutAttribute(tag: string, attribute: string, value: string): boolean {
  const trimmed = value.trim();
  switch (attribute) {
    case "align": return /^(?:left|center|right|justify)$/iu.test(trimmed);
    case "valign": return /^(?:top|middle|bottom|baseline)$/iu.test(trimmed);
    case "dir": return /^(?:ltr|rtl|auto)$/iu.test(trimmed);
    case "width": case "height": case "border": case "cellpadding": case "cellspacing": case "colspan": case "rowspan": case "start":
      return /^\d+(?:%|px)?$/iu.test(trimmed);
    case "open": return trimmed === "" || /^open$/iu.test(trimmed);
    case "hidden": return trimmed === "" || /^(?:hidden|until-found)$/iu.test(trimmed);
    case "loading": return tag === "img" && /^(?:lazy|eager)$/iu.test(trimmed);
    case "type": return tag === "ol" && /^[1aAiI]$/u.test(trimmed) || tag === "input" && /^checkbox$/iu.test(trimmed);
    case "target": return tag === "a" && /^_(?:blank|self|parent|top)$/iu.test(trimmed);
    case "rel": return tag === "a" && trimmed.length > 0 && trimmed.split(/\s+/u).every(token => REL_TOKENS.has(token.toLowerCase()));
    case "href": return tag === "a" && (!/^[a-z][a-z\d+.-]*:/iu.test(trimmed) || /^(?:https?:|mailto:)/iu.test(trimmed));
    case "src": return tag === "img" && (!/^[a-z][a-z\d+.-]*:/iu.test(trimmed) || /^https?:/iu.test(trimmed));
    default: return false;
  }
}
/** CSS without its comments, plus any non-empty comment bodies so they are never hidden inside `style`. */
function cssWithoutComments(css: string): { readonly css: string; readonly comments: readonly string[] } {
  let left = "", at = 0;
  const comments: string[] = [];
  for (;;) {
    const from = css.indexOf("/*", at);
    if (from < 0) return { css: left + css.slice(at), comments };
    left += `${css.slice(at, from)} `;
    const end = css.indexOf("*/", from + 2);
    const body = (end < 0 ? css.slice(from + 2) : css.slice(from + 2, end)).trim();
    if (body) comments.push(body);
    if (end < 0) return { css: left, comments };
    at = end + 2;
  }
}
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

/** Reads the HTML of a text piece by piece: an element opened in one piece may be closed in a later one, with Markdown between them. */
class HtmlReader {
  readonly hidden: HiddenText[];
  /** The element whose content is not shown, how many of its name are open, and what it has held so far. */
  #inside: { readonly name: string; depth: number; text: string; fallback: string } | null = null;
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
      if (html[next + 1] === "!" || html[next + 1] === "?" || html[next + 1] === "/" && /[^a-zA-Z]/u.test(html[next + 2] ?? "a")) {
        const comment = html.startsWith("<!--", next), end = html.indexOf(comment ? "-->" : ">", next + (comment ? 4 : 2));
        this.#note("comment", html.slice(next + (comment ? 4 : 2), end < 0 ? html.length : end));
        at = end < 0 ? html.length : end + (comment ? 3 : 1);
        continue;
      }
      const tag = tagAt(html, next, decoded);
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
  #close(): void { const text = this.#inside!.text.trim() || this.#inside!.fallback.trim(); this.#inside = null; if (text) this.hidden.push({ kind: "element", text }); }

  #tag({ name, closing, attributes }: HtmlTag, say: (text: string) => void): void {
    if (this.#inside) {
      if (name === this.#inside.name) {
        this.#inside.depth += closing ? -1 : 1;
        if (this.#inside.depth === 0) { this.#close(); return; }
      }
      for (const [attribute, val] of attributes) {
        if (val.trim()) this.#inside.fallback += (this.#inside.fallback ? " " : "") + val.trim();
        else if (!isLayoutAttribute(name, attribute, val)) this.#inside.fallback += (this.#inside.fallback ? " " : "") + attribute;
      }
      return;
    }
    if (closing) {
      if (!KNOWN_HTML_TAGS.has(name)) this.#note("element", `</${name}>`);
      for (const [attribute, val] of attributes) this.#note("attribute", val || attribute);
      if (name === "a" && this.#links.length) say(`](${this.#links.pop()})`);
      return;
    }
    const value = (wanted: string) => attributes.find(([attribute]) => attribute === wanted)?.[1];
    const styles = attributes.filter(([attribute]) => attribute === "style").map(([, val]) => ({ raw: val, ...cssWithoutComments(val) }));
    const unseenStyle = !VOID_TAGS.has(name) && styles.some(entry => UNSEEN_STYLE.test(entry.css));
    if (!KNOWN_HTML_TAGS.has(name)) this.#note("element", `<${name}>`);
    let styleIndex = 0;
    for (const [attribute, val] of attributes) {
      if (attribute === "style") {
        const entry = styles[styleIndex++]!;
        if (unseenStyle && UNSEEN_STYLE.test(entry.css)) {
          for (const comment of entry.comments) this.#note("comment", comment);
        } else if (val.trim()) {
          this.#note("attribute", val);
        }
        continue;
      }
      if (isLayoutAttribute(name, attribute, val)) continue;
      if (attribute === "alt" || attribute === "title") { if (val) this.#note(attribute === "alt" ? "picture" : "title", val); }
      else this.#note("attribute", val || attribute);
    }
    if (!VOID_TAGS.has(name) && (NOT_SHOWN.has(name) || value("hidden") !== undefined || unseenStyle)) {
      const hiding = styles.filter(entry => UNSEEN_STYLE.test(entry.css)).map(entry => entry.raw.trim()).filter(Boolean).join("; ");
      this.#inside = { name, depth: 1, text: "", fallback: hiding };
      return;
    }
    if (name === "br") say("\n");
    else if (name === "img") { const src = value("src") ?? ""; say(`![](${isLayoutAttribute("img", "src", src) ? src : ""})`); }
    else if (name === "a") {
      const href = value("href") ?? "";
      if (isLayoutAttribute("a", "href", href)) { this.#links.push(href); say("["); }
    }
  }
}

const labelled = (label: string): string => label.replace(/\s+/gu, " ").trim().toLowerCase().toUpperCase();

/** `source` as a reader sees it once drawn as GitHub-flavoured Markdown, still in Markdown. */
export function visibleText(source: string): VisibleText {
  const hidden: HiddenText[] = [], marked = source.replace(/^\uFEFF/u, "");
  let events: MarkdownEvents;
  // Not read is not shown: what it says cannot be told apart from what it hides.
  try { events = parseEvents(marked, [gfm()]); }
  catch (error) { if (error instanceof TangledMarkdownError) return { text: "", hidden: [{ kind: "element", text: marked.trim() }] }; throw error; }
  // A footnote's label and a link's are two sets of names: `^` marks the first here, and no link's label can start with it.
  // A link/image label only resolves a definition for shortcut (`[ok]`) and collapsed (`[ok][]`) references, never for inline (`[ok](url)`) or full (`[ok][r]`) ones.
  const used = new Set<string>(), defined = new Set<string>();
  const links: { label?: string; resolved: boolean }[] = [];
  for (const [kind, token, context] of events) {
    if (token.type === "link" || token.type === "image") {
      if (kind === "enter") links.push({ resolved: false });
      else { const ended = links.pop(); if (ended && !ended.resolved && ended.label !== undefined) used.add(ended.label); }
      continue;
    }
    if (kind !== "enter") continue;
    if (token.type === "labelText") { const top = links.at(-1); if (top && top.label === undefined) top.label = labelled(context.sliceSerialize(token)); }
    else if (token.type === "resource") { const top = links.at(-1); if (top) top.resolved = true; }
    else if (token.type === "referenceString") { used.add(labelled(context.sliceSerialize(token))); const top = links.at(-1); if (top) top.resolved = true; }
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
      case "codeFencedFenceInfo": if (!FENCE_LANGUAGES.has(words.toLowerCase())) take(token, "attribute", decoded(words)); break;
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
