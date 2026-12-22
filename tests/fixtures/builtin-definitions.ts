import type { PluginDefinition } from "@molis-ai/molis-work-contracts/platform/plugin";
import { createShelfPart } from "@molis-ai/molis-work-module-shelf/surface";
import { projectRuntimeDeclarations } from "../../apps/local-host/dist/plugin-registry.js";
import { SHELF_SURFACE } from "../../apps/local-host/dist/platform-sync-catalog.js";
import { registeredPackageDirectory } from "../../apps/local-host/dist/preinstalled-packages.js";
import { shippedRegistration } from "./shipped-registrations.js";

// The Host reads only the release's preinstalled packages. Each plugin's definition here is made by the registration its package builds it
// from, including the single package that builds many independently installed service plugins.
export const SHIPPED_PARTS = [
  ...projectRuntimeDeclarations().map(({ manifest }) => {
    const { directory, create, workbench } = shippedRegistration(manifest.plugin_uuid);
    return { directory, definition: create(), manifest, workbench };
  }),
  { directory: registeredPackageDirectory(`${SHELF_SURFACE.package_name}/surface`), definition: createShelfPart(), manifest: SHELF_SURFACE.manifest },
];

export const BUILTIN_DEFINITIONS: readonly PluginDefinition[] = SHIPPED_PARTS.map(part => part.definition);
