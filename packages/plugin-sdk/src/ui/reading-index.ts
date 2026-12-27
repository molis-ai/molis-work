/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
import { icon } from "./state-ring.js";

export interface ReadingIndexItem {
  readonly target: HTMLElement;
  readonly title: string;
  readonly level?: number;
  /** A references column can sit beside the text or follow it in a narrow pane. */
  readonly sidebar?: HTMLElement;
}

type ReadingIndexOptions = { label: string } & ({
  mode: "headings";
  /** Place the index beside the whole pane when only an inner panel scrolls under a fixed header. */
  pane?: HTMLElement;
  go?: (at: number) => void;
} | {
  mode: "turns";
  go: (at: number) => void;
  preview: (item: ReadingIndexItem) => { prompt: string; reply: string };
});

const beside = (item: ReadingIndexItem) => item.sidebar && getComputedStyle(item.sidebar).position === "sticky";

/** Ordinary headings take focus in place. Editors and conversation owners supply their own jump action. */
function revealSection(scroll: HTMLElement, item: ReadingIndexItem): void {
  const { target } = item;
  target.tabIndex = -1;
  target.focus({ preventScroll: true });
  const reader = beside(item) && item.sidebar ? item.sidebar : scroll;
  const area = reader.getBoundingClientRect(), heading = target.getBoundingClientRect();
  if (reader !== scroll && heading.top >= area.top && heading.bottom <= area.bottom) return;
  reader.scrollTop += heading.top - area.top - 16;
}

/** One indicator outside the scrollable content. A heading opens the whole outline, a turn previews one exchange. */
export function mountReadingIndex(scroll: HTMLElement, options: ReadingIndexOptions) {
  const doc = scroll.ownerDocument, turns = options.mode === "turns";
  const pane = turns ? scroll : options.pane ?? scroll;
  const index = doc.createElement("nav"), marks = doc.createElement("span"), panel = doc.createElement("div");
  const trigger = doc.createElement("button"), chapter = doc.createElement("span");
  const prompt = doc.createElement("strong"), reply = doc.createElement("span");
  index.className = turns ? "mw-reading-index mw-turn-index" : "mw-reading-index mw-heading-index";
  index.setAttribute("aria-label", options.label);
  marks.className = turns ? "mw-turn-index__marks" : "mw-reading-index__marks";
  index.hidden = panel.hidden = true;
  if (turns) {
    panel.className = "mw-reading-index__preview";
    panel.setAttribute("aria-hidden", "true");
    panel.append(prompt, reply);
    index.append(marks, panel);
    scroll.after(index);
  } else {
    panel.className = "mw-reading-index__list";
    trigger.type = "button";
    trigger.className = "mw-reading-index__toggle";
    trigger.setAttribute("aria-label", options.label);
    trigger.setAttribute("aria-expanded", "false");
    marks.setAttribute("aria-hidden", "true");
    chapter.className = "mw-reading-index__chapter";
    trigger.append(marks, chapter);
    trigger.insertAdjacentHTML("beforeend", icon("chevron-down"));
    index.append(trigger, panel);
    pane.before(index);
  }

  let items: readonly ReadingIndexItem[] = [];
  let current = -1, checking = -1, pinned = false, frame = 0, timer = 0;
  let positions: { top: number; at: number }[] = [];
  let dirty = true;
  let anchor: { item: ReadingIndexItem; width: number; offset: number } | undefined;
  let chosen: { at: number; scrollTop: number } | undefined;
  const choices = turns ? marks : panel;
  const row = (at: number) => choices.children[at] as HTMLButtonElement | undefined;
  const center = (container: HTMLElement, at: number) => {
    const item = turns && marks.contains(doc.activeElement) ? doc.activeElement : container.children[at];
    if (item instanceof HTMLElement) container.scrollTop = item.offsetTop - (container.clientHeight - item.offsetHeight) / 2;
  };
  const emphasis = (at: number, prior: number) => {
    if (!turns) return;
    for (let i = Math.max(prior - 4, 0); i < Math.min(prior + 5, items.length); i++) row(i)?.style.removeProperty("--distance");
    for (let i = Math.max(at - 4, 0); i < Math.min(at + 5, items.length); i++) row(i)?.style.setProperty("--distance", String(Math.abs(at - i)));
  };
  const read = () => {
    const item = items[checking];
    if (!item || !turns) return;
    const words = options.preview(item);
    prompt.textContent = words.prompt;
    reply.textContent = words.reply;
  };
  const changes = new MutationObserver(read);
  const close = () => {
    clearTimeout(timer);
    timer = 0;
    pinned = false;
    if (panel.hidden) return;
    panel.hidden = true;
    if (!turns) trigger.setAttribute("aria-expanded", "false");
    if (checking >= 0) {
      changes.disconnect();
      emphasis(current, checking);
      checking = -1;
      prompt.textContent = reply.textContent = "";
    }
  };
  const preview = (at: number) => {
    changes.disconnect();
    emphasis(at, checking < 0 ? current : checking);
    checking = at;
    read();
    changes.observe(items[at]!.target, { childList: true, characterData: true, subtree: true });
    panel.hidden = false;
  };
  const open = (hold: boolean) => {
    clearTimeout(timer);
    pinned = hold;
    if (!panel.hidden || index.hidden) return;
    panel.hidden = false;
    trigger.setAttribute("aria-expanded", "true");
    center(panel, current);
  };
  const mark = (at: number) => {
    if (at === current) return;
    const before = row(current), next = row(at);
    before?.removeAttribute("aria-current");
    marks.children[current]?.removeAttribute("data-current");
    if (turns) {
      if (before) before.tabIndex = -1;
      if (next) next.tabIndex = 0;
      if (checking < 0) emphasis(at, current);
    } else {
      chapter.textContent = items[at]?.title ?? options.label;
      trigger.setAttribute("aria-description", items[at]?.title ?? "");
      if (!panel.hidden && !panel.matches(":hover") && !panel.contains(doc.activeElement)) center(panel, at);
    }
    current = at;
    next?.setAttribute("aria-current", "location");
    marks.children[at]?.setAttribute("data-current", "");
    center(marks, at);
  };

  // Cache geometry across scrolls, including the visual order of columns. Closed sections stay in the list only.
  const measure = () => {
    frame = 0;
    if (items.length < 2 || !scroll.clientHeight) { close(); index.hidden = true; return; }
    const resized = anchor && anchor.width !== scroll.clientWidth;
    if (dirty || resized) {
      index.hidden = false;
      index.toggleAttribute("data-compact", !turns && pane.clientWidth <= 640);
      const room = pane.clientHeight;
      index.style.setProperty("--index-center", pane.offsetTop + room / 2 + "px");
      index.style.setProperty("--index-room", Math.max(0, room - 16) + "px");
      index.style.setProperty("--index-width-limit", Math.max(0, pane.clientWidth - 70) + "px");
      const start = scroll.getBoundingClientRect().top;
      // Folding can keep the heading node and the same scroll position, but take away its layout.
      if (chosen && !items[chosen.at]?.target.getClientRects().length) chosen = undefined;
      // Wrapping at a new pane width must not send a document reader back to the preceding section.
      if (resized && chosen && !beside(items[chosen.at]!) && items[chosen.at] !== anchor?.item) {
        // The selected reference moved from beside the text to below it.
        scroll.scrollTop += items[chosen.at]!.target.getBoundingClientRect().top - start - 16;
        chosen.scrollTop = scroll.scrollTop;
      } else if (resized && anchor && !beside(anchor.item) && scroll.contains(anchor.item.target) && anchor.item.target.getClientRects().length) {
        scroll.scrollTop += anchor.item.target.getBoundingClientRect().top - start - anchor.offset;
        if (chosen) chosen.scrollTop = scroll.scrollTop;
      }
      const origin = start - scroll.scrollTop;
      positions = [];
      items.forEach((item, at) => {
        if (!beside(item) && item.target.getClientRects().length) positions.push({ at, top: item.target.getBoundingClientRect().top - origin });
      });
      positions.sort((a, b) => a.top - b.top);
      dirty = false;
      center(marks, current);
    }
    const end = scroll.scrollHeight - scroll.clientHeight;
    const bottom = scroll.scrollTop >= end - 1 && (end > 0 || turns);
    const line = bottom ? Infinity : scroll.scrollTop + scroll.clientHeight * .18;
    // At the very top, even a first turn shorter than the reading line is the one in view.
    let lo = 0, hi = scroll.scrollTop <= 0 && (!turns || end > 0) ? 0 : positions.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (positions[mid]!.top <= line) lo = mid + 1; else hi = mid;
    }
    // Several short entries can share a viewport. Honor a direct jump until the reader scrolls.
    if (chosen && scroll.scrollTop !== chosen.scrollTop) chosen = undefined;
    const found = (chosen && positions.find(pos => pos.at === chosen?.at)) ?? positions[Math.max(0, lo - 1)];
    mark(chosen?.at ?? found?.at ?? -1);
    if (!turns && found) anchor = { item: items[found.at]!, offset: found.top - scroll.scrollTop, width: scroll.clientWidth };
  };
  const schedule = () => { if (!frame) frame = requestAnimationFrame(measure); };
  const invalidate = () => { dirty = true; schedule(); };
  const size = new ResizeObserver(invalidate);
  const outside = (event: Event) => { if ((!panel.hidden || timer) && !index.contains(event.target as Node)) close(); };
  const escape = (event: KeyboardEvent) => {
    if (panel.hidden || event.isComposing || event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    const inside = index.contains(doc.activeElement);
    close();
    if (inside && !turns) trigger.focus({ preventScroll: true });
  };
  doc.addEventListener("pointerdown", outside, true);
  doc.addEventListener("focusin", outside, true);
  doc.addEventListener("keydown", escape, true);
  const onScroll = () => {
    if (turns && checking >= 0) close();
    schedule();
  };
  scroll.addEventListener("scroll", onScroll, { passive: true });
  if (turns) {
    marks.addEventListener("pointerleave", close);
    marks.addEventListener("focusout", close);
  } else {
    trigger.addEventListener("pointerenter", event => {
      if (event.pointerType !== "mouse" || event.buttons || pinned || index.hasAttribute("data-compact")) return;
      clearTimeout(timer);
      timer = window.setTimeout(() => open(false), 120);
    });
    index.addEventListener("pointerleave", () => {
      clearTimeout(timer);
      if (!pinned) timer = window.setTimeout(close, 140);
    });
    panel.addEventListener("pointerenter", () => clearTimeout(timer));
    trigger.addEventListener("click", event => {
      if (pinned) { close(); return; }
      open(true);
      if (event.detail === 0) row(Math.max(0, current))?.focus({ preventScroll: true });
    });
  }
  index.addEventListener("keydown", event => {
    if (event.isComposing) return;
    const selected = Array.prototype.indexOf.call(choices.children, event.target) as number;
    const to = { ArrowUp: selected - 1, ArrowDown: selected + 1, Home: 0, End: items.length - 1 }[event.key];
    if (to === undefined) return;
    event.preventDefault();
    if (!turns) open(true);
    const next = selected < 0 && event.key.startsWith("Arrow") ? Math.max(0, current) : Math.min(Math.max(0, to), items.length - 1);
    row(next)?.focus({ preventScroll: true });
    center(choices, next);
  });

  const addItem = (item: ReadingIndexItem, at: number) => {
    const button = doc.createElement("button");
    button.type = "button";
    if (turns) {
      button.tabIndex = -1;
      button.setAttribute("aria-label", item.title);
      button.addEventListener("pointerenter", event => { if (event.pointerType !== "touch") preview(at); });
      button.addEventListener("focus", () => preview(at));
    } else {
      const tick = doc.createElement("span");
      const depth = String((item.level ?? 1) - 1);
      tick.style.setProperty("--depth", depth);
      marks.append(tick);
      button.style.setProperty("--depth", depth);
      button.textContent = item.title;
      button.addEventListener("mousedown", event => event.preventDefault());
    }
    button.addEventListener("click", () => {
      if (!scroll.contains(items[at]?.target ?? null)) return;
      close();
      if (options.go) options.go(at);
      else revealSection(scroll, item);
      chosen = { at, scrollTop: scroll.scrollTop };
      if (turns) schedule(); else invalidate();
    });
    choices.append(button);
  };
  const update = (next: readonly ReadingIndexItem[]) => {
    const changed = items.length !== next.length || next.some((item, i) => {
      const prior = items[i]!;
      return item.level !== prior.level || item.title !== prior.title || item.target !== prior.target || item.sidebar !== prior.sidebar;
    });
    if (changed) {
      // Earlier turns can arrive while the keyboard is on a mark. Match the same element, never a position in the next session.
      const focused = turns && marks.contains(doc.activeElement) ? items.find((_, i) => row(i) === doc.activeElement)?.target : undefined;
      close();
      current = -1;
      anchor = undefined;
      chosen = undefined;
      items = next;
      chapter.textContent = options.label;
      trigger.removeAttribute("aria-description");
      marks.replaceChildren();
      if (!turns) panel.replaceChildren();
      if (items.length < 2) index.hidden = true;
      else items.forEach(addItem);
      size.disconnect();
      if (items.length >= 2) {
        if (focused) row(items.findIndex(item => item.target === focused))?.focus({ preventScroll: true });
        if (pane !== scroll) size.observe(pane);
        size.observe(scroll);
        for (const content of scroll.children) size.observe(content);
      }
    }
    if (items.length >= 2) invalidate();
  };
  return { update, close, popup: panel, destroy() {
    close();
    size.disconnect();
    cancelAnimationFrame(frame);
    scroll.removeEventListener("scroll", onScroll);
    doc.removeEventListener("pointerdown", outside, true);
    doc.removeEventListener("focusin", outside, true);
    doc.removeEventListener("keydown", escape, true);
    index.remove();
  } };
}
