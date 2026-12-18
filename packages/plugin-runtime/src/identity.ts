import { createHash } from "node:crypto";
import type { PluginManifest, PluginPackagePayload } from "@molis-ai/molis-work-contracts/platform/plugin";
import { canonicalJsonText } from "@molis-ai/molis-work-plugin-sdk";
import { freezeCatalogManifest, isFrozenRegisteredManifest } from "./platform-definitions.js";

const manifestDigests = new WeakMap<PluginManifest, string>();

/** Canonical identity of the Manifest stored with a Runtime installation. */
export function pluginManifestDigest(manifest: PluginManifest): string {
  const frozen = isFrozenRegisteredManifest(manifest);
  const known = frozen ? manifestDigests.get(manifest) : undefined;
  if (known !== undefined) return known;
  const digest = createHash("sha256").update(canonicalJson(manifest)).digest("hex");
  if (frozen) manifestDigests.set(manifest, digest);
  return digest;
}

/**
 * Freezes a Manifest the application's build decoded (`freezeCatalogManifest`) and keeps the digest the build computed for it with
 * `pluginManifestDigest`, so a Host does not compute it again: the release's preinstalled list (129-6 ②), trusted as the application's
 * own files are. A Manifest that is not plain data stays unfrozen, and its digest is computed when asked.
 */
export function freezeBuiltManifest(manifest: PluginManifest, digest: string): void {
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
