import type { TextArgs } from "@molis-ai/molis-work-contracts/platform/ui";
import { activeUiLocale, createTextReader, matchLocale, pluginLocaleReader, textArgs, tryUiText, type PluginLocaleManifest } from "@molis-ai/molis-work-plugin-sdk/ui";
import { readLocaleFile } from "./provider-locale.js";

/**
 * A service's own words (`providers/<service>/locales/`, packed by build-locales.mjs as `localeFiles`) in the reader's language: the
 * installed words when the call has them, otherwise the service's files in the language the reader is in, among those its Manifest declares
 * (its default when there is no reader). Where neither is at hand, the key, which names the word in every language. `manifest` is read when
 * a word is first asked for, so a service's module may name its own Manifest.
 */
export function providerWords(manifest: () => PluginLocaleManifest, localeFiles: Readonly<Record<string, string>>): (key: string, args?: TextArgs) => string {
  let reader: ReturnType<typeof pluginLocaleReader> | undefined;
  const says = new Map<string, ReturnType<typeof createTextReader> | null>();
  return (key, args) => {
    const installed = tryUiText(key, args);
    if (installed !== undefined) return installed;
    if (reader === undefined) reader = pluginLocaleReader(manifest(), path => readLocaleFile(localeFiles, path));
    if (!reader) return key;
    const files = reader, locale = matchLocale(activeUiLocale()?.replaceAll("_", "-"), files.available, files.default);
    let say = says.get(locale);
    if (say === undefined) {
      const packs = [...new Set([files.default, locale])].flatMap(tag => files.pack(tag) ?? []);
      say = packs.length ? createTextReader({ packs, locale }) : null;
      says.set(locale, say);
    }
    return say ? say.text({ owner: files.owner, key, ...(args === undefined ? {} : { args: textArgs(args) }) }) : key;
  };
}
