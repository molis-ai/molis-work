import { CONTENT_TAGS, NON_TEXT_TAGS } from "../browser.js";
import { escapeHtml } from "../ui/html.js";
import { BLOCK_TAG_PATTERN, HELD_CR, markdown } from "../rich-text/markdown.js";
import { safeExternalHref } from "../ui/external-href.js";
import { frameReading } from "../rich-text/reading.js";
import type { UiFrameBlock } from "@molis-ai/molis-work-contracts/platform/ui";

const allowed = new Set<string>(CONTENT_TAGS);
const nonText = new Set<string>(NON_TEXT_TAGS);

/** Parse in an inert template. Only content vocabulary may enter the live page. */
function clean(fragment: DocumentFragment): void {
  for (const element of Array.from(fragment.querySelectorAll("*"))) {
    const tag = element.localName;
    if (element.namespaceURI !== "http://www.w3.org/1999/xhtml" || nonText.has(tag)) { element.remove(); continue; }
    if (!allowed.has(tag)) { element.replaceWith(...Array.from(element.childNodes)); continue; }
    for (const attribute of Array.from(element.attributes)) {
      const { name, value } = attribute;
      if (name === "title" && tag === "a" || name === "open" && tag === "details") continue;
      if (tag === "code" && name === "class" && /^language-\S+$/.test(value)) continue;
      if ((tag === "th" || tag === "td") && ["colspan", "rowspan", "align"].includes(name)) continue;
      if (tag === "a" && name === "href") {
        const href = safeExternalHref(value);
        if (href) { element.setAttribute("href", href); continue; }
      }
      element.removeAttributeNode(attribute);
    }
    if (tag === "a" && element.hasAttribute("href")) {
      element.setAttribute("target", "_blank");
      element.setAttribute("rel", "noopener noreferrer");
    }
  }
}

export function renderRichText(value: string | null | undefined): string {
  const source = String(value ?? "");
  if (!source.trim()) return "";
  const template = document.createElement("template");
  try {
    template.innerHTML = markdown(source).replaceAll(HELD_CR, "&#13;");
    clean(template.content);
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
