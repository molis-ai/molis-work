import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { assistantActionContext, type AssistantStore, assistantWorkConnections, type ServiceKind, type ServiceMessages, type StoredWork, type WorkAccounts, workPartition } from "@molis-ai/molis-work-service-assistant";
import { accountToHear, pullMessages } from "@molis-ai/molis-work-service-connectors";
import { homeIntegrationRegistry } from "../integration-registry.js";
import { existingPartitionPluginHost, withDeclaringPlugins } from "../partition-plugin-hosts.js";
import type { MolisWorkLocalHost } from "../project-host.js";
import { askedIn, serviceKinds } from "../service-kinds.js";

/**
 * What of outside services the Assistant can wait for, and with which account (S-97, 120-4). It uses an account under the rules every other read of its with one is held
 * to: connected, granted what it takes, and the one this conversation was given where the person chose one. That is asked again around each request.
 */
export function assistantServiceMessages(home: string, localHost: Pick<MolisWorkLocalHost, "permissions">, accounts: WorkAccounts, store: Pick<AssistantStore, "setting" | "setSetting">): ServiceMessages {
  const caller = async (work: StoredWork) => ({ ...assistantActionContext(work), account_visible: await assistantWorkConnections(accounts, store, work, undefined).visibility() });
  const chosen = (asking: Awaited<ReturnType<typeof caller>>, { plugin_uuid, use }: ServiceKind, account: string | undefined) => accountToHear(home, asking, use, plugin_uuid, localHost.permissions?.service, account);
  return {
    kinds: () => serviceKinds(home),
    account: async (work, of, account) => chosen(await caller(work), of, account),
    async pull(work, of, { connection_id, target }, at, signal) {
      const project = workPartition(work), host = existingPartitionPluginHost(home), asking = await caller(work), { integration_id, plugin_uuid, use: { service_id } } = of;
      // Turned off or taken out of the project, it says nothing there: that is for the person to change, and the wait stands.
      if (host?.isOn(plugin_uuid, project) === false) throw new ActionError("actions.plugin_unavailable", "The service's plugin is not on in this project", { text_key: "common.error.plugin-unavailable" });
      const partitionId = askedIn(home, plugin_uuid, project);
      return withDeclaringPlugins(home, partitionId, one => one.integration_id === integration_id, () => pullMessages({ home, registry: () => homeIntegrationRegistry(home) },
        { integration_id, service_id, connection_id, partitionId, ...(target === undefined ? {} : { settings: { kind: of.kind, target } }) }, at, { signal, may() {
          if (!asking.account_visible || asking.account_visible(connection_id)) chosen(asking, of, connection_id);
          else throw new ActionError("actions.forbidden", "This conversation uses another account of the service", { kind: "forbidden", text_key: "common.error.forbidden" });
        } }));
    },
  };
}
