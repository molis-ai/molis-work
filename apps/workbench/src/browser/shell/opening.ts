/**
 * The frame a project opened behind (opening-page.ts) was only to look at. It goes as the page starts, in the same turn, and the page is
 * then simply there: what arrives on a page's first showing has been standing in the frame all along, so none of it is seen arriving again.
 */
export function takeOverFromOpening(): void {
  const parts = document.querySelectorAll("[data-opening],[data-opening-said]");
  if (!parts.length) return;
  for (const part of parts) part.remove();
  requestAnimationFrame(() => {
    for (const arrival of document.getAnimations()) {
      if (arrival instanceof CSSAnimation && Number.isFinite(Number(arrival.effect?.getComputedTiming().endTime))) arrival.finish();
    }
  });
}
