import type { TextArgs } from "@molis-ai/molis-work-contracts/platform/ui";
import { activeUiLocale, createTextReader, pluginLocaleReader, textArgs, type PluginLocaleReader } from "@molis-ai/molis-work-plugin-sdk/ui";
import { catalogLocales } from "./locale-files.js";
import { readLocaleFile } from "./provider-locale.js";

const CATALOG_OWNER = "bbf17499-9103-410e-a91d-7f34b49bffb7";
const CATALOG_LOCALES = { default: "zh", available: ["zh", "en", "ja"], text_prefix: "catalog" } as const;
/** Whose the package's own words (`locales/`) are, and the languages they come in: what the translation gate reads for them. */
export const CATALOG_TEXT = { owner: CATALOG_OWNER, locales: CATALOG_LOCALES } as const;

let cachedReader: PluginLocaleReader | null | undefined;
const cachedTextReaders = new Map<string, ReturnType<typeof createTextReader> | null>();

function catalogReader(): PluginLocaleReader | null {
  if (cachedReader !== undefined) return cachedReader;
  cachedReader = pluginLocaleReader(
    { plugin_uuid: CATALOG_TEXT.owner, ui: { locales: CATALOG_TEXT.locales } },
    path => readLocaleFile(catalogLocales, path),
  );
  return cachedReader;
}

/** Health and sync results carry their next step as a sentence in the reader's language. */
export function catalogAction(key: string): string {
  return catalogFallback(key, undefined, activeUiLocale());
}

/** Resolve the catalog package's own words from its trilingual locale packs. */
export function catalogFallback(key: string, args?: TextArgs, locale?: string | null): string {
  const reader = catalogReader();
  if (!reader) return key;
  const target = locale ?? reader.default;
  let say = cachedTextReaders.get(target);
  if (say === undefined) {
    const packs = [...new Set([reader.default, target])].flatMap((tag) => reader.pack(tag) ?? []);
    say = packs.length > 0 ? createTextReader({ packs, locale: target }) : null;
    cachedTextReaders.set(target, say);
  }
  if (!say) return key;
  return say.text({ owner: CATALOG_OWNER, key, ...(args === undefined ? {} : { args: textArgs(args) }) });
}
