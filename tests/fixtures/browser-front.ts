import type { BrowserPageEntry } from "@molis-ai/molis-work-contracts/services/browser";

/** The Assistant's open conversation, in a page with no layout: what the side panel's browser takes the page it shows from. */
export function frontConversation(session: string) {
  const island = { dataset: { conversation: session }, contains: () => false }, panel = { hidden: false, isConnected: true, getClientRects: () => [{}] };
  const sockets: EventTarget[] = [];
  const page: BrowserPageEntry = { conversation_id: session, session_id: session, conversation_title: "对话", url: "https://example.org/", title: "", control: "person", away: false, half_filled: false, seen_at: 1 };
  return {
    /** What `document.querySelector` finds of it; undefined: not its business. */
    find: (selector: string): object | null | undefined => selector === "[data-assistant-island]" ? island : selector === "[data-assistant-panel]" ? panel
      : ["[data-tab-panes]", "[data-browser-pages-open]"].includes(selector) || selector.startsWith("[data-side-tools]") ? null : undefined,
    realm: {
      WebSocket: class extends EventTarget { constructor() { super(); sockets.push(this); } },
      MutationObserver: class { observe() {} }, requestAnimationFrame: () => 0, CSS: { escape: String },
    },
    /** The server lists that conversation's page, and the panel turns to it. */
    listed: (over: Partial<BrowserPageEntry> = {}) => sockets[0]!.dispatchEvent(new MessageEvent("message", { data: JSON.stringify({ type: "pages", pages: [{ ...page, ...over }] }) })),
  };
}
