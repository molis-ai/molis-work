import type { StreamTextOptions, StreamTextResult } from "@molis-ai/molis-work-plugin-sdk/page-globals";
import { canReveal, finishInk, hasInk, startInk } from "./stream-flow.js";
import { MAX_GROUPS } from "../stream-ink.js";
import { freshStart } from "../micro-rules.js";

/**
 * Put a streamed reply's latest HTML into its container (specs/visual-ui-experience §stream-rendering, VUX-14/15):
 * `window.molisStreamText(container, html, { reveal })`.
 * - The owner supplies complete rendered HTML, or literal text with `plain`. Nodes the same as
 *   last time stay the same nodes, so a selection, a focus or a code block's listeners in them are kept. At the first node
 *   that differs, an element whose own tag and attributes are unchanged (the reply's wrapper, the list being written) is
 *   kept and the same is done inside it; otherwise it and everything after it are put in anew. A code block, a button or
 *   a drawing is always put in whole: the page adds its own parts to them (colours, a copy button, a glyph).
 * - With `reveal`, text that only grew (the text being written further, new blocks) shows its new part arriving: a soft edge
 *   moves through word groups, starting at the grapheme the old text ended in. Text rewritten rather than grown, code, button labels and
 *   reduced motion show at once. At most a few pieces ease at a time; an older one is finished when a newer one comes, so
 *   nothing queues behind a fast reply. A finished piece goes back to plain text: no lasting spans.
 * - Without `reveal` (a restore, a redraw, the last update) every piece still easing is finished.
 * - With `grow`, a block that changed and would be put in whole, its tag the same, is first offered to its owner, who may
 *   bring the node on the page up to date itself when it only grew (a code block coloured from its last line); the block
 *   then stays the same node. The owner judges what grew: a figure's caption may count lines while its code goes on.
 * - A container once written to with `reveal` is marked `data-streamed` for as long as it is shown: its text wraps line by
 *   line (append-stable), so a line already read never moves as the reply grows or when it ends (VUX-04).
 */
const WHOLE = "pre, code, button, svg";
/** What the renderer gave for a node when it was put in; a node is compared by this, never by what the page did to it since. */
type Source = { html: string; text: string; shell: string | null };
const sources = new WeakMap<Node, Source>();
const queued = new WeakMap<HTMLElement, { frame: number; html: string; options: StreamTextOptions }>();
const segmenter = typeof Intl !== "undefined" && "Segmenter" in Intl ? new Intl.Segmenter(undefined, { granularity: "grapheme" }) : null;
const segments = segmenter ? (text: string) => segmenter.segment(text) : undefined;

const sourceOf = (node: Node): Source => node instanceof Element
  ? { html: node.outerHTML, text: node.textContent ?? "", shell: (node.cloneNode(false) as Element).outerHTML }
  : { html: "#" + node.nodeType + ":" + (node.textContent ?? ""), text: node.textContent ?? "", shell: null };

function remember(node: Node) {
  sources.set(node, sourceOf(node));
  for (const child of node.childNodes) remember(child);
}

type Fresh = { text: Text; from: number }[];

/** Keep just the visible end of a catch-up packet. A long snapshot should
 * never create a temporary span (or run a word segmenter) per paragraph. */
function collect(fresh: Fresh, block: Node, from: number) {
  let seen = 0;
  const visit = (text: Text) => {
    const start = seen;
    seen += text.data.length;
    if (seen <= from || !text.data.trim() || text.parentElement?.closest(WHOLE)) return;
    if (fresh.length === MAX_GROUPS) fresh.shift();
    fresh.push({ text, from: Math.max(0, from - start) });
  };
  if (block instanceof Text) visit(block);
  else for (let walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT), node = walker.nextNode(); node; node = walker.nextNode()) visit(node as Text);
}

/** A growing text tail can follow inline markup. Match its unchanged prefix
 * against the original sources, counting any active word spans as text. */
function appendTail(container: HTMLElement, parent: Node, incoming: Node[], fresh: Fresh, result: StreamTextResult) {
  if (!(incoming.at(-1) instanceof Text) || !hasInk(container, parent)) return false;
  let child = parent.firstChild;
  for (const node of incoming) {
    if (!(node instanceof Text)) {
      if (!child || sources.get(child)?.html !== sourceOf(node).html) return false;
      child = child.nextSibling;
      continue;
    }
    let before = "";
    while (child instanceof Text || (child instanceof HTMLElement && child.classList.contains("mw-fresh"))) {
      before += child.textContent;
      child = child.nextSibling;
    }
    if (node !== incoming.at(-1)) {
      if (before !== node.data) return false;
      continue;
    }
    // A grapheme joined across the boundary. Let the regular patch resegment it.
    if (child || !node.data.startsWith(before) || freshStart(node.data, before.length, segments) !== before.length) return false;
    if (node.length > before.length) {
      const extra = document.createTextNode(node.data.slice(before.length));
      parent.appendChild(extra);
      collect(fresh, extra, 0);
    }
    result.kept += incoming.length - 1;
  }
  return true;
}

/** Closing inline Markdown removes delimiters from the previous text. Walk
 * the letters already on screen in order, skipping those delimiters. A link
 * consumes its old destination too. An unrelated rewrite has no prefix. */
function inlinePrefix(current: ChildNode[], incoming: Node[]) {
  const previous = current.map(node => node instanceof Text ? node.data : sources.get(node)?.text).join("");
  let from = 0, read = 0;
  for (const node of incoming) {
    for (const letter of node.textContent ?? "") {
      const at = previous.indexOf(letter, from);
      if (at < 0) {
        if (read) return read;
        // A packet of Markdown openers has no visible label yet. Only
        // structural punctuation may disappear before the first letter.
        for (const mark of previous.trim()) if (!"*_~`[!".includes(mark)) return undefined;
        return 0;
      }
      from = at + letter.length;
      read += letter.length;
    }
    if (node instanceof Element && node.matches("a")) break;
  }
  return read;
}

function patch(container: HTMLElement, parent: Node, incoming: Node[], fresh: Fresh | undefined, result: StreamTextResult, grow?: StreamTextOptions["grow"], inside = 0, skip = 0) {
  if (fresh && !skip && appendTail(container, parent, incoming, fresh, result)) return;
  finishInk(container, parent, true);
  const current: ChildNode[] = [];
  const children = parent.childNodes;
  for (let index = skip; index < children.length; index++) current.push(children[index]!);
  result.kept += skip;
  let same = 0;
  while (!inside && same < incoming.length && same < current.length) {
    const kept = current[same]!, candidate = incoming[same]!;
    // Normalizing the last settled words can extend a Text beyond its initial source.
    if (kept instanceof Text ? !(candidate instanceof Text) || kept.textContent !== candidate.textContent
      : sources.get(kept)?.html !== sourceOf(candidate).html) break;
    same += 1;
  }
  result.kept += same;
  const first = same;
  const old = current[same];
  const next = incoming[same];
  const was = old && sources.get(old);
  const descend = old instanceof Element && next instanceof Element && !old.matches(WHOLE) && was?.shell != null && was.shell === sourceOf(next).shell;
  if (descend) {
    // Only finish in-flight reveals inside the branch being modified; keep untouched blocks smoothly easing.
    // A partial wrapper is never a source for equality with a later full reply.
    const source = sourceOf(next);
    sources.set(old, inside ? { ...source, html: "" } : source);
    patch(container, old, [...next.childNodes], fresh, result, grow, 0, inside);
    same += 1;
  } else if (old instanceof Text && next instanceof Text && next.textContent?.startsWith(old.textContent ?? "")) {
    // Extending the existing Text preserves a selection in the open paragraph.
    const at = old.length;
    sources.set(old, sourceOf(next));
    old.appendData(next.data.slice(at));
    if (fresh) collect(fresh, old, freshStart(next.data, at, segments));
    same += 1;
  } else if (grow && old instanceof Element && next instanceof Element && old.tagName === next.tagName && was) {
    // Read before the owner may move the children of `next` over.
    const source = sourceOf(next);
    if (grow(old, next)) {
      sources.set(old, source);
      result.grown += 1;
      same += 1;
    }
  }
  const removed = current.slice(same), added = incoming.slice(same);
  const inline = fresh && same === first && old instanceof Text && added.some(node => node instanceof Element);
  let read = inline ? inlinePrefix(removed, added) : 0;
  for (const node of removed) {
    finishInk(container, node);
    node.remove();
  }
  added.forEach((node, offset) => {
    remember(node);
    parent.appendChild(node);
    result.replaced += 1;
    if (!fresh || read === undefined) return;
    const text = node.textContent ?? "";
    const before = !inline && offset === 0 && same === first && was ? was.text : "";
    if (before && !text.startsWith(before)) return;
    collect(fresh, node, freshStart(text, read + before.length, segments));
    read = Math.max(0, read - text.length);
  });
}

function applyStreamPatch(container: HTMLElement, html: string, shown: boolean, { grow, stable, plain }: StreamTextOptions): StreamTextResult {
  if (!shown) {
    // Final update, redraw, or reduced motion finishes every in-flight reveal immediately.
    finishInk(container);
  }
  const result = { kept: 0, replaced: 0, fresh: 0, grown: 0 };
  const fresh: Fresh | undefined = shown ? [] : undefined;
  if (plain) {
    patch(container, container, html ? [document.createTextNode(html)] : [], fresh, result);
  } else {
    const template = document.createElement("template");
    const wrapper = container.firstChild;
    // A changed outer element requires the entire source, including the sealed paragraphs.
    const tail = stable && stable.keep > 0 && stable.open > 0 && stable.open <= stable.from && stable.from <= html.length
      && wrapper instanceof Element && !wrapper.nextSibling && wrapper.childNodes.length >= stable.keep
      && !wrapper.matches(WHOLE) && sources.get(wrapper)?.shell?.startsWith(html.slice(0, stable.open));
    template.innerHTML = tail ? html.slice(0, stable.open) + html.slice(stable.from) : html;
    patch(container, container, [...template.content.childNodes], fresh, result, grow, tail ? stable.keep : 0);
  }
  if (fresh?.length) {
    startInk(container, fresh.map(({ text, from }) => from ? text.splitText(from) : text));
    result.fresh = fresh.length;
  }
  return result;
}

function molisStreamText(container: HTMLElement, html: string, options: StreamTextOptions = {}): StreamTextResult {
  const { reveal: show = false, pace = false } = options;
  if (show) {
    container.dataset.streamed = "";
  }
  // Not `isCraftStill`: an automated page still reveals text, and its tests read the reveal.
  const shown = show && canReveal();
  const pending = queued.get(container);
  if (pace && shown && typeof requestAnimationFrame === "function") {
    if (pending) {
      pending.html = html;
      pending.options = options;
      return { kept: 0, replaced: 0, fresh: 0, grown: 0 };
    }
    const entry = { frame: 0, html, options };
    entry.frame = requestAnimationFrame(() => {
      queued.delete(container);
      if (container.isConnected) {
        applyStreamPatch(container, entry.html, canReveal(), { ...entry.options, stable: undefined });
      }
    });
    queued.set(container, entry);
    return { kept: 0, replaced: 0, fresh: 0, grown: 0 };
  }
  if (pending) {
    cancelAnimationFrame(pending.frame);
    queued.delete(container);
  }
  return applyStreamPatch(container, html, shown, pending ? { ...options, stable: undefined } : options);
}

window.molisStreamText ??= molisStreamText;
