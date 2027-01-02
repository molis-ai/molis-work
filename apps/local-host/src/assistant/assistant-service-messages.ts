import { ActionError, isSubjectReader } from "@molis-ai/molis-work-contracts/platform/actions";
import { assistantActionContext, type AssistantStore, assistantWorkConnections, type ServiceKind, type ServiceMessages, type StoredWork, type WorkAccounts, workPartition } from "@molis-ai/molis-work-service-assistant";
import { accountToHear, pullMessages } from "@molis-ai/molis-work-service-connectors";
import { installedPluginDeclaration } from "../effective-plugin-manifests.js";
import { homeIntegrationRegistry, syncIntegrationRegistry } from "../integration-registry.js";
import { withDeclaringPlugins } from "../partition-plugin-hosts.js";
import type { MolisWorkLocalHost } from "../project-host.js";

/**
 * What of outside services the Assistant can wait for, and with which account (S-97, 120-4). It uses an account under the rules every other read of its with one is held
 * to: connected, granted what it takes, and the one this conversation was given where the person chose one. That is asked again around each request.
 */
export function assistantServiceMessages(home: string, localHost: Pick<MolisWorkLocalHost, "permissions">, accounts: WorkAccounts, store: Pick<AssistantStore, "setting" | "setSetting">): ServiceMessages {
  const caller = async (work: StoredWork) => ({ ...assistantActionContext(work), account_visible: await assistantWorkConnections(accounts, store, work, undefined).visibility() });
  const chosen = (asking: Awaited<ReturnType<typeof caller>>, { plugin_uuid, use }: ServiceKind, account: string | undefined) => accountToHear(home, asking, use, plugin_uuid, localHost.permissions?.service, account);
  return {
    kinds: () => (syncIntegrationRegistry(home)?.listIntegrations("source") ?? []).flatMap(({ plugin_id: plugin_uuid, declaration }) => {
      const { integration_id, service_id, messages = [] } = declaration, named = syncIntegrationRegistry(home)?.connectionService(service_id), service = named?.word(named.declaration.title) ?? service_id;
      const actions = messages.length ? installedPluginDeclaration(home, plugin_uuid)?.manifest?.actions ?? [] : [];
      return messages.flatMap(({ kind, target, states, scopes = [], private_scopes }) => {
        const use = actions.find(({ action }) => action?.account?.service_id === service_id && isSubjectReader(action) && action.subject_kinds.includes(kind))?.action?.account;
        return use ? [{ plugin_uuid, integration_id, service, kind, ...(target ? { target } : {}), ...(states ? { states } : {}), ...(private_scopes ? { private_scopes } : {}), use: { service_id, methods: use.methods, scopes: [...new Set([...use.scopes ?? [], ...scopes])] } }] : [];
      });
    }),
    account: async (work, of, account) => chosen(await caller(work), of, account),
    async pull(work, of, { connection_id, target }, at, signal) {
      const partitionId = workPartition(work), asking = await caller(work), { integration_id, use: { service_id } } = of;
      return withDeclaringPlugins(home, partitionId, one => one.integration_id === integration_id, () => pullMessages({ home, registry: () => homeIntegrationRegistry(home) },
        { integration_id, service_id, connection_id, partitionId, ...(target === undefined ? {} : { settings: { kind: of.kind, target } }) }, at, { signal, may() {
          if (!asking.account_visible || asking.account_visible(connection_id)) chosen(asking, of, connection_id);
          else throw new ActionError("actions.forbidden", "This conversation uses another account of the service", { kind: "forbidden", text_key: "common.error.forbidden" });
        } }));
    },
  };
}
