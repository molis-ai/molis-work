/** S-30. A tool in its own side document only hears the same-origin page around it. */
export const paneMessages = {
  fromParent: (event: MessageEvent) =>
    window.parent !== window && event.source === window.parent && event.origin === location.origin && typeof event.data?.type === "string",
};

/**
 * On the page, the side panel's plugin frame (`#side-panel iframe[data-side-frame]`) a message came from, when it came from
 * this origin and from the window of one of those frames, else null (S-30). One check: `sideForward.from`, and the
 * context bus for what a side view has in hand (browser/contextual/bus.ts).
 */
export const sideFrameFrom = (event: MessageEvent) =>
  (event.origin === location.origin &&
    typeof event.data?.type === "string" &&
    [...document.querySelectorAll<HTMLIFrameElement>("#side-panel iframe[data-side-frame]")].find(
      (node) => node.contentWindow === event.source,
    )) ||
  null;

/**
 * The page events a plugin's side view may hand to the page (S-30): a side view is its own document, so the shared dialogs
 * and cards that live on the page (placement) would not hear what it dispatches. Its document sends each of these names
 * up as `{ type: "molis:side-forward", name, detail }`. On the page, `from(event)` is `sideFrameFrom`;
 * `event(name, detail)` makes the event to dispatch on the page's window, or null for a
 * name not listed here. One list, read by both ends: `names` to listen, `event` to dispatch.
 */
export const sideForward = (() => {
  const make: Record<string, (detail: unknown) => CustomEvent> = {
    "molis:surface-interaction": () => new CustomEvent("molis:surface-interaction"),
    "molis:placement-convert": (detail) => new CustomEvent("molis:placement-convert", { detail }),
    "molis:placement-request": (detail) => new CustomEvent("molis:placement-request", { detail }),
    "molis:placement-result": (detail) => new CustomEvent("molis:placement-result", { detail }),
    "molis:assistant-message": (detail) => new CustomEvent("molis:assistant-message", { detail }),
  };
  return {
    names: Object.keys(make),
    from: sideFrameFrom,
    event: (name: unknown, detail: unknown) => (typeof name === "string" && Object.hasOwn(make, name) ? make[name](detail) : null),
  };
})();
