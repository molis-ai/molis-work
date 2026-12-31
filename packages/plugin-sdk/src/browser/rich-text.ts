import { CONTENT_TAGS, NON_TEXT_TAGS } from "./content-and-dom.js";
import { escapeHtml } from "../ui/html.js";
import { BLOCK_TAG_PATTERN, HELD_CR } from "../rich-text/reading.js";
import { mailHref, safeExternalHref } from "../ui/html.js";
import { frameReading } from "../rich-text/reading.js";
import { citationHtml, citationOf, citedPositionsBy, type Citation } from "../ui/citations.js";
import type { RichTextOptions } from "../rich-text.js";
import type { UiFrameBlock } from "@molis-ai/molis-work-contracts/platform/ui";

declare global {
  /** Shared unprivileged GFM Markdown parser loaded by plugin frames from `/assets/molis-work-rich-text.js` (3C #34). */
  var molisFrameMarkdown: ((value: string, reading?: { as_written?: boolean; links?: boolean }) => string) | undefined;
}

const allowed = new Set<string>(CONTENT_TAGS);
const nonText = new Set<string>(NON_TEXT_TAGS);
// C-05 / parity with server sanitizeHtml nestingLimit (packages/plugin-sdk/src/rich-text.ts).
const NESTING_LIMIT = 30;

function cleanAttributes(element: Element, tag: string, asWritten?: boolean): void {
  for (const attribute of Array.from(element.attributes)) {
    const { name, value } = attribute;
    if (name === "title" && tag === "a" || name === "open" && tag === "details" || name === "start" && tag === "ol") continue;
    if (tag === "code" && name === "class" && /^language-\S+$/.test(value)) continue;
    if ((tag === "th" || tag === "td") && ["colspan", "rowspan", "align"].includes(name)) continue;
    if (tag === "a" && name === "href") {
      const href = safeExternalHref(value) ?? (asWritten ? mailHref(value) : null);
      if (href) { element.setAttribute("href", href); continue; }
    }
    element.removeAttributeNode(attribute);
  }
  if (tag === "a" && element.hasAttribute("href")) {
    element.setAttribute("target", "_blank");
    element.setAttribute("rel", "noopener noreferrer");
  }
}

/** A link to a line its answer cites becomes its words, already cleaned, followed by their marker (`citationHtml`). */
function cite(element: Element, cited: Citation, label: string): void {
  const marker = element.ownerDocument.createElement("template");
  marker.innerHTML = citationHtml("", cited, label);
  marker.content.firstElementChild!.append(...Array.from(element.childNodes));
  element.replaceWith(marker.content);
}

/** Parse in an inert template. Only content vocabulary may enter the live page. */
function clean(fragment: DocumentFragment, { citations, as_written, link }: RichTextOptions): void {
  // Iterative post-order traversal strips comments/PIs, drops non-text subtrees, and enforces NESTING_LIMIT without deep JS recursion.
  const stack: Array<{ node: Node; depth: number; visited: boolean }> = [{ node: fragment, depth: 0, visited: false }];
  while (stack.length > 0) {
    const frame = stack.pop()!;
    if (!frame.visited) {
      if (frame.node !== fragment) {
        if (frame.node.nodeType === 3) continue;
        if (frame.node.nodeType !== 1) { (frame.node as ChildNode).remove(); continue; }
        const element = frame.node as Element;
        if (element.namespaceURI !== "http://www.w3.org/1999/xhtml" || nonText.has(element.localName)) {
          element.remove();
          continue;
        }
      }
      stack.push({ node: frame.node, depth: frame.depth, visited: true });
      const children = Array.from(frame.node.childNodes);
      for (let i = children.length - 1; i >= 0; i--) {
        stack.push({ node: children[i]!, depth: frame.depth + 1, visited: false });
      }
    } else if (frame.node !== fragment) {
      const element = frame.node as Element;
      const tag = element.localName;
      if (frame.depth > NESTING_LIMIT || !allowed.has(tag)) {
        element.replaceWith(...Array.from(element.childNodes));
        continue;
      }
      const cited = citations && tag === "a" ? citationOf(element.getAttribute("href") ?? "", citations.sources) : null;
      if (cited) { cite(element, cited, citations!.label(cited)); continue; }
      if (link && tag === "a") {
        const drawn = document.createElement("template");
        drawn.innerHTML = link(element.getAttribute("href") ?? "", element.innerHTML);
        element.replaceWith(...Array.from(drawn.content.childNodes));
        continue;
      }
      cleanAttributes(element, tag, as_written);
    }
  }
}

export function renderRichText(value: string | null | undefined, options: RichTextOptions = {}): string {
  const source = String(value ?? "");
  if (!source.trim()) return "";
  const parse = globalThis.molisFrameMarkdown;
  if (typeof parse !== "function") return `<p>${escapeHtml(source)}</p>`;
  const template = document.createElement("template");
  try {
    template.innerHTML = parse(source, { as_written: options.as_written, links: Boolean(options.link) }).replaceAll(HELD_CR, "&#13;");
    clean(template.content, options);
    return template.innerHTML.replaceAll("\r", "&#13;");
  } catch {
    return `<p>${escapeHtml(source)}</p>`;
  }
}

export function richPlainText(value: string | null | undefined, maximumLength = 320): string {
  const template = document.createElement("template");
  template.innerHTML = renderRichText(value).replace(BLOCK_TAG_PATTERN, " ");
  const text = (template.content.textContent ?? "").replace(/\s+/gu, " ").trim();
  const characters = Array.from(text);
  return characters.length > maximumLength ? characters.slice(0, Math.max(0, maximumLength - 1)).join("") + "…" : text;
}

export function renderFrameReading(block: UiFrameBlock): string {
  return frameReading(block, renderRichText);
}

/** Which of `sources` these replies cite, by position: exactly the links `renderRichText` draws as markers. */
export const citedPositions = citedPositionsBy(renderRichText);
