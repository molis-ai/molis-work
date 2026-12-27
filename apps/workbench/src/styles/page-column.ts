/**
 * Anchor from the sheet's left edge. Its right edge moves on every frame of
 * the side panel animation. Relative lengths resolve in the actual scroller
 * so they follow that edge and leave room for a scrollbar.
 */
export function columnStart(width: string, gap = "0px", center = "var(--mw-page-center,50%)") {
  return `clamp(${gap},${center} - ${width}/2,100% - ${width} - ${gap})`;
}

function column(name: string, width: string, gap: string) {
  return `
    --mw-${name}-start:${columnStart(width, gap)};
    --mw-${name}-end:max(${gap},100% - ${width} - var(--mw-${name}-start));
    --mw-${name}-insets:var(--mw-${name}-start) var(--mw-${name}-end);
  `;
}

export const PAGE_COLUMN = column("page", "var(--mw-page-width)", "var(--mw-page-gap)");
export const FORM_COLUMN = column("form", "var(--measure-form)", "24px");
export const DOCUMENT_COLUMN = column("document", "46rem", "24px");
export const WIDE_COLUMN = column("wide", "var(--measure-wide,1152px)", "20px");
