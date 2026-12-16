import type { SurfaceFocus, SurfaceFocusTarget } from "@molis-ai/molis-work-contracts/services/contextual";
import { readContext } from "./naming.js";

function hash(text: string) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  return (h >>> 0).toString(36);
}

// Granularity of one unbroken selection. Keep the entire passage for the material, regardless of shape.
function isWord(text: string) {
  const t = text.trim();
  return Boolean(t) && !/\s/.test(t) && (/[㐀-鿿]/.test(t) ? t.length <= 8 : t.length <= 32);
}

function roleOf(el: Element): SurfaceFocusTarget["role"] {
  const block = el.closest("h1, h2, h3, h4, h5, h6, li, td, th, blockquote, pre, p");
  if (!block) return "paragraph";
  if (/^H[1-6]$/.test(block.tagName)) return "heading";
  if (block.tagName === "LI") return block.querySelector('input[type="checkbox"]') ? "task" : "list";
  if (block.tagName === "TD" || block.tagName === "TH") return "table";
  if (block.tagName === "BLOCKQUOTE") return "quote";
  if (block.tagName === "PRE") return "code";
  return "paragraph";
}

// A closed dialog or folded body may still contain headings in the DOM (BL-952).
// Only the first summary in each closed details is visible.
function headingPath(root: Element, node: Node) {
  const stack: { level: number; text: string }[] = [];
  root.querySelectorAll("h1, h2, h3, h4").forEach(heading => {
    if (!(heading.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING)
      || heading.closest('dialog:not([open]),[hidden],[inert],[aria-hidden="true"]')) return;
    for (let ancestor = heading.parentElement; ancestor; ancestor = ancestor.parentElement) {
      if (ancestor.tagName !== "DETAILS" || (ancestor as HTMLDetailsElement).open) continue;
      const summary = [...ancestor.children].find(child => child.tagName === "SUMMARY");
      if (!summary?.contains(heading)) return;
    }
    const level = Number(heading.tagName.slice(1));
    while (stack.length && stack[stack.length - 1].level >= level) stack.pop();
    stack.push({ level, text: heading.textContent.trim() });
  });
  return stack.map(item => item.text).filter(Boolean);
}

// Editors and form fields own their selection. Only a reply in the Assistant declares its own object.
function selectable(node: Node | null) {
  const el = node?.nodeType === 1 ? node as Element : node?.parentElement;
  if (!el || el.closest('[contenteditable=""], [contenteditable="true"], input, textarea, select, [data-surface-focus="own"], .mw-ctx')
    || el.matches('[data-assistant-island] :not([data-assistant-context], [data-assistant-context] *)')) return null;
  return el;
}

function readSelection(): { root: Element; focus: SurfaceFocus } | null {
  const selection = getSelection();
  if (!selection || selection.isCollapsed || !selection.rangeCount) return null;
  const anchor = selectable(selection.anchorNode);
  if (!anchor || !selectable(selection.focusNode)) return null;
  const root = anchor.closest("[data-assistant-context]");
  if (!root || !root.contains(selection.focusNode)) return null;
  const context = readContext(root), object = context?.object;
  if (!context?.plugin_id || !object || typeof object.kind !== "string" || typeof object.id !== "string") return null;
  const selection_text = selection.toString().trim();
  if (!selection_text) return null;

  // The targets give the toolbar its parts. The material keeps all spacing and line breaks (decision 91).
  const parts = selection_text.split(/\r\n|[\r\n]/).map(part => part.trim()).filter(Boolean);
  const role = parts.length > 1 ? "paragraph" : roleOf(anchor);
  const owner = context.belongs_to;
  return { root, focus: {
    context_id: "dom:" + context.plugin_id + ":" + object.id + ":" + hash(selection_text),
    plugin_id: context.plugin_id, activity: "selecting",
    granularity: parts.length > 1 ? "blocks" : isWord(parts[0]) ? "word" : "range",
    object: { kind: object.kind, id: object.id, ...(object.version !== undefined ? { version: object.version } : {}),
      ...(object.title ? { title: String(object.title) } : {}) },
    targets: parts.map(text => ({ kind: "text_range", role, text })), selection_text,
    surroundings: { heading_path: headingPath(root, selection.getRangeAt(0).startContainer) },
    ...(context.unsaved ? { unsaved: true } : {}),
    ...(owner && typeof owner === "object" && typeof owner.plugin_id === "string" && typeof owner.kind === "string"
      && typeof owner.id === "string" && owner.id
      ? { belongs_to: { plugin_id: owner.plugin_id, kind: owner.kind, id: owner.id, title: String(owner.title || "") } } : {}),
  } };
}

/** The same reader runs on the page, in side views and in opaque plugin documents. */
export function listenToSelection() {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let seen: Element | null = null;
  function flush() {
    const next = readSelection();
    const root = next?.root ?? seen;
    seen = next?.root ?? null;
    if (root && (next || root.isConnected)) {
      root.dispatchEvent(new CustomEvent("molis:surface-focus", { bubbles: true, detail: next?.focus ?? null }));
    }
  }
  document.addEventListener("selectionchange", () => {
    clearTimeout(timer);
    timer = setTimeout(flush, 120);
  });
  const cancel = () => { clearTimeout(timer); seen = null; };
  window.addEventListener("pagehide", cancel);
  document.addEventListener("molis-work:place-changed", cancel);
}
