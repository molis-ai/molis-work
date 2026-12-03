import type { ActionProviderRegistration } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginInstanceRecord } from "@molis-ai/molis-work-contracts/platform/plugin";
import { stateMachineActionProvider } from "@molis-ai/molis-work-plugin-runtime";
import { openReadOnlyHomePluginStore } from "./home-plugin-store.js";
import { loadVerifiedManifest, type PluginDataExportPorts } from "./plugin-data-export.js";
import { shippedParts } from "./plugin-registry.js";
import { SandboxPackageStore } from "./sandbox-package-store.js";

/**
 * `system.state-machines` for this host. The registry reads the built-in Manifests and, read-only, the Home's one install table (batch 109):
 * a project's library holds no installation, so a project caller's query opens nothing of the project; opening the table starts nothing.
 * Without a Home the provider stays registered and answers an empty list.
 */
export function stateMachineRegistryProvider(ports?: PluginDataExportPorts): ActionProviderRegistration {
  if (!ports) return stateMachineActionProvider();
  const packages = new SandboxPackageStore(ports.homeDirectory);
  const homeScoped = () => new Set(shippedParts().filter(entry => entry.manifest.runtime?.scope === "home").map(entry => entry.manifest.plugin_uuid));
  return stateMachineActionProvider({
    builtin: () => shippedParts().map(entry => entry.manifest),
    async open(projectId) {
      // The project is still resolved, so a caller of a project this Home does not have is refused as before.
      if (projectId) await ports.resolveProject(projectId);
      const home = openReadOnlyHomePluginStore(ports.homeDirectory);
      const atHome = homeScoped();
      // Every installation is in the Home's table; only a Home plugin of the Host's build runs at the Home (no other install may take its id), every other one in projects.
      const scopeOf = (record: PluginInstanceRecord) => atHome.has(record.plugin_id) ? "home" as const : "project" as const;
      return {
        stores: home ? [{ scope: "home" as const, db: home, scopeOf }] : [],
        close() {
          home?.close();
        },
      };
    },
    manifest: (store, record) => loadVerifiedManifest(store.db, packages, record),
  });
}
