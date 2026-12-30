/** Which part of the width the conversation has, kept on this computer. */
const SHARE = "studio-share", USUAL = 0.4, STEP = 0.02;
/** Neither side gets narrower than this; `--talk` in the page's styles holds the conversation's to the same. */
const TALK = 300, TOOL = 360;

/**
 * The line between the conversation and the tool, taken hold of as the one between two panes is: dragged, moved with the arrow keys, put back
 * by a double press. `moving` says when it is on its way: the tool stands in a frame of its own, over which the pointer would be lost, so it
 * makes way until the line is let go.
 */
export function sideSash(root: HTMLElement, sash: HTMLElement, moving: (on: boolean) => void, drafts: { read(key: string): Promise<string | null>; write(key: string, value: string | null): Promise<void> }, signal: AbortSignal): void {
  let share = USUAL;
  const set = (next: number) => {
    const width = root.clientWidth - sash.offsetWidth;
    if (width <= TALK + TOOL) return;
    share = Math.min(Math.max(next, TALK / width), 1 - TOOL / width);
    root.style.setProperty("--share", share.toFixed(4));
    for (const [name, value] of [["now", share], ["min", TALK / width], ["max", 1 - TOOL / width]] as const) sash.setAttribute(`aria-value${name}`, String(Math.round(value * 100)));
  };
  const keep = () => { void drafts.write(SHARE, share === USUAL ? null : String(share)).catch(() => { /* Only how wide it is next time. */ }); };
  const on = <K extends keyof HTMLElementEventMap>(type: K, run: (event: HTMLElementEventMap[K]) => void) => sash.addEventListener(type, run, { signal });
  on("pointerdown", event => {
    if (event.button) return;
    event.preventDefault();
    sash.setPointerCapture(event.pointerId);
    sash.dataset.held = "";
    moving(true);
    sash.focus({ preventScroll: true });
  });
  on("pointermove", event => {
    if (!sash.hasPointerCapture(event.pointerId)) return;
    // Let go of over the tool before it had made way: that was not told to this page.
    if (!event.buttons) { sash.releasePointerCapture(event.pointerId); return; }
    set((event.clientX - root.getBoundingClientRect().left - sash.offsetWidth / 2) / (root.clientWidth - sash.offsetWidth));
  });
  on("lostpointercapture", () => { delete sash.dataset.held; moving(false); keep(); });
  on("dblclick", () => { set(USUAL); keep(); });
  on("keydown", event => {
    const to = event.key === "ArrowLeft" ? share - STEP : event.key === "ArrowRight" ? share + STEP : event.key === "Home" ? 0 : event.key === "End" ? 1 : null;
    if (to === null) return;
    event.preventDefault();
    set(to);
    keep();
  });
  void drafts.read(SHARE).catch(() => null).then(kept => { if (!signal.aborted) set(Number(kept) || USUAL); });
}
