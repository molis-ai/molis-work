import type { PluginAccountReader } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PluginConnectionServiceDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin-integrations";
import type { ConnectorCallControl } from "@molis-ai/molis-work-contracts/services/connector-host";
import { accountFetch } from "./account-fetch.js";
import { catalogServiceWhoami } from "./provider.js";
import type { CatalogServiceSpec } from "./types.js";

/** What the selected account's connection adds to a request: its sign-in context, and the site of a service reached per tenant. */
export async function authExtras(service: PluginConnectionServiceDeclaration, control: ConnectorCallControl) {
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

export function catalogAccounts(service: PluginConnectionServiceDeclaration, spec: CatalogServiceSpec): Record<string, PluginAccountReader> {
  if (!service.account_reader) return {};
  const id = service.service_id;
  async function identity(control: ConnectorCallControl) {
    const exchange = service.card?.credential?.exchange;
    if (exchange && !exchange.as_query) {
      const response = await accountFetch(control)(exchange.url);
      if (!response.ok) return { ok: false as const, failure: "provider", http_status: response.status, message: "Account identity request failed" };
      return { ok: true as const, login: (await response.json() as { login: string }).login };
    }
    return catalogServiceWhoami(spec, { token: "host-account", authExtras: await authExtras(service, control), fetchImpl: accountFetch(control) });
  }
  return { [id]: { identity } };
}
