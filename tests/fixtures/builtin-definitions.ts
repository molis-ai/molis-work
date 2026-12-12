import type { PluginDefinition } from "@molis-ai/molis-work-contracts/platform/plugin";
import { createShelfPart } from "@molis-ai/molis-work-module-shelf/surface";
import { projectRuntimeDeclarations } from "../../apps/local-host/dist/plugin-registry.js";
import { SHELF_SURFACE } from "../../apps/local-host/dist/host-surface-list.js";
import { registeredPackageDirectory } from "../../apps/local-host/dist/registered-plugin-files.js";

/** Follow the Host's build registrations, including the part it mounts separately. Package paths come from the build, never a UUID search. */
export const SHIPPED_PARTS = [
  ...projectRuntimeDeclarations().map(entry => ({
    directory: registeredPackageDirectory(`${entry.package_name}/registration`), definition: entry.create(), manifest: entry.manifest,
  })),
  { directory: registeredPackageDirectory(`${SHELF_SURFACE.package_name}/surface`), definition: createShelfPart(), manifest: SHELF_SURFACE.manifest },
];

export const BUILTIN_DEFINITIONS: readonly PluginDefinition[] = SHIPPED_PARTS.map(part => part.definition);
