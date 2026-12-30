import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { TextRef } from "@molis-ai/molis-work-contracts/platform/ui";
import { runWithLocale, runWithRegisteredText } from "@molis-ai/molis-work-host-base";
import { pluginTextOwner, resolveManifestText, say } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { PluginTextReader } from "@molis-ai/molis-work-ui-host";
import { isWebLocale } from "../web-locale.js";

/** What a package's Manifest says, in the words of its own language files and in the person's language, whether or not the plugin is installed or runs. */
export function packageWords(manifest: PluginManifest, reader: PluginTextReader | null, locale: string | null): (original: string, ref?: TextRef) => string {
  const owner = pluginTextOwner(manifest);
  const read = (original: string, ref?: TextRef) => resolveManifestText(owner, original, ref, (word, fallback) => reader ? runWithRegisteredText(reader, () => say.text({ ...word, fallback })) : fallback);
  return (original, ref) => isWebLocale(locale) ? runWithLocale(locale, () => read(original, ref)) : read(original, ref);
}
