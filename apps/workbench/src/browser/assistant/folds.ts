import { el } from "./stage.js";

// CUI-03 and D-41 measure the laid out message, independent of script or line count.
const HISTORY_HEIGHT = 300;

/** The visible part and the searchable remainder are a single copy of the
 * original. Selecting everything after opening yields the exact message. */
function splitAfter(content: HTMLElement, node: Text, offset: number) {
  const range = document.createRange();
  range.selectNodeContents(content);
  range.setStart(node, offset);
  const tail = el("span");
  tail.dataset.foldTail = "";
  tail.append(range.extractContents());
  content.append(tail);
  return tail;
}

function showTail(tail: HTMLElement, expanded: boolean) {
  if (expanded) tail.removeAttribute("hidden");
  else tail.setAttribute("hidden", "until-found");
}

/** Called from ResizeObserver. Do the range reads for this batch before any DOM
 * writes. A paragraph need not contain any newline to be folded. */
function boundary(box: HTMLElement) {
  const text = box.firstChild;
  if (!(text instanceof Text)) return;
  const range = document.createRange();
  range.setStart(text, 0);
  let lo = 0, hi = text.length;
  while (hi - lo > 1) {
    const mid = Math.floor((hi + lo) / 2);
    range.setEnd(text, mid);
    if (range.getBoundingClientRect().height < HISTORY_HEIGHT) lo = mid;
    else hi = mid;
  }
  if (lo > 0 && text.data.charCodeAt(lo) >= 0xdc00 && text.data.charCodeAt(lo) <= 0xdfff) lo--;
  return () => {
    const tail = splitAfter(box, text, lo);
    const more = el("button", "assistant-msg-more");
    more.type = "button";
    more.dataset.entry = "fold:" + box.dataset.entry;
    const fold = (closed: boolean, person = true) => {
      if (person) box.dataset.userToggled = "";
      box.toggleAttribute("data-folded", closed);
      if (closed) { box.dataset.overflowFade = "block"; box.dataset.more = "end"; }
      else { delete box.dataset.overflowFade; delete box.dataset.more; }
      showTail(tail, !closed);
      more.textContent = globalThis.t.text(closed ? "workbench.assistant-conversation.show-all" : "workbench.assistant-conversation.collapse");
      more.setAttribute("aria-expanded", String(!closed));
    };
    more.onclick = () => fold(!box.hasAttribute("data-folded"));
    tail.addEventListener("beforematch", () => fold(false));
    box.after(more);
    fold(true, false);
  };
}

export function historyFolds() {
  const watching = new WeakSet<HTMLElement>();
  const size = new ResizeObserver(entries => {
    const apply: (() => void)[] = [];
    for (const entry of entries) {
      const box = entry.target as HTMLElement;
      if (!box.isConnected) { size.unobserve(box); continue; }
      if (entry.borderBoxSize[0].blockSize <= HISTORY_HEIGHT) continue;
      size.unobserve(box);
      const fold = boundary(box);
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

/** A folded code excerpt already has a fixed height. Keep the first screen's
 * syntax colours and hide only the rest. The raw copy source stays on the figure. */
export function searchableCode(figure: HTMLElement) {
  const code = figure.querySelector<HTMLElement>("pre > code");
  if (!code || !figure.hasAttribute("data-folded") || code.querySelector("[data-fold-tail]")) return;
  const walker = document.createTreeWalker(code, NodeFilter.SHOW_TEXT);
  // 300px with 20px padding at 12px / 1.55, as in the code viewer.
  let lines = Math.floor((HISTORY_HEIGHT - 20) / (12 * 1.55));
  for (let node = walker.nextNode(); node instanceof Text; node = walker.nextNode()) {
    for (let at = 0; at < node.length; at++) {
      if (node.data[at] !== "\n" && (node.data[at] !== "\r" || node.data[at + 1] === "\n")) continue;
      if (--lines) continue;
      const tail = splitAfter(code, node, at);
      showTail(tail, false);
      tail.addEventListener("beforematch", () => {
        if (figure.hasAttribute("data-folded")) figure.querySelector<HTMLButtonElement>(".assistant-code-more")?.click();
      });
      return;
    }
  }
}
