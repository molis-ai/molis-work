/** Category choices are data, independent of the skin. Their order also determines the next unused tab colour. */
export const CATEGORY_COLORS = {
  "blue": "#6484CF",
  "orange": "#DF8055",
  "green": "#397C62",
  "pink": "#BE567A",
  "cyan": "#519EA7",
  "yellow": "#DFAD48",
  "purple": "#9B72B1",
  "red": "#D75F54",
  "aubergine": "#744F85",
  "loquat": "#EDAA67",
  "blueberry": "#515591",
  "dianthus": "#DB809A",
  "olive": "#8F9C4F",
  "bay": "#477B99",
  "pomegranate": "#A44950",
  "glass": "#7ABCA9",
  "apricot": "#E9B69A",
  "sage": "#A8BB9A",
  "lilac": "#C5ABCF",
  "cream": "#E8D293",
  "clay": "#AD7158",
  "rain": "#94AEBF",
  "hazel": "#805C49",
  "grey": "#B58F9A"
} as const;
export type CategoryColor = keyof typeof CATEGORY_COLORS;
export const CATEGORY_COLOR_IDS = /* @__PURE__ */ Object.keys(CATEGORY_COLORS) as readonly CategoryColor[];

/** Include on pages that offer a color picker. The frame already supplies .mw-category surface roles. */
export function categoryPickerStyles(context: "page" | "pane" = "page"): string {
  const largeTargets = `
    .mw-color-grid { grid-template-columns: repeat(6, minmax(0, 1fr)); }
    button.mw-color-dot { width: 44px; height: 44px; }
  `;
  const narrow = context === "pane" ? "@container plugin-stage" : "@media";
  return `
  :root { --category:var(--accent); ${Object.entries(CATEGORY_COLORS).map(([id, hex]) => `--garden-${id}:${hex}`).join(";")}; }
  .mw-color-grid {
    display: grid; grid-template-columns: repeat(8, minmax(0, 1fr)); justify-items: center;
    width: min(100%, 288px); gap: 2px 0; padding: 3px 0;
  }
  button.mw-color-dot {
    position: relative; display: grid; place-items: center; width: 32px; height: 32px; min-width: 0; padding: 0;
    background: transparent; border: 0; border-radius: 50%; cursor: pointer;
    &::before { content: ""; width: var(--mw-color-dot-size, 22px); aspect-ratio: 1; border-radius: 50%; background: var(--category); }
    &:hover::before { outline: 1px solid var(--ink-soft); outline-offset: 2px; }
    &:is([aria-pressed=true], [aria-current=true])::before { outline: 2px solid var(--ink); outline-offset: 2px; }
    &:is([aria-pressed=true], [aria-current=true])::after {
      content: ""; position: absolute; width: 10px; height: 5px; transform: translateY(-1px) rotate(-45deg);
      color: oklch(from var(--category) clamp(0, (.62 - l) * 1000, 1) 0 0);
      border-left: 2px solid; border-bottom: 2px solid;
    }
    &:focus-visible { outline: var(--focus-stroke); outline-offset: var(--focus-stroke-inset); border-radius: 6px; }
  }
  @media (pointer: coarse) { ${largeTargets} }
  ${narrow} (max-width: 760px) { ${largeTargets} }
`;
}
