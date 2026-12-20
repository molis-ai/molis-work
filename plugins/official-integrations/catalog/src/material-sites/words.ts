import type { TextArgs } from "@molis-ai/molis-work-contracts/platform/ui";
import { createTextReader, matchLocale, pluginLocaleReader, textArgs, type PluginLocaleReader } from "@molis-ai/molis-work-plugin-sdk/ui";
import { rssLocales } from "../locale-files.js";
import { readLocaleFile } from "../provider-locale.js";

const RSS_OWNER = "92a2b080-d770-485a-b695-0bac9e9c0c46";
const RSS_LOCALES = { default: "zh", available: ["zh", "en", "ja"], text_prefix: "rss" } as const;

let cachedReader: PluginLocaleReader | null | undefined;
const cachedTextReaders = new Map<string, ReturnType<typeof createTextReader> | null>();

function rssReader(): PluginLocaleReader | null {
  if (cachedReader !== undefined) return cachedReader;
  cachedReader = pluginLocaleReader(
    { plugin_uuid: RSS_OWNER, ui: { locales: RSS_LOCALES } },
    path => readLocaleFile(rssLocales, path),
  );
  return cachedReader;
}

/** Resolve RSS site-reader labels from `providers/rss/locales/` in the caller's requested locale. */
export function rssMaterialText(locale: string | null | undefined, key: string, args?: TextArgs): string {
  const reader = rssReader();
  if (!reader) return key;
  const target = matchLocale(locale?.replaceAll("_", "-"), reader.available, reader.default);
  let say = cachedTextReaders.get(target);
  if (say === undefined) {
    const packs = [...new Set([reader.default, target])].flatMap(tag => reader.pack(tag) ?? []);
    say = packs.length > 0 ? createTextReader({ packs, locale: target }) : null;
    cachedTextReaders.set(target, say);
  }
  if (!say) return key;
  return say.text({ owner: RSS_OWNER, key, ...(args === undefined ? {} : { args: textArgs(args) }) });
}
