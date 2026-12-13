/**
 * Confined ExtensionHost worker runtime for all shipped official integrations (RSS, GitHub, Gmail, and catalog connectors).
 * Imports ZERO Node filesystem/network/process modules: every account HTTP request runs exclusively through the Host-provided
 * `control.account.request(...)`, keeping credentials strictly in the Host (C-02) and requests confined to Manifest origins (C-04, C-10).
 */
import type { PluginDefinition, PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { definePlugin, pollingSource } from "@molis-ai/molis-work-plugin-sdk";
import { accountFetch, authExtras, catalogAccounts } from "./accounts.js";
import { catalogDocuments } from "./document-import.js";
import { services } from "./service-actions.js";
import { catalogWebSearchReaders } from "./web-search-read.js";
import { catalogConnectorIds, getCatalogSpec } from "./catalog.js";
import { catalogPluginUuid } from "./plugin-uuids.js";
import { catalogAccountPresentation, createCatalogProvider } from "./provider.js";
import { createGithubIntegrationPlugin, githubIntegrationManifest, createGithubProvider } from "./services/github/index.js";
import { createGmailIntegrationPlugin, gmailIntegrationManifest, createGmailProvider } from "./services/gmail/index.js";
import { createRssIntegrationPlugin, rssIntegrationManifest } from "./services/rss/index.js";

const UUID_TO_CATALOG_ID = new Map<string, string>(
  catalogConnectorIds().map(id => [catalogPluginUuid(id), id]),
);

export function createPlugin(manifest: PluginManifest): PluginDefinition {
  const pluginUuid = manifest.plugin_uuid;
  if (pluginUuid === rssIntegrationManifest.plugin_uuid) return createRssIntegrationPlugin();
  if (pluginUuid === githubIntegrationManifest.plugin_uuid) {
    return createGithubIntegrationPlugin({
      providerFor: binding => createGithubProvider({
        allowFixture: false,
        resolveToken: async control => (binding.has_account && control.account ? "host-account" : null),
        fetchForCall: accountFetch,
      }),
    });
  }
  if (pluginUuid === gmailIntegrationManifest.plugin_uuid) {
    return createGmailIntegrationPlugin({
      providerFor: binding => createGmailProvider({
        allowFixture: false,
        scope: typeof binding.config.scope === "string" ? binding.config.scope : undefined,
        resolveUsableToken: async ({ control }) => binding.has_account && control.account
          ? { ok: true, accessToken: "host-account" }
          : { ok: false, status: "none" },
        fetchForCall: accountFetch,
      }),
    });
  }

  const connectorId = UUID_TO_CATALOG_ID.get(pluginUuid);
  if (!connectorId) throw new Error(`Unknown official integration UUID: ${pluginUuid}`);
  const spec = getCatalogSpec(connectorId);
  return definePlugin({ manifest, async start(context) {
    const source = manifest.integrations?.find(entry => entry.kind === "source");
    const web_search = catalogWebSearchReaders(connectorId);
    return {
      actions: services.get(connectorId)?.actions.map(action => action.handler),
      accounts: catalogAccounts(connectorId, manifest),
      documents: catalogDocuments(manifest),
      ...(web_search ? { web_search } : {}),
      ...(source ? { sources: { [source.integration_id]: pollingSource({
        manifest,
        createProvider(binding) {
          for (const host of [spec.permission_host, ...(spec.additional_permission_hosts ?? [])]) context.requireGrant(`network:${host}`);
          context.requireGrant(`secret:${connectorId}`);
          return createCatalogProvider({
            connectorId,
            resolveToken: (_forceRefresh, control) => (binding.has_account && control.account ? "host-account" : null),
            fetchForCall: accountFetch,
            resolveAuthExtras: control => authExtras(connectorId, control),
          });
        },
        presentAccount: (cursor, label) => catalogAccountPresentation(cursor, label),
      }) } } : {}),
    };
  } });
}
