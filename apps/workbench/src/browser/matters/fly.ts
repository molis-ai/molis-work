/**
 * The line moves as one thing (122-2): from the page to the place beside the page a step led to, and from one step to the next. Its dots go
 * straight, the words shrink or grow with them. Who asked for less motion sees the end at once.
 */
const EASE = "cubic-bezier(.45,.05,.15,1)";
export const still = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
interface Mark { readonly x: number; readonly y: number; readonly textX: number; readonly textY: number; readonly size: number }
export type Marks = ReadonlyMap<string, Mark>;

export function marksOf(root: ParentNode | null): Marks {
  const marks = new Map<string, Mark>();
  for (const stop of root?.querySelectorAll<HTMLElement>("[data-mt-key]") ?? []) {
    const dot = stop.querySelector<HTMLElement>(":scope>i"), text = stop.querySelector<HTMLElement>("[data-mt-text]");
    if (!dot || !text || !stop.getClientRects().length) continue;
    const at = dot.getBoundingClientRect(), words = text.getBoundingClientRect();
    marks.set(stop.dataset.mtKey!, { x: at.left + at.width / 2, y: at.top + at.height / 2, textX: words.left, textY: words.top, size: parseFloat(getComputedStyle(text).fontSize) });
  }
  return marks;
}

export function fly(from: Marks, root: ParentNode, duration = 460): void {
  if (still() || !from.size) return;
  const to = marksOf(root);
  for (const stop of root.querySelectorAll<HTMLElement>("[data-mt-key]")) {
    const key = stop.dataset.mtKey!, a = from.get(key), b = to.get(key), timing: KeyframeAnimationOptions = { duration, easing: EASE, fill: "backwards" };
    if (!b) continue;
    if (!a) { stop.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 260, delay: duration * .4, easing: "ease-out", fill: "backwards" }); continue; }
    if (Math.abs(a.x - b.x) < 1 && Math.abs(a.y - b.y) < 1 && a.size === b.size) continue;
    stop.animate([{ transform: `translate(${a.x - b.x}px,${a.y - b.y}px)` }, { transform: "none" }], timing);
    if (a.size !== b.size) stop.querySelector<HTMLElement>("[data-mt-text]")!.animate([
      { transformOrigin: "0 0", transform: `translate(${a.textX - a.x - b.textX + b.x}px,${a.textY - a.y - b.textY + b.y}px) scale(${a.size / b.size})` }, { transformOrigin: "0 0", transform: "none" }], timing);
  }
}
