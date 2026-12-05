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
  // Only the page can see its own scrolling boxes: a platform area no taller than this can always be scrolled wholly into view.
  const room = (element: HTMLElement) => {
    let tallest = innerHeight;
    for (let node = element.parentElement; node && node !== document.documentElement; node = node.parentElement) {
      const style = getComputedStyle(node);
      if (style.overflowX !== "visible" || style.overflowY !== "visible") tallest = Math.min(tallest, node.clientHeight);
    }
    return Math.max(0, Math.floor(tallest));
  };
  const frame = () => {
    scheduled = 0;
    for (const [id, place] of places) {
      if (!place.element.isConnected) { untrack(id); gone(id); continue; }
      const inView = !intersection || visible.has(place.element);
      if (!inView && place.last && !changed.has(place.element)) continue;
      changed.delete(place.element);
      const box = place.element.getBoundingClientRect();
      const value = document.body.hidden || document.querySelector("dialog[open]") || !place.element.checkVisibility() || !box.width ? null
        : { x: box.x, y: box.y, width: box.width, height: box.height, room: room(place.element), ...(inView ? {} : { inView: false }) };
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
