import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { el } from "../dom.js";

// CUI-06 and D-41 measure the laid out historical user message, independent of script or line count.
const HISTORY_HEIGHT = 300;
const EXTRA = ".coding-turn__pictures, .coding-digest, .coding-turn-receipt, [data-receipt], .mw-receipt";

const isExtra = (node: Node): boolean => node instanceof Element && node.matches(EXTRA);

function showTail(tail: HTMLElement, expanded: boolean): void {
  if (expanded) tail.removeAttribute("hidden");
  else tail.setAttribute("hidden", "until-found");
}

/** Collect prose text nodes inside `scope`, skipping pictures, digests and receipt footers. */
function textNodesOf(scope: HTMLElement): Text[] {
  const doc = scope.ownerDocument, out: Text[] = [];
  const walker = doc.createTreeWalker(scope, NodeFilter.SHOW_TEXT);
  for (let current = walker.nextNode(); current instanceof Text; current = walker.nextNode()) {
    if (!current.length || current.parentElement?.closest(EXTRA)) continue;
    out.push(current);
  }
  return out;
}

/** Called from ResizeObserver. Do all layout range reads before any DOM writes. */
function boundary(box: HTMLElement, onInteract: () => void): (() => void) | undefined {
  if (box.hasAttribute("data-fresh") || box.hasAttribute("data-folded") || box.hasAttribute("data-user-toggled")
    || box.classList.contains("is-continuation") || box.classList.contains("is-material") || box.classList.contains("is-sending")
    || box.querySelector("[data-fold-tail]")) return;
  const scope = box.querySelector<HTMLElement>(":scope > .coding-turn-own") ?? box;
  const texts = textNodesOf(scope);
  if (!texts.length) return;
  const stops: number[] = [];
  let total = 0;
  for (const text of texts) { total += text.length; stops.push(total); }
  if (total <= 1) return;
  const locate = (at: number): { readonly node: Text; readonly offset: number } => {
    let idx = 0;
    while (idx < stops.length - 1 && stops[idx]! < at) idx++;
    const before = idx ? stops[idx - 1]! : 0;
    return { node: texts[idx]!, offset: Math.max(0, Math.min(texts[idx]!.length, at - before)) };
  };
  const doc = box.ownerDocument, range = doc.createRange(), boxTop = box.getBoundingClientRect().top;
  range.setStart(texts[0]!, 0);
  let lo = 0, hi = total;
  while (hi - lo > 1) {
    const mid = Math.floor((hi + lo) / 2);
    const point = locate(mid);
    range.setEnd(point.node, point.offset);
    if (range.getBoundingClientRect().bottom - boxTop < HISTORY_HEIGHT) lo = mid;
    else hi = mid;
  }
  let split = locate(lo);
  if (split.offset > 0 && split.node.data.charCodeAt(split.offset) >= 0xdc00 && split.node.data.charCodeAt(split.offset) <= 0xdfff) {
    lo--;
    split = locate(lo);
  }
  if (lo <= 0 || lo >= total) return;

  return () => {
    if (!box.isConnected || box.hasAttribute("data-fresh") || box.querySelector("[data-fold-tail]")) return;
    let topChild: ChildNode = split.node;
    while (topChild.parentElement && topChild.parentElement !== scope) topChild = topChild.parentElement;
    if (topChild.parentNode !== scope) return;
    const later: ChildNode[] = [];
    for (let next = topChild.nextSibling; next && !isExtra(next); next = next.nextSibling) later.push(next);
    const tails: HTMLElement[] = [];
    if (topChild instanceof Element) {
      const inner = doc.createRange();
      inner.setStart(split.node, split.offset);
      inner.setEnd(topChild, topChild.childNodes.length);
      if (!inner.collapsed) {
        const inlineTail = el("span", "", "");
        inlineTail.dataset.foldTail = "";
        inlineTail.append(inner.extractContents());
        topChild.append(inlineTail);
        tails.push(inlineTail);
      }
      if (later.length) {
        const blockTail = el("div", "", "");
        blockTail.dataset.foldTail = "";
        topChild.after(blockTail);
        blockTail.append(...later);
        tails.push(blockTail);
      }
    } else {
      const cut = doc.createRange();
      cut.setStart(split.node, split.offset);
      cut.setEndAfter(later.at(-1) ?? split.node);
      const inlineTail = el("span", "", "");
      inlineTail.dataset.foldTail = "";
      inlineTail.append(cut.extractContents());
      split.node.after(inlineTail);
      tails.push(inlineTail);
    }
    if (!tails.length) return;
    const more = el("button", "", "coding-msg-more");
    more.type = "button";
    more.dataset.codingMsgMore = box.dataset.turn ?? "";
    const fold = (closed: boolean, person = true) => {
      if (person) { box.dataset.userToggled = ""; onInteract(); }
      box.toggleAttribute("data-folded", closed);
      if (closed) { box.dataset.overflowFade = "block"; box.dataset.more = "end"; }
      else { delete box.dataset.overflowFade; delete box.dataset.more; }
      for (const tail of tails) showTail(tail, !closed);
      more.textContent = uiText.text(closed ? "coding.material.delivery.inline" : "coding.common.close");
      more.setAttribute("aria-expanded", String(!closed));
    };
    more.onclick = () => fold(!box.hasAttribute("data-folded"));
    for (const tail of tails) tail.addEventListener("beforematch", () => fold(false));
    box.after(more);
    fold(true, false);
  };
}

export interface HistoryFolds {
  observe(box: HTMLElement): void;
  reset(): void;
}

/** Folds tall (>300px) historical user turns with `hidden="until-found"` + `beforematch` (CUI-06 / D-41). */
export function codingHistoryFolds(onInteract: () => void): HistoryFolds {
  const watching = new WeakSet<HTMLElement>();
  const size = new ResizeObserver(entries => {
    const apply: (() => void)[] = [];
    for (const entry of entries) {
      const box = entry.target as HTMLElement;
      if (!box.isConnected) { size.unobserve(box); continue; }
      const height = entry.borderBoxSize?.[0]?.blockSize ?? box.getBoundingClientRect().height;
      if (height <= HISTORY_HEIGHT) continue;
      size.unobserve(box);
      const fold = boundary(box, onInteract);
      if (fold) apply.push(fold);
    }
    for (const fold of apply) fold();
  });
  return {
    observe(box: HTMLElement) {
      if (watching.has(box)) return;
      watching.add(box);
      size.observe(box);
    },
    reset() { size.disconnect(); },
  };
}
