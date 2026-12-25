/** What a card that waits for approval is marked with: in a subtask's conversation where that opens, in the conversation itself the proposal under its round. */
const WAITING = "[data-follow-head], .assistant-card--review[data-review]";
/** The height the panel is lent for the card, read by the panel's own styles, which stop it at the top of the window. */
const ROOM = "--assistant-card-room";
/** The air over and under a card brought into view by itself (`jumpTo`). */
const GAP = 16;

const seen = (root: ParentNode, selector: string) => [...root.querySelectorAll<HTMLElement>(selector)].find(node => node.getClientRects().length > 0);

/** Measures the panel as it is without a card: that height is what a reader's place is kept by, and it outlives the card. */
export function withoutCardRoom<T>(panel: HTMLElement, measure: () => T): T {
  const lent = panel.style.getPropertyValue(ROOM);
  if (!lent) return measure();
  panel.style.removeProperty(ROOM);
  try { return measure(); } finally { panel.style.setProperty(ROOM, lent); }
}

/**
 * The panel keeps one height, and beside the tasks the conversation's part of it is shorter than a card that waits for approval. While
 * one waits in the conversation in front, the panel is lent the height that shows the whole of it (specs/conversation-execution-ui).
 * It is never taken back in part while the card is there, and all of it goes with the card. Someone who went back to read is left alone,
 * however the card fares, until they return to the newest or go to the card itself (`arrive`).
 */
export function roomForCard(panel: HTMLElement, signal: AbortSignal): { arrive(): void } {
  let room = 0, lent = "", watched: HTMLElement | undefined, near = false;
  const lend = (value: string) => {
    if (value === lent) return;
    lent = value;
    if (value) panel.style.setProperty(ROOM, value); else panel.style.removeProperty(ROOM);
  };
  const need = (conversation: HTMLElement, card: HTMLElement) => {
    const at = card.getBoundingClientRect(), below = conversation.scrollHeight - conversation.scrollTop - (at.bottom - conversation.getBoundingClientRect().top);
    // The few lines under it stand in view with it. A long answer there would fill the window and still push the card out.
    return Math.ceil(panel.offsetHeight - conversation.clientHeight + at.height + (below <= at.height ? below : 2 * GAP));
  };
  const paint = (arrived: boolean) => {
    if (!room && !panel.querySelector(WAITING)) return;
    const conversation = panel.hasAttribute("data-max") ? undefined : seen(panel, "[data-follow]");
    if (!arrived && !near && conversation?.dataset.follow === "detached") {
      // The input growing under a reader takes from the panel's height, as it does without a card (`--reading-height`), and moves no line.
      if (room && lent === room + "px") lend(`calc(${room + parseFloat(getComputedStyle(panel).bottom)}px - var(--assistant-foot))`);
      return;
    }
    const head = conversation && seen(conversation, WAITING), card = head?.closest<HTMLElement>("[data-agent-review-deck]") ?? head;
    if (card !== watched) {
      if (watched) { resized.unobserve(watched); inView.unobserve(watched); }
      if (card) { resized.observe(card); inView.observe(card); } else near = false;
      watched = card;
    }
    room = conversation && card ? Math.max(arrived ? 0 : room, need(conversation, card)) : 0;
    lend(room ? room + "px" : "");
  };
  const resized = new ResizeObserver(() => paint(false));
  const inView = new IntersectionObserver(entries => { near = entries.at(-1)!.isIntersecting; paint(false); });
  const changed = new MutationObserver(records => paint(records.some(({ target, attributeName, oldValue }) =>
    // Another conversation is in front, or this one has only now been opened: nobody is reading in it yet.
    target === panel ? attributeName !== null : attributeName === "data-follow" && oldValue === null)));
  changed.observe(panel, { subtree: true, childList: true, attributes: true, attributeOldValue: true, attributeFilter: ["hidden", "data-max", "data-record", "data-follow", "data-follow-head"] });
  signal.addEventListener("abort", () => { resized.disconnect(); inView.disconnect(); changed.disconnect(); }, { once: true });
  return { arrive: () => paint(true) };
}
