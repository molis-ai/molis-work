import { CONTENT_TAGS } from "../browser.js";

export interface HtmlTag { readonly name: string; readonly closing: boolean; readonly end: number; readonly attributes: readonly (readonly [name: string, value: string])[] }

/**
 * The tag that starts at `from`; null when it is not one, and "open" when it runs to the end without closing. It reads each character once. A
 * value is as it is written, or as `read` makes it.
 */
export function tagAt(html: string, from: number, read: (value: string) => string = value => value): HtmlTag | "open" | null {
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
      attributes.push([attribute, read(html.slice(at + 1, close))]);
      at = close + 1;
    } else {
      const begun = at;
      while (at < html.length && !space(at) && html[at] !== ">") at += 1;
      attributes.push([attribute, read(html.slice(begun, at))]);
    }
  }
}

/** The elements a page opens again in every new block until they are closed: a thousand of them left open in a thousand blocks are a million. */
const FORMATS = new Set(["a", "b", "big", "code", "em", "font", "i", "nobr", "s", "small", "strike", "strong", "tt", "u"]);
/** Elements that are taken out with all they hold, which a page does not read as tags. */
const UNREAD = new Set(["script", "style", "textarea", "xmp", "noscript", "iframe", "noembed", "noframes", "title", "plaintext"]);
/** From inside these, an element that was opened outside is not closed. */
const APART = new Set(["table", "caption", "thead", "tbody", "tfoot", "tr", "td", "th", "select", "object", "marquee", "applet", "template", "svg", "math"]);
const KEPT = new Set<string>(CONTENT_TAGS);
/** How many tags may stand between a link and its end. */
const REACH = 200;

const written = ({ name, closing }: HtmlTag, attributes: HtmlTag["attributes"] = []) =>
  `<${closing ? "/" : ""}${name}${attributes.map(([attribute, value]) => value ? ` ${attribute}="${value.replaceAll("\"", "&quot;")}"` : ` ${attribute}`).join("")}>`;

/** The page's comments, tags and what is between them, comments and unread elements left out. */
function partsOf(html: string): (string | HtmlTag)[] {
  const parts: (string | HtmlTag)[] = [];
  let at = 0;
  while (at < html.length) {
    const next = html.indexOf("<", at);
    if (next !== at) { parts.push(html.slice(at, next < 0 ? undefined : next)); if (next < 0) break; }
    if (/^<(?:[!?]|\/(?![a-z]))/iu.test(html.slice(next, next + 3))) {
      const end = /^<!--(?!-?>)/u.test(html.slice(next, next + 6)) ? /--!?>/gu : />/gu;
      end.lastIndex = next + 2;
      at = end.test(html) ? end.lastIndex : html.length;
      continue;
    }
    const tag = tagAt(html, next);
    if (tag === "open") break;
    if (!tag) { parts.push("&lt;"); at = next + 1; continue; }
    at = tag.end;
    if (tag.closing || !UNREAD.has(tag.name)) { parts.push(tag); continue; }
    const end = tag.name === "plaintext" ? null : new RegExp(`</${tag.name}(?=[\\s/>])[^>]*>`, "giu");
    if (end) end.lastIndex = at;
    at = end?.test(html) ? end.lastIndex : html.length;
  }
  return parts;
}

/**
 * HTML someone wrote, as a page can take it: formatting the sanitizer would unwrap is left out, and what it keeps says nothing that would tell
 * two apart, so that a page opens at most three of a kind again. A link keeps its address when its end is near, and code its language when it
 * is one piece. Nothing else changes, and what is drawn is the same.
 */
export function settledHtml(html: string): string {
  const parts = partsOf(html), isTag = (part: string | HtmlTag): part is HtmlTag => typeof part !== "string";
  const endsNear = (from: number): boolean => {
    for (let at = from + 1, tags = 0; at < parts.length; at++) {
      const part = parts[at]!;
      if (!isTag(part)) continue;
      // Another link ends the one before it as well.
      if (part.name === "a") return true;
      if (APART.has(part.name) || ++tags > REACH) return false;
    }
    return true;
  };
  const isOnePiece = (from: number): boolean => { const next = parts.slice(from + 1, from + 50).filter(isTag).find(part => part.name !== "br" && part.name !== "span"); return next?.closing === true && next.name === "code"; };
  return parts.map((part, at) => {
    if (!isTag(part)) return part;
    if (!FORMATS.has(part.name)) return written(part, part.attributes);
    if (!KEPT.has(part.name)) return "";
    return written(part, part.name === "a" && endsNear(at) || part.name === "code" && isOnePiece(at) ? part.attributes : []);
  }).join("");
}
