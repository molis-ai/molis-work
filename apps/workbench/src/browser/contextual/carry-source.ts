/**
 * The hand's side of a drag (119-4). Every document runs it: the page, side tools and plugin frames. It says only where the pointer is;
 * what is being dragged is what that document already reported to be in hand, so nothing new crosses a frame.
 *
 * A pointer keeps reporting to the document it was pressed in, over other frames and outside the window too. A native drag would not:
 * its events go to whatever document is under it, and none of them can be told what is coming.
 */
export type CarryStep = { readonly phase: "start" | "move" | "drop"; readonly x: number; readonly y: number; readonly native?: true } | { readonly phase: "cancel" };

/** A tab or a row of the directory: an object by where it opens. Only the workbench's own page says this. */
export interface CarriedItem { readonly plugin: string; readonly id: string; readonly title: string }
/** `put`: straight into the message box, from a menu. */
export type CarryDetail = (CarryStep & { readonly item?: CarriedItem }) | { readonly phase: "put"; readonly item: CarriedItem };

const EDITOR = '[contenteditable=""], [contenteditable="true"]';
/** What moves its own things: a field its text, a list its rows. Their drags stay theirs. */
const OWN_DRAG = 'input, textarea, [draggable="true"], [data-surface-focus="own"]';

export function isCarryStep(value: unknown): value is CarryStep {
  const step = value as { phase?: unknown; x?: unknown; y?: unknown } | null;
  if (!step || typeof step !== "object") return false;
  return step.phase === "cancel" || ["start", "move", "drop"].includes(step.phase as string) && Number.isFinite(step.x) && Number.isFinite(step.y);
}

/** A frame's step in the viewport around it, and nothing else it may have written there. */
export const stepIn = (step: CarryStep, { left, top }: { readonly left: number; readonly top: number }): CarryStep => step.phase === "cancel" ? { phase: "cancel" }
  : { phase: step.phase, x: step.x + left, y: step.y + top, ...(step.native === true ? { native: true } : {}) };

/** `from`, with the first step: what was pressed. */
export function reportCarry(say: (step: CarryStep, from?: Element) => void, signal?: AbortSignal) {
  let pressed: PointerEvent | null = null;
  const always = { capture: true, signal };
  document.addEventListener("pointerdown", event => {
    pressed = event.isPrimary && event.button === 0 && event.pointerType !== "touch" ? event : null;
  }, always);

  document.addEventListener("dragstart", event => {
    const node = event.target as Node | null, from = node instanceof Element ? node : node?.parentElement, selection = getSelection();
    if (!pressed || !from || !selection || selection.isCollapsed || !selection.containsNode(node!, true)) return;
    if (!from.closest("[data-assistant-context]")) return;
    if (from.closest(EDITOR)) { accompany(event, from); return; }
    if (from.closest(OWN_DRAG)) return;
    event.preventDefault();
    follow(pressed.pointerId, event, from);
  }, always);

  /** An editor moves its own words: inside it the drag stays the browser's. The workbench takes it from where the editor ends. */
  function accompany(start: MouseEvent, from: Element) {
    const held = new AbortController(), during = { capture: true, signal: signal ? AbortSignal.any([held.signal, signal]) : held.signal };
    say({ phase: "start", x: start.clientX, y: start.clientY, native: true }, from);
    window.addEventListener("dragover", event => say({ phase: "move", x: event.clientX, y: event.clientY }), during);
    // Moved words can take the node that was dragged with them: `dragend` is then never heard, and the next plain move says it is over.
    for (const type of ["dragend", "drop", "pointermove", "pagehide"] as const) window.addEventListener(type, () => { held.abort(); say({ phase: "cancel" }); }, during);
  }

  function follow(pointer: number, start: MouseEvent, from: Element) {
    const held = new AbortController(), during = { capture: true, signal: signal ? AbortSignal.any([held.signal, signal]) : held.signal };
    const root = document.documentElement, { style } = root, was = style.getPropertyValue("-webkit-user-select");
    // With the native drag refused, WebKit goes on selecting under the pointer: what is in hand would change while it is carried.
    const selection = getSelection(), chosen = selection?.rangeCount ? selection.getRangeAt(0).cloneRange() : null;
    let told = false;
    const tell = (step: CarryStep) => {
      if (told) return;
      told = step.phase === "cancel" || step.phase === "drop";
      say(step);
    };
    // Out of the page, a pressed pointer scrolls it as if more were being selected. It stays where it was.
    const still: (() => void)[] = [];
    for (let at: Element | null = from; at; at = at.parentElement) {
      const box = at, { scrollLeft: left, scrollTop: top } = at;
      still.push(() => box.scrollTo({ left, top, behavior: "instant" }));
    }
    window.addEventListener("scroll", () => still.forEach(put => put()), during);
    const finish = (step: CarryStep) => {
      if (held.signal.aborted) return;
      held.abort();
      style.setProperty("-webkit-user-select", was);
      const now = getSelection();
      if (chosen?.startContainer.isConnected && now && String(now) !== String(chosen)) { now.removeAllRanges(); now.addRange(chosen); }
      if (root.hasPointerCapture(pointer)) root.releasePointerCapture(pointer);
      tell(step);
    };
    const cancel = () => finish({ phase: "cancel" });
    try { root.setPointerCapture(pointer); } catch { return; }
    style.setProperty("-webkit-user-select", "none");
    say({ phase: "start", x: start.clientX, y: start.clientY }, from);
    window.addEventListener("pointermove", event => {
      if (event.pointerId !== pointer) return;
      if (!(event.buttons & 1)) { cancel(); return; }
      tell({ phase: "move", x: event.clientX, y: event.clientY });
    }, during);
    window.addEventListener("pointerup", event => {
      if (event.pointerId !== pointer) return;
      // The release is the drop, not a click on what it happens to be over.
      const once = new AbortController();
      window.addEventListener("click", click => { click.preventDefault(); click.stopImmediatePropagation(); once.abort(); }, { capture: true, signal: once.signal });
      setTimeout(() => once.abort());
      finish({ phase: "drop", x: event.clientX, y: event.clientY });
    }, during);
    window.addEventListener("keydown", event => {
      if (event.key !== "Escape") return;
      event.preventDefault(); event.stopImmediatePropagation();
      // Over at once, but the button is still down: the words are kept as they were until it is up.
      tell({ phase: "cancel" });
    }, during);
    for (const type of ["pointercancel", "lostpointercapture"] as const) window.addEventListener(type, event => { if (event.pointerId === pointer) cancel(); }, during);
    window.addEventListener("blur", event => { if (event.target === window) cancel(); }, during);
    window.addEventListener("pagehide", cancel, during);
    signal?.addEventListener("abort", cancel, { once: true, signal: held.signal });
  }
}
