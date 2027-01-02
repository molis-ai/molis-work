import { ActionError, isSubjectReader, PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { PLUGIN_CONNECTIONS_PERMISSION } from "@molis-ai/molis-work-contracts/platform/plugin-connections";
import { assistantActionContext, type AssistantStore, assistantWorkConnections, type ServiceKind, type ServiceMessages, type StoredWork, type WorkAccounts, workPartition } from "@molis-ai/molis-work-service-assistant";
import { accountToHear, pullMessages } from "@molis-ai/molis-work-service-connectors";
import { installedPluginDeclaration } from "../effective-plugin-manifests.js";
import { homeIntegrationRegistry, syncIntegrationRegistry } from "../integration-registry.js";
import { existingPartitionPluginHost, withDeclaringPlugins } from "../partition-plugin-hosts.js";
import { serviceSwitchedOff } from "../permission-host.js";
import type { MolisWorkLocalHost } from "../project-host.js";

/** What a service's plugin asks its service with. */
const ASKS_WITH = /^(?:network|secret):/u;

/**
 * What of outside services the Assistant can wait for, and with which account (S-97, 120-4). It uses an account under the rules every other read of its with one is held
 * to: connected, granted what it takes, and the one this conversation was given where the person chose one. That is asked again around each request.
 */
export function assistantServiceMessages(home: string, localHost: Pick<MolisWorkLocalHost, "permissions">, accounts: WorkAccounts, store: Pick<AssistantStore, "setting" | "setSetting">): ServiceMessages {
  const caller = async (work: StoredWork) => ({ ...assistantActionContext(work), account_visible: await assistantWorkConnections(accounts, store, work, undefined).visibility() });
  const chosen = (asking: Awaited<ReturnType<typeof caller>>, { plugin_uuid, use }: ServiceKind, account: string | undefined) => accountToHear(home, asking, use, plugin_uuid, localHost.permissions?.service, account);
  return {
    // From what is installed: a plugin that sleeps says the same as one that runs, and is started as it is asked.
    kinds: () => (existingPartitionPluginHost(home)?.declaring(one => one.kind === "source" && !!one.messages) ?? []).flatMap(plugin_uuid => {
      const { integrations = [], actions = [] } = installedPluginDeclaration(home, plugin_uuid)?.manifest ?? {};
      return integrations.flatMap(({ kind: of, integration_id, service_id, messages = [] }) => of !== "source" || !service_id ? [] : messages.flatMap(({ kind, target, settings, states, scopes = [], private_scopes }) => {
        const use = actions.find(({ action }) => action?.account?.service_id === service_id && isSubjectReader(action) && action.subject_kinds.includes(kind))?.action?.account;
        const named = syncIntegrationRegistry(home)?.connectionService(service_id), service = named?.word(named.declaration.title) ?? service_id;
        return use ? [{ plugin_uuid, integration_id, service, kind, ...(target ? { target } : {}), ...(settings ? { settings } : {}), ...(states ? { states } : {}), ...(private_scopes ? { private_scopes } : {}), use: { service_id, methods: use.methods, scopes: [...new Set([...use.scopes ?? [], ...scopes])] } }] : [];
      }));
    }),
    account: async (work, of, account) => chosen(await caller(work), of, account),
    async pull(work, of, { connection_id, target }, at, signal) {
      const project = workPartition(work), host = existingPartitionPluginHost(home), asking = await caller(work), { integration_id, plugin_uuid, use: { service_id } } = of;
      const asks_with = (installedPluginDeclaration(home, plugin_uuid)?.manifest?.permissions ?? []).map(({ permission }) => permission).filter(permission => permission === PLUGIN_CONNECTIONS_PERMISSION || ASKS_WITH.test(permission));
      // Turned off or taken out of the project, or kept from its accounts or its service there, it says nothing: that is for the person to change, and the wait stands.
      const may_ask = (partition: string) => host?.isOn(plugin_uuid, partition) !== false && !asks_with.some(permission => serviceSwitchedOff(() => localHost.permissions?.service, plugin_uuid, partition, permission));
      const on = () => { if (!may_ask(project)) throw new ActionError("actions.plugin_unavailable", "The service's plugin is not on in this project", { text_key: "common.error.plugin-unavailable" }); };
      on();
      // An account is the person's and no project's: where its plugin may ask in their own space too, it is asked there, and no project is opened for it.
      const partitionId = host?.isOn(plugin_uuid, PERSONAL_SPACE_PROJECT_ID) && may_ask(PERSONAL_SPACE_PROJECT_ID) ? PERSONAL_SPACE_PROJECT_ID : project;
      return withDeclaringPlugins(home, partitionId, one => one.integration_id === integration_id, () => pullMessages({ home, registry: () => homeIntegrationRegistry(home) },
        { integration_id, service_id, connection_id, partitionId, ...(target === undefined ? of.settings ? { settings: of.settings } : {} : { settings: { kind: of.kind, target } }) }, at, { signal, may() {
          on();
          if (!asking.account_visible || asking.account_visible(connection_id)) chosen(asking, of, connection_id);
          else throw new ActionError("actions.forbidden", "This conversation uses another account of the service", { kind: "forbidden", text_key: "common.error.forbidden" });
        } }));
    },
  };
}
