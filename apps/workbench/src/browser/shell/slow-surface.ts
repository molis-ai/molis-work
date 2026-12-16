/** A restored tab can paint one frame before the browser composites its iframe. Its static ring stays behind the opaque page. */
export function setSurfaceState(root: HTMLElement, state: "loading" | "ready" | "idle" | "failed"): void {
  const loading = state === "loading";
  root.dataset.uiClientState = state;
  root.inert = loading;
  if (loading) root.setAttribute("aria-busy", "true");
  else root.removeAttribute("aria-busy");

  const existing = root.querySelector<HTMLElement>(":scope > [data-ui-client-ring]");
  const behind = state === "ready" && root.dataset.pluginSlot === "workbench.main" && root.hasAttribute("data-work-surface");
  const icon = loading ? "running" : behind ? "doing" : undefined;
  if (existing?.dataset.mwState === icon) return;
  existing?.remove();
  if (!icon) return;
  // Mount a still ring directly. Changing a live ring's state would animate the transition behind the page.
  const ring = root.ownerDocument.createElement("span");
  ring.dataset.mwState = icon;
  ring.dataset.uiClientRing = "";
  ring.setAttribute("aria-hidden", "true");
  ring.style.cssText = "position:absolute;inset:0;margin:auto;width:24px;height:24px;--ring-size:24px;pointer-events:none";
  if (loading) {
    ring.className = "mw-spinner";
    // Composite just the moving 24px ring. Chromium otherwise allocates a backing store for the whole sheet.
    ring.style.willChange = "transform";
  }
  root.prepend(ring);
}

/**
 * A surface that is still loading after its wait says so, and nothing about the load ends (decision 70: no tiny limit
 * marks a healthy but slow view failed). The note is the only reachable node: the loading guard moves from the inert root
 * (and an inert loading ancestor, such as a side view's root) onto everything else, including nodes inserted while the note
 * shows, such as the plugin frame. Only a loading guard moves: an inert node that is not loading (`aria-busy`) belongs to someone
 * else (an account switch, a draft flush, another frame's modal) and is never touched, so the note stays unreachable under it.
 * The returned function puts back only what it moved and removes the note; the caller then settles as usual.
 *
 * Self-contained: the deferred client embeds it through `toString()`, the frame parent imports it.
 */
export function slowSurface(root: HTMLElement, text: (key: string) => string, reload?: () => void): () => void {
  if (!root.isConnected || root.querySelector<HTMLElement>(":scope > [data-ui-client-slow-notice]")) return () => {};
  const released: HTMLElement[] = [],
    guarded = new Set<Element>();
  const doc = root.ownerDocument;
  const notice = doc.createElement("div");
  // The root and its ancestors, nearest first; everything below the outermost loading guard that is not on this path stays guarded.
  const chain: HTMLElement[] = [];
  for (let node: HTMLElement | null = root; node; node = node.parentElement) {
    chain.push(node);
    if (node.inert && node.getAttribute("aria-busy") === "true") released.push(node);
  }
  const path = new Set<Node>(chain);
  const covered = chain.slice(0, Math.max(1, chain.indexOf(released.at(-1) ?? root) + 1));
  const guard = (node: Node) => {
    if (node.nodeType !== 1 || node === notice || path.has(node) || guarded.has(node as Element) || (node as HTMLElement).inert) return;
    (node as HTMLElement).inert = true;
    guarded.add(node as Element);
  };
  for (const node of covered) for (const child of Array.from(node.children)) guard(child);
  for (const node of released) node.inert = false;
  const observer = new MutationObserver((records) => {
    for (const record of records) record.addedNodes.forEach(guard);
  });
  for (const node of covered) observer.observe(node, { childList: true });
  let done = false;
  const dismiss = () => {
    if (done) return;
    done = true;
    observer.disconnect();
    notice.remove();
    // Only a guard still loading is put back: one its owner has settled meanwhile stays as its owner left it.
    for (const node of released) if (node.isConnected && node.getAttribute("aria-busy") === "true") node.inert = true;
    for (const node of guarded) (node as HTMLElement).inert = false;
  };
  notice.dataset.uiClientSlowNotice = "true";
  notice.setAttribute("role", "status");
  notice.setAttribute("aria-live", "polite");
  notice.style.cssText =
    "position:absolute;right:12px;top:12px;z-index:30;display:flex;align-items:center;gap:8px;max-width:calc(100% - 24px);" +
    "padding:6px 6px 6px 12px;background:var(--popover,var(--paper));color:var(--ink);border:1px solid var(--control-border);" +
    "border-radius:var(--r-card,12px);box-shadow:var(--lift-2)";
  const words = doc.createElement("span");
  words.className = "mw-note";
  words.textContent = text("workbench.slow-surface.still-loading");
  notice.append(words);
  const button = (label: string, act: () => void) => {
    const control = doc.createElement("button");
    control.type = "button";
    control.className = "mw-btn mw-btn--ghost";
    control.textContent = label;
    control.addEventListener(
      "click",
      () => {
        dismiss();
        act();
      },
      { once: true },
    );
    notice.append(control);
    return control;
  };
  if (reload) button(text("workbench.slow-surface.reload"), reload).dataset.uiClientSlowReload = "true";
  button(text("common.control.close"), () => {}).dataset.uiClientSlowClose = "true";
  root.prepend(notice);
  return dismiss;
}
