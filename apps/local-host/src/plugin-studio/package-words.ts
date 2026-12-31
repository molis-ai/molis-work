import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { TextRef } from "@molis-ai/molis-work-contracts/platform/ui";
import { createTextReader, type PluginLocaleReader, pluginTextOwner, resolveManifestText } from "@molis-ai/molis-work-plugin-sdk/ui";

/** What a package's Manifest says, in the words of its own language files and in the person's language, whether or not the plugin is installed or runs. */
export function packageWords(manifest: PluginManifest, reader: PluginLocaleReader | null, locale: string | null): (original: string, ref?: TextRef) => string {
  // The first pack is the one read where the person's language has none.
  const owner = pluginTextOwner(manifest), tags = reader ? [...new Set([reader.default, ...reader.available])] : [];
  const words = reader && createTextReader({ locale, packs: tags.flatMap(tag => reader.pack(tag) ?? []) });
  return (original, ref) => resolveManifestText(owner, original, ref, (word, fallback) => words?.text({ ...word, fallback }) ?? fallback);
}
