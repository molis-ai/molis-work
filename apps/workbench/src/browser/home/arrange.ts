import type { HomeBlock, HomeBlockWidth } from "@molis-ai/molis-work-contracts/services/surface-composition";
import { HOME_WIDTHS, widthOf, type LayoutEdit } from "./layout.js";

// Moving and resizing the home's cells by hand and by keyboard. While a cell is carried nothing is saved and nothing moves but a line that
// says where it would stand; it is put there once, when it is let go.

interface Landing { before: string | null; beside?: string; line: { x: number; y: number; width: number; height: number } }

const cellsOf = (groups: HTMLElement) => [...groups.querySelectorAll<HTMLElement>("[data-home-cell][data-home-width]")];
/** Whether the page has room for two cells on a row. */
const isWide = (groups: HTMLElement) => getComputedStyle(groups).gridTemplateColumns.split(" ").length > 1;

/** Where a carried cell would stand for this point: beside the cell under it near its left or right edge, else above or below it. */
export function landingAt(cells: readonly { id: string; box: DOMRect }[], carried: string, x: number, y: number, wide: boolean): Landing | null {
  const others = cells.filter(cell => cell.id !== carried);
  const near = others.map(cell => ({ cell, away: Math.max(cell.box.top - y, y - cell.box.bottom, 0) * 4 + Math.max(cell.box.left - x, x - cell.box.right, 0) })).sort((a, b) => a.away - b.away)[0]?.cell;
  if (!near) return null;
  const { box, id } = near, after = others[others.findIndex(cell => cell.id === id) + 1]?.id ?? null, edge = Math.min(box.width * 0.28, 160);
  if (wide && y >= box.top - 12 && y <= box.bottom + 12) {
    if (x < box.left + edge) return { before: id, beside: id, line: { x: box.left - 14, y: box.top, width: 3, height: box.height } };
    if (x > box.right - edge) return { before: after, beside: id, line: { x: box.right + 11, y: box.top, width: 3, height: box.height } };
  }
  const above = y < box.top + box.height / 2;
  return { before: above ? id : after, line: { x: box.left, y: above ? box.top - 14 : box.bottom + 11, width: box.width, height: 3 } };
}

/** The width of six columns nearest to where the edge was let go. */
export const widthAt = (dragged: number, whole: number): HomeBlockWidth =>
  HOME_WIDTHS.reduce((best, width) => Math.abs(whole * width / 6 - dragged) < Math.abs(whole * best / 6 - dragged) ? width : best);

/** How near to an edge of the page a carried cell moves it, past the line that stays at the top and the input at the foot; and by how much in one frame at most. */
const EDGE = { top: 96, foot: 150, step: 14 };

/** The line that says where something would stand. */
function landingLine(groups: HTMLElement) {
  const line = groups.ownerDocument.createElement("div");
  line.className = "home-landing"; line.hidden = true; groups.append(line);
  return {
    show(landing: Landing | null) {
      line.hidden = !landing;
      const origin = groups.getBoundingClientRect();
      if (landing) Object.assign(line.style, { left: `${landing.line.x - origin.left}px`, top: `${landing.line.y - origin.top}px`, width: `${landing.line.width}px`, height: `${landing.line.height}px` });
    },
    remove: () => line.remove(),
  };
}
const landingIn = (groups: HTMLElement, carried: string, x: number, y: number) =>
  landingAt(cellsOf(groups).map(held => ({ id: held.dataset.homeCell!, box: held.getBoundingClientRect() })), carried, x, y, isWide(groups));

/** Files dragged in from outside stand where they are let go. While the page is not being customized they are left to whatever else takes them. */
export function bindFileLanding(groups: HTMLElement, active: () => boolean, land: (files: File[], before: string | null) => void): () => void {
  const bound = new AbortController(), { signal } = bound;
  let line: ReturnType<typeof landingLine> | null = null;
  const end = () => { line?.remove(); line = null; };
  const carriesFiles = (event: DragEvent) => active() && Boolean(event.dataTransfer?.types.includes("Files"));
  groups.addEventListener("dragover", event => {
    if (!carriesFiles(event)) return;
    event.preventDefault(); event.stopPropagation();
    event.dataTransfer!.dropEffect = "copy";
    (line ??= landingLine(groups)).show(landingIn(groups, "", event.clientX, event.clientY));
  }, { signal });
  window.molisDropZone?.(groups, on => { if (!on) end(); }, types => active() && types.includes("Files"));
  groups.addEventListener("drop", event => {
    end();
    if (!carriesFiles(event)) return;
    event.preventDefault(); event.stopPropagation();
    land([...event.dataTransfer!.files], landingIn(groups, "", event.clientX, event.clientY)?.before ?? null);
  }, { signal });
  return () => { end(); bound.abort(); };
}

/** Binds the grips and corners of the cells that stand in `groups` now and later. `blocks` are those shown, in order. */
export function bindArranging(groups: HTMLElement, port: { blocks(): readonly HomeBlock[]; edit(change: LayoutEdit, focus: string): void }): () => void {
  const bound = new AbortController(), { signal } = bound;
  let carrying: AbortController | null = null;
  const gripOf = (id: string) => `[data-home-grip="${CSS.escape(id)}"]`, cornerOf = (id: string) => `[data-home-resize="${CSS.escape(id)}"]`;

  function carry(event: PointerEvent, handle: HTMLElement, move: (event: PointerEvent) => void, drop: () => void) {
    carrying?.abort();
    const mine = carrying = new AbortController(), until = AbortSignal.any([signal, mine.signal]);
    event.preventDefault();
    handle.setPointerCapture(event.pointerId);
    const end = () => mine.abort();
    handle.addEventListener("pointermove", move, { signal: until });
    handle.addEventListener("pointerup", () => { end(); drop(); }, { signal: until });
    handle.addEventListener("pointercancel", end, { signal: until });
    // Escape puts it back where it was.
    handle.ownerDocument.addEventListener("keydown", key => { if (key.key === "Escape") { key.preventDefault(); key.stopPropagation(); end(); } }, { signal: until, capture: true });
    return until;
  }

  groups.addEventListener("pointerdown", event => {
    if (!(event.target instanceof Element) || event.button !== 0) return;
    const grip = event.target.closest<HTMLElement>("[data-home-grip]"), corner = event.target.closest<HTMLElement>("[data-home-resize]");
    const cell = (grip ?? corner)?.closest<HTMLElement>("[data-home-cell]"), id = cell?.dataset.homeCell;
    if (!cell || !id) return;
    if (corner) {
      const whole = groups.getBoundingClientRect().width, left = cell.getBoundingClientRect().left, from = cell.dataset.homeWidth!;
      let width = Number(from) as HomeBlockWidth;
      const until = carry(event, corner, at => { width = widthAt(at.clientX - left, whole); cell.dataset.homeWidth = String(width); }, () => {
        if (String(width) !== from) port.edit({ kind: "set", id, change: { width } }, cornerOf(id));
      });
      until.addEventListener("abort", () => { cell.dataset.homeWidth = from; }, { once: true });
      return;
    }
    const line = landingLine(groups), start = { x: event.clientX, y: event.clientY }, scroller = groups.closest<HTMLElement>("[data-home-scroll]"), from = scroller?.scrollTop ?? 0;
    let landing: Landing | null = null, at = start;
    const follow = () => {
      cell.style.translate = `${at.x - start.x}px ${at.y - start.y + (scroller?.scrollTop ?? 0) - from}px`;
      landing = landingIn(groups, id, at.x, at.y);
      line.show(landing);
    };
    const until = carry(event, grip!, to => { at = { x: to.clientX, y: to.clientY }; follow(); }, () => { if (landing) port.edit({ kind: "place", id, before: landing.before, ...(landing.beside ? { beside: landing.beside } : {}) }, gripOf(id)); });
    // Held near the top or the foot of the page, it brings on what is out of sight there, faster the nearer it is to the edge.
    const roll = () => {
      if (until.aborted || !scroller) return;
      const page = scroller.getBoundingClientRect(), top = page.top + EDGE.top, bottom = page.bottom - EDGE.foot, others = cellsOf(groups).filter(held => held !== cell), was = scroller.scrollTop;
      // Only as far as there is another cell to stand by.
      const above = (others[0]?.getBoundingClientRect().top ?? top) < top, below = (others.at(-1)?.getBoundingClientRect().bottom ?? bottom) > bottom;
      const past = below && at.y > bottom ? (at.y - bottom) / EDGE.foot : above && at.y < top ? (at.y - top) / EDGE.top : 0;
      if (past && at !== start) { scroller.scrollTop = was + Math.sign(past) * Math.ceil(Math.min(1, Math.abs(past)) * EDGE.step); if (scroller.scrollTop !== was) follow(); }
      requestAnimationFrame(roll);
    };
    requestAnimationFrame(roll);
    cell.classList.add("is-carried");
    until.addEventListener("abort", () => { cell.classList.remove("is-carried"); cell.style.translate = ""; line.remove(); }, { once: true });
  }, { signal });

  groups.addEventListener("keydown", event => {
    if (!(event.target instanceof HTMLElement)) return;
    const { homeGrip, homeResize } = event.target.dataset, blocks = port.blocks();
    const at = blocks.findIndex(block => block.id === (homeGrip ?? homeResize)), block = blocks[at];
    if (!block) return;
    if (homeGrip !== undefined && (event.key === "ArrowUp" || event.key === "ArrowDown")) {
      event.preventDefault();
      const to = event.key === "ArrowUp" ? blocks[at - 1] : blocks[at + 1];
      if (to) port.edit({ kind: "place", id: block.id, before: event.key === "ArrowUp" ? to.id : blocks[at + 2]?.id ?? null }, gripOf(block.id));
    } else if (homeResize !== undefined && (event.key === "ArrowLeft" || event.key === "ArrowRight")) {
      event.preventDefault();
      const width = HOME_WIDTHS[HOME_WIDTHS.indexOf(widthOf(block)) + (event.key === "ArrowRight" ? 1 : -1)];
      if (width) port.edit({ kind: "set", id: block.id, change: { width } }, cornerOf(block.id));
    }
  }, { signal });
  return () => { carrying?.abort(); bound.abort(); };
}
