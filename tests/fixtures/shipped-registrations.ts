import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { PluginRegistration, PluginWorkbenchRegistration } from "@molis-ai/molis-work-contracts/platform/plugin-registration";
import { WORKSPACE_PACKAGES } from "../../scripts/workspace-packages.mjs";

const root = fileURLToPath(new URL("../..", import.meta.url));

/** One plugin a workspace plugin package builds, as `scripts/build-builtin-plugins.mjs` reads it to pack the plugin's standard package. */
export interface ShippedRegistration extends PluginRegistration {
  /** The workspace package that builds it, and its directory. */
  readonly package_name: string;
  readonly directory: string;
  readonly workbench?: PluginWorkbenchRegistration;
}

/** Every plugin the workspace builds into the release, in the build's order: a package may build several. */
export const SHIPPED_REGISTRATIONS: readonly ShippedRegistration[] = (await Promise.all(WORKSPACE_PACKAGES
  .filter(pkg => pkg.kind === "plugin").sort((a, b) => a.path < b.path ? -1 : 1)
  .map(async ({ name, path }) => {
    const { registration, workbench }: { registration: PluginRegistration | readonly PluginRegistration[]; workbench?: PluginWorkbenchRegistration } =
      await import(pathToFileURL(join(root, path, "dist/registration.js")).href);
    return (Array.isArray(registration) ? registration : [registration]).map((entry: PluginRegistration) =>
      ({ ...entry, package_name: name, directory: join(root, path), ...(workbench ? { workbench } : {}) }));
  }))).flat();

/** Build fixtures only. The application shell must never import these. */
export const PAGE_REGISTRATIONS = SHIPPED_REGISTRATIONS.filter(
  (entry): entry is ShippedRegistration & { workbench: PluginWorkbenchRegistration } => entry.workbench !== undefined,
);

/** The registration that builds the plugin with this UUID. */
export function shippedRegistration(pluginId: string): ShippedRegistration {
  const matches = SHIPPED_REGISTRATIONS.filter(entry => entry.manifest.plugin_uuid === pluginId);
  if (matches.length !== 1) throw new Error(`expected one registration for ${pluginId}`);
  return matches[0]!;
}
