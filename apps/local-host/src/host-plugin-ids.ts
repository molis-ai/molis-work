import { PLATFORM_SURFACES } from "@molis-ai/molis-work-ui-host";
import { PLATFORM_PLUGIN_REGISTRATIONS } from "./plugin-registry.js";
import type { ReleasePackages } from "@molis-ai/molis-work-plugin-runtime";
import { bundledPackagesDirectory, releasePackageIds, releasePackages } from "./bundled-packages.js";
import { HOST_SURFACE_REGISTRATIONS } from "./host-surfaces.js";
import { builtinIntegrationDefinitions } from "./builtin-integrations.js";
import { systemSkillPacks } from "./agent-definitions/system-skill-packs.js";

/**
 * The `plugin_uuid` of every plugin this build ships, with the platform parts' own ids (S-75, ac-trust T6): the ids the Host's code owns
 * (`HOST_CODE_OWNERS`), so that no other code installed in any project or the Home takes one of them.
 * Every source is a registry, never a list written here: the native plugins and surfaces, the built-in integrations as their drivers
 * declare them (read from Manifests, nothing started), and the Skill packs that come with the system.
 */
export const HOST_PLUGIN_IDS: ReadonlySet<string> = new Set([
  ...PLATFORM_PLUGIN_REGISTRATIONS.map(entry => entry.manifest.plugin_uuid),
  ...HOST_SURFACE_REGISTRATIONS.map(entry => entry.manifest.plugin_uuid),
  ...PLATFORM_SURFACES.map(surface => surface.provider_id),
  ...builtinIntegrationDefinitions().map(definition => definition.manifest.plugin_uuid),
  ...systemSkillPacks().map(pack => pack.manifest.plugin_uuid),
]);

/** UUIDs listed in the application release bundle. */
export const RELEASE_PACKAGE_IDS: ReadonlySet<string> = releasePackageIds(bundledPackagesDirectory());

/** Read the same application package directory for discovery, installation and startup. */
export const releasePackagesFor = (directory: string | undefined): ReleasePackages => {
  const dir = directory ?? bundledPackagesDirectory();
  return releasePackages(dir, directory ? releasePackageIds(dir) : RELEASE_PACKAGE_IDS);
};
