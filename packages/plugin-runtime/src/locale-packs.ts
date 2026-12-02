import type { OwnedTextRef, TextRef } from "@molis-ai/molis-work-contracts/platform/ui";
import { textRefProblems, tryOwnedTextRef, type TextOwner } from "@molis-ai/molis-work-plugin-sdk/ui";

export {
  assertPluginLocales, inspectPluginLocales, refuseLocaleProblems, pluginLocaleFilePath, pluginLocaleFilePaths,
  pluginLocaleReader, type PluginLocaleManifest, type PluginLocaleRead, type PluginLocaleReader,
} from "@molis-ai/molis-work-plugin-sdk/ui";

export type ManifestTextResolver = (reference: Extract<OwnedTextRef, { key: string }>, original: string) => string;

/**
 * Resolve a Manifest's optional localized `TextRef` (`reason_text`, `title_text`, `description_text`) in the active language, falling back to
 * `original`. `owner` is that Manifest's `pluginTextOwner`, whether or not the plugin is running; `null` when no owner of words is known, and then
 * only a `literal`, which belongs to no one's language files, is shown.
 */
export function resolveManifestText(owner: TextOwner | null, original: string, ref: TextRef | undefined, resolve?: ManifestTextResolver): string {
  if (ref === undefined) return original;
  if (owner === null) return "literal" in ref && ref.literal !== undefined && textRefProblems(ref).length === 0 ? ref.literal : original;
  const bound = tryOwnedTextRef(ref, owner);
  if (bound === null) return original;
  return "literal" in bound ? bound.literal : resolve?.(bound, original) ?? original;
}
