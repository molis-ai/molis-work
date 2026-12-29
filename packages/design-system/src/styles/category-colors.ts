import type { CategoryColor } from "@molis-ai/molis-work-plugin-sdk/ui";

export const CATEGORY_LABEL_KEYS: Record<CategoryColor, string> = {
  blue: "workbench.category-color.blue",
  orange: "workbench.category-color.orange",
  green: "workbench.category-color.green",
  pink: "workbench.category-color.pink",
  cyan: "workbench.category-color.cyan",
  yellow: "workbench.category-color.yellow",
  purple: "workbench.category-color.purple",
  red: "workbench.category-color.red",
  aubergine: "workbench.category-color.aubergine",
  loquat: "workbench.category-color.loquat",
  blueberry: "workbench.category-color.blueberry",
  dianthus: "workbench.category-color.dianthus",
  olive: "workbench.category-color.olive",
  bay: "workbench.category-color.bay",
  pomegranate: "workbench.category-color.pomegranate",
  glass: "workbench.category-color.glass",
  apricot: "workbench.category-color.apricot",
  sage: "workbench.category-color.sage",
  lilac: "workbench.category-color.lilac",
  cream: "workbench.category-color.cream",
  clay: "workbench.category-color.clay",
  rain: "workbench.category-color.rain",
  hazel: "workbench.category-color.hazel",
  grey: "workbench.category-color.grey",
};

/** The same category survives theme changes. Mix with the page even inside a selected day, a menu or a nested panel. */
export const CATEGORY_STYLES = `
  .mw-category {
    --category: var(--accent);
    --category-bg: light-dark(color-mix(in srgb, var(--category) 24%, var(--page)), color-mix(in srgb, var(--category) 36%, var(--page)));
    --category-done: light-dark(color-mix(in srgb, var(--category) 11%, var(--page)), color-mix(in srgb, var(--category) 17%, var(--page)));
    --category-mark: light-dark(oklch(from var(--category) min(l, .52) c h), oklch(from var(--category) max(l, .81) c h));
  }
`;
