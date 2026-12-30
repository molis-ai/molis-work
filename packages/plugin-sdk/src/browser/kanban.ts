/// <reference lib="dom" />

/** A press that goes no further than this is a press on the card, not the start of a drag. */
const STARTS = 5;
const PRESSED = "a, button, input, select, textarea, label, summary, [contenteditable]";

/**
 * Cards of a `renderKanban` inside `root` go to another column by a drag, or with Alt and the arrow keys. The card is in its new column at once;
 * `moved` saves it, and when that fails the card goes back and the failure is the caller's to say. Drawing the board again is the caller's too.
 */
export function bindKanban(root: HTMLElement, options: { readonly signal: AbortSignal; moved(card: string, column: string): Promise<unknown>; failed(error: unknown): void }): void {
  const { signal } = options, columnOf = (at: Element | null) => at?.closest<HTMLElement>("[data-kanban-column]") ?? null;
  const count = (column: HTMLElement) => { const place = column.querySelector("[data-kanban-count]"); if (place) place.textContent = String(column.querySelectorAll("[data-kanban-card]").length); };
  let held: { card: HTMLElement; pointer: number; x: number; y: number; over: HTMLElement | null; dragging: boolean } | null = null, dragged = false;

  async function put(card: HTMLElement, column: HTMLElement): Promise<void> {
    const from = columnOf(card)!, next = card.nextElementSibling, focused = card.contains(document.activeElement);
    if (from === column) return;
    column.querySelector("ul")!.append(card);
    for (const one of [from, column]) count(one);
    if (focused) card.focus({ preventScroll: true });
    try { await options.moved(card.dataset.kanbanCard!, column.dataset.kanbanColumn!); }
    catch (error) {
      if (signal.aborted) return;
      // The board may have been drawn again meanwhile, and then says itself where the card is.
      if (card.isConnected && columnOf(card) === column) { from.querySelector("ul")!.insertBefore(card, next?.parentElement === from.querySelector("ul") ? next : null); for (const one of [from, column]) count(one); }
      options.failed(error);
    }
  }
  function end(drop: boolean): void {
    if (!held) return;
    const { card, over, dragging, pointer } = held;
    held = null;
    if (card.hasPointerCapture(pointer)) card.releasePointerCapture(pointer);
    delete card.dataset.held;
    card.style.transform = "";
    if (over) delete over.dataset.over;
    if (drop && dragging && over) void put(card, over);
  }

  root.addEventListener("pointerdown", event => {
    const target = event.target as Element, card = target.closest<HTMLElement>("[data-kanban-card]");
    dragged = false;
    if (!card || event.button || event.pointerType === "touch" || target.closest(PRESSED)) return;
    held = { card, pointer: event.pointerId, x: event.clientX, y: event.clientY, over: null, dragging: false };
  }, { signal });
  root.addEventListener("pointermove", event => {
    if (!held || event.pointerId !== held.pointer) return;
    if (!event.buttons) { end(false); return; }
    const x = event.clientX - held.x, y = event.clientY - held.y;
    if (!held.dragging) {
      if (Math.hypot(x, y) < STARTS) return;
      held.dragging = dragged = true;
      held.card.setPointerCapture(held.pointer);
      held.card.dataset.held = "";
      getSelection()?.removeAllRanges();
    }
    held.card.style.transform = `translate(${x}px, ${y}px)`;
    // The card itself lets the pointer through while it is held (its styles), so what lies under it is found.
    const over = columnOf(document.elementFromPoint(event.clientX, event.clientY));
    if (over !== held.over) { if (held.over) delete held.over.dataset.over; if (over && root.contains(over)) over.dataset.over = ""; held.over = over && root.contains(over) ? over : null; }
  }, { signal });
  root.addEventListener("pointerup", () => { end(true); }, { signal });
  root.addEventListener("pointercancel", () => { end(false); }, { signal });
  // A drag that ends on its own card is no press on it.
  root.addEventListener("click", event => { if (dragged) { dragged = false; event.preventDefault(); event.stopImmediatePropagation(); } }, { signal, capture: true });
  root.addEventListener("keydown", event => {
    if (event.key === "Escape" && held?.dragging) { event.stopPropagation(); end(false); return; }
    const card = event.target as HTMLElement, step = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
    if (!event.altKey || !step || !card.matches?.("[data-kanban-card]")) return;
    const columns = [...card.closest("[data-slot=kanban]")!.querySelectorAll<HTMLElement>("[data-kanban-column]")], to = columns[columns.indexOf(columnOf(card)!) + step];
    event.preventDefault();
    if (to) void put(card, to);
  }, { signal });
}
