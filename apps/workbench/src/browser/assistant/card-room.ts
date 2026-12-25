/** What a card that waits for approval is marked with: in a subtask's conversation where that opens, in the conversation itself the proposal under its round. */
const WAITING = "[data-follow-head], .assistant-card--review[data-review]";
/** The air left between the card and the edge of the conversation. */
const GAP = 16;

const seen = (root: ParentNode, selector: string) => [...root.querySelectorAll<HTMLElement>(selector)].find(node => node.getClientRects().length > 0);

/**
 * The panel keeps one height, and beside the tasks the conversation's part of it is shorter than a card that waits for approval. While
 * one waits in the conversation in front, the panel asks for the room that shows the whole of it (specs/conversation-execution-ui); the
 * styles stop it at the top of the window. It grows once and stays so, whichever card of several is on show, and goes back when nothing
 * waits there. Someone reading further back is left alone: neither happens until they come back to the newest.
 */
export function roomForCard(panel: HTMLElement, signal: AbortSignal): void {
  let room = 0, watched: HTMLElement | undefined;
  const paint = (opened: boolean) => {
    if (!room && !panel.querySelector(WAITING)) return;
    const conversation = panel.hasAttribute("data-max") ? undefined : seen(panel, "[data-follow]");
    if (!opened && conversation?.dataset.follow === "detached") return;
    const head = conversation && seen(conversation, WAITING), card = head?.closest<HTMLElement>("[data-agent-review-deck]") ?? head;
    if (card !== watched) {
      if (watched) resized.unobserve(watched);
      if (card) resized.observe(card);
      watched = card;
    }
    const need = conversation && head && card
      ? Math.ceil(panel.offsetHeight - conversation.clientHeight + card.getBoundingClientRect().bottom - head.getBoundingClientRect().top + GAP) : 0;
    const next = need && !opened ? Math.max(room, need) : need;
    if (next === room) return;
    room = next;
    if (room) panel.style.setProperty("--assistant-card-room", room + "px"); else panel.style.removeProperty("--assistant-card-room");
  };
  const resized = new ResizeObserver(() => paint(false));
  const changed = new MutationObserver(records => paint(records.some(({ target, attributeName, oldValue }) =>
    // Another conversation is in front, or this one has only now been opened: nobody is reading in it yet.
    target === panel ? attributeName !== null : attributeName === "data-follow" && oldValue === null)));
  changed.observe(panel, { subtree: true, childList: true, attributes: true, attributeOldValue: true, attributeFilter: ["hidden", "data-max", "data-record", "data-follow", "data-follow-head"] });
  signal.addEventListener("abort", () => { resized.disconnect(); changed.disconnect(); }, { once: true });
}
