import type { AssistantSurfaceContext } from "@molis-ai/molis-work-contracts/services/assistant";

const shown = (node: HTMLElement | null): node is HTMLElement => Boolean(node?.isConnected && node.getClientRects().length);

/**
 * The AI conversations the person has in front of them, by their Agent Host sessions, the nearest first: the Assistant's while its panel
 * stands open, and the one the page they were last on says it shows (`AssistantSurfaceContext.conversation_id`). A list, a note or a task has none,
 * and neither has a conversation nothing has been said in.
 */
export function watchFrontConversations(heard: (conversations: readonly string[]) => void): void {
  const island = document.querySelector<HTMLElement>("[data-assistant-island]"), panel = document.querySelector<HTMLElement>("[data-assistant-panel]");
  const panes = document.querySelector<HTMLElement>("[data-tab-panes]");
  let last: HTMLElement | null = null, told: string | undefined, frame = 0;
  const surfaces = () => [...(panes ?? document).querySelectorAll<HTMLElement>("[data-assistant-context]")].filter((node) => !island?.contains(node));
  const ofSurface = (surface: HTMLElement | undefined) => {
    try { return (JSON.parse(surface?.getAttribute("data-assistant-context") || "{}") as Partial<AssistantSurfaceContext>).conversation_id; } catch { return undefined; }
  };
  const now = () => [shown(panel) && !panel.hidden ? island?.dataset.conversation : undefined, ofSurface(shown(last) ? last : surfaces().find(shown))]
    .filter((conversation) => typeof conversation === "string");
  const look = () => {
    frame = 0;
    const front = now(), as = front.join(" ");
    if (as !== told) { told = as; heard(front); }
  };
  const soon = () => { frame ||= requestAnimationFrame(look); };
  // In a split, the side the person last touched.
  const touched = (event: Event) => {
    const surface = (event.target as Element | null)?.closest?.<HTMLElement>("[data-assistant-context]");
    if (surface && panes?.contains(surface) && surface !== last) { last = surface; soon(); }
  };
  document.addEventListener("focusin", touched, true);
  document.addEventListener("pointerdown", touched, true);
  document.addEventListener("molis-work:place-changed", soon);
  const observer = new MutationObserver(soon);
  if (panes) observer.observe(panes, { subtree: true, attributes: true, attributeFilter: ["data-assistant-context", "hidden"] });
  if (island) observer.observe(island, { attributes: true, attributeFilter: ["data-conversation"] });
  if (panel) observer.observe(panel, { attributes: true, attributeFilter: ["hidden"] });
  look();
}
