import type { FrameBox, FrameScope } from "./types.js";

/**
 * Lays a trusted sibling over an opaque page (reviews, embedded views, platform areas): `holder` takes the part of `box` (in
 * the frame's coordinates) the frame shows and clips to it, and `inner` sits at the whole box inside it. `inner` keeps its own
 * height when `sized` is false. Says whether any of the box shows.
 */
export function overFrame(root: HTMLElement, owner: DOMRectReadOnly, holder: HTMLElement, inner: HTMLElement, box: FrameBox, sized = true): boolean {
  const bounds = root.getBoundingClientRect();
  const left = Math.max(0, box.x), top = Math.max(0, box.y), right = Math.min(owner.width, box.x + box.width), bottom = Math.min(owner.height, box.y + box.height);
  Object.assign(holder.style, { left: owner.left - bounds.left + left + "px", top: owner.top - bounds.top + top + "px",
    width: Math.max(0, right - left) + "px", height: Math.max(0, bottom - top) + "px" });
  Object.assign(inner.style, { left: box.x - left + "px", top: box.y - top + "px", width: box.width + "px", ...sized ? { height: box.height + "px" } : {} });
  return right > left && bottom > top;
}

/**
 * Only the page can see its own scrolling boxes: a platform area no taller than this can always be scrolled wholly into view.
 * It is the window's height and that of every box around `element` that clips and whose height does not follow its content: a
 * set height (a percentage when its parent's is set), a box pinned at both top and bottom, a flex or grid item stretched by a
 * parent whose height is set, or the cap of a `max-height`. A box that grows with what is in it is left out, or an area pressed
 * low would keep it low and never grow back. A browser without typed computed styles counts every clipping box.
 */
export function pageRoom(element: HTMLElement): number {
  const root = document.documentElement;
  const known = new Map<Element, boolean>();
  const keyword = (map: StylePropertyMapReadOnly, name: string) => String(map.get(name) ?? "auto");
  const stretched = (self: string, items: string) => self === "stretch" || ((self === "auto" || self === "normal") && (items === "normal" || items === "stretch"));
  const set = (node: Element | null): boolean => {
    if (!node || node === root) return true;
    const seen = known.get(node);
    if (seen !== undefined) return seen;
    known.set(node, false);
    const map = node.computedStyleMap(), style = getComputedStyle(node);
    const height = keyword(map, "height");
    let answer = false;
    if (height !== "auto" && !height.startsWith("fit-content") && !height.endsWith("-content")) answer = !height.includes("%") || set(node.parentElement);
    else if ((style.position === "absolute" || style.position === "fixed") && style.top !== "auto" && style.bottom !== "auto") answer = true;
    else if (node.parentElement) {
      const parent = getComputedStyle(node.parentElement);
      if (parent.display.endsWith("flex")) {
        answer = parent.flexDirection.startsWith("column")
          ? (Number(style.flexGrow) > 0 || keyword(map, "flex-basis") !== "auto") && set(node.parentElement)
          : stretched(style.alignSelf, parent.alignItems) && set(node.parentElement);
      } else if (parent.display.endsWith("grid")) answer = stretched(style.alignSelf, parent.alignItems) && set(node.parentElement);
    }
    known.set(node, answer);
    return answer;
  };
  let tallest = innerHeight;
  for (let node = element.parentElement; node && node !== root; node = node.parentElement) {
    const style = getComputedStyle(node);
    if (style.overflowX === "visible" && style.overflowY === "visible") continue;
    if (typeof node.computedStyleMap !== "function" || set(node)) { tallest = Math.min(tallest, node.clientHeight); continue; }
    const cap = style.maxHeight.endsWith("px") ? Number.parseFloat(style.maxHeight) : NaN;
    if (!Number.isFinite(cap)) continue;
    // The cap in the box's own inner height: less its borders and scrollbar, or plus its padding.
    tallest = Math.min(tallest, style.boxSizing === "border-box" ? cap - (node.offsetHeight - node.clientHeight)
      : cap + Number.parseFloat(style.paddingTop) + Number.parseFloat(style.paddingBottom));
  }
  return Math.max(0, Math.floor(tallest));
}

/**
 * The page's half of every such sibling: reports, every frame while it has places, where each empty element is, in the frame's
 * coordinates. A hidden document, an open dialog, an element that is not rendered or has no width reports `null`; an element
 * that left the document calls `gone`. Framed areas follow only intersecting slots. `resend` reports a place again
 * even if it has not moved (the shell has just drawn it).
 */
export function childPlaces(scope: FrameScope, report: (id: number, box: FrameBox | null) => void, gone: (id: number) => void, kind?: "framed") {
  const places = new Map<number, { element: HTMLElement; last: string }>();
  const visible = new WeakSet<Element>(), changed = new WeakSet<Element>();
  // The browser includes clipping by scroll containers inside the opaque frame. A positive threshold distinguishes
  // a visible sliver from edges that only touch. Offscreen slots still report their size on placement and resize.
  const intersection = kind === "framed" ? new IntersectionObserver(entries => {
    for (const entry of entries) {
      if (entry.isIntersecting && entry.intersectionRatio > 0) visible.add(entry.target);
      else visible.delete(entry.target);
      changed.add(entry.target);
    }
  }, { threshold: Number.EPSILON }) : null;
  const resize = intersection && new ResizeObserver(entries => { for (const entry of entries) changed.add(entry.target); });
  const untrack = (id: number) => {
    const place = places.get(id);
    if (!place) return;
    intersection?.unobserve(place.element); resize?.unobserve(place.element);
    visible.delete(place.element); places.delete(id);
  };
  let scheduled = 0;
  const frame = () => {
    scheduled = 0;
    for (const [id, place] of places) {
      if (!place.element.isConnected) { untrack(id); gone(id); continue; }
      const inView = !intersection || visible.has(place.element);
      if (!inView && place.last && !changed.has(place.element)) continue;
      changed.delete(place.element);
      const box = place.element.getBoundingClientRect();
      const value = document.body.hidden || document.querySelector("dialog[open]") || !place.element.checkVisibility() || !box.width ? null
        : { x: box.x, y: box.y, width: box.width, height: box.height, room: pageRoom(place.element), ...(inView ? {} : { inView: false }) };
      const text = JSON.stringify(value);
      if (text !== place.last) { place.last = text; report(id, value); }
    }
    if (places.size) scheduled = requestAnimationFrame(frame);
  };
  scope.own(() => { cancelAnimationFrame(scheduled); intersection?.disconnect(); resize?.disconnect(); });
  // Back in view, every framed place is reported afresh: the shell forgot them while the frame was hidden and mounts only what is reported now.
  if (intersection) scope.whenVisible(() => {
    for (const place of places.values()) place.last = "";
    if (places.size && !scheduled) scheduled = requestAnimationFrame(frame);
  });
  return {
    track(id: number, element: HTMLElement) {
      places.set(id, { element, last: "" });
      intersection?.observe(element); resize?.observe(element);
      if (!scheduled) scheduled = requestAnimationFrame(frame);
    },
    untrack,
    resend(id: number) { const place = places.get(id); if (place) place.last = ""; },
  };
}
