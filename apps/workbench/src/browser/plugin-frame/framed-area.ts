import { childPlaces, frameLayout, overFrame, type PlaceBox } from "./over-frame.js";
import type { FrameScope, Translate } from "./types.js";

/** Narrower than this the area is not drawn; a page narrower than it hides the area. */
const FRAMED_AREA_MIN_WIDTH = 280;
/** The width from which an area takes its wide height step. */
const FRAMED_AREA_WIDE_FROM = 480;
/** Floor under lowered height; below it, controls hide behind a "window too small" notice. */
export const FRAMED_AREA_BODY_LEAST = 80;
/** How long the area must stand still, and a control hold keyboard focus, before a press acts. */
export const FRAMED_AREA_STEADY_MS = 500;

type FramedAreaRefusal = { reason: "silent" } | { reason: "cramped" } | { reason: "moved" } | { reason: "partial"; reveal: boolean } | { reason: "covered" };

interface FramedAreaOptions {
  readonly heights: { readonly narrow: number; readonly wide: number };
  readonly whole?: boolean;
  onHeight(height: number): void;
  mount(surface: HTMLElement): void | (() => void);
  onShown?(shown: boolean): void;
}

export interface FramedArea {
  readonly surface: HTMLElement | null;
  readonly shown: boolean;
  readonly height: number;
  layout(box: PlaceBox | null): void;
  redraw(html: string, rearm?: boolean): void;
  /** What there is to read has just appeared: the steady time starts now, and a press begun before it is not one on these words. */
  unread(): void;
  gate(event: MouseEvent, control: Element): FramedAreaRefusal | null;
  close(): void;
}

type Rect = { left: number; top: number; right: number; bottom: number };
const rect = (box: DOMRectReadOnly): Rect => ({ left: box.left, top: box.top, right: box.right, bottom: box.bottom });
const meet = (a: Rect, b: Rect): Rect => ({ left: Math.max(a.left, b.left), top: Math.max(a.top, b.top), right: Math.min(a.right, b.right), bottom: Math.min(a.bottom, b.bottom) });
const within = (inner: Rect, outer: Rect) => inner.left >= outer.left - .5 && inner.top >= outer.top - .5 && inner.right <= outer.right + .5 && inner.bottom <= outer.bottom + .5;
const crosses = (a: Rect, b: Rect) => Math.max(a.left, b.left) < Math.min(a.right, b.right) && Math.max(a.top, b.top) < Math.min(a.bottom, b.bottom);
const same = (a: Rect | null, b: Rect | null) => a === b || Boolean(a && b && Math.abs(a.left - b.left) < .5 && Math.abs(a.top - b.top) < .5
  && Math.abs(a.right - b.right) < .5 && Math.abs(a.bottom - b.bottom) < .5);
const clips = (element: Element) => { const style = getComputedStyle(element); return style.overflowX !== "visible" || style.overflowY !== "visible"; };

interface MountedArea { holder: HTMLElement; surface: HTMLElement; notice: HTMLElement; cleanup?: void | (() => void) }
interface AreaEntry {
  dom: MountedArea | null; box: PlaceBox | null; shown: Rect | null; movedAt: number; height: number; step: number; crossed: boolean;
  focus: { name: string; at: number } | null; redrawing: boolean; press: { at: number; shown: Rect; control: Element } | null;
  reported: boolean; cramped: boolean; options: FramedAreaOptions;
}

function isAreaCramped(entry: AreaEntry, surface: HTMLElement, own: Rect): boolean {
  if (entry.options.whole && own.bottom - own.top < entry.step - .5) return true;
  for (const part of surface.querySelectorAll<HTMLElement>("[data-framed-scroll]"))
    if (part.clientHeight < Math.min(FRAMED_AREA_BODY_LEAST, part.scrollHeight) - .5) return true;
  const fixed = [...surface.querySelectorAll("[data-framed-area-head],[data-framed-area-foot],[data-framed-control]")].filter(part => !part.closest("[data-framed-scroll]"));
  return fixed.some(part => !within(rect(part.getBoundingClientRect()), own));
}

function updateCrampedState(entry: AreaEntry, dom: MountedArea, shown: Rect, now: number): void {
  const under = isAreaCramped(entry, dom.surface, shown);
  if (under === entry.cramped) return;
  entry.cramped = under; entry.movedAt = now;
  dom.surface.inert = under; dom.surface.style.visibility = under ? "hidden" : "";
  dom.notice.hidden = !under;
}

function createAreaGeometry(root: HTMLElement, frame: HTMLIFrameElement, view: Window) {
  const measureFrame = () => {
    const owner = frame.getBoundingClientRect();
    let clip = meet(owner, { left: 0, top: 0, right: view.innerWidth, bottom: view.innerHeight });
    let tallest = Math.min(owner.height, view.innerHeight);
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
  const controlInView = (surface: HTMLElement, control: Element) => {
    const own = rect(control.getBoundingClientRect());
    for (let node = control.parentElement; node && node !== surface; node = node.parentElement)
      if (clips(node) && !within(own, rect(node.getBoundingClientRect()))) return false;
    return true;
  };
  const onTop = (surface: HTMLElement, part: Element | null) => {
    if (!part) return false;
    const box = part.getBoundingClientRect(), hit = root.ownerDocument.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
    return Boolean(hit && surface.contains(hit));
  };
  return { measureFrame, controlInView, onTop };
}

function createAreaEntryApi(
  entry: AreaEntry,
  options: FramedAreaOptions,
  ctx: {
    scope: FrameScope; root: HTMLElement; areas: Set<AreaEntry>;
    unmount(entry: AreaEntry): void; schedule(): void;
    check(entry: AreaEntry, control: Element): FramedAreaRefusal | Rect;
    markUnplaced(): void;
  },
): FramedArea {
  let closed = false;
  return {
    get surface() { return entry.dom?.surface ?? null; },
    get shown() { return entry.reported; },
    get height() { return entry.height; },
    layout(box) {
      if (closed || !ctx.scope.visible) return;
      const previous = entry.box;
      entry.box = box && [box.x, box.y, box.width, box.height].every(Number.isFinite) && box.width > 0
        ? { x: box.x, y: box.y, width: box.width, height: box.height, inView: box.inView !== false,
          pending: box.pending === "measure" || box.pending === "motion" ? box.pending : undefined,
          room: !options.whole && typeof box.room === "number" && box.room >= 0 ? Math.floor(box.room) : undefined } : null;
      if (entry.box) ctx.areas.add(entry); else ctx.areas.delete(entry);
      if (!entry.box || !entry.box.inView) ctx.unmount(entry);
      if (entry.box && (!previous || previous.pending === "motion" || entry.box.inView !== previous.inView
        || entry.box.x !== previous.x || entry.box.y !== previous.y || entry.box.width !== previous.width
        || entry.box.height !== previous.height || entry.box.room !== previous.room)) {
        entry.movedAt = performance.now();
        ctx.markUnplaced();
      }
      if (entry.box?.pending) entry.press = null;
      ctx.schedule();
    },
    redraw(html, rearm) {
      const surface = entry.dom?.surface;
      if (!surface) return;
      const name = entry.focus?.name;
      const scrolled = [...surface.querySelectorAll<HTMLElement>("[data-framed-scroll]")].map(part => part.scrollTop);
      entry.redrawing = true;
      try {
        surface.innerHTML = html;
        surface.querySelectorAll<HTMLElement>("[data-framed-scroll]").forEach((part, index) => { part.scrollTop = scrolled[index] ?? 0; });
        if (name) surface.querySelector<HTMLElement>(`[data-framed-control="${CSS.escape(name)}"]`)?.focus({ preventScroll: true });
        if (rearm) { entry.press = null; if (entry.focus) entry.focus.at = performance.now(); }
      } finally { entry.redrawing = false; }
      ctx.schedule();
    },
    unread() { entry.movedAt = performance.now(); entry.press = null; if (entry.focus) entry.focus.at = entry.movedAt; ctx.schedule(); },
    gate(event, control) {
      if (!event.isTrusted || closed) return { reason: "silent" };
      const press = entry.press; entry.press = null;
      const shown = ctx.check(entry, control);
      if ("reason" in shown) return shown;
      const keyboard = event.detail === 0;
      const at = keyboard ? event.timeStamp : press?.at;
      if (at === undefined || at - entry.movedAt < FRAMED_AREA_STEADY_MS
        || !keyboard && (press?.control !== control || !same(press.shown, shown))) return { reason: "moved" };
      if (keyboard && (ctx.root.ownerDocument.activeElement !== control || !entry.focus || entry.focus.name !== (control as HTMLElement).dataset.framedControl || at - entry.focus.at < FRAMED_AREA_STEADY_MS)) return { reason: "moved" };
      return null;
    },
    close() { closed = true; ctx.areas.delete(entry); ctx.unmount(entry); ctx.schedule(); },
  };
}

/** One trusted layout and one steady-time clock for all the areas on this page. */
export function pageFramedAreas(scope: FrameScope, root: HTMLElement, frame: HTMLIFrameElement, visible: () => boolean, t: Translate) {
  const areas = new Set<AreaEntry>();
  const view = root.ownerDocument.defaultView ?? window;
  const geom = createAreaGeometry(root, frame, view);
  let wake = 0, moving = false, unplaced = false, lastOwner: Rect | null = null;
  const report = (entry: AreaEntry, shown: boolean) => { if (entry.reported !== shown) { entry.reported = shown; entry.options.onShown?.(shown); } };
  const unmount = (entry: AreaEntry) => {
    if (!areas.size) view.clearTimeout(wake);
    const dom = entry.dom;
    if (!dom) return;
    dom.cleanup?.(); entry.dom = null; dom.holder.remove();
    entry.shown = null; entry.press = null; entry.focus = null;
    entry.crossed = false; entry.cramped = false;
    report(entry, false);
  };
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
  const check = (entry: AreaEntry, control: Element): FramedAreaRefusal | Rect => {
    const dom = entry.dom;
    if (!dom || !dom.surface.contains(control)) return { reason: "silent" };
    const { surface, holder } = dom;
    const now = performance.now();
    const shown = rect(surface.getBoundingClientRect());
    updateCrampedState(entry, dom, shown, now);
    if (entry.cramped) return { reason: "cramped" };
    const geometry = geom.measureFrame();
    if (entry.crossed || holder.hidden || holder.inert || !scope.visible || !visible() || !surface.checkVisibility({ visibilityProperty: true })
      || !frame.checkVisibility({ visibilityProperty: true }) || !within(shown, geometry.clip)) return { reason: "partial", reveal: true };
    if (!geom.controlInView(surface, control)) return { reason: "partial", reveal: false };
    if (![control, surface.querySelector("[data-framed-area-head]"), surface.querySelector("[data-framed-area-foot]")].every(part => geom.onTop(surface, part))) return { reason: "covered" };
    if (!same(shown, entry.shown) || !same(rect(geometry.owner), lastOwner)) { entry.movedAt = now; schedule(); return { reason: "moved" }; }
    return moving || unplaced || entry.box?.pending ? { reason: "moved" } : shown;
  };
  const mount = (entry: AreaEntry): MountedArea => {
    const holder = root.ownerDocument.createElement("div"), surface = root.ownerDocument.createElement("section"), notice = root.ownerDocument.createElement("p");
    holder.dataset.framedArea = "";
    notice.dataset.framedAreaCramped = ""; notice.hidden = true; notice.setAttribute("role", "status");
    notice.textContent = t("common.framed-area.window-too-small");
    holder.style.cssText = "position:absolute;overflow:hidden;z-index:2";
    surface.style.cssText = "position:absolute;box-sizing:border-box";
    holder.append(surface, notice); root.append(holder);
    surface.addEventListener("pointerdown", event => {
      if (!event.isTrusted) return;
      const control = (event.target as Element).closest("[data-framed-control]");
      const shown = control && check(entry, control);
      entry.press = control && shown && !("reason" in shown) ? { at: event.timeStamp, shown, control } : null;
    }, true);
    surface.addEventListener("focusin", event => {
      const name = (event.target as HTMLElement).dataset?.framedControl ?? "";
      if (!(entry.redrawing && entry.focus?.name === name)) entry.focus = { name, at: event.timeStamp };
      if (!entry.redrawing) readiness();
    });
    surface.addEventListener("focusout", () => { if (!entry.redrawing) { entry.focus = null; readiness(); } });
    const dom: MountedArea = { holder, surface, notice };
    entry.dom = dom; entry.movedAt = performance.now();
    dom.cleanup = entry.options.mount(surface);
    return dom;
  };
  const place = (entry: AreaEntry, { owner, clip, room }: ReturnType<typeof geom.measureFrame>) => {
    const box = entry.box;
    if (!box) return;
    const width = Math.min(owner.width, Math.max(FRAMED_AREA_MIN_WIDTH, box.width));
    entry.step = width >= FRAMED_AREA_WIDE_FROM ? entry.options.heights.wide : entry.options.heights.narrow;
    const height = owner.width < FRAMED_AREA_MIN_WIDTH ? 0 : Math.min(entry.step, room, box.room ?? Infinity);
    if (height !== entry.height) { entry.height = height; entry.options.onHeight(height); }
    if (box.inView === false || !height || !visible() || !scope.visible || root.ownerDocument.hidden) { unmount(entry); return; }
    const left = owner.left + box.x, top = owner.top + box.y, x = Math.min(box.x, owner.width - width);
    const slot = { left, top, right: left + box.width, bottom: top + box.height };
    const overlay = { left: owner.left + x, top, right: owner.left + x + width, bottom: top + height };
    if (!crosses(clip, meet(slot, overlay))) { unmount(entry); return; }
    const dom = entry.dom ?? mount(entry);
    overFrame(root, owner, dom.holder, dom.surface, { x, y: box.y, width, height });
  };
  const schedule = frameLayout(scope, areas, {
    anchors: () => { const nodes: HTMLElement[] = [frame]; for (const entry of areas) if (entry.dom) nodes.push(entry.dom.surface); return nodes; },
    measure(inMotion) {
      const now = performance.now(), geometry = geom.measureFrame();
      unplaced = false; lastOwner = rect(geometry.owner);
      const mounted: AreaEntry[] = [];
      for (const entry of areas) {
        place(entry, geometry);
        if (!entry.dom) continue;
        mounted.push(entry);
        const shown = rect(entry.dom.surface.getBoundingClientRect());
        updateCrampedState(entry, entry.dom, shown, now);
        if (moving || inMotion || !same(shown, entry.shown)) { entry.shown = shown; entry.movedAt = now; }
      }
      moving = inMotion;
      for (const entry of mounted) {
        const crossed = mounted.some(other => other !== entry && crosses(entry.shown!, other.shown!));
        if (crossed !== entry.crossed) {
          entry.crossed = crossed; entry.movedAt = now;
          entry.dom!.holder.style.visibility = crossed ? "hidden" : ""; entry.dom!.holder.inert = crossed;
        }
        report(entry, !crossed);
      }
      readiness();
    },
  });
  scope.whenVisible(() => () => { for (const entry of areas) unmount(entry); areas.clear(); schedule(); view.clearTimeout(wake); });
  return {
    open(options: FramedAreaOptions): FramedArea {
      const entry: AreaEntry = { dom: null, box: null, shown: null, movedAt: 0, height: -1, step: 0, crossed: false,
        focus: null, redrawing: false, press: null, reported: false, cramped: false, options };
      return createAreaEntryApi(entry, options, { scope, root, areas, unmount, schedule, check, markUnplaced: () => { unplaced = true; } });
    },
  };
}
export type PageFramedAreas = ReturnType<typeof pageFramedAreas>;

/** How often a card that waits is looked at, and how long without a look says that nobody could see it either. */
const LOOK_MS = 100, UNSEEN_MS = 500;
/** How far apart the points of a card are that are looked at: while it waits, and at the press, when no character lies between two of them. */
const LOOK_EVERY = { waiting: { x: 60, y: 14 }, press: { x: 12, y: 10 } }, LOOK_INSET = 5;
/** Drawn: a layer that has faded out, or has not come in yet, hides nothing. */
const drawn = (element: Element) => element.checkVisibility({ visibilityProperty: true, opacityProperty: true });
/** Over everything, and nothing is drawn of them but what is on them: the stage things cross the window on (`shell/spatial-transfer.ts`), and what the dividers between two panes stand in. */
const STAGE = ":is(.mw-transfer-stage, .tab-split)";
/** A layer lies across the card, or, where the layer itself takes no room or is only a stage, something in it does. */
const lies = (layer: Element, card: Rect): boolean => {
  if (!drawn(layer)) return false;
  const box = rect(layer.getBoundingClientRect());
  return box.right > box.left && box.bottom > box.top && !layer.matches(STAGE) ? crosses(box, card) : [...layer.children].some(part => lies(part, card));
};

/**
 * Whether a decision was the person's own, on words they had before them: for the review cards, which take their height from what they say
 * and so are no framed area. The page under a card places it, and can hide it, cut it off or put something of the platform's over it; so a card is
 * looked at all the time it waits, and what counts is how long it has been whole, uncovered and in one place without a break. The press itself has
 * to be a real one, begun on the same button. Anything less is no refusal: the caller asks the person again.
 */
export function watchDecisions(scope: FrameScope, root: HTMLElement, frame: HTMLIFrameElement, visible: () => boolean) {
  const view = (root.ownerDocument.defaultView ?? window) as Window & typeof globalThis, geom = createAreaGeometry(root, frame, view);
  /** A side view is a document of its own, and what the window outside it draws over it cannot be seen from in here: a card there is always asked about. */
  const aside = view.parent !== view;
  /**
   * Something else lies across the card: beside the slot in this page, beside any page it stands in, or over the whole workbench, as a toast does whose
   * words are the page's own. Gone through by where it is and not by what a press would meet: such a layer lets the pointer through. The page
   * itself lies under its cards.
   */
  const crossed = (holder: HTMLElement, card: Rect): boolean => {
    for (let node: HTMLElement = holder; node.parentElement && node !== root.ownerDocument.body; node = node.parentElement)
      for (const other of node.parentElement.children) if (other !== node && other.localName !== "iframe" && lies(other, card)) return true;
    return false;
  };
  const uncovered = (card: Element, box: Rect, every: { readonly x: number; readonly y: number }): boolean => {
    const from = { x: box.left + LOOK_INSET, y: box.top + LOOK_INSET }, to = { x: box.right - LOOK_INSET, y: box.bottom - LOOK_INSET };
    const across = Math.ceil((to.x - from.x) / every.x), down = Math.ceil((to.y - from.y) / every.y);
    for (let row = 0; row <= down; row++) for (let column = 0; column <= across; column++) {
      const hit = root.ownerDocument.elementFromPoint(from.x + (to.x - from.x) * column / across, from.y + (to.y - from.y) * row / down);
      if (!hit || !card.contains(hit)) return false;
    }
    return true;
  };
  /** At the press itself every layer is met, also one that lets the pointer through and stands where `crossed` does not look. */
  const bare = (card: Element, box: Rect): boolean => {
    const page = root.ownerDocument, met = new view.CSSStyleSheet();
    met.replaceSync(`:not(${STAGE}), :not(${STAGE})::before, :not(${STAGE})::after { pointer-events: auto !important }`);
    page.adoptedStyleSheets = [...page.adoptedStyleSheets, met];
    // The list is the document's own, live: this sheet alone is taken out again.
    try { return uncovered(card, box, LOOK_EVERY.press); } finally { page.adoptedStyleSheets = page.adoptedStyleSheets.filter(sheet => sheet !== met); }
  };
  return (holder: HTMLElement, content: HTMLElement, signal: AbortSignal) => {
    interface Seen { readonly at: Rect; readonly since: number; readonly looked: number }
    let seen = new WeakMap<Element, Seen>(), changedAt = performance.now(), press: { shown: Rect; control: Element } | null = null, focus: { at: number; control: Element } | null = null, proof: Event | null = null;
    const words = new MutationObserver(() => { changedAt = performance.now(); });
    words.observe(content, { subtree: true, childList: true, characterData: true });
    const whole = (card: HTMLElement): Rect | null => {
      if (aside || !scope.visible || !visible() || root.ownerDocument.hidden || !drawn(card) || !drawn(frame)) return null;
      const shown = rect(card.getBoundingClientRect()), slot = rect(holder.getBoundingClientRect());
      return slot.right - slot.left >= FRAMED_AREA_MIN_WIDTH && within(shown, geom.measureFrame().clip) && within(shown, slot) && !crossed(holder, shown) && uncovered(card, shown, LOOK_EVERY.waiting) ? shown : null;
    };
    /**
     * Looks at a card now. It is as steady as the time since it was last not whole, moved, said something else, or went unlooked at. How long the
     * looking itself takes, as on a slow computer, is no time unlooked at.
     */
    const look = (card: HTMLElement): Seen | null => {
      const from = performance.now(), shown = whole(card), now = performance.now(), before = seen.get(card);
      if (!shown) { seen.delete(card); press = null; return null; }
      const goesOn = before && same(before.at, shown) && from - before.looked <= UNSEEN_MS && before.since >= changedAt;
      if (!goesOn) press = null;
      const found: Seen = goesOn ? { ...before, looked: now } : { at: shown, since: now, looked: now };
      seen.set(card, found);
      return found;
    };
    const lookAll = () => { for (const card of content.querySelectorAll<HTMLElement>("[data-agent-review-item]")) if (card.querySelector("button:not([disabled])")) look(card); };
    const timer = view.setInterval(lookAll, LOOK_MS);
    signal.addEventListener("abort", () => { words.disconnect(); view.clearInterval(timer); }, { once: true });
    /** The card a real press decides, once it has been there to be read for the steady time. */
    const pressedOn = (event: Event): { control: HTMLButtonElement; card: HTMLElement; shown: Rect } | null => {
      const control = (event.target as Element).closest("button"), card = control?.closest<HTMLElement>("[data-agent-review-item]");
      const found = event.isTrusted && control && card && look(card);
      if (!found || event.timeStamp - found.since < FRAMED_AREA_STEADY_MS || !geom.controlInView(card, control) || !bare(card, found.at)) return null;
      // The close look is the longest: it has only ended now.
      seen.set(card, { ...found, looked: performance.now() });
      return { control, card, shown: found.at };
    };
    const options = { capture: true, signal };
    holder.addEventListener("pointerdown", event => { const on = pressedOn(event); press = on && { shown: on.shown, control: on.control }; }, options);
    holder.addEventListener("focusin", event => { focus = { at: event.timeStamp, control: event.target as Element }; }, options);
    holder.addEventListener("focusout", () => { focus = null; }, options);
    holder.addEventListener("click", event => {
      proof = null;
      const on = pressedOn(event), begun = press;
      press = null;
      if (!on) return;
      // From the keyboard there is no place that was pressed: the button has held the focus long enough to be seen there.
      const real = event.detail === 0 ? focus?.control === on.control && event.timeStamp - focus.at >= FRAMED_AREA_STEADY_MS : begun?.control === on.control && same(begun.shown, on.shown);
      // A lasting allowance reaches past what this card says, so it is asked about once more.
      const lasting = on.control.hasAttribute("data-agent-review-remember") || on.card.querySelector<HTMLInputElement>("input[data-agent-review-remember]")?.checked;
      if (!real || lasting) return;
      proof = event;
      view.setTimeout(() => { if (proof === event) proof = null; });
    }, options);
    return {
      /** Each layout, also one that hides the card. On its way somewhere, it has not been read. */
      moved(moving: boolean): void { if (moving) { seen = new WeakMap(); press = null; } lookAll(); },
      /** Good for the one decision being made in this very press. */
      take(): boolean { const good = proof !== null; proof = null; return good; },
    };
  };
}

/* ─── Shared parent press gate & child slot request bridge for framed areas ─── */

export function gateFramedAreaPress(
  event: MouseEvent,
  area: FramedArea,
  canAct: () => boolean,
  reveal: () => void,
  onRefused: (reason: "moved" | "partial" | "covered") => void,
): string | null {
  const control = (event.target as Element).closest<HTMLElement>("[data-framed-control]");
  if (!control || !area.surface?.contains(control)) return null;
  event.preventDefault();
  const refusal = area.gate(event, control);
  if (refusal?.reason === "silent" || refusal?.reason === "cramped" || !canAct()) return null;
  if (refusal) {
    if (refusal.reason === "partial") {
      if (refusal.reveal) reveal(); else control.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
    onRefused(refusal.reason);
    return null;
  }
  return control.dataset.framedControl!;
}

export function childFramedAreaRequest<Target, Outcome, Up extends { type: string; id: number }, Down extends { type: string; id: number }>(
  port: MessagePort,
  scope: FrameScope,
  config: {
    readonly prefix: string;
    readonly unavailable: string;
    readonly closedMessage: string;
    readonly replaceAll?: boolean;
    readonly makeOpen: (id: number, target: Target) => Up;
    readonly makeLayout: (id: number, box: PlaceBox | null) => Up;
    readonly makeClose: (id: number) => Up;
    readonly onShown: (element: HTMLElement, message: Record<string, unknown>, isImage: boolean) => void;
    readonly isImage?: (target: Target) => boolean;
    readonly restoreLabel?: boolean;
    readonly normalizeOutcome: (outcome: Outcome) => Outcome;
  },
) {
  const closed = () => new DOMException(config.closedMessage, "AbortError");
  let sequence = 0;
  type Waiting = { element: HTMLElement; image: boolean; restoreLabel?: () => void; settle?: { resolve(outcome: Outcome): void; reject(error: Error): void }; stop?: () => void };
  const entries = new Map<number, Waiting>();
  const up = (message: Up) => port.postMessage(message);
  const close = (id: number, error: Error = closed()) => {
    const entry = entries.get(id); if (!entry) return;
    entries.delete(id); places.untrack(id); entry.stop?.(); entry.settle?.reject(error);
    entry.restoreLabel?.(); entry.element.style.removeProperty("height");
    up(config.makeClose(id));
  };
  const places = childPlaces(scope, (id, box) => up(config.makeLayout(id, box)), id => close(id), "framed");
  scope.own(() => { for (const id of [...entries.keys()]) close(id); });
  port.addEventListener("message", (event: MessageEvent<Down>) => {
    const message = event.data, entry = entries.get(message.id);
    const kind = typeof message.type === "string" && message.type.startsWith(config.prefix) ? message.type.slice(config.prefix.length) : "";
    if (!entry || !kind) return;
    const element = entry.element, said = message as Record<string, unknown>;
    if (kind === "size") element.style.height = Math.max(0, Number(said.height) || 0) + "px";
    else if (kind === "reveal") element.scrollIntoView({ block: "nearest" });
    else if (kind === "shown") {
      places.resend(message.id);
      if (config.restoreLabel && !entry.restoreLabel) {
        const original = ["role", "aria-label"].map(name => [name, element.getAttribute(name)] as const);
        entry.restoreLabel = () => {
          for (const [name, value] of original) {
            if (value === null) element.removeAttribute(name); else element.setAttribute(name, value);
          }
        };
      }
      config.onShown(element, said, entry.image);
    } else if (kind !== "done") return;
    else if (said.error) close(message.id, said.error === "AbortError" ? closed() : new Error(config.unavailable));
    else if (said.outcome) {
      const settle = entry.settle; entry.settle = undefined; entry.stop?.();
      settle?.resolve(config.normalizeOutcome(said.outcome as Outcome));
    }
  });
  return (place: Element, target: Target, options: { signal?: AbortSignal } = {}): Promise<Outcome> => {
    if (!scope.alive || !(place instanceof HTMLElement)) return Promise.reject(new Error(config.unavailable));
    const signal = options.signal;
    if (signal?.aborted) return Promise.reject(closed());
    for (const [id, entry] of entries) if (config.replaceAll || entry.element === place) close(id);
    const id = ++sequence;
    return new Promise((resolve, reject) => {
      const entry: Waiting = { element: place, image: config.isImage?.(target) ?? false, settle: { resolve, reject } };
      entries.set(id, entry);
      if (signal) {
        const abort = () => close(id);
        signal.addEventListener("abort", abort, { once: true });
        entry.stop = () => signal.removeEventListener("abort", abort);
      }
      up(config.makeOpen(id, target));
      places.track(id, place);
    });
  };
}
