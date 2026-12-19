import { holdPlace } from "./helpers.js";
import type { Page } from "./page.js";

/**
 * A round out of view is skipped by the browser (`content-visibility`, styles.ts) and stands at the height it was last laid out with
 * (`--run-h`). It is skipped only once it has one, so scrolling back meets every round at its own height, never at a guess. A new column
 * width makes the kept heights wrong: the rounds are laid out once more when the width has settled.
 */
export function mountRoundHeights(page: Page) {
  const { lifetime, s, turns } = page;
  let width = 0, settled: number | undefined;
  const measureAgain = () => holdPlace(page, () => turns.querySelectorAll(":scope > [data-measured]").forEach(block => block.removeAttribute("data-measured")));
  s.roundSizes = new ResizeObserver(entries => {
    for (const { target, contentRect } of entries) {
      // Nothing has a size while the page is hidden.
      if (!contentRect.width) continue;
      if (target !== turns) { (target as HTMLElement).style.setProperty("--run-h", contentRect.height + "px"); target.setAttribute("data-measured", ""); continue; }
      if (width && contentRect.width !== width) { lifetime.clearTimeout(settled); settled = lifetime.timeout(measureAgain, 200); }
      width = contentRect.width;
    }
  });
  s.roundSizes.observe(turns);
  lifetime.own(() => s.roundSizes.disconnect());
}
