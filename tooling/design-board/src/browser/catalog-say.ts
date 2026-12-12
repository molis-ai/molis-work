import type { UiTextTool } from "@molis-ai/molis-work-contracts/platform/ui";

export type CatalogBrowserSay = (key: string, values?: Record<string, string | number>) => string;

/** Read a localized string from the page's installed `globalThis.t.text` reader inside catalog browser scripts. */
export const catalogBrowserSay: CatalogBrowserSay = (key, values) => {
  const tool = (globalThis as typeof globalThis & { t?: UiTextTool }).t;
  return tool?.text(key, values) ?? key;
};
