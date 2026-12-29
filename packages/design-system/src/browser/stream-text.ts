import type { StreamTextOptions, StreamTextResult } from "@molis-ai/molis-work-plugin-sdk/page-globals";
import { freshStart } from "../micro-rules.js";

/**
 * Put a streamed reply's latest HTML into its container (specs/visual-ui-experience §stream-rendering, VUX-14/15):
 * `window.molisStreamText(container, html, { reveal })`.
 * - The HTML comes from the owner's Markdown renderer, whole, every time; this never cuts its strings. Nodes the same as
 *   last time stay the same nodes, so a selection, a focus or a code block's listeners in them are kept. At the first node
 *   that differs, an element whose own tag and attributes are unchanged (the reply's wrapper, the list being written) is
 *   kept and the same is done inside it; otherwise it and everything after it are put in anew. A code block, a button or
 *   a drawing is always put in whole: the page adds its own parts to them (colours, a copy button, a glyph).
 * - With `reveal`, text that only grew (the text being written further, new blocks) shows its new part arriving: one piece
 *   per text node, from the grapheme the old text ended in. Text rewritten rather than grown, code, button labels and
 *   reduced motion show at once. At most a few pieces ease at a time; an older one is finished when a newer one comes, so
 *   nothing queues behind a fast reply. A finished piece goes back to plain text: no lasting spans.
 * - Without `reveal` (a restore, a redraw, the last update) every piece still easing is finished.
 * - With `grow`, a block that changed and would be put in whole, its tag the same, is first offered to its owner, who may
 *   bring the node on the page up to date itself when it only grew (a code block coloured from its last line); the block
 *   then stays the same node. The owner judges what grew: a figure's caption may count lines while its code goes on.
 * - A container once written to with `reveal` is marked `data-streamed` for as long as it is shown: its text wraps line by
 *   line (append-stable), so a line already read never moves as the reply grows or when it ends (VUX-04).
 */
const LIVE = 6, WHOLE = "pre, code, button, svg";
/** What the renderer gave for a node when it was put in; a node is compared by this, never by what the page did to it since. */
type Source = { html: string; text: string; shell: string | null };
const sources = new WeakMap<Node, Source>();
const easing = new WeakMap<HTMLElement, HTMLElement[]>();
const queued = new WeakMap<HTMLElement, { frame: number; html: string; grow?: StreamTextOptions["grow"] }>();
const segmenter = typeof Intl !== "undefined" && "Segmenter" in Intl ? new Intl.Segmenter(undefined, { granularity: "grapheme" }) : null;
const segments = segmenter ? (text: string) => segmenter.segment(text) : undefined;

const sourceOf = (node: Node): Source => node instanceof Element
  ? { html: node.outerHTML, text: node.textContent ?? "", shell: (node.cloneNode(false) as Element).outerHTML }
  : { html: "#" + node.nodeType + ":" + (node.textContent ?? ""), text: node.textContent ?? "", shell: null };

function remember(node: Node) {
  sources.set(node, sourceOf(node));
  for (const child of node.childNodes) remember(child);
}

function finish(piece: HTMLElement) {
  const parent = piece.parentNode;
  if (!parent) return;
  // Moving a selected Text out of its reveal span collapses the selection.
  // Restore its direction before normalize merges neighboring text nodes.
  const selection = piece.ownerDocument.getSelection();
  const anchor = selection?.anchorNode, focus = selection?.focusNode;
  if (selection && anchor && focus && (piece.contains(anchor) || piece.contains(focus))) {
    const { anchorOffset, focusOffset } = selection;
    piece.replaceWith(...piece.childNodes);
    if (anchor.isConnected && focus.isConnected) selection.setBaseAndExtent(anchor, anchorOffset, focus, focusOffset);
  } else piece.replaceWith(...piece.childNodes);
  parent.normalize();
}

function reveal(container: HTMLElement, block: Node, from: number): number {
  const pieces = easing.get(container) ?? [], texts: Text[] = [];
  if (block instanceof Text) texts.push(block);
  else for (let walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT), node = walker.nextNode(); node; node = walker.nextNode()) texts.push(node as Text);
  let seen = 0, made = 0;
  for (const text of texts) {
    const start = seen;
    seen += text.data.length;
    if (seen <= from || !text.data.trim() || text.parentElement?.closest(WHOLE)) continue;
    const fresh = from > start ? text.splitText(from - start) : text, piece = document.createElement("span");
    piece.className = "mw-fresh";
    fresh.replaceWith(piece);
    piece.append(fresh);
    piece.addEventListener("animationend", () => finish(piece), { once: true });
    pieces.push(piece);
    made += 1;
  }
  while (pieces.length > LIVE) finish(pieces.shift()!);
  easing.set(container, pieces.filter((piece) => piece.isConnected));
  return made;
}

function finishInside(container: HTMLElement, target: Node) {
  const pieces = easing.get(container);
  if (!pieces?.length) {
    return;
  }
  const kept: HTMLElement[] = [];
  for (const piece of pieces) {
    if (!piece.isConnected) {
      continue;
    }
    if (target === piece || target.contains(piece)) {
      finish(piece);
    } else {
      kept.push(piece);
    }
  }
  if (kept.length) {
    easing.set(container, kept);
  } else {
    easing.delete(container);
  }
}

function finishDirect(container: HTMLElement, parent: Node) {
  const pieces = easing.get(container);
  if (!pieces?.length) {
    return;
  }
  const kept: HTMLElement[] = [];
  for (const piece of pieces) {
    if (!piece.isConnected) {
      continue;
    }
    if (piece.parentNode === parent) {
      finish(piece);
    } else {
      kept.push(piece);
    }
  }
  if (kept.length) {
    easing.set(container, kept);
  } else {
    easing.delete(container);
  }
}

function patch(container: HTMLElement, parent: Node, incoming: Node[], shown: boolean, result: StreamTextResult, grow?: StreamTextOptions["grow"], inside = 0, skip = 0) {
  // The preceding piece can still be easing when the next packet arrives.
  // Leave those spans alone on a pure text append. If a grapheme joined across
  // the boundary, the regular patch below resegments it as one unit.
  if (shown && !skip && incoming.length === 1 && incoming[0] instanceof Text && easing.get(container)?.some(piece => piece.parentNode === parent)) {
    const value = incoming[0].data, before = parent.textContent ?? "";
    if (value.startsWith(before) && freshStart(value, before.length, segments) === before.length
        && [...parent.childNodes].every(node => node instanceof Text || (node instanceof HTMLElement && node.classList.contains("mw-fresh")))) {
      if (value.length > before.length) {
        const extra = document.createTextNode(value.slice(before.length));
        parent.appendChild(extra);
        result.fresh += reveal(container, extra, 0);
      }
      return;
    }
  }
  finishDirect(container, parent);
  const current: ChildNode[] = [];
  const children = parent.childNodes;
  for (let index = skip; index < children.length; index++) current.push(children[index]!);
  result.kept += skip;
  let same = 0;
  while (!inside && same < incoming.length && same < current.length && sources.get(current[same]!)?.html === sourceOf(incoming[same]!).html) {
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
    patch(container, old, [...next.childNodes], shown, result, grow, 0, inside);
    same += 1;
  } else if (old instanceof Text && next instanceof Text && next.textContent?.startsWith(old.textContent ?? "")) {
    // Extending the existing Text preserves a selection in the open paragraph.
    const at = old.length;
    sources.set(old, sourceOf(next));
    old.appendData(next.data.slice(at));
    if (shown) result.fresh += reveal(container, old, freshStart(next.data, at, segments));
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
  // A delimiter closed inside a paragraph. Never replay the letters just
  // because one text node became a link, emphasis or inline code.
  const rewritten = old instanceof Text && incoming.slice(first).some(node => node instanceof Element);
  for (const node of current.slice(same)) {
    finishInside(container, node);
    node.remove();
  }
  incoming.slice(same).forEach((node, offset) => {
    remember(node);
    parent.appendChild(node);
    result.replaced += 1;
    if (!shown || rewritten) {
      return;
    }
    // The first node that differs grew if its text only went on; any later one is new from its first character.
    const before = offset === 0 && same === first && was ? was.text : "";
    if (before && !node.textContent?.startsWith(before)) {
      return;
    }
    result.fresh += reveal(container, node, freshStart(node.textContent ?? "", before.length, segments));
  });
}

function applyStreamPatch(container: HTMLElement, html: string, shown: boolean, grow?: StreamTextOptions["grow"], stable?: StreamTextOptions["stable"]): StreamTextResult {
  if (!shown) {
    // Final update, redraw, or reduced motion finishes every in-flight reveal immediately.
    for (const piece of easing.get(container) ?? []) {
      finish(piece);
    }
    easing.delete(container);
  }
  const template = document.createElement("template");
  const wrapper = container.firstChild;
  // A changed outer element requires the entire source, including the sealed paragraphs.
  const tail = stable && stable.keep > 0 && stable.open > 0 && stable.open <= stable.from && stable.from <= html.length
    && wrapper instanceof Element && !wrapper.nextSibling && wrapper.childNodes.length >= stable.keep
    && !wrapper.matches(WHOLE) && sources.get(wrapper)?.shell?.startsWith(html.slice(0, stable.open));
  template.innerHTML = tail ? html.slice(0, stable.open) + html.slice(stable.from) : html;
  const result = { kept: 0, replaced: 0, fresh: 0, grown: 0 };
  patch(container, container, [...template.content.childNodes], shown, result, grow, tail ? stable.keep : 0);
  return result;
}

function molisStreamText(container: HTMLElement, html: string, { reveal: show = false, pace = false, grow, stable }: StreamTextOptions = {}): StreamTextResult {
  if (show) {
    container.dataset.streamed = "";
  }
  // Not `isCraftStill`: an automated page still reveals text, and its tests read the reveal.
  const shown = show && !matchMedia("(prefers-reduced-motion: reduce)").matches;
  const pending = queued.get(container);
  if (pace && shown && typeof requestAnimationFrame === "function") {
    if (pending) {
      pending.html = html;
      pending.grow = grow;
      return { kept: 0, replaced: 0, fresh: 0, grown: 0 };
    }
    const entry = { frame: 0, html, grow };
    entry.frame = requestAnimationFrame(() => {
      queued.delete(container);
      if (container.isConnected) {
        applyStreamPatch(container, entry.html, true, entry.grow);
      }
    });
    queued.set(container, entry);
    return { kept: 0, replaced: 0, fresh: 0, grown: 0 };
  }
  if (pending) {
    cancelAnimationFrame(pending.frame);
    queued.delete(container);
  }
  return applyStreamPatch(container, html, shown, grow, pending ? undefined : stable);
}

window.molisStreamText ??= molisStreamText;
