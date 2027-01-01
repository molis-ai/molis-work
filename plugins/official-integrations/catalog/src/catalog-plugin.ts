import type { PluginAccountReader, PluginDefinition, PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PluginConnectionServiceDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin-integrations";
import type { DocumentReader, WebSearchReader } from "@molis-ai/molis-work-contracts/platform/plugin-readers";
import type { ConnectorCallControl } from "@molis-ai/molis-work-contracts/services/connector-host";
import { pollingSource } from "@molis-ai/molis-work-plugin-sdk";
import { activeUiLocale } from "@molis-ai/molis-work-plugin-sdk/ui";
import { accountFetch, pluginDefinition } from "./account-fetch.js";
import { CatalogLiveError, createCatalogHttp, type CatalogServiceSpec } from "./http.js";
import { catalogAccountPresentation, catalogServiceIdentity, createCatalogServiceProvider } from "./provider.js";
import type { ServiceActions } from "./service-actions.js";

/** What the selected account's connection adds to a request: its sign-in context, and the site of a service reached per tenant. */
async function authExtras(service: PluginConnectionServiceDeclaration, control: ConnectorCallControl) {
  const info = await control.account?.describe();
  if (!info) return undefined;
  const extras: Record<string, string> = {};
  if (info.auth_context) Object.assign(extras, info.auth_context);
  if (info.auth_method === "oauth") extras.auth_method = "oauth";
  if (service.tenant && info.origin) {
    extras.auth_method ??= "oauth";
    extras.instance ??= info.origin;
    extras.site_url ??= info.origin;
    extras.site ??= info.origin;
  }
  return Object.keys(extras).length > 0 ? extras : undefined;
}

function catalogAccounts(service: PluginConnectionServiceDeclaration, spec: CatalogServiceSpec): Record<string, PluginAccountReader> {
  if (!service.account_reader) return {};
  async function identity(control: ConnectorCallControl) {
    const exchange = service.card?.credential?.exchange;
    if (exchange && !exchange.as_query) {
      const response = await accountFetch(control)(exchange.url);
      if (!response.ok) return { ok: false as const, failure: "provider", http_status: response.status, message: "Account identity request failed" };
      return { ok: true as const, login: (await response.json() as { login: string }).login };
    }
    return catalogServiceIdentity(spec, await authExtras(service, control), accountFetch(control));
  }
  return { [service.service_id]: { identity } };
}

/** Every connected search runs in the provider's instance. Only the Host sees the selected account's key. */
function catalogWebSearchReaders(spec: CatalogServiceSpec): Record<string, WebSearchReader> | undefined {
  const search = spec.web_search;
  if (!search) return undefined;
  return {
    [`${spec.id}-web`]: {
      async search({ query, count }, control) {
        if (!control.account) return { ok: false, kind: "needs_auth" };
        const http = createCatalogHttp(accountFetch(control), () => new Date(), control.signal);
        const limit = search.max_results === undefined ? count : Math.min(count, search.max_results);
        try {
          const { json } = await http.json(search.request({ q: query, count: limit }));
          return { ok: true, results: search.read(json).slice(0, limit) };
        } catch (error) {
          if (!(error instanceof CatalogLiveError)) throw error;
          // A search has no position to lose.
          return { ok: false, kind: error.kind === "stale_history" ? "provider" : error.kind, status: error.status, retryAfterAt: error.retryAfterAt };
        }
      },
    },
  };
}

/**
 * One catalog service's plugin: its own catalog entry, its own actions and, for a service that imports documents, the document readers.
 * Each plugin's factory names only its own (plugin.ts), so its bundle carries no other service's code.
 */
export function catalogPlugin(manifest: PluginManifest, spec: CatalogServiceSpec, own: {
  actions?: ServiceActions;
  documents?: (manifest: PluginManifest) => Record<string, DocumentReader>;
} = {}): PluginDefinition {
  const service = manifest.connection_services?.[0];
  if (!service) throw new Error(`Unknown official integration UUID: ${manifest.plugin_uuid}`);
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
            resolveToken: control => (binding.has_account && control.account ? "host-account" : null),
            fetchForCall: accountFetch,
            resolveAuthExtras: control => authExtras(service, control),
          });
        },
        presentAccount: (cursor, label) => {
          const locale = activeUiLocale();
          return catalogAccountPresentation(cursor, label, locale, spec.display_title?.(locale) ?? spec.title);
        },
      }) } } : {}),
    };
  } });
}
