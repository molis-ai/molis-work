import { mount } from "../contextual/pane.js";
import type { MakeToolbar } from "../contextual/view.js";
import { paneMessages, sideForward } from "./pane-messages.js";

export function createSidePlace() {
  let place: unknown = null;
  if (window.parent !== window)
    addEventListener("message", (event) => {
      if (event.source === window.parent && event.origin === location.origin && event.data?.type === "molis:side-place")
        place = event.data.place ?? null;
    });
  return {
    ask: () => {
      if (window.parent !== window) parent.postMessage({ type: "molis:side-place?" }, location.origin);
    },
    current: () => place,
  };
}

export function bindSideBridge(toolbar: MakeToolbar) {
  // This document and the side panel around it (S-30): the page events the view may
  // hand up (sideForward) go to the page; an item the panel was asked to open here comes down as
  // molis:side-target and is handed, as it is, to the view's surface: the view finds it, nobody else reads the id.
  // What the person selects here is in hand (specs/context-program §21.4 W3-C): this document draws
  // the toolbar the top document sends it and sends the choices back, through the same checks.
  const messages = paneMessages,
    forwarded = sideForward,
    bridgeRoute = document.body.dataset.routePrefix || "";
  mount({ translate: globalThis.t.text, paneMessages: messages, route: (path) => bridgeRoute + path }, toolbar);
  if (window.parent !== window)
    for (const name of forwarded.names)
      addEventListener(name, (event) => {
        try {
          window.parent.postMessage({ type: "molis:side-forward", name, detail: (event as CustomEvent<unknown>).detail }, location.origin);
        } catch {
          /* a detail that cannot be copied stays in this document */
        }
      });
  const surface = document.querySelector("[data-side-view-root] > [data-work-surface]");
  let pendingItem: string | null;
  const pendingShelf: { name: string; detail: unknown }[] = [];
  const dispatchShelf = (name: string, detail: unknown) => {
    const init = detail !== null && detail !== undefined ? { detail } : undefined;
    if (name === "molis:shelf-refresh") window.dispatchEvent(new CustomEvent("molis:shelf-refresh", init));
    else if (name === "molis:shelf-notice") window.dispatchEvent(new CustomEvent("molis:shelf-notice", init));
  };
  const flush = () => {
    if (!surface || surface.hasAttribute("data-deferred-surface")) return;
    if (pendingItem) {
      const itemId = pendingItem;
      pendingItem = null;
      surface.dispatchEvent(new CustomEvent("molis-work:select-item", { detail: { itemId } }));
    }
    while (pendingShelf.length) {
      const next = pendingShelf.shift()!;
      dispatchShelf(next.name, next.detail);
    }
  };
  if (surface) new MutationObserver(flush).observe(surface, { attributes: true, attributeFilter: ["data-deferred-surface"] });
  addEventListener("message", (event) => {
    if (!messages.fromParent(event)) return;
    if (event.data.type === "molis:side-target") {
      const item = event.data.target && event.data.target.item;
      if (typeof item === "string" && item) {
        pendingItem = item;
        flush();
      }
      return;
    }
    if (event.data.type === "molis:shelf-desktop-event") {
      const name = event.data.name;
      if (name !== "molis:shelf-refresh" && name !== "molis:shelf-notice") return;
      if (surface && surface.hasAttribute("data-deferred-surface")) {
        pendingShelf.push({ name, detail: event.data.detail });
        return;
      }
      dispatchShelf(name, event.data.detail);
    }
  });
}
