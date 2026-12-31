/** Whether something of the platform lies over a card it drew, told by where that is drawn and never by what a press would meet: a toast lets the pointer through. */
export type Rect = { left: number; top: number; right: number; bottom: number };
export const rect = (box: DOMRectReadOnly): Rect => ({ left: box.left, top: box.top, right: box.right, bottom: box.bottom });
export const crosses = (a: Rect, b: Rect) => Math.max(a.left, b.left) < Math.min(a.right, b.right) && Math.max(a.top, b.top) < Math.min(a.bottom, b.bottom);

/** How long a card must stand still and uncovered, and a control hold keyboard focus, before a press acts. */
export const FRAMED_AREA_STEADY_MS = 500;
/** How often a card is looked at while it stands there, and how long without a look says that nobody could see it either. */
export const LOOK_MS = 100, UNSEEN_MS = 500;
/** How far apart the points of a card are that are looked at: while it stands there, and at the press, when no character lies between two of them. */
export const LOOK_EVERY = { waiting: { x: 60, y: 14 }, press: { x: 12, y: 10 } };
const LOOK_INSET = 5;
/** The most a style rounds a corner by. What it leaves out of the card is no part of it, and holds none of its words. */
const CORNER = 28;
const cutOff = (x: number, y: number, box: Rect) => {
  const across = CORNER - Math.min(x - box.left, box.right - x), down = CORNER - Math.min(y - box.top, box.bottom - y);
  return across > 0 && down > 0 && Math.hypot(across, down) > CORNER;
};
/** Drawn: a layer that has faded out, or has not come in yet, hides nothing. */
export const drawn = (element: Element) => element.checkVisibility({ visibilityProperty: true, opacityProperty: true });
/** The platform's toast. One that has gone keeps its room until the next one comes. */
export const TOAST = "[data-toast], [data-molis-host-toast]";
/** Over everything, and nothing is drawn of them but what is on them: the stage things cross the window on (`shell/spatial-transfer.ts`), and what the dividers between two panes stand in. */
const STAGE = ":is(.mw-transfer-stage, .tab-split)";
/** The page's one tooltip says what the pointer or the keyboard is on, and a press takes it away: at a press on a card it is about the card, or already leaving. */
const TIP = ".craft-tip";
const CLEAR = "rgba(0, 0, 0, 0)";
/**
 * A box that only holds others: nothing is drawn of it, and what lies under it shows. The bottom bar is one, as wide as the window and as high as what is being
 * written in it. Anything not known to draw nothing counts as drawn.
 */
const blank = (layer: Element): boolean => {
  if (!layer.matches("div, span, section, main, nav, aside, header, footer, form") || [...layer.childNodes].some(node => node.nodeType === 3 && node.nodeValue!.trim())) return false;
  const style = getComputedStyle(layer);
  return style.backgroundColor === CLEAR && style.backgroundImage === "none" && style.boxShadow === "none" && style.outlineStyle === "none" && style.filter === "none"
    // An older WebKit knows this one by its prefix only.
    && ["backdrop-filter", "-webkit-backdrop-filter"].every(name => ["", "none"].includes(style.getPropertyValue(name)))
    && ["top", "right", "bottom", "left"].every(side => style.getPropertyValue(`border-${side}-width`) === "0px")
    && ["::before", "::after"].every(part => ["", "none", "normal"].includes(getComputedStyle(layer, part).content));
};
/** What of a layer lies across the card: the layer, or, where it takes no room itself, is only a stage or is one of those `hollow` names, the first thing in it that does. */
const lies = (layer: Element, card: Rect, hollow?: (layer: Element) => boolean): Element | undefined => {
  if (!drawn(layer)) return undefined;
  const box = rect(layer.getBoundingClientRect());
  if (box.right > box.left && box.bottom > box.top && !layer.matches(STAGE) && !hollow?.(layer)) return crosses(box, card) ? layer : undefined;
  for (const part of layer.children) { const found = lies(part, card, hollow); if (found) return found; }
  return undefined;
};
type Every = { readonly x: number; readonly y: number };

/** The ways to look at a card in one window. `past` names layers that are looked through; `round` allows for corners that a style rounds. */
export function cardCover(page: Document) {
  const view = page.defaultView as Window & typeof globalThis;
  /**
   * What lies across the card: beside `holder` in this page, beside any page it stands in, or over the whole workbench, as a toast does whose words are
   * the page's own. Gone through by where it is and not by what a press would meet: such a layer lets the pointer through. The page itself lies under
   * its cards.
   */
  const crossing = (holder: Element, card: Rect, hollow?: (layer: Element) => boolean): Element[] => {
    const found: Element[] = [];
    for (let node = holder; node.parentElement && node !== page.body; node = node.parentElement)
      for (const other of node.parentElement.children) {
        const over = other !== node && other.localName !== "iframe" && lies(other, card, hollow);
        if (over) found.push(over);
      }
    return found;
  };
  const uncovered = (card: Element, box: Rect, every: Every, past?: (layer: Element) => boolean, round = false): boolean => {
    const from = { x: box.left + LOOK_INSET, y: box.top + LOOK_INSET }, to = { x: box.right - LOOK_INSET, y: box.bottom - LOOK_INSET };
    const across = Math.ceil((to.x - from.x) / every.x), down = Math.ceil((to.y - from.y) / every.y);
    for (let row = 0; row <= down; row++) for (let column = 0; column <= across; column++) {
      const x = from.x + (to.x - from.x) * column / across, y = from.y + (to.y - from.y) * row / down;
      let hit: Element | null | undefined = page.elementFromPoint(x, y);
      if (hit && card.contains(hit)) continue;
      if (!past || !hit) return false;
      if (past(hit)) hit = page.elementsFromPoint(x, y).find(layer => !past(layer));
      if (!(hit && card.contains(hit)) && !(round && cutOff(x, y, box))) return false;
    }
    return true;
  };
  /** Every layer is met, also one that lets the pointer through and stands where `crossing` does not look. */
  const bare = (card: Element, box: Rect, every: Every, past: (layer: Element) => boolean, round = false): boolean => {
    const met = new view.CSSStyleSheet();
    met.replaceSync(`:not(${STAGE}), :not(${STAGE})::before, :not(${STAGE})::after { pointer-events: auto !important }`);
    page.adoptedStyleSheets = [...page.adoptedStyleSheets, met];
    // The list is the document's own, live: this sheet alone is taken out again.
    try { return uncovered(card, box, every, past, round); } finally { page.adoptedStyleSheets = page.adoptedStyleSheets.filter(sheet => sheet !== met); }
  };
  return { crossing, uncovered, bare };
}

/**
 * Something lies over the card, in its own window or in one around that: a side view is a document of its own, and the workbench's toast is drawn over it
 * where nothing in here can meet it. A press on such a card is refused and not asked about, so what only passes by it, under it or unseen, must not
 * count: a layer that lies across the card is met point by point. `closely` is for the press itself.
 */
export function covered(holder: Element, card: Element, shown: Rect, closely: boolean): boolean {
  const past = (layer: Element) => !drawn(layer) || layer.matches(TIP) || blank(layer);
  // On a page that is put away nothing shows, and nobody has it before them.
  if (shown.right <= shown.left || shown.bottom <= shown.top) return true;
  let part = card, from = holder, box = shown;
  for (;;) {
    const page = part.ownerDocument, view = page.defaultView;
    if (!view) return true;
    const cover = cardCover(page), edge = { left: box.left + LOOK_INSET, top: box.top + LOOK_INSET, right: box.right - LOOK_INSET, bottom: box.bottom - LOOK_INSET };
    const across = cover.crossing(from, edge, blank).filter(layer => !layer.matches(TIP));
    // An inert layer is met by nothing, so where it is has to do: a page can have the toast made inert, with a dialog of its own.
    if (across.some(layer => layer.closest("[inert]"))) return true;
    const every = closely ? LOOK_EVERY.press : LOOK_EVERY.waiting;
    if (!(closely || across.length ? cover.bare(part, box, every, past, true) : cover.uncovered(part, box, every, past, true))) return true;
    if (view.parent === view) return false;
    const frame = view.frameElement;
    if (!frame) return true;
    const { left, top } = frame.getBoundingClientRect(), x = left + frame.clientLeft, y = top + frame.clientTop;
    box = { left: box.left + x, top: box.top + y, right: box.right + x, bottom: box.bottom + y };
    part = from = frame;
  }
}

/**
 * For what the platform asks outside a framed area, on a page that may itself stand in another window: whether a press is one on words that show. Nothing may lie
 * over `parts` at the press, nor have lain over them within the steady time before it began. What the person opened need not have stood there before; what a page
 * brings up when it likes does (`fresh`), or the last of a few presses it asked for would land on it. Where the page can also move them (`still`), they must
 * have stood in one place for as long.
 */
export function watchCover(page: Document, parts: () => Iterable<Element>, { signal, fresh, still }: { signal?: AbortSignal; fresh?: boolean; still?: boolean } = {}): () => "covered" | "moved" | null {
  const view = page.defaultView!;
  let looked = performance.now(), coveredAt = fresh ? looked : -Infinity, begun = -Infinity;
  /** Where each stood at the last look. One that was not there to be seen then has only just come, also when it comes back to where it stood before. */
  let places = new Map<Element, Rect>();
  const marked = new Set<Element>();
  const mark = (all: readonly Element[], steady: boolean) => {
    for (const part of marked) if (!all.includes(part)) { part.removeAttribute("data-cover-settled"); marked.delete(part); }
    for (const part of all) {
      if (steady) {
        const box = places.get(part) ?? rect(part.getBoundingClientRect());
        part.setAttribute("data-cover-settled", `${Math.round(box.left)},${Math.round(box.top)},${Math.round(box.right - box.left)},${Math.round(box.bottom - box.top)}`);
        marked.add(part);
      } else {
        part.removeAttribute("data-cover-settled");
        marked.delete(part);
      }
    }
  };
  const haveMoved = (all: readonly Element[]): boolean => {
    const before = places;
    places = new Map(all.map(part => [part, rect(part.getBoundingClientRect())]));
    return [...places].some(([part, now]) => { const was = before.get(part); return !was || Math.abs(was.left - now.left) >= .5 || Math.abs(was.top - now.top) >= .5; });
  };
  const look = (closely: boolean): boolean => {
    const all = [...parts()], moved = still && haveMoved(all);
    const unseen = performance.now() - looked > UNSEEN_MS, over = all.some(part => covered(part, part, rect(part.getBoundingClientRect()), closely));
    looked = performance.now();
    if (over || unseen || moved) coveredAt = looked;
    mark(all, !over && !unseen && !moved && all.length > 0 && looked - coveredAt > FRAMED_AREA_STEADY_MS);
    return over;
  };
  const timer = view.setInterval(() => look(false), LOOK_MS), options = { capture: true, signal };
  signal?.addEventListener("abort", () => { view.clearInterval(timer); mark([], false); }, { once: true });
  for (const name of ["pointerdown", "keydown"]) page.addEventListener(name, event => { begun = event.timeStamp; look(true); }, options);
  return () => look(true) ? "covered" : begun - coveredAt < FRAMED_AREA_STEADY_MS ? "moved" : null;
}
/** What is said to a press that `watchCover` refuses. */
export const COVER_WORDS = { covered: "common.connection-need.show-whole-area-first", moved: "common.connection-need.just-moved-press-again" } as const;
