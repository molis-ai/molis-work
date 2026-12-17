import { compile, parse, postprocess, preprocess } from "micromark";
import { gfm, gfmHtml } from "micromark-extension-gfm";

export const BLOCK_TAG_PATTERN = /<\/?(?:p|div|h[1-6]|blockquote|ul|ol|li|pre|hr|table|thead|tbody|tr|th|td|details|summary)\b[^>]*>/giu;
const LEADING_INVISIBLE_PATTERN = /^[\u200B\u200C\u200D\u200E\u200F\uFEFF]+/u;
/** A carriage return inside a fenced block rides through the sanitizer as NUL; input cannot carry one (Micromark and the HTML parser turn NUL into U+FFFD). */
export const HELD_CR = "\u0000";

type Event = Parameters<typeof postprocess>[0][number];
type Token = Event[1];
type HtmlExtension = NonNullable<NonNullable<Parameters<typeof compile>[0]>["htmlExtensions"]>[number];

/** GFM as before, without footnotes (Marked never read them). */
const SYNTAX = [gfm(), { disable: { null: ["gfmFootnoteDefinition", "gfmFootnoteCall", "gfmPotentialFootnoteCall"] } }];

export function safeExternalHref(value: string | undefined): string | null {
  if (!value) return null;
  try {
    const url = new URL(value.trim());
    return url.protocol === "http:" || url.protocol === "https:" ? url.href : null;
  } catch {
    return null;
  }
}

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

/** Intermediate parser output only. Each target applies its own content sanitizer. */
export function markdown(value: string): string {
  const source = value.replace(LEADING_INVISIBLE_PATTERN, "");
  if (!source.trim()) return "";
  const events = postprocess(parse({ extensions: SYNTAX }).document().write(preprocess()(source, undefined, true)));
  const html = compile({ allowDangerousHtml: true, htmlExtensions: [gfmHtml(), richHtml(fencedSources(events, source))] })(events);
  return html;
}
