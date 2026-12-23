import { PLATFORM_SURFACES } from "@molis-ai/molis-work-ui-host";
import type { PluginOwners, ReleasePackages } from "@molis-ai/molis-work-plugin-runtime";
import { systemSkillPacks } from "./agent-definitions/host-methods.js";
import { bundledPackagesDirectory, releasePackageIds, releasePackages } from "./bundled-packages.js";
import { HOST_SURFACE_REGISTRATIONS } from "./host-surfaces.js";
import { PREINSTALLED_PACKAGES } from "./preinstalled-packages.js";

/**
 * The platform parts' own ids (S-75, ac-trust T6): its surfaces, Shelf and system Skill packs, which no installation in any project or the
 * Home takes (`HOST_CODE_OWNERS.ids`). The release's preinstalled packages are not among them: their UUIDs run the listed package only
 * (`HOST_CODE_OWNERS.preinstalled`).
 */
export const HOST_PLUGIN_IDS: ReadonlySet<string> = new Set([
  ...HOST_SURFACE_REGISTRATIONS.map(entry => entry.manifest.plugin_uuid),
  ...PLATFORM_SURFACES.filter(surface => surface.mount !== "frame").map(surface => surface.provider_id),
  ...systemSkillPacks().map(pack => pack.manifest.plugin_uuid),
]);

/** The ids the Host's build owns: the part of `HOST_CODE_OWNERS` a check of one installation's identity needs (S-75, S-34). */
export const HOST_OWNED_IDS: Pick<PluginOwners, "ids" | "preinstalled"> = { ids: HOST_PLUGIN_IDS, preinstalled: PREINSTALLED_PACKAGES };

const releaseDirectory = bundledPackagesDirectory();
/** UUIDs listed in the application release bundle. */
export const RELEASE_PACKAGE_IDS: ReadonlySet<string> = releasePackageIds(releaseDirectory);
const bundled = releasePackages(releaseDirectory, RELEASE_PACKAGE_IDS);

/** Read the same application package directory for discovery, installation and startup. */
export const releasePackagesFor = (directory: string | undefined): ReleasePackages =>
  directory === undefined ? bundled : releasePackages(directory, directory ? releasePackageIds(directory) : RELEASE_PACKAGE_IDS);
