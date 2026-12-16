import { frameLayout, overFrame, type PlaceBox } from "./over-frame.js";
import type { FrameScope, Translate } from "./types.js";

/**
 * A platform area drawn outside an opaque plugin page, over a place the page keeps for it (a connection card, an install sheet, a
 * surface slot). The page only reports where its empty element is; the trusted document draws the
 * area as a sibling of the frame while the place is in view. All kinds share the page's registry and its checks for a
 * real, deliberate press.
 */

/** Narrower than this the area is not drawn; a page narrower than it hides the area. */
const FRAMED_AREA_MIN_WIDTH = 280;
/** The width from which an area takes its wide height step. */
const FRAMED_AREA_WIDE_FROM = 480;
/**
 * The floor under the lowered height: every scrolling part of the area shows at least this much of what it holds (all of it when
 * it holds less, about two rows of a list), and the header, the foot and every control outside a scrolling part show whole.
 * Lower than that the area is `cramped`: it does not draw its controls, says the window is too small instead, and no press acts.
 */
export const FRAMED_AREA_BODY_LEAST = 80;
/** How long the area must have stood still, and a control must have held the keyboard focus, before a press acts. */
export const FRAMED_AREA_STEADY_MS = 500;

/**
 * Why a press did not act. `silent`: not a real press (scripted), said nowhere. `moved`: the area moved or appeared within
 * the steady time, or the focus only just arrived. `partial`: the area is not wholly in view (`reveal` says whether bringing
 * the page's element into view could help). `covered`: something lies over the control, the header or the foot. `cramped`: the area is lower than its floor
 * (`FRAMED_AREA_BODY_LEAST`); it already says so itself, in place of its controls.
 */
export type FramedAreaRefusal = { reason: "silent" } | { reason: "cramped" } | { reason: "moved" } | { reason: "partial"; reveal: boolean } | { reason: "covered" };

interface FramedAreaOptions {
  /**
   * The area's height for each step: it follows the width alone, never what the area shows (§3.1). Where the frame, the window or
   * a clipping box of the shell around it is lower than the step, or the room the page reports it can scroll its element into
   * (`FrameBox.room`), the area takes that lower height instead and its scrolling part scrolls, so it can always be brought wholly
   * into view (a press needs that, §3.3). The plugin knows those heights already, so this tells it nothing new; a page that
   * reports less room only makes its own area lower, and below the floor (`FRAMED_AREA_BODY_LEAST`) the area stops working and
   * says the window is too small: what it asks about never sits out of sight while its controls still act.
   */
  readonly heights: { readonly narrow: number; readonly wide: number };
  /**
   * The area's height is its step and nothing the page says: the room the page reports is not taken at all, and where the
   * platform's own measure (the frame, the window, the shell's clipping boxes) is lower than the step, the area is `cramped` (it
   * says the window is too small and no press acts) rather than lowered. For an area whose step is worked out from what the Host
   * verified (the install sheet: what the package asks), so the page has no say in how much of it shows.
   */
  readonly whole?: boolean;
  /** Says when the height the page should give its element changes: a step, or 0 while the frame is too narrow for the area. */
  onHeight(height: number): void;
  /** Draws the current content and wires its controls on each mount. The optional cleanup runs on unmount. */
  mount(surface: HTMLElement): void | (() => void);
  /** Geometry stays local. The consumer may drop its view when the area stops showing. */
  onShown?(shown: boolean): void;
}

export interface FramedArea {
  /** The trusted surface while its slot is in view. */
  readonly surface: HTMLElement | null;
  /** Whether the mounted area is showing, including the overlap check. */
  readonly shown: boolean;
  /** Height already reserved for the current width, or -1 before the first layout. */
  readonly height: number;
  /** Follows the page's reported box while visible. A missing or out-of-view box unmounts the surface. */
  layout(box: PlaceBox | null): void;
  /**
   * Replaces what the area shows. A control that had the keyboard focus (by its `data-framed-control` name) has it again, and
   * keeps how long it has had it: drawing the result of a press must not make the next one wait. Each `[data-framed-scroll]` part keeps its scroll position.
   */
  redraw(html: string, rearm?: boolean): void;
  /** Checks 1–4 of §3.3 for one activation of `control` (a `[data-framed-control]` inside the area); `null` when it may act. */
  gate(event: MouseEvent, control: Element): FramedAreaRefusal | null;
  close(): void;
}

type Rect = { left: number; top: number; right: number; bottom: number };
const rect = (box: DOMRectReadOnly): Rect => ({ left: box.left, top: box.top, right: box.right, bottom: box.bottom });
const meet = (a: Rect, b: Rect): Rect => ({ left: Math.max(a.left, b.left), top: Math.max(a.top, b.top), right: Math.min(a.right, b.right), bottom: Math.min(a.bottom, b.bottom) });
// Half a CSS pixel of tolerance: layout rounds, a person's area does not move by less.
const within = (inner: Rect, outer: Rect) => inner.left >= outer.left - .5 && inner.top >= outer.top - .5 && inner.right <= outer.right + .5 && inner.bottom <= outer.bottom + .5;
const crosses = (a: Rect, b: Rect) => Math.max(a.left, b.left) < Math.min(a.right, b.right) && Math.max(a.top, b.top) < Math.min(a.bottom, b.bottom);
const same = (a: Rect | null, b: Rect | null) => a === b || Boolean(a && b && Math.abs(a.left - b.left) < .5 && Math.abs(a.top - b.top) < .5
  && Math.abs(a.right - b.right) < .5 && Math.abs(a.bottom - b.bottom) < .5);
const clips = (element: Element) => { const style = getComputedStyle(element); return style.overflowX !== "visible" || style.overflowY !== "visible"; };

/** One trusted layout and one steady-time clock for all the areas on this page. */
export function pageFramedAreas(scope: FrameScope, root: HTMLElement, frame: HTMLIFrameElement, visible: () => boolean, t: Translate) {
  const areas = new Set<Entry>();
  const view = root.ownerDocument.defaultView ?? window;
  let wake = 0, moving = false, unplaced = false, lastOwner: Rect | null = null;
  interface Mounted { holder: HTMLElement; surface: HTMLElement; notice: HTMLElement; cleanup?: void | (() => void) }
  interface Entry { dom: Mounted | null; box: PlaceBox | null; shown: Rect | null; movedAt: number; height: number; step: number; crossed: boolean;
    focus: { name: string; at: number } | null; redrawing: boolean; press: { at: number; shown: Rect; control: Element } | null;
    reported: boolean; cramped: boolean; options: FramedAreaOptions }

  /**
   * All areas share the frame's visible rectangle. Their reserved height uses the sizes of these boxes, so scrolling
   * the shell changes which areas mount without changing the height reserved for them.
   */
  const measureFrame = () => {
    const owner = frame.getBoundingClientRect();
    let clip = meet(owner, { left: 0, top: 0, right: view.innerWidth, bottom: view.innerHeight });
    let tallest = Math.min(owner.height, view.innerHeight);
    // Pinch zoom and the on-screen keyboard can crop the page without resizing the layout viewport.
    if (view.visualViewport) {
      const { offsetLeft: left, offsetTop: top, width, height } = view.visualViewport;
      clip = meet(clip, { left, top, right: left + width, bottom: top + height });
      tallest = Math.min(tallest, height);
    }
    for (let node: HTMLElement | null = root; node && node !== root.ownerDocument.documentElement; node = node.parentElement) {
      if (!clips(node)) continue;
      tallest = Math.min(tallest, node.clientHeight);
      clip = meet(clip, node.getBoundingClientRect());
    }
    return { owner, clip, room: Math.max(0, Math.floor(tallest)) };
  };
  /** Where the frame shows on screen, for one entry: its box clamped to the frame, and whether the frame is wide enough at all. */
  const place = (entry: Entry, { owner, clip, room }: ReturnType<typeof measureFrame>) => {
    const box = entry.box;
    if (!box) return;
    const width = Math.min(owner.width, Math.max(FRAMED_AREA_MIN_WIDTH, box.width));
    entry.step = width >= FRAMED_AREA_WIDE_FROM ? entry.options.heights.wide : entry.options.heights.narrow;
    const height = owner.width < FRAMED_AREA_MIN_WIDTH ? 0 : Math.min(entry.step, room, box.room ?? Infinity);
    if (height !== entry.height) { entry.height = height; entry.options.onHeight(height); }
    if (box.inView === false || !height || !visible() || !scope.visible || root.ownerDocument.hidden) { unmount(entry); return; }
    const left = owner.left + box.x, top = owner.top + box.y;
    const x = Math.min(box.x, owner.width - width);
    const slot = { left, top, right: left + box.width, bottom: top + box.height };
    const overlay = { left: owner.left + x, top, right: owner.left + x + width, bottom: top + height };
    if (!crosses(clip, meet(slot, overlay))) { unmount(entry); return; }
    const dom = entry.dom ?? mount(entry);
    overFrame(root, owner, dom.holder, dom.surface, { x, y: box.y, width, height });
  };
  /**
   * Whether the area as drawn is under its floor: a scrolling part shows less than `FRAMED_AREA_BODY_LEAST` (or less than all it
   * holds, when that is less), or the header, the foot or a control outside a scrolling part does not lie wholly inside the area;
   * for a `whole` area, the platform's measure draws it lower than its step at all. Measured from what is drawn, never from what the page says, so a
   * page cannot talk its way past it.
   */
  const cramped = (entry: Entry, surface: HTMLElement, own: Rect) => {
    if (entry.options.whole && own.bottom - own.top < entry.step - .5) return true;
    for (const part of surface.querySelectorAll<HTMLElement>("[data-framed-scroll]"))
      if (part.clientHeight < Math.min(FRAMED_AREA_BODY_LEAST, part.scrollHeight) - .5) return true;
    const fixed = [...surface.querySelectorAll("[data-framed-area-head],[data-framed-area-foot],[data-framed-control]")].filter(part => !part.closest("[data-framed-scroll]"));
    return fixed.some(part => !within(rect(part.getBoundingClientRect()), own));
  };
  /** Under the floor the area's controls are not drawn (and cannot take a press or the focus); one plain line says why. */
  const crampedState = (entry: Entry, dom: Mounted, shown: Rect, now: number) => {
    const under = cramped(entry, dom.surface, shown);
    if (under === entry.cramped) return;
    entry.cramped = under; entry.movedAt = now;
    const { surface } = dom;
    surface.inert = under; surface.style.visibility = under ? "hidden" : "";
    dom.notice.hidden = !under;
  };
  const report = (entry: Entry, shown: boolean) => {
    if (entry.reported === shown) return;
    entry.reported = shown; entry.options.onShown?.(shown);
  };

  function unmount(entry: Entry) {
    if (!areas.size) view.clearTimeout(wake);
    const dom = entry.dom;
    if (!dom) return;
    dom.cleanup?.();
    entry.dom = null;
    dom.holder.remove();
    entry.shown = null; entry.press = null; entry.focus = null;
    entry.crossed = false; entry.cramped = false;
    report(entry, false);
  }

  // The clock changes only the controls' readiness. No geometry is needed to reach a 500 ms deadline.
  const readiness = () => {
    view.clearTimeout(wake);
    const now = performance.now();
    let next = Infinity;
    for (const entry of areas) {
      if (!entry.dom || entry.crossed) continue;
      const { surface } = entry.dom;
      const steadyAt = entry.movedAt + FRAMED_AREA_STEADY_MS;
      const focusAt = entry.focus ? entry.focus.at + FRAMED_AREA_STEADY_MS : 0;
      const settling = moving || Boolean(entry.box?.pending) || now < steadyAt;
      const focused = now < focusAt ? entry.focus?.name : null;
      if (!moving && !entry.box?.pending && now < steadyAt) next = Math.min(next, steadyAt);
      if (!settling && focused) next = Math.min(next, focusAt);
      surface.toggleAttribute("data-unready", settling);
      for (const control of surface.querySelectorAll<HTMLElement>("[data-framed-control]")) {
        const unready = settling || control.dataset.framedControl === focused;
        if (unready !== control.hasAttribute("aria-disabled")) {
          if (unready) control.setAttribute("aria-disabled", "true"); else control.removeAttribute("aria-disabled");
        }
      }
    }
    if (Number.isFinite(next)) wake = view.setTimeout(readiness, Math.ceil(next - now));
  };

  const anchors = () => {
    const nodes: HTMLElement[] = [frame];
    for (const entry of areas) if (entry.dom) nodes.push(entry.dom.surface);
    return nodes;
  };
  const measure = (inMotion: boolean) => {
    const now = performance.now(), geometry = measureFrame();
    unplaced = false;
    lastOwner = rect(geometry.owner);
    const mounted: Entry[] = [];
    for (const entry of areas) {
      place(entry, geometry);
      if (!entry.dom) continue;
      mounted.push(entry);
      const shown = rect(entry.dom.surface.getBoundingClientRect());
      crampedState(entry, entry.dom, shown, now);
      if (moving || inMotion || !same(shown, entry.shown)) { entry.shown = shown; entry.movedAt = now; }
    }
    moving = inMotion;
    for (const entry of mounted) {
      const { holder } = entry.dom!;
      // Two areas crossing could pair one's header with the other's switches (§3.1): both hide until they part.
      const crossed = mounted.some(other => other !== entry && crosses(entry.shown!, other.shown!));
      if (crossed !== entry.crossed) {
        entry.crossed = crossed; entry.movedAt = now;
        holder.style.visibility = crossed ? "hidden" : ""; holder.inert = crossed;
      }
      report(entry, !crossed);
    }
    readiness();
  };
  const schedule = frameLayout(scope, areas, { anchors, measure });
  // On return wait for a fresh report. Mounting from old coordinates would also repeat a slot's read.
  scope.whenVisible(() => () => {
    for (const entry of areas) unmount(entry);
    areas.clear(); schedule(); view.clearTimeout(wake);
  });
  /** Whether the control lies wholly inside every scrolling part of the area (a list row half scrolled out does not act). */
  const controlInView = (surface: HTMLElement, control: Element) => {
    const own = rect(control.getBoundingClientRect());
    for (let node = control.parentElement; node && node !== surface; node = node.parentElement)
      if (clips(node) && !within(own, rect(node.getBoundingClientRect()))) return false;
    return true;
  };
  /** The topmost element at a part's centre is in the area: nothing of the page or the shell lies over it. */
  const onTop = (surface: HTMLElement, part: Element | null) => {
    if (!part) return false;
    const box = part.getBoundingClientRect(), hit = root.ownerDocument.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
    return Boolean(hit && surface.contains(hit));
  };

  // Recheck on both ends of a press. The frame itself can move before its sibling has been repositioned.
  const check = (entry: Entry, control: Element): FramedAreaRefusal | Rect => {
    const dom = entry.dom;
    if (!dom || !dom.surface.contains(control)) return { reason: "silent" };
    const { surface, holder } = dom;
    const now = performance.now();
    const shown = rect(surface.getBoundingClientRect());
    crampedState(entry, dom, shown, now);
    if (entry.cramped) return { reason: "cramped" };
    const geometry = measureFrame();
    if (entry.crossed || holder.hidden || holder.inert || !scope.visible || !visible() || !surface.checkVisibility({ visibilityProperty: true })
      || !frame.checkVisibility({ visibilityProperty: true }) || !within(shown, geometry.clip)) return { reason: "partial", reveal: true };
    if (!controlInView(surface, control)) return { reason: "partial", reveal: false };
    if (![control, surface.querySelector("[data-framed-area-head]"), surface.querySelector("[data-framed-area-foot]")].every(part => onTop(surface, part))) return { reason: "covered" };
    if (!same(shown, entry.shown) || !same(rect(geometry.owner), lastOwner)) {
      entry.movedAt = now; schedule(); return { reason: "moved" };
    }
    return moving || unplaced || entry.box?.pending ? { reason: "moved" } : shown;
  };

  function mount(entry: Entry): Mounted {
    const holder = root.ownerDocument.createElement("div"), surface = root.ownerDocument.createElement("section"), notice = root.ownerDocument.createElement("p");
    holder.dataset.framedArea = "";
    notice.dataset.framedAreaCramped = ""; notice.hidden = true; notice.setAttribute("role", "status");
    notice.textContent = t("common.framed-area.window-too-small");
    // Above the reviews and embeds a page asks for (z-index 1), so neither can lie over it.
    holder.style.cssText = "position:absolute;overflow:hidden;z-index:2";
    surface.style.cssText = "position:absolute;box-sizing:border-box";
    holder.append(surface, notice); root.append(holder);
    // Capture, so a control's own handler sees the press already noted; the area measured as it was at that moment. A pointerdown a
    // script dispatched is no press: it must not stand in for the person's before a scripted click.
    surface.addEventListener("pointerdown", event => {
      if (!event.isTrusted) return;
      const control = (event.target as Element).closest("[data-framed-control]");
      const shown = control && check(entry, control);
      entry.press = control && shown && !("reason" in shown) ? { at: event.timeStamp, shown, control } : null;
    }, true);
    // The focus is kept by the control's name, so a redraw that puts it back on the same control keeps its time.
    surface.addEventListener("focusin", event => {
      const name = (event.target as HTMLElement).dataset?.framedControl ?? "";
      if (!(entry.redrawing && entry.focus?.name === name)) entry.focus = { name, at: event.timeStamp };
      if (!entry.redrawing) readiness();
    });
    surface.addEventListener("focusout", () => {
      if (!entry.redrawing) { entry.focus = null; readiness(); }
    });
    const dom: Mounted = { holder, surface, notice };
    entry.dom = dom;
    entry.movedAt = performance.now();
    dom.cleanup = entry.options.mount(surface);
    return dom;
  }

  return {
    /** Reserves an area. Its controls live in the trusted document only while its slot is in view. */
    open(options: FramedAreaOptions): FramedArea {
      const entry: Entry = { dom: null, box: null, shown: null, movedAt: 0, height: -1, step: 0, crossed: false,
        focus: null, redrawing: false, press: null, reported: false, cramped: false, options };
      let closed = false;
      return {
        get surface() { return entry.dom?.surface ?? null; },
        get shown() { return entry.reported; },
        get height() { return entry.height; },
        layout(box) {
          if (closed || !scope.visible) return;
          const previous = entry.box;
          entry.box = box && [box.x, box.y, box.width, box.height].every(Number.isFinite) && box.width > 0
            ? { x: box.x, y: box.y, width: box.width, height: box.height, inView: box.inView !== false,
              pending: box.pending === "measure" || box.pending === "motion" ? box.pending : undefined,
              // An installation sheet never takes the page's word for the available height.
              room: !options.whole && typeof box.room === "number" && box.room >= 0 ? Math.floor(box.room) : undefined } : null;
          if (entry.box) areas.add(entry); else areas.delete(entry);
          if (!entry.box || !entry.box.inView) unmount(entry);
          // Do not lose a movement out and back just because the two reports share a rendering frame.
          if (entry.box && (!previous || previous.pending === "motion" || entry.box.inView !== previous.inView
            || entry.box.x !== previous.x || entry.box.y !== previous.y || entry.box.width !== previous.width
            || entry.box.height !== previous.height || entry.box.room !== previous.room)) {
            entry.movedAt = performance.now();
            unplaced = true; // A neighbour may now overlap this one.
          }
          if (entry.box?.pending) entry.press = null;
          schedule();
        },
        redraw(html, rearm) {
          const surface = entry.dom?.surface;
          if (!surface) return;
          const name = entry.focus?.name;
          // A scrolling part keeps its place across a redraw, so a row changed low in a list stays where the person left it.
          const scrolled = [...surface.querySelectorAll<HTMLElement>("[data-framed-scroll]")].map(part => part.scrollTop);
          entry.redrawing = true;
          try {
            surface.innerHTML = html;
            surface.querySelectorAll<HTMLElement>("[data-framed-scroll]").forEach((part, index) => { part.scrollTop = scrolled[index] ?? 0; });
            if (name) surface.querySelector<HTMLElement>(`[data-framed-control="${CSS.escape(name)}"]`)?.focus({ preventScroll: true });
            if (rearm) {
              entry.press = null;
              if (entry.focus) entry.focus.at = performance.now();
            }
          } finally { entry.redrawing = false; }
          schedule();
        },
        gate(event, control) {
          if (!event.isTrusted || closed) return { reason: "silent" };
          const press = entry.press;
          entry.press = null;
          const shown = check(entry, control);
          if ("reason" in shown) return shown;
          // A press is timed from its pointerdown, as the browser stamped it, never from when this handler runs; one made with the
          // keyboard (no pointer, `detail` 0) also needs the focus to have stayed on the control for the steady time.
          const keyboard = event.detail === 0;
          const at = keyboard ? event.timeStamp : press?.at;
          if (at === undefined || at - entry.movedAt < FRAMED_AREA_STEADY_MS
            || !keyboard && (press?.control !== control || !same(press.shown, shown))) return { reason: "moved" };
          if (keyboard && (root.ownerDocument.activeElement !== control || !entry.focus || entry.focus.name !== (control as HTMLElement).dataset.framedControl || at - entry.focus.at < FRAMED_AREA_STEADY_MS)) return { reason: "moved" };
          return null;
        },
        close() { closed = true; areas.delete(entry); unmount(entry); schedule(); },
      };
    },
  };
}
export type PageFramedAreas = ReturnType<typeof pageFramedAreas>;
