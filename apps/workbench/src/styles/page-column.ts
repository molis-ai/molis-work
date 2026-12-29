/**
 * Resolve available space in the actual scroller so the column follows the
 * panel during its animation, leaving room for a scrollbar.
 */
export function columnStart(width: string, gap = "0px", center = "var(--mw-page-center,50%)") {
  return `clamp(${gap},${center} - ${width}/2,100% - ${width} - ${gap})`;
}

function column(name: string, width: string, gap: string, anchor: "start" | "end" = "start") {
  // Documents and forms can have their own list on the left. Their right edge
  // still coincides with the frame, even when the list opens or closes.
  const center = anchor === "end" ? "100vw - var(--mw-page-center)" : "var(--mw-page-center)";
  const other = anchor === "end" ? "start" : "end";
  return `
    --mw-${name}-${anchor}:${columnStart(width, gap, center)};
    --mw-${name}-${other}:max(${gap},100% - ${width} - var(--mw-${name}-${anchor}));
    --mw-${name}-insets:var(--mw-${name}-start) var(--mw-${name}-end);
  `;
}

// Row actions and the review card's fold button can extend past the text on a phone.
export const PAGE_CONTROL_INSETS = "max(12px,var(--mw-page-start,50% - 340px)) max(12px,var(--mw-page-end,50% - 340px))";

// A standalone message can stay on the window axis after a wider list or canvas has had to move.
export const PAGE_COLUMN = column("page", "var(--mw-page-width)", "var(--mw-page-gap)") + column("empty", "440px", "12px");
export const FORM_COLUMN = column("form", "var(--measure-form)", "24px", "end");
export const DOCUMENT_COLUMN = column("document", "46rem", "24px", "end");
export const WIDE_COLUMN = column("wide", "var(--measure-wide,1152px)", "20px");
