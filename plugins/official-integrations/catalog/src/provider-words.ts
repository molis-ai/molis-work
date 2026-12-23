import type { TextArgs } from "@molis-ai/molis-work-contracts/platform/ui";
import { activeUiLocale, createTextReader, matchLocale, pluginLocaleReader, textArgs, tryUiText, type PluginLocaleManifest } from "@molis-ai/molis-work-plugin-sdk/ui";

/** One of an owner's language files (`locales/<lang>.json`), from the files build-locales.mjs packed for it. */
export function readLocaleFile(files: Readonly<Record<string, string>>, path: string): string | null {
  return Object.hasOwn(files, path) ? files[path]! : null;
}

/** Lazily reads and caches a plugin owner's trilingual locale packs in the requested language. */
export function createCachedTextReader(
  manifest: () => PluginLocaleManifest,
  localeFiles: Readonly<Record<string, string>>,
): (key: string, args?: TextArgs, locale?: string | null) => string {
  let reader: ReturnType<typeof pluginLocaleReader> | null | undefined;
  const says = new Map<string, ReturnType<typeof createTextReader> | null>();
  return (key, args, locale) => {
    if (reader === undefined) reader = pluginLocaleReader(manifest(), path => readLocaleFile(localeFiles, path));
    if (!reader) return key;
    const files = reader;
    const target = matchLocale(locale?.replaceAll("_", "-"), files.available, files.default);
    let say = says.get(target);
    if (say === undefined) {
      const packs = [...new Set([files.default, target])].flatMap(tag => files.pack(tag) ?? []);
      say = packs.length > 0 ? createTextReader({ packs, locale: target }) : null;
      says.set(target, say);
    }
    return say ? say.text({ owner: files.owner, key, ...(args === undefined ? {} : { args: textArgs(args) }) }) : key;
  };
}

/**
 * A service's own words (`providers/<service>/locales/`, packed by build-locales.mjs as `localeFiles`) in the reader's language: the
 * installed words when the call has them, otherwise the service's packed files in the reader's language.
 */
export function providerWords(
  manifest: () => PluginLocaleManifest,
  localeFiles: Readonly<Record<string, string>>,
): (key: string, args?: TextArgs) => string {
  const cached = createCachedTextReader(manifest, localeFiles);
  return (key, args) => {
    const installed = tryUiText(key, args);
    return installed !== undefined ? installed : cached(key, args, activeUiLocale());
  };
}

/** Builds a cycle-free word lookup for a service plugin using its fixed UUID and text prefix. */
export function serviceWords(
  pluginUuid: string,
  textPrefix: string,
  localeFiles: Readonly<Record<string, string>>,
): {
  says: (key: string, args?: TextArgs) => string;
  saysIn: (locale: string | null | undefined, key: string, args?: TextArgs) => string;
} {
  const manifest = (): PluginLocaleManifest => ({
    plugin_uuid: pluginUuid,
    ui: { locales: { default: "zh", available: ["zh", "en", "ja"], text_prefix: textPrefix } },
  });
  const cached = createCachedTextReader(manifest, localeFiles);
  return {
    says: (key, args) => {
      const installed = tryUiText(key, args);
      return installed !== undefined ? installed : cached(key, args, activeUiLocale());
    },
    saysIn: (locale, key, args) => cached(key, args, locale),
  };
}
