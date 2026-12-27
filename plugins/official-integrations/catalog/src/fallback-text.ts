import type { TextArgs } from "@molis-ai/molis-work-contracts/platform/ui";
import { activeUiLocale } from "@molis-ai/molis-work-plugin-sdk/ui";
import { catalogLocales } from "./locale-files.js";
import { createCachedTextReader } from "./provider-words.js";

const CATALOG_OWNER = "bbf17499-9103-410e-a91d-7f34b49bffb7";
const CATALOG_LOCALES = { default: "zh", available: ["zh", "en", "ja"], text_prefix: "catalog" } as const;
/** Whose the package's own words (`locales/`) are, and the languages they come in: what the translation gate reads for them. */
export const CATALOG_TEXT = { owner: CATALOG_OWNER, locales: CATALOG_LOCALES } as const;

const lookup = createCachedTextReader(
  () => ({ plugin_uuid: CATALOG_TEXT.owner, ui: { locales: CATALOG_TEXT.locales } }),
  catalogLocales,
);

/** Health and sync results carry their next step as a sentence in the reader's language. */
export function catalogAction(key: string): string {
  return catalogFallback(key, undefined, activeUiLocale());
}

/** Resolve the catalog package's own words from its trilingual locale packs. */
export function catalogFallback(key: string, args?: TextArgs, locale?: string | null): string {
  return lookup(key, args, locale ?? activeUiLocale() ?? CATALOG_LOCALES.default);
}
