const CONTROL_KEYS = ["data-feed-view", "data-feed-filter-trigger", "data-feed-filter-reset", "data-feed-current-sync", "data-feed-entry-id", "data-feed-page", "data-feed-material-page",
  "data-feed-action", "data-open-source-record", "data-retry-feed-detail"] as const;

/** Find the same reading control after a refresh or a language change. */
export function feedFocusReplacement(focused: Element, next: ParentNode): HTMLElement | null {
  if (focused.hasAttribute("data-feed-filter-option")) {
    const group = CSS.escape(focused.getAttribute("data-feed-filter-option")!);
    const value = CSS.escape(focused.getAttribute("data-feed-filter-value")!);
    return next.querySelector<HTMLElement>(`[data-feed-filter-option="${group}"][data-feed-filter-value="${value}"]`);
  }
  const key = CONTROL_KEYS.find(name => focused.hasAttribute(name));
  if (key === "data-feed-page" || key === "data-feed-material-page") return next.querySelector<HTMLElement>(`[${key}]:not([hidden])`);
  if (key) return next.querySelector<HTMLElement>(`[${key}="${CSS.escape(focused.getAttribute(key)!)}"]`);
  if (focused.localName !== "summary") return null;
  const details = focused.parentElement;
  if (details?.matches(".feed-materials")) return next.querySelector<HTMLElement>(".feed-materials > summary");
  const material = details?.dataset.feedMaterialContent;
  return material === undefined ? null : next.querySelector<HTMLElement>(`[data-feed-material-content="${CSS.escape(material)}"] > summary`);
}
