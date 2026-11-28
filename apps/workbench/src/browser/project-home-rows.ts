import { takeWordsInPlace } from "@molis-ai/molis-work-plugin-sdk/ui";

/** With `inPlace` (a language switch), a row drawn in other words keeps its nodes and takes the new words (SCS-12). */
export function reconcileSurfaceRows(root: HTMLElement, html: string, retainedMarkup: WeakMap<Element, string>, inPlace = false) {
  const doc = root.ownerDocument, focus = doc.activeElement;
  const focused = focus && root.contains(focus) ? focus.closest("[data-home-row]") : null;
  const rowKey = focused?.getAttribute("data-home-row");
  const action = focus?.getAttribute("data-presentation-action");
  const title = focus?.matches(".mw-presentation__row-title");
  const menu = focus?.matches(".mw-presentation__more summary");
  const template = doc.createElement("template");
  template.innerHTML = html;
  template.content.querySelectorAll("[data-home-row-peek] .mw-presentation__row-title").forEach(node => {
    node.setAttribute("aria-haspopup", "dialog");
    node.setAttribute("role", "button");
  });
  // A name that opens the object itself is a button too, to a screen reader as to the hand.
  template.content.querySelectorAll("[data-home-row-open] .mw-presentation__row-title").forEach(node => node.setAttribute("role", "button"));
  // Keep open menus while the same controls are repainted with the current data.
  const retained = "[data-home-row], [data-surface-correction-reason], .surface-correction-default";
  template.content.querySelectorAll(retained).forEach(node => retainedMarkup.set(node, node.outerHTML));
  const branch = "[data-home-group], .home-rows";
  // Two lists of one section (what is new, and what is earlier) are two branches: each keeps its own rows.
  const key = (node: Element) => node.getAttribute("data-home-row") ?? node.getAttribute("data-home-group") ?? (node.matches(branch) ? node.className + " " + (node.getAttribute("data-home-rows") ?? "") : null);
  function patch(parent: Element, incoming: HTMLCollection) {
    const current = new Map([...parent.children].map(node => [key(node), node]));
    let next = parent.firstElementChild;
    for (const candidate of [...incoming]) {
      const id = key(candidate);
      const old = id === null ? next : current.get(id);
      let node = candidate;
      if (candidate.matches(retained)) {
        if (old && retainedMarkup.get(old) === retainedMarkup.get(candidate)) node = old;
        else if (old && inPlace) {
          node = takeWordsInPlace(old, candidate);
          if (node === old) retainedMarkup.set(old, retainedMarkup.get(candidate)!);
        }
      } else if (old?.isEqualNode(candidate)) node = old;
      else if (old && id !== null && candidate.matches(branch)) {
        for (const attr of [...old.attributes]) if (!candidate.hasAttribute(attr.name)) old.removeAttribute(attr.name);
        for (const attr of [...candidate.attributes]) if (old.getAttribute(attr.name) !== attr.value) old.setAttribute(attr.name, attr.value);
        patch(old, candidate.children);
        node = old;
      } else if (old && inPlace) node = takeWordsInPlace(old, candidate);
      if (node !== next) parent.insertBefore(node, next);
      next = node.nextElementSibling;
    }
    while (next) {
      const stale = next;
      next = next.nextElementSibling;
      stale.remove();
    }
  }
  patch(root, template.content.children);
  if (rowKey && doc.activeElement === doc.body) {
    if (focus?.isConnected && "focus" in focus) (focus as HTMLElement).focus({ preventScroll: true });
    else {
      const row = root.querySelector<HTMLElement>('[data-home-row="' + CSS.escape(rowKey) + '"]');
      const replacement = action ? row?.querySelector<HTMLElement>('[data-presentation-action="' + CSS.escape(action) + '"]')
        : title ? row?.querySelector<HTMLElement>(".mw-presentation__row-title") : menu ? row?.querySelector<HTMLElement>(".mw-presentation__more summary") : undefined;
      (replacement ?? row?.querySelector<HTMLElement>("button,summary,[tabindex]"))?.focus({ preventScroll: true });
    }
  }
}
