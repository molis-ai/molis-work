/**
 * A surface that is still loading after its wait says so, and nothing about the load ends (decision 70: no tiny limit
 * marks a healthy but slow view failed). The note is the only reachable node: the loading guard moves from the inert root
 * (and any inert ancestor) onto everything else, including nodes inserted while the note shows, such as the plugin frame.
 * The returned function puts the guard back exactly as it was and removes the note; the caller then settles as usual.
 *
 * Self-contained: the deferred client embeds it through `toString()`, the frame parent imports it.
 */
export function slowSurface(root: HTMLElement, text: (key: string) => string, reload?: () => void): () => void {
  if (!root.isConnected || root.querySelector(":scope > [data-ui-client-slow-notice]")) return () => {};
  const released: HTMLElement[] = [], guarded = new Set<Element>();
  const notice = document.createElement("div");
  const path = new Set<Element>();
  for (let node: HTMLElement | null = root; node; node = node.parentElement) {
    path.add(node);
    if (node.inert) released.push(node);
  }
  const guard = (node: Node) => {
    if (!(node instanceof Element) || node === notice || path.has(node) || guarded.has(node) || (node as HTMLElement).inert) return;
    (node as HTMLElement).inert = true;
    guarded.add(node);
  };
  // Every sibling under a released ancestor and every child of the root keep the guard; only the note is reachable.
  for (const node of released) for (const child of Array.from(node.children)) guard(child);
  for (const child of Array.from(root.children)) guard(child);
  for (const node of released) node.inert = false;
  const observer = new MutationObserver(records => { for (const record of records) record.addedNodes.forEach(guard); });
  for (const node of new Set([root, ...released])) observer.observe(node, { childList: true });
  let done = false;
  const dismiss = () => {
    if (done) return;
    done = true;
    observer.disconnect();
    notice.remove();
    for (const node of released) node.inert = true;
    for (const node of guarded) (node as HTMLElement).inert = false;
  };
  notice.dataset.uiClientSlowNotice = "true";
  notice.setAttribute("role", "status");
  notice.setAttribute("aria-live", "polite");
  notice.style.cssText = "position:absolute;right:12px;top:12px;z-index:30;display:flex;align-items:center;gap:8px;max-width:calc(100% - 24px);"
    + "padding:6px 6px 6px 12px;background:var(--popover,var(--paper));color:var(--ink);border:1px solid var(--control-border);"
    + "border-radius:var(--r-card,12px);box-shadow:var(--lift-2)";
  const words = document.createElement("span");
  words.className = "mw-note";
  words.textContent = text("workbench.slow-surface.still-loading");
  notice.append(words);
  const button = (label: string, act: () => void) => {
    const control = document.createElement("button");
    control.type = "button";
    control.className = "mw-btn mw-btn--ghost";
    control.textContent = label;
    control.addEventListener("click", () => {
      dismiss();
      act();
    }, { once: true });
    notice.append(control);
    return control;
  };
  if (reload) button(text("workbench.slow-surface.reload"), reload).dataset.uiClientSlowReload = "true";
  button(text("common.control.close"), () => {}).dataset.uiClientSlowClose = "true";
  root.prepend(notice);
  return dismiss;
}
