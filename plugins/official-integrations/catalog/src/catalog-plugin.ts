import type { PluginDefinition, PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { DocumentReader } from "@molis-ai/molis-work-contracts/platform/plugin-readers";
import { pollingSource } from "@molis-ai/molis-work-plugin-sdk";
import { accountFetch } from "./account-fetch.js";
import { authExtras, catalogAccounts } from "./accounts.js";
import { pluginDefinition } from "./plugin-definition.js";
import { catalogAccountPresentation, createCatalogServiceProvider } from "./provider.js";
import type { ServiceActions } from "./service-actions.js";
import type { CatalogServiceSpec } from "./types.js";
import { catalogWebSearchReaders } from "./web-search-read.js";

/**
 * One catalog service's plugin: its own catalog entry, its own actions and, for a service that imports documents, the document readers.
 * Each plugin's factory names only its own (plugin.ts), so its bundle carries no other service's code.
 */
export function catalogPlugin(manifest: PluginManifest, spec: CatalogServiceSpec, own: {
  actions?: ServiceActions;
  documents?: (manifest: PluginManifest) => Record<string, DocumentReader>;
} = {}): PluginDefinition {
  const pluginUuid = manifest.plugin_uuid;
  const service = manifest.connection_services?.[0];
  if (!service) throw new Error(`Unknown official integration UUID: ${pluginUuid}`);
  const connectorId = service.service_id;
  return pluginDefinition({ manifest, async start(context) {
    const source = manifest.integrations?.find(entry => entry.kind === "source");
    const web_search = catalogWebSearchReaders(spec);
    return {
      actions: own.actions?.actions.map(action => action.handler),
      accounts: catalogAccounts(service, spec),
      documents: own.documents?.(manifest) ?? {},
      ...(web_search ? { web_search } : {}),
      ...(source ? { sources: { [source.integration_id]: pollingSource({
        manifest,
        createProvider(binding) {
          for (const host of [spec.permission_host, ...(spec.additional_permission_hosts ?? [])]) context.requireGrant(`network:${host}`);
          context.requireGrant(`secret:${connectorId}`);
          return createCatalogServiceProvider(spec, {
            resolveToken: (_forceRefresh, control) => (binding.has_account && control.account ? "host-account" : null),
            fetchForCall: accountFetch,
            resolveAuthExtras: control => authExtras(service, control),
          });
        },
        presentAccount: (cursor, label) => catalogAccountPresentation(cursor, label),
      }) } } : {}),
    };
  } });
}
