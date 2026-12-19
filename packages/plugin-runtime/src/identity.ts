import { createHash } from "node:crypto";
import type { PluginManifest, PluginPackagePayload } from "@molis-ai/molis-work-contracts/platform/plugin";
import { canonicalJsonText } from "@molis-ai/molis-work-plugin-sdk";
import { freezeCatalogManifest, isDeeplyFrozenManifest, isFrozenRegisteredManifest } from "./platform-definitions.js";

const manifestDigests = new WeakMap<PluginManifest, string>();

/**
 * Canonical identity of the Manifest stored with a Runtime installation. Kept per object only for a Manifest that can never change: a
 * platform snapshot (`isFrozenRegisteredManifest`) or plain data its owner froze all the way down (`isDeeplyFrozenManifest`).
 */
export function pluginManifestDigest(manifest: PluginManifest): string {
  const frozen = isFrozenRegisteredManifest(manifest) || isDeeplyFrozenManifest(manifest);
  const known = frozen ? manifestDigests.get(manifest) : undefined;
  if (known !== undefined) return known;
  const digest = createHash("sha256").update(canonicalJson(manifest)).digest("hex");
  if (frozen) manifestDigests.set(manifest, digest);
  return digest;
}

/**
 * Freezes a decoded Manifest (`freezeCatalogManifest`) and keeps a digest already known for it (`pluginManifestDigest`), so nothing computes
 * it again: the one the application's build computed for the release's preinstalled list (129-6 ②, trusted as the application's own files
 * are), or one just computed from this very object (an installation's stored Manifest, `readInstalledManifest`). A Manifest that is not
 * plain data stays unfrozen, and its digest is computed when asked.
 */
export function freezeManifestWithDigest(manifest: PluginManifest, digest: string): void {
  freezeCatalogManifest(manifest);
  if (isFrozenRegisteredManifest(manifest) && !manifestDigests.has(manifest)) manifestDigests.set(manifest, digest);
}

/** Digest of the parsed payload, including all code and resource bytes. */
export function pluginPackageDigest(payload: PluginPackagePayload): string {
  return createHash("sha256").update(canonicalJson(payload)).digest("hex");
}

/** Shared by Manifest identity and the Runtime's sync declaration comparison. */
export function canonicalJson(value: unknown): string {
  return canonicalJsonText(value, "null");
}
