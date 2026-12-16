import type { FrameBox, FrameScope } from "./types.js";

/**
 * Lays a trusted sibling over an opaque page (reviews, embedded views, platform areas): `holder` takes the part of `box` (in
 * the frame's coordinates) the frame shows and clips to it, and `inner` sits at the whole box inside it. `inner` keeps its own
 * height when `sized` is false. Says whether any of the box shows.
 */
export function overFrame(root: HTMLElement, owner: DOMRectReadOnly, holder: HTMLElement, inner: HTMLElement, box: FrameBox, sized = true): boolean {
  // Both absolute siblings already scroll with the containing block. Convert viewport coordinates
  // back to its padding origin exactly once.
  const bounds = root.getBoundingClientRect();
  const x = owner.left - bounds.left - root.clientLeft + root.scrollLeft;
  const y = owner.top - bounds.top - root.clientTop + root.scrollTop;
  const left = Math.max(0, box.x), top = Math.max(0, box.y), right = Math.min(owner.width, box.x + box.width), bottom = Math.min(owner.height, box.y + box.height);
  Object.assign(holder.style, { left: x + left + "px", top: y + top + "px",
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

// Colour, opacity and an unrelated spinner must not keep a layout alive. A sibling changing its size
// can displace the anchor, but a transform only moves the element itself and its descendants.
function affectsPosition(animation: Animation, path: Set<Element>) {
  const effect = animation.effect;
  if (animation.playState !== "running" || !(effect instanceof KeyframeEffect) || !effect.target) return false;
  const ancestor = path.has(effect.target);
  if (!ancestor && !(effect.target.parentElement && path.has(effect.target.parentElement))) return false;
  return effect.getKeyframes().some(key => Object.keys(key).some(property =>
    /^(margin|padding|width|height|minWidth|maxWidth|minHeight|maxHeight|flex|grid|gap|blockSize|inlineSize)/.test(property)
    || ancestor && /^(transform|translate|scale|rotate|offsetPath|offsetDistance|top|bottom|left|right|inset)/.test(property)));
}

type Layout = {
  anchors(): Element[];
  measure(moving: boolean, resized: Set<Element>): void;
  invalidatePage?(records?: MutationRecord[]): void;
};
const layouts = new WeakMap<FrameScope, ReturnType<typeof pageLayout>>();

/** All sibling kinds in one document share the same visible lifetime, observers and scheduled frame. */
export function frameLayout(scope: FrameScope, entries: { readonly size: number }, layout: Layout) {
  let update = layouts.get(scope);
  if (!update) { update = pageLayout(scope); layouts.set(scope, update); }
  return () => update(layout, entries.size > 0);
}

function pageLayout(scope: FrameScope) {
  let stop: (() => void) | undefined, scheduled = 0;
  const active = new Set<Layout>(), watched = new Set<Element>(), resized = new Set<Element>();
  const resize = new ResizeObserver(entries => {
    for (const entry of entries) resized.add(entry.target);
    changed();
  });
  const queue = () => {
    if (!scheduled && active.size && scope.visible) scheduled = requestAnimationFrame(sample);
  };
  const changed = () => {
    // Another slot may already have queued the frame. Each visible place still needs to disarm once.
    for (const layout of active) layout.invalidatePage?.();
    queue();
  };
  const nearby = (node: Node) => watched.has(node as Element) || node.parentElement && watched.has(node.parentElement);
  const mutations = new MutationObserver(records => {
    // Even distant content can reflow the page. Sample it once, but only disarm affected places.
    const page = [...active].some(layout => layout.invalidatePage);
    if (page) for (const layout of active) layout.invalidatePage?.(records);
    if (page || records.some(({ target }) => nearby(target))) queue();
  });
  const sample = () => {
    scheduled = 0;
    if (!scope.visible) return;
    const path = new Set<Element>();
    for (const layout of active) for (const anchor of layout.anchors()) {
      for (let node: Element | null = anchor; node && !path.has(node); node = node.parentElement) path.add(node);
    }
    for (const node of watched) if (!path.has(node)) { resize.unobserve(node); watched.delete(node); }
    for (const node of path) if (!watched.has(node)) { watched.add(node); resize.observe(node); }
    // Check live effects, so even removing the animated node or cancelling halfway leaves one final sample.
    const moving = document.getAnimations().some(animation => affectsPosition(animation, path));
    for (const layout of active) layout.measure(moving, resized);
    resized.clear();
    mutations.takeRecords(); // Ignore our own placement, mounting and readiness writes.
    if (moving && stop) queue();
  };
  const watch = (signal: AbortSignal) => {
    const options = { capture: true, signal };
    for (const name of ["scroll", "scrollend", "resize", "load", "error", "toggle", "molis:side-shown", "molis-work:place-changed"])
      window.addEventListener(name, changed, options);
    for (const name of ["transitionrun", "transitionstart", "transitionend", "transitioncancel", "animationstart", "animationend", "animationcancel"])
      window.addEventListener(name, event => { if (event.target instanceof Element && nearby(event.target)) changed(); }, options);
    for (const name of ["resize", "scroll"]) window.visualViewport?.addEventListener(name, changed, options);
    for (const name of ["loadingdone", "loadingerror"]) document.fonts.addEventListener(name, changed, options);
    mutations.observe(document.documentElement, { subtree: true, childList: true, characterData: true, attributes: true });
    queue();
    return () => {
      mutations.disconnect(); resize.disconnect(); watched.clear(); resized.clear();
      cancelAnimationFrame(scheduled); scheduled = 0;
    };
  };
  return (layout: Layout, enabled: boolean) => {
    if (enabled) active.add(layout); else active.delete(layout);
    if (!active.size) { stop?.(); stop = undefined; }
    else if (!stop) stop = scope.whenVisible(watch);
    else queue();
  };
}

/** A pending measurement can only suspend a press. The shell still verifies the rectangle it actually draws. */
export type PlaceBox = FrameBox & { pending?: "measure" | "motion" };

// A change to the place, its ancestors or the flow before them can invalidate the last box immediately.
// Text edits and status updates elsewhere go through the next sample's normal box comparison.
function mayMove(place: Element, { type, target, attributeName, previousSibling }: MutationRecord) {
  const before = (node: Node) => Boolean(node.compareDocumentPosition(place) & Node.DOCUMENT_POSITION_FOLLOWING);
  if (type === "childList") return target.contains(place) && (!previousSibling || !previousSibling.contains(place) && before(previousSibling));
  if (type !== "attributes" || !["class", "style", "hidden", "open", "width", "height"].includes(attributeName!)) return false;
  return target.contains(place) || target.parentElement?.contains(place) && before(target);
}

/** The page's half of every sibling. Resend after mounting or becoming visible even if the box did not move. */
export function childPlaces(scope: FrameScope, report: (id: number, box: PlaceBox | null) => void, gone: (id: number) => void, kind?: "framed") {
  const places = new Map<number, { element: HTMLElement; last?: PlaceBox | null }>();
  const visible = new WeakSet<Element>();
  // The browser includes clipping by scroll containers inside the opaque frame. A positive threshold distinguishes
  // a visible sliver from edges that only touch. Offscreen slots still need their initial and resized height.
  const intersection = kind === "framed" ? new IntersectionObserver(entries => {
    for (const entry of entries) {
      if (entry.isIntersecting && entry.intersectionRatio > 0) visible.add(entry.target);
      else visible.delete(entry.target);
    }
    schedule();
  }, { threshold: Number.EPSILON }) : null;
  const untrack = (id: number) => {
    const place = places.get(id);
    if (!place) return;
    intersection?.unobserve(place.element);
    visible.delete(place.element); places.delete(id);
    schedule();
  };
  const schedule = frameLayout(scope, places, {
    anchors: () => Array.from(places.values(), place => place.element),
    measure(moving, resized) {
      const covered = document.body.hidden || document.querySelector("dialog[open]");
      for (const [id, place] of places) {
        if (!place.element.isConnected) { untrack(id); gone(id); continue; }
        const inView = !intersection || visible.has(place.element);
        if (!inView && place.last?.inView === false && !resized.has(place.element)) continue;
        const box = place.element.getBoundingClientRect();
        const value: PlaceBox | null = covered || !place.element.checkVisibility({ visibilityProperty: true }) || !box.width ? null
          : { x: box.x, y: box.y, width: box.width, height: box.height, room: pageRoom(place.element),
            ...inView ? {} : { inView: false }, ...intersection && moving ? { pending: "motion" } : {} };
        if (JSON.stringify(value) !== JSON.stringify(place.last)) { place.last = value; report(id, value); }
      }
    },
    invalidatePage(records) {
      // Do not leave the previous coordinates armed between a scroll/layout change and the next sample.
      if (intersection) for (const [id, place] of places) {
        if (!place.last || place.last.inView === false || place.last.pending) continue;
        if (records && place.element.isConnected && !records.some(record => mayMove(place.element, record))) continue;
        place.last = { ...place.last, pending: "measure" };
        report(id, place.last);
      }
    },
  });
  scope.own(() => intersection?.disconnect());
  scope.whenVisible(() => () => {
    for (const [id, place] of places) {
      if (scope.alive && place.last) report(id, null);
      place.last = undefined;
    }
  });
  return {
    track(id: number, element: HTMLElement) {
      places.set(id, { element });
      intersection?.observe(element);
      schedule();
    },
    untrack,
    resend(id: number) {
      const place = places.get(id);
      if (place) { place.last = undefined; schedule(); }
    },
  };
}
