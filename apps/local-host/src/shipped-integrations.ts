import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { ConnectorGuide } from "./integration-declarations.js";

/**
 * The official integrations this build bundles, read from `dist/builtin-plugins/integrations/manifests.json` (written by
 * `scripts/build-builtin-plugins.mjs`) with zero worker spawns. A leaf module on purpose: `host-plugin-ids` reads it while modules are
 * still loading, so it must not wait on the integration registry, which imports the permission host.
 */
export interface ShippedIntegrationRecord {
  readonly plugin_uuid: string;
  readonly manifest: PluginManifest;
  readonly locales: Readonly<Record<string, string>>;
  readonly guides: Readonly<Record<string, readonly ConnectorGuide[]>>;
}

/** Same directory as `BUILTIN_PLUGINS_DIRECTORY` in `extension-host/launch.ts`, resolved from this module's own place in `src`/`dist`. */
const MANIFESTS = join(fileURLToPath(new URL("../dist/builtin-plugins/", import.meta.url)), "integrations", "manifests.json");
let cached: readonly ShippedIntegrationRecord[] | undefined;

export function readShippedIntegrations(): readonly ShippedIntegrationRecord[] {
  cached ??= JSON.parse(readFileSync(MANIFESTS, "utf8")) as ShippedIntegrationRecord[];
  return cached;
}

/** The Manifests of every official integration bundled into this build. */
export function shippedIntegrationManifests(): readonly PluginManifest[] {
  return readShippedIntegrations().map(entry => entry.manifest);
}
