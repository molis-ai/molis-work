/**
 * The landing slot while a tab, or a plugin's whole group, is dragged along the strip (specs/plugin-tab-groups; 91B-1 标签拖拽):
 * the slot stands where the drop would land at its full width at once, the dragged tab's own place is gone, and the tabs and
 * groups around them slide from where they were seen to where they now are (First, Last, Invert, Play), by transform only, so
 * nothing is laid out again for the motion. A move made while the last is still sliding starts from where things are seen.
 */
const MOVING = ".tab-item, .tab-group, [data-tab-reorder-slot], .tab-add-button";
const ID = "tab-slot";

export const createDragSlot = ({ ms, ease }: { ms: number; ease: string }) => {
  const still = () => matchMedia("(prefers-reduced-motion: reduce)").matches || document.documentElement.hasAttribute("data-craft-still");
  /** Run `change` on the strips (where the drop lands, and where the dragged tab left); what stayed slides, a new slot fades in. */
  const move = (strips: readonly HTMLElement[], change: () => void) => {
    const all = () => strips.flatMap((strip) => [...strip.querySelectorAll<HTMLElement>(MOVING)]);
    if (still()) {
      change();
      return;
    }
    const seen = new Map(all().map((node) => [node, node.getBoundingClientRect().left]));
    change();
    const now = all();
    for (const node of now) for (const motion of node.getAnimations()) if (motion.id === ID) motion.cancel();
    // Every read, then every write: one layout for the lot. A tab inside a group moves with it, so only its own part is its.
    const shift = new Map(now.flatMap((node) => (seen.has(node) ? [[node, seen.get(node)! - node.getBoundingClientRect().left] as const] : [])));
    for (const node of now) {
      const from = shift.get(node);
      if (from === undefined) {
        if (node.matches("[data-tab-reorder-slot]")) node.animate([{ opacity: 0 }, { opacity: 1 }], { duration: ms, easing: ease, id: ID });
        continue;
      }
      const group = node.parentElement?.closest<HTMLElement>(".tab-group");
      const own = from - ((group && shift.get(group)) || 0);
      if (Math.abs(own) >= 0.5) node.animate([{ transform: `translateX(${own}px)` }, { transform: "none" }], { duration: ms, easing: ease, id: ID });
    }
  };
  return {
    move,
    clear() {
      document.querySelectorAll<HTMLElement>("[data-tab-reorder-slot]").forEach((node) => node.remove());
    },
  };
};
