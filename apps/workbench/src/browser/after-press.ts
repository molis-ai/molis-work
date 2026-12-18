/**
 * Holds back drawings that would move or replace what the person is pressing. The browser sends a click only when a press and its
 * release reach the same element: a control that has moved from under a still pointer, or whose node was drawn again, gets none,
 * and the press does nothing. Between the two, `settled` keeps a drawing until the press is over; a drawing that reads the current
 * state waits once, however often it is asked for.
 */
export function afterPress(inside: (target: Node) => boolean, signal?: AbortSignal): (draw: () => void) => void {
  const waiting = new Set<() => void>();
  let held = false, timer = 0;
  const flush = () => {
    held = false;
    const due = [...waiting];
    waiting.clear();
    if (!signal?.aborted) for (const draw of due) draw();
  };
  // The click follows the release at once. What it changes is drawn there and then; what waited is drawn after it.
  const over = () => {
    clearTimeout(timer);
    timer = window.setTimeout(flush);
  };
  window.addEventListener("pointerdown", event => {
    clearTimeout(timer);
    if (event.target instanceof Node && inside(event.target)) held = true;
    else flush();
  }, { capture: true, signal });
  window.addEventListener("click", () => { held = false; }, { capture: true, signal });
  for (const type of ["pointerup", "pointercancel"]) window.addEventListener(type, over, { capture: true, signal });
  window.addEventListener("blur", event => { if (event.target === window) over(); }, { signal });
  return draw => {
    if (held) waiting.add(draw);
    else {
      waiting.delete(draw);
      draw();
    }
  };
}
