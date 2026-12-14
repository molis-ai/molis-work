import type { ActionProviderRegistration } from "@molis-ai/molis-work-contracts/platform/actions";
import { stateMachineActionProvider } from "@molis-ai/molis-work-plugin-runtime";
import { installedPluginDeclaration, installedPluginDeclarations } from "./effective-plugin-manifests.js";
import type { PluginDataExportPorts } from "./plugin-data-export.js";

/** State-machine diagnostics include stopped or damaged installations. The query starts nothing. */
export function stateMachineRegistryProvider(ports?: PluginDataExportPorts): ActionProviderRegistration {
  return stateMachineActionProvider(ports && (async (projectId, assertCurrent, filter) => {
    if (projectId) await ports.resolveProject(projectId);
    assertCurrent();
    if (filter?.plugin_id !== undefined) {
      if (!filter.plugin_id || (filter.install_id !== undefined && filter.install_id !== filter.plugin_id)) return [];
      const found = installedPluginDeclaration(ports.homeDirectory, filter.plugin_id);
      return found ? [found] : [];
    }
    return installedPluginDeclarations(ports.homeDirectory);
  }));
}
