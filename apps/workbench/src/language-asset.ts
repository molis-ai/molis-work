import { LOCALE_TAG } from "@molis-ai/molis-work-contracts/platform/ui";

/** Only the independently registered Workbench asset can be the source of platform words. */
export function workbenchLanguageAssetTag(source: string): string | undefined {
  const tag = /^\/assets\/locale\/workbench\.([a-zA-Z-]+)\.[a-f0-9]{24}\.js$/u.exec(source)?.[1];
  return tag && LOCALE_TAG.test(tag) ? tag : undefined;
}

/**
 * Set in this window's sessionStorage right before a language switch reloads it (总规范第 93 条); the tab workspace reads it once
 * on the next load and comes back to this window's own layout instead of the layout every window of the project shares.
 */
export const RELOAD_IN_PLACE_KEY = "molis-work:reload-in-place";
