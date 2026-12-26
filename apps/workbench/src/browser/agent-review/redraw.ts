import { all, cardId, deckRun, focusOn } from "./deck.js";
import type { ReviewMemory } from "./memory.js";

const ROW = "[data-agent-review-item]";
const rowOf = (node: Element) => node.closest<HTMLElement>(ROW);
/** The buttons and boxes of a card on its own that keep the keyboard over a redraw. */
const CONTROLS = ["approve", "reject", "remember", "inspect", "check"];

/**
 * Puts a newly read list in place of the drawn one: what was opened, looked into or written, where the keyboard was and what stood at the
 * top of the view stay. `hydrate` lays the person's answers back on each round's deck before the keyboard goes back to it.
 */
export function redrawList(container: HTMLElement, html: string, memory: ReviewMemory, hydrate: (deck: HTMLElement) => void): void {
  const detailKey = (item: HTMLElement) => { const row = rowOf(item); return JSON.stringify([row?.dataset.agentReviewItem, row?.dataset.agentReviewPhase, item.dataset.reviewDetail]); };
  const details = new Map(all<HTMLDetailsElement>(container, "details[data-review-detail]").map(item => [detailKey(item), item.open]));
  const panels = new Map(all(container, "[data-review-recovery-view]").map(panel => [cardId(rowOf(panel)!), panel]));
  const keyboard = keyboardPlace(container);
  let scroller = container.parentElement;
  while (scroller && scroller.scrollHeight <= scroller.clientHeight) scroller = scroller.parentElement;
  const top = scroller?.getBoundingClientRect().top ?? 0;
  const anchor = scroller && scroller.scrollTop > 0 ? all(container, ROW).find(row => row.getClientRects().length > 0 && row.getBoundingClientRect().bottom > top) : undefined;
  const anchored = anchor && { id: cardId(anchor), top: anchor.getBoundingClientRect().top };

  container.innerHTML = html;
  for (const row of all(container, ROW)) { const panel = panels.get(cardId(row)); if (panel) row.querySelector("[data-review-recovery]")?.append(panel); }
  for (const item of all<HTMLDetailsElement>(container, "details[data-review-detail]")) item.open = details.get(detailKey(item)) ?? item.open;
  for (const input of all<HTMLTextAreaElement>(container, "[data-agent-review-feedback]")) input.value = memory.note(cardId(rowOf(input)!));
  for (const deck of all(container, "[data-agent-review-deck]")) hydrate(deck);
  keyboard?.();
  const moved = anchored && all(container, ROW).find(row => cardId(row) === anchored.id);
  if (moved && scroller) scroller.scrollTop += moved.getBoundingClientRect().top - anchored.top;
}

/** Where the keyboard is in the list, to be given back once it is drawn again. */
function keyboardPlace(container: HTMLElement): (() => void) | null {
  const active = document.activeElement as HTMLTextAreaElement | null;
  if (!active || !container.contains(active)) return null;
  const range = [active.selectionStart, active.selectionEnd, active.selectionDirection] as const;
  const again = (id: string) => all(container, ROW).find(row => cardId(row) === id);
  // A deck's control is found again by its key (agent-review-surface.ts data-deck-key): the cards are redrawn, the answers laid back on.
  const control = active.closest<HTMLElement>("[data-deck-key]"), run = control?.closest<HTMLElement>("[data-agent-review-deck]")?.dataset.agentReviewDeck;
  if (control) return () => {
    const deck = all(container, "[data-agent-review-deck]").find(item => deckRun(item) === run);
    const next = deck && all<HTMLTextAreaElement>(deck, "[data-deck-key]").find(item => item.dataset.deckKey === control.dataset.deckKey && !item.disabled && item.getClientRects().length > 0);
    next?.focus({ preventScroll: true });
    if (next?.matches("textarea") && active.matches("textarea")) next.setSelectionRange(...range);
  };
  const row = rowOf(active);
  if (!row) return null;
  if (active.matches("[data-agent-review-feedback]")) return () => {
    const input = again(cardId(row))?.querySelector<HTMLTextAreaElement>("[data-agent-review-feedback]");
    input?.focus({ preventScroll: true }); input?.setSelectionRange(...range);
  };
  const name = CONTROLS.find(control => active.hasAttribute("data-agent-review-" + control));
  return name ? () => focusOn(again(cardId(row))?.querySelector<HTMLElement>(`[data-agent-review-${name}]`) ?? again(cardId(row)) ?? container) : null;
}
