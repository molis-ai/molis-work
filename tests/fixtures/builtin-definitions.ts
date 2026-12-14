import type { PluginRegistration } from "@molis-ai/molis-work-contracts/platform/plugin-registration";
import type { PluginDefinition } from "@molis-ai/molis-work-contracts/platform/plugin";
import { createShelfPart } from "@molis-ai/molis-work-module-shelf/surface";
import { projectRuntimeDeclarations } from "../../apps/local-host/dist/plugin-registry.js";
import { SHELF_SURFACE } from "../../apps/local-host/dist/host-surface-list.js";
import { registeredPackageDirectory } from "../../apps/local-host/dist/registered-plugin-files.js";

// Runtime discovery now reads built declarations only. Load each package's actual registration once in the fixture,
// including the single package that exports many independently installed integrations.
const shipped = projectRuntimeDeclarations();
const packages = new Map(await Promise.all([...new Set(shipped.map(entry => entry.package_name))].map(async name => {
  const entrypoint = `${name}/registration`;
  const { registration }: { registration: PluginRegistration | PluginRegistration[] } = await import(entrypoint);
  const entries = Array.isArray(registration) ? registration : [registration];
  return [name, { directory: registeredPackageDirectory(entrypoint), entries }] as const;
})));

export const SHIPPED_PARTS = [
  ...shipped.map(({ package_name, manifest, workbench }) => {
    const { directory, entries } = packages.get(package_name)!;
    const matches = entries.filter(entry => entry.manifest.plugin_uuid === manifest.plugin_uuid);
    if (matches.length !== 1) throw new Error(`${package_name}: expected one registration for ${manifest.plugin_uuid}`);
    return { directory, definition: matches[0]!.create(), manifest, workbench };
  }),
  { directory: registeredPackageDirectory(`${SHELF_SURFACE.package_name}/surface`), definition: createShelfPart(), manifest: SHELF_SURFACE.manifest },
];

export const BUILTIN_DEFINITIONS: readonly PluginDefinition[] = SHIPPED_PARTS.map(part => part.definition);
