import { PLATFORM_SURFACES } from "@molis-ai/molis-work-ui-host";
import { PLATFORM_PLUGIN_REGISTRATIONS } from "./plugin-registry.js";
import type { ReleasePackages } from "@molis-ai/molis-work-plugin-runtime";
import { bundledPackagesDirectory, releasePackageIds, releasePackages } from "./bundled-packages.js";
import { HOST_SURFACE_REGISTRATIONS } from "./host-surfaces.js";
import { builtinIntegrationDefinitions } from "./builtin-integrations.js";
import { systemSkillPacks } from "./agent-definitions/system-skill-packs.js";

/**
 * The `plugin_uuid` of every plugin this build ships, with the platform parts' own ids (S-75, ac-trust T6). A Runtime is given this
 * set so that an install of any other trust level cannot take one of them, whichever project or Home the plugin is installed in.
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

/**
 * The release's own bundled packages (the official Skill packs, signed by this Home until the release has a publisher key of its own):
 * UUIDs an install without the build's trust takes only from the bundled folder itself, signed as the package there is
 * (S-reserved-host-prefix), so an import from elsewhere cannot take one.
 */
export const RELEASE_PACKAGE_IDS: ReadonlySet<string> = releasePackageIds(bundledPackagesDirectory());

/**
 * The same packages as a Runtime checks them, at install and at every start (P-13): each id only under its package's signer as it lies
 * in the folder the install preview reads (`directory`, the release's own unless a test gave the Host one), which for a package the
 * release ships unsigned is this Home's own publisher key (`localKey`, read when asked: a Home may make its key later).
 */
export const releasePackagesFor = (directory: string | undefined, localKey: () => string | null): ReleasePackages => {
  const dir = directory ?? bundledPackagesDirectory();
  return releasePackages(dir, directory ? releasePackageIds(dir) : RELEASE_PACKAGE_IDS, localKey);
};
