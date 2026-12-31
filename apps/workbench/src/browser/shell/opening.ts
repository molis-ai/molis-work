/** The page is taken as it stands after this long, whatever it still waits for. */
const LONGEST_MS = 3_000;
/** Parts follow one another in; none has for this many frames once the last is there. */
const STILL_FRAMES = 3;

/**
 * The frame a project opened behind (opening-page.ts) was only to look at. It covers the page while the page's parts are put in place, and goes
 * in the very frame they are all there: what arrives on a page's first showing has been standing here all along, so it is not seen arriving again.
 */
export function takeOverFromOpening(): void {
  document.querySelector("[data-opening-said]")?.remove();
  const frame = document.querySelector("[data-opening]"), began = performance.now();
  if (!frame) return;
  const drawn = () => Boolean(document.querySelector("[data-titlebar-tabs] [data-tab-home]"))
    && [...document.querySelectorAll<HTMLElement>("[data-tab-panes] [data-work-surface], [data-tab-exclusive] [data-work-surface]")].some(surface => surface.checkVisibility());
  let still = 0;
  const look = () => {
    let arriving = 0;
    for (const arrival of document.getAnimations()) {
      if (arrival.playState !== "running" || !Number.isFinite(Number(arrival.effect?.getComputedTiming().endTime))) continue;
      arrival.finish(); arriving++;
    }
    still = drawn() && !arriving ? still + 1 : 0;
    if (still >= STILL_FRAMES || performance.now() - began > LONGEST_MS) { frame.remove(); return; }
    requestAnimationFrame(look);
  };
  look();
}
