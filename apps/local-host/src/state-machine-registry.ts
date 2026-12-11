import type { ActionProviderRegistration } from "@molis-ai/molis-work-contracts/platform/actions";
import { stateMachineActionProvider } from "@molis-ai/molis-work-plugin-runtime";
import { installedPluginDeclarations } from "./effective-plugin-manifests.js";
import type { PluginDataExportPorts } from "./plugin-data-export.js";

/** State-machine diagnostics include stopped or damaged installations. The query starts nothing. */
export function stateMachineRegistryProvider(ports?: PluginDataExportPorts): ActionProviderRegistration {
  return stateMachineActionProvider(ports && (async (projectId, assertCurrent) => {
    if (projectId) await ports.resolveProject(projectId);
    assertCurrent();
    return installedPluginDeclarations(ports.homeDirectory);
  }));
}
