import { refuseCall, type CallReports } from "@molis-ai/molis-work-kernel";
import { projectPluginMembershipActionProvider, type ProjectCatalogOwner } from "./project-workspace-actions.js";
import type { MolisWorkProjectRuntime } from "./project-host-options.js";
import { currentInstalledPluginHost } from "./installed-plugin-host.js";
import type { LocalHost } from "./local-host.js";
import { refreshRunningProjectPlugins } from "./project-plugins.js";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import type { ActionExecutionContext, ActionClient, ActionProviderRegistration, ActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import type { HostActionClient } from "./local-host-types.js";
import { withPreparedActions } from "./plugin-actions-client.js";

/** The Host's own providers are `system` and belong to no plugin; this is not a way to hand-register a plugin's actions. */
export function registerHostPlatformProviders(host: LocalHost<MolisWorkProjectRuntime>, providers: readonly ActionProviderRegistration[], catalogOwner: ProjectCatalogOwner,
  prepareHome: () => Promise<void>, reports: CallReports, catalogProviders: readonly ActionProviderRegistration[],
  recordConsent: (caller: ActionExecutionContext, enabled: readonly string[]) => void) {
  const systemRegistry = host.actionRegistry(), catalogRegistry = host.actionRegistry(undefined, "project-catalog");
  const membership = projectPluginMembershipActionProvider(catalogOwner, async projectId => {
    const reference = host.projects().find(project => project.project_id === projectId);
    return reference ? host.withExistingRuntime(reference, current => refreshRunningProjectPlugins(current.store, projectId)) : null;
  }, async projectId => {
    const reference = host.projects().find(project => project.project_id === projectId);
    if (reference) await host.withExistingRuntime(reference, current => currentInstalledPluginHost(current.store, projectId)?.refreshPublicActions());
  }, recordConsent);
  for (const [registry, registrations] of [[systemRegistry, providers], [catalogRegistry, [...catalogProviders, membership]]] as const) {
    for (const registration of registrations) {
    if (registration.provider.kind !== "system" || registration.provider.plugin_id) throw new Error("Platform actions require a system provider: " + registration.provider.provider_id);
      registry.registerProvider(registration);
    }
  }
  const passiveClient = (reference: LocalHostProjectReference): HostActionClient => host.actionClient(reference, false, "project-catalog");
  return {
    descriptor: (reference: ActionReference) => host.projectCatalogActionDescriptor(reference),
    passiveClient,
    client: (reference: LocalHostProjectReference): ActionClient => {
      const client = passiveClient(reference);
      const { invoke } = withPreparedActions(client, prepareHome, (caller, action, error) => refuseCall(reports, caller, action, error));
      return { discover: client.discover, discoverOne: client.discoverOne, invoke };
    },
  };
}
