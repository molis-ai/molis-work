/** Places someone else fills: the workbench's Help button, the objects the shell draws and the shared repeat editor. A repaint leaves what is in them alone. */
const FILLED = "[data-help-slot],[data-wb-slot],[data-wi-pattern]";

/** What makes a node the same one after a repaint. A control is the same only while it does the same thing to the same record. */
function identity(node: Node): string {
  if (!(node instanceof HTMLElement)) return node.nodeName;
  const { wbKey, wbAct, wbValue, wbSlot, kind, id } = node.dataset;
  return JSON.stringify([node.tagName, node.classList[0], node.getAttribute("aria-labelledby"), wbKey, wbAct, wbValue, wbSlot, kind, id]);
}

const CONTROL = "input,textarea";
type Field = HTMLInputElement | HTMLTextAreaElement;
const isSwitch = (node: Element): node is HTMLInputElement => node instanceof HTMLInputElement && (node.type === "checkbox" || node.type === "radio");
const isField = (node: Element): node is Field => node instanceof HTMLTextAreaElement || node instanceof HTMLInputElement && !isSwitch(node);
/**
 * A control that was used once no longer follows its marks. A switch stands as the page says; words follow what is kept, unless the person has
 * typed something else there that is not kept yet (`was`: what the page said before).
 */
function settle(kept: Element, fresh: Element, was: string | null): void {
  if (isSwitch(kept) && isSwitch(fresh)) kept.checked = fresh.defaultChecked;
  else if (isField(kept) && isField(fresh) && was !== null && fresh.defaultValue !== was && kept.value.trim() === was.trim()) kept.value = fresh.defaultValue;
}

/**
 * Brings `live` to what `next` says and keeps every node that is still the same one, so a press under way ends on the control it
 * began on and the focus stays where it is. `setHtmlIfChanged` replaces all of a changed region, the Help button in its head included.
 */
export function patch(live: Element, next: ParentNode): void {
  const held = [...live.childNodes];
  const nodes = [...next.childNodes].map(fresh => {
    const key = identity(fresh);
    const at = held.findIndex(node => identity(node) === key && (node instanceof HTMLElement || node.isEqualNode(fresh)));
    const kept = held[at];
    if (!kept) return fresh;
    held.splice(at, 1);
    // The marks of a switch can be the same while it stands the other way: one that was pressed, and what it asked for refused.
    if (kept instanceof HTMLElement && fresh instanceof HTMLElement && !kept.matches(FILLED) && (!kept.isEqualNode(fresh) || kept.matches(CONTROL) || kept.querySelector(CONTROL))) {
      const was = isField(kept) ? kept.defaultValue : null;
      for (const name of kept.getAttributeNames()) if (!fresh.hasAttribute(name)) kept.removeAttribute(name);
      for (const { name, value } of fresh.attributes) if (kept.getAttribute(name) !== value) kept.setAttribute(name, value);
      patch(kept, fresh);
      settle(kept, fresh, was);
    }
    return kept;
  });
  for (const node of held) node.remove();
  nodes.forEach((node, index) => { if (live.childNodes[index] !== node) live.insertBefore(node, live.childNodes[index] ?? null); });
}
