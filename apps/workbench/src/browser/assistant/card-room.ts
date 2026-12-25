/** What a card that waits for approval is marked with: in a subtask's conversation where that opens, in the conversation itself the proposal under its round. */
const WAITING = "[data-follow-head], .assistant-card--review[data-review]";
/** A round's cards from an SDK run stand together, one of them on show. */
const DECK = "[data-agent-review-deck]";
/** The height the panel is lent for the card, read by the panel's own styles, which stop it at the top of the window. */
const ROOM = "--assistant-card-room";
/** The air over a card in view, and under one that stands there by itself (`jumpTo`). */
const GAP = 16;
/** A scroll this soon after the wheel, a finger or a key is the person's, as the conversation's own follower reads it. */
const THEIRS_MS = 700;
const SCROLL_KEYS = ["PageUp", "PageDown", "ArrowUp", "ArrowDown", "Home", "End", " "];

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
 * It is never taken back in part while the card is there, and all of it goes with the card.
 *
 * Someone who went back to read is left alone, however the card fares, until they return to the newest or go to the card (`arrive`).
 * Someone who has answered a card and stayed is waiting for the next one: it comes to them, drawn from the first in its place.
 */
export function roomForCard(panel: HTMLElement, signal: AbortSignal): { arrive(node: HTMLElement): void } {
  let room = 0, lent = "", watched: HTMLElement | undefined, input = -Infinity;
  /** The person is at the card: their last press was on it or on the way to it, and they have not scrolled since. */
  let stayed = false;
  /** They were following the newest when the card was brought to them, and go on following once it is answered. */
  let followed = false;
  const stay = (here: boolean, from = false) => { stayed = here; followed = here && from; };
  const lend = (value: string) => {
    if (value === lent) return;
    lent = value;
    if (value) panel.style.setProperty(ROOM, value); else panel.style.removeProperty(ROOM);
  };
  const paint = (opened = false) => {
    if (opened) stay(false);
    if (!room && !panel.querySelector(WAITING)) return;
    const conversation = panel.hasAttribute("data-max") ? undefined : seen(panel, "[data-follow]");
    const head = conversation && seen(conversation, WAITING), card = head?.closest<HTMLElement>(DECK) ?? head;
    const detached = conversation?.dataset.follow === "detached", drawn = card !== watched && !opened;
    if (card !== watched) {
      if (watched) resized.unobserve(watched);
      if (card) resized.observe(card);
      watched = card;
    }
    if (!conversation || !head || !card) {
      if (detached && !stayed && !opened) { hold(); return; }
      room = 0; lend("");
      if (conversation && followed) window.molisFollow?.(conversation).toLatest();
      followed = false;
      return;
    }
    const at = card.getBoundingClientRect(), view = conversation.getBoundingClientRect();
    if (opened && detached) stay(at.top < view.bottom && at.bottom > view.top);
    if (detached && !stayed && !opened) { hold(); return; }
    // The few lines under a card stand in view with it, at the newest. A long answer there would push the card out.
    const below = conversation.scrollHeight - conversation.scrollTop - (at.bottom - view.top), few = below <= at.height;
    const landed = !detached && (few || head.matches("[data-follow-head]")), comes = drawn && stayed && !landed;
    const need = landed && few ? GAP + at.height + below : landed || stayed && detached || comes ? GAP + at.height + GAP : 0;
    room = Math.max(opened ? 0 : room, need && Math.ceil(panel.offsetHeight - conversation.clientHeight + need));
    lend(room ? room + "px" : "");
    if (!comes) return;
    const from = at.height <= conversation.clientHeight ? card : head, top = from.getBoundingClientRect().top - conversation.getBoundingClientRect().top;
    // Drawn again where they already have it, it stays there.
    if (top >= -1 && (top <= GAP + 1 || top + at.height <= conversation.clientHeight)) return;
    if (!detached) { followed = true; window.molisFollow?.(conversation).release(); }
    input = -Infinity;
    conversation.scrollTop += top - GAP;
  };
  /** The input growing under a reader takes from the panel's height, as it does without a card (`--reading-height`), and moves no line. */
  const hold = () => {
    if (room && lent === room + "px") lend(`calc(${room + parseFloat(getComputedStyle(panel).bottom)}px - var(--assistant-foot))`);
  };
  const resized = new ResizeObserver(() => paint());
  const changed = new MutationObserver(records => paint(records.some(({ target, attributeName, oldValue }) =>
    // Another conversation is in front, or this one has only now been opened: nobody is reading in it yet.
    target === panel ? attributeName !== null : attributeName === "data-follow" && oldValue === null)));
  changed.observe(panel, { subtree: true, childList: true, attributes: true, attributeOldValue: true, attributeFilter: ["hidden", "data-max", "data-record", "data-follow", "data-follow-head"] });
  signal.addEventListener("abort", () => { resized.disconnect(); changed.disconnect(); }, { once: true });
  for (const type of ["wheel", "touchmove", "keydown", "pointerdown"]) panel.addEventListener(type, event => {
    const target = event.target as Element;
    if (event instanceof KeyboardEvent ? SCROLL_KEYS.includes(event.key) && !target.closest("button, summary, input, textarea, select") : type !== "pointerdown" || target.matches("[data-follow]")) input = performance.now();
  }, { capture: true, passive: true, signal });
  panel.addEventListener("scroll", event => {
    if ((event.target as Element).matches("[data-follow]") && performance.now() - input <= THEIRS_MS) stay(false);
  }, { capture: true, passive: true, signal });
  panel.addEventListener("click", event => { stay((event.target as Element).closest(DECK + ", " + WAITING) !== null, followed); }, { capture: true, signal });
  return { arrive(node) {
    stay(node.matches(WAITING) || node.querySelector(WAITING) !== null);
    input = -Infinity;
    if (stayed) paint();
  } };
}
