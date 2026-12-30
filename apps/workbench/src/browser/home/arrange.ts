import type { HomeBlock, HomeBlockWidth } from "@molis-ai/molis-work-contracts/services/surface-composition";
import { isCraftStill, motionCurve, motionDuration, reflow } from "@molis-ai/molis-work-plugin-sdk/browser";
import { HOME_WIDTHS, widthOf, type LayoutEdit } from "./layout.js";
import { changedWidths, moved, nextAfter, resized, rowsOf, sameCells, spotAt, widthAt, type Placed, type Spot } from "./rows.js";

// Moving and resizing the home's cells by hand and by keyboard. While a cell is carried the page shows what letting go would make of it: the
// others make way, and a place is kept where it would stand. It is shown with `order` and the width alone. Nothing in the document moves, so a
// frame in a cell keeps running, and nothing is saved until the cell is let go.

const CELL = "[data-home-cell][data-home-width]";
const cellsOf = (groups: HTMLElement) => [...groups.querySelectorAll<HTMLElement>(`:scope > ${CELL}`)];
const placedOf = (cells: readonly HTMLElement[]): Placed[] => cells.map(cell => ({ id: cell.dataset.homeCell!, width: Number(cell.dataset.homeWidth) as HomeBlockWidth }));
/** Whether the page has room for two cells on a row. */
const isWide = (groups: HTMLElement) => getComputedStyle(groups).gridTemplateColumns.split(" ").length > 1;

/** How far the pointer goes before a press is a move, and how far before the page takes back the place it just left. */
const LIFT = 5, STAY = 18;
/** How near to an edge of the page a carried cell moves it, past the line that stays at the top and the input at the foot; and by how much in one frame at most. */
const EDGE = { top: 96, foot: 150, step: 14 };

/** The page as it would be: the cells in another order and width, with a place kept for the one that is carried. */
function trial(groups: HTMLElement, carried: string) {
  const cells = cellsOf(groups), start = placedOf(cells), wide = isWide(groups);
  let now: readonly Placed[] = start, slot: HTMLElement | null = null;
  /** `room` is how high the kept place is, asked once the carried cell has its width there. `taking` takes the cell off the page or puts it back, between the two looks at where the others stand. */
  const show = (next: readonly Placed[], room?: () => number, taking?: () => void) => {
    now = next;
    reflow(groups, () => {
      taking?.();
      const at = new Map(next.map((cell, index) => [cell.id, { index, width: cell.width }]));
      let past = false;
      for (const child of [...groups.children] as HTMLElement[]) {
        const place = child.matches(CELL) ? at.get(child.dataset.homeCell!) : undefined;
        if (place) { past = true; child.style.order = String(place.index + 1); child.dataset.homeWidth = String(place.width); }
        else if (child !== slot) child.style.order = past ? String(next.length + 1) : "";
      }
      slot?.remove(); slot = null;
      const place = room && at.get(carried);
      if (!place) return;
      slot = groups.ownerDocument.createElement("div");
      slot.className = "home-slot"; slot.dataset.homeWidth = String(place.width); slot.style.order = String(place.index + 1);
      groups.append(slot);
      slot.style.blockSize = `${room()}px`;
    });
  };
  return {
    start, wide, show, now: () => now, slot: () => slot,
    boxes: () => [...cells.filter(cell => cell.dataset.homeCell !== carried).map(cell => ({ id: cell.dataset.homeCell!, cell })), ...slot ? [{ id: carried, cell: slot }] : []]
      .map(({ id, cell }) => ({ id, left: cell.offsetLeft, top: cell.offsetTop, width: cell.offsetWidth, height: cell.offsetHeight })),
    /** Reorders DOM cell children to match `next` and clears inline `order`, so a follow-up drag before repaint sees the right DOM order. */
    commit(next: readonly Placed[]) {
      slot?.remove(); slot = null;
      const byId = new Map(cellsOf(groups).map(cell => [cell.dataset.homeCell!, cell]));
      const mover = groups as HTMLElement & { moveBefore?(node: Node, before: Node | null): void };
      let anchor: ChildNode | null = cellsOf(groups)[0] ?? null;
      for (const item of next) {
        const node = byId.get(item.id);
        if (!node) continue;
        node.dataset.homeWidth = String(item.width);
        if (node !== anchor) {
          if (mover.moveBefore) mover.moveBefore(node, anchor);
          else groups.insertBefore(node, anchor);
        }
        anchor = node.nextSibling;
      }
      for (const child of [...groups.children] as HTMLElement[]) child.style.order = "";
    },
    /** The page is drawn as it is saved. */
    clear() { slot?.remove(); slot = null; for (const child of [...groups.children] as HTMLElement[]) child.style.order = ""; },
  };
}

/** Follows the pointer over the trial page, and leaves the page as it is where the next place would only be the last one again. */
function aiming(page: ReturnType<typeof trial>, me: Placed, room: () => number, beside = page.wide) {
  let left: readonly Placed[] | null = null, since = { x: 0, y: 0 };
  return (x: number, y: number) => {
    const spot = spotAt(page.boxes(), me.id, x, y, beside);
    if (!spot) return;
    const next = moved(page.start, me, spot, page.wide), now = page.now();
    if (sameCells(next, now) || left && sameCells(next, left) && Math.hypot(x - since.x, y - since.y) < STAY) return;
    left = now; since = { x, y };
    page.show(next, room);
  };
}

/** Files dragged in from outside stand on a row of their own where they are let go. While the page is not being customized they are left to whatever else takes them. */
export function bindFileLanding(groups: HTMLElement, active: () => boolean, land: (files: File[], before: string | null) => void): () => void {
  const bound = new AbortController(), { signal } = bound, me: Placed = { id: "", width: 6 };
  let page: ReturnType<typeof trial> | null = null, aim: ReturnType<typeof aiming> | null = null;
  const end = () => { if (page) { page.show(page.start); page.clear(); } page = aim = null; };
  const carriesFiles = (event: DragEvent) => active() && Boolean(event.dataTransfer?.types.includes("Files"));
  const follow = (event: DragEvent) => {
    if (page && page.now() !== page.start && !page.slot()?.isConnected) end();
    page ??= trial(groups, me.id); aim ??= aiming(page, me, () => 96, false);
    const box = groups.getBoundingClientRect();
    aim(event.clientX - box.left, event.clientY - box.top);
    return page.now();
  };
  groups.addEventListener("dragover", event => {
    if (!carriesFiles(event)) return;
    event.preventDefault(); event.stopPropagation();
    event.dataTransfer!.dropEffect = "copy";
    follow(event);
  }, { signal });
  window.molisDropZone?.(groups, on => { if (!on) end(); }, types => active() && types.includes("Files"));
  groups.addEventListener("drop", event => {
    if (!carriesFiles(event)) { end(); return; }
    event.preventDefault(); event.stopPropagation();
    const files = [...event.dataTransfer!.files], before = nextAfter(follow(event), me.id);
    end(); land(files, before);
  }, { signal });
  return () => { end(); bound.abort(); };
}

export interface ArrangingPort {
  /** Those shown, in order. */
  blocks(): readonly HomeBlock[];
  /** `drawn` is called once the page shows the change, or once it is known that it never will. */
  edit(change: LayoutEdit, focus: string, drawn?: () => void): void;
  /** What can be changed about a cell. */
  open(id: string): void;
  /** While the page is being customized the whole of a cell is taken hold of; at any other time only its grip is. */
  customizing(): boolean;
  /** Nothing is carried any more: what was to be drawn meanwhile can be. */
  rest(): void;
}
/** `busy` while a cell is in hand: the page is not drawn again under it. */
export interface Arranging { busy(): boolean; cancel(): void; dispose(): void }

const gripOf = (id: string) => `[data-home-grip="${CSS.escape(id)}"]`, edgeOf = (id: string) => `[data-home-resize="${CSS.escape(id)}"]`;
/** What takes the press for itself. The name of a cell can be drawn and pressed: only a move tells which. */
const OWN_PRESS = "input, textarea, select, label, a, .home-cell__options, .home-cell__body:not([inert]), button:not(.home-cell__title, .home-cell__grip), [data-home-asked]";
const FRACTIONS = { 2: "⅓", 3: "½", 4: "⅔", 6: "1" } as const satisfies Record<HomeBlockWidth, string>;

/** Binds the grips and edges of the cells that stand in `groups` now and later. */
export function bindArranging(groups: HTMLElement, port: ArrangingPort): Arranging {
  const bound = new AbortController(), { signal } = bound, doc = groups.ownerDocument;
  let carrying: { stop(): void } | null = null, inHand = false, swallow = false;

  /** One press that becomes a move: `begin` once it has gone far enough, then `follow` once a frame, then `end`. */
  function gesture(press: PointerEvent, handle: HTMLElement, cursor: string, begin: () => { follow(x: number, y: number): void; end(kept: boolean): void }) {
    carrying?.stop();
    const mine = new AbortController(), until = AbortSignal.any([signal, mine.signal]);
    let at = { x: press.clientX, y: press.clientY }, held: ReturnType<typeof begin> | null = null, frame = 0;
    const follow = () => { frame = 0; held?.follow(at.x, at.y); }, soon = () => { frame ||= requestAnimationFrame(follow); };
    const stop = (kept: boolean) => {
      if (mine.signal.aborted) return;
      if (frame) cancelAnimationFrame(frame);
      if (kept) follow();
      mine.abort(); carrying = null; inHand = false;
      if (!held) return;
      if (handle.hasPointerCapture(press.pointerId)) handle.releasePointerCapture(press.pointerId);
      doc.documentElement.style.cursor = ""; doc.documentElement.classList.remove("is-home-dragging");
      // The click that ends the press belongs to the move.
      swallow = true; setTimeout(() => { swallow = false; });
      held.end(kept); port.rest();
    };
    carrying = { stop: () => stop(false) };
    doc.addEventListener("pointermove", event => {
      if (event.pointerId !== press.pointerId) return;
      at = { x: event.clientX, y: event.clientY };
      if (!held) {
        if (Math.hypot(at.x - press.clientX, at.y - press.clientY) < LIFT) return;
        if (!handle.isConnected) { stop(false); return; }
        // Taken only now: a press that stays where it is is the button's own.
        handle.setPointerCapture(press.pointerId); inHand = true;
        doc.documentElement.style.cursor = cursor; doc.documentElement.classList.add("is-home-dragging");
        held = begin(); roll();
      }
      soon();
    }, { signal: until });
    doc.addEventListener("pointerup", event => { if (event.pointerId === press.pointerId) stop(held !== null); }, { signal: until });
    doc.addEventListener("pointercancel", event => { if (event.pointerId === press.pointerId) stop(false); }, { signal: until });
    // A finger is held by what it touched first, which loses it here to the handle: only the handle losing it ends the move.
    handle.addEventListener("lostpointercapture", event => { if (event.target === handle && inHand) stop(false); }, { signal: until });
    for (const gone of ["blur", "resize"]) doc.defaultView!.addEventListener(gone, () => stop(false), { signal: until });
    // Escape puts it back where it was.
    doc.addEventListener("keydown", key => { if (key.key === "Escape") { key.preventDefault(); key.stopPropagation(); stop(false); } }, { signal: until, capture: true });
    // Held near the top or the foot of the page, it brings on what is out of sight there, faster the nearer it is to the edge.
    const scroller = cursor === "grabbing" ? groups.closest<HTMLElement>("[data-home-scroll]") : null;
    scroller?.addEventListener("scroll", soon, { signal: until, passive: true });
    const roll = () => {
      if (until.aborted || !scroller) return;
      const page = scroller.getBoundingClientRect(), top = page.top + EDGE.top, bottom = page.bottom - EDGE.foot, cells = groups.getBoundingClientRect(), was = scroller.scrollTop;
      // Only as far as there are cells to stand by, and not for a press that began there and goes the other way.
      const past = cells.bottom > bottom && at.y > Math.max(bottom, press.clientY) ? (at.y - bottom) / EDGE.foot : cells.top < top && at.y < Math.min(top, press.clientY) ? (at.y - top) / EDGE.top : 0;
      if (past) { scroller.scrollTop = was + Math.sign(past) * Math.ceil(Math.min(1, Math.abs(past)) * EDGE.step); }
      requestAnimationFrame(roll);
    };
  }

  /** Glides what was let go from where it was seen to where it stands. */
  function settle(cell: HTMLElement, seen: DOMRect) {
    if (isCraftStill() || !cell.isConnected) return;
    for (const motion of cell.getAnimations()) motion.cancel();
    const box = cell.getBoundingClientRect(), timing = { duration: motionDuration(), easing: motionCurve() };
    if (!box.width) return;
    cell.animate([{ zIndex: 6, transformOrigin: "0 0", transform: `translate(${seen.left - box.left}px, ${seen.top - box.top}px) scale(${seen.width / box.width})` }, { zIndex: 6, transformOrigin: "0 0", transform: "none" }], timing);
    cell.animate([{ opacity: 1, boxShadow: "var(--lift-3)", background: "var(--paper)" }, { opacity: 0, boxShadow: "var(--lift-3)", background: "var(--paper)" }], { ...timing, pseudoElement: "::before" });
  }

  function carry(cell: HTMLElement, press: PointerEvent) {
    const id = cell.dataset.homeCell!, page = trial(groups, id), me = page.start.find(held => held.id === id)!;
    const box = cell.getBoundingClientRect();
    // Held by the point it was taken at, whatever its width becomes; a large one is drawn in so the page can be seen past it.
    const share = (press.clientX - box.left) / box.width, y = press.clientY - box.top, x = () => share < 0 ? press.clientX - box.left : share * cell.offsetWidth;
    const room = () => { cell.style.width = `${page.slot()!.offsetWidth}px`; return cell.offsetHeight; };
    page.show(page.start, room, () => { cell.classList.add("is-carried"); cell.style.scale = "1"; });
    const aim = aiming(page, me, room);
    const draw = (toX: number, toY: number) => {
      cell.style.scale = String(Math.max(0.6, Math.min(1, 460 / cell.offsetWidth, 320 / cell.offsetHeight)));
      cell.style.transformOrigin = `${x()}px ${y}px`;
      cell.style.translate = `${toX - x()}px ${toY - y}px`;
    };
    const pointer = (clientX: number, clientY: number) => { const at = groups.getBoundingClientRect(); return [clientX - at.left, clientY - at.top] as const; };
    return {
      follow(clientX: number, clientY: number) { const at = pointer(clientX, clientY); aim(...at); draw(...at); },
      end(kept: boolean) {
        const seen = cell.getBoundingClientRect(), next = kept ? page.now() : page.start, stays = sameCells(next, page.start);
        page.show(next, undefined, () => { cell.classList.remove("is-carried"); Object.assign(cell.style, { width: "", scale: "", translate: "", transformOrigin: "" }); });
        // The page draws it at once, or commits the DOM order immediately if the save is queued behind an in-flight write.
        if (stays) page.clear();
        else {
          let done = false;
          port.edit({ kind: "place", id, before: nextAfter(next, id), widths: changedWidths(page.start, next) }, gripOf(id), () => { done = true; page.clear(); });
          if (!done) page.commit(next);
        }
        settle(cell, seen);
      },
    };
  }

  function stretch(cell: HTMLElement, edge: HTMLElement) {
    const id = cell.dataset.homeCell!, page = trial(groups, id), frame = doc.createElement("div"), from = Number(cell.dataset.homeWidth) as HomeBlockWidth;
    let width = from;
    frame.className = "home-stretch";
    groups.append(frame);
    const draw = (wide: number) => {
      Object.assign(frame.style, { left: `${cell.offsetLeft}px`, top: `${cell.offsetTop}px`, inlineSize: `${wide}px`, blockSize: `${cell.offsetHeight}px` });
      frame.dataset.said = FRACTIONS[width];
    };
    draw(cell.offsetWidth); edge.classList.add("is-held");
    return {
      follow(clientX: number) {
        const at = groups.getBoundingClientRect(), wide = clientX - at.left - cell.offsetLeft;
        width = widthAt(wide, at.width);
        const next = resized(page.start, id, width);
        if (!sameCells(next, page.now())) page.show(next);
        draw(Math.max(at.width / 4, Math.min(at.width - cell.offsetLeft, wide)));
      },
      end(kept: boolean) {
        const next = kept ? page.now() : page.start;
        frame.remove(); edge.classList.remove("is-held");
        if (!kept) page.show(next);
        if (sameCells(next, page.start)) page.clear();
        else {
          let done = false;
          port.edit({ kind: "widths", widths: changedWidths(page.start, next) }, edgeOf(id), () => { done = true; page.clear(); });
          if (!done) page.commit(next);
        }
      },
    };
  }

  groups.addEventListener("pointerdown", event => {
    if (!(event.target instanceof Element) || event.button !== 0 || !event.isPrimary) return;
    const cell = event.target.closest<HTMLElement>(CELL), grip = event.target.closest<HTMLElement>("[data-home-grip]"), edge = event.target.closest<HTMLElement>("[data-home-resize]");
    if (!cell || cell.parentElement !== groups) return;
    if (edge) { event.preventDefault(); gesture(event, edge, "ew-resize", () => stretch(cell, edge)); return; }
    // A finger on the page scrolls it, so it moves a cell by its grip alone.
    if (!grip && (!port.customizing() || event.pointerType !== "mouse" || event.target.closest(OWN_PRESS))) return;
    if (!grip && !event.target.closest("button")) event.preventDefault();
    gesture(event, grip ?? cell, "grabbing", () => carry(cell, event));
  }, { signal });
  groups.addEventListener("click", event => { if (swallow) { swallow = false; event.stopPropagation(); event.preventDefault(); } }, { signal, capture: true });
  groups.addEventListener("click", event => {
    const grip = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-home-grip]") : null;
    if (grip) port.open(grip.dataset.homeGrip!);
  }, { signal });

  groups.addEventListener("keydown", event => {
    if (!(event.target instanceof HTMLElement) || carrying) return;
    const { homeGrip, homeResize } = event.target.dataset, id = homeGrip ?? homeResize;
    if (id === undefined || event.metaKey || event.ctrlKey || event.altKey) return;
    const cells = port.blocks().map((block): Placed => ({ id: block.id, width: widthOf(block) })), me = cells.find(cell => cell.id === id), wide = isWide(groups);
    if (!me) return;
    if (homeResize !== undefined) {
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
      event.preventDefault();
      const width = HOME_WIDTHS[HOME_WIDTHS.indexOf(me.width) + (event.key === "ArrowRight" ? 1 : -1)];
      if (width) port.edit({ kind: "widths", widths: changedWidths(cells, resized(cells, id, width)) }, edgeOf(id));
      return;
    }
    const spot = keyed(cells, id, event.key, wide);
    if (spot === undefined) return;
    event.preventDefault();
    const next = spot && moved(cells, me, spot, wide);
    if (next && !sameCells(next, cells)) port.edit({ kind: "place", id, before: nextAfter(next, id), widths: changedWidths(cells, next) }, gripOf(id));
  }, { signal });
  return { busy: () => inHand, cancel: () => carrying?.stop(), dispose() { carrying?.stop(); bound.abort(); } };
}

/** Where a key takes a cell: up and down past a row, or out of the row it shares; left and right along its row, and from a row of its own onto the one above. */
function keyed(cells: readonly Placed[], id: string, key: string, wide: boolean): Spot | null | undefined {
  const step = key === "ArrowUp" || key === "ArrowLeft" ? -1 : key === "ArrowDown" || key === "ArrowRight" ? 1 : 0;
  if (!step) return undefined;
  const along = key === "ArrowLeft" || key === "ArrowRight", rows = wide ? rowsOf(cells) : cells.map(cell => [cell]), at = rows.findIndex(row => row.some(cell => cell.id === id)), row = rows[at]!;
  if (along) {
    if (!wide) return undefined;
    const next = row[row.findIndex(cell => cell.id === id) + step], above = rows[at - 1];
    if (next) return { of: next.id, side: step < 0 ? "before" : "after" };
    return row.length === 1 && step > 0 && above && above.length < 3 ? { of: above.at(-1)!.id, side: "after" } : null;
  }
  if (row.length > 1) return { of: id, side: step < 0 ? "above" : "below" };
  const other = rows[at + step];
  return other ? { of: other[0]!.id, side: step < 0 ? "above" : "below" } : null;
}
