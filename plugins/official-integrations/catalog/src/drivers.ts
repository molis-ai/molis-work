import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AccountDriver, IntegrationDrivers, WebSearchDriver } from "@molis-ai/molis-work-contracts/platform/integration-drivers";
import { CATALOG_CONNECTORS } from "./catalog.js";
import { CATALOG_CLI_DRIVERS } from "./cli-drivers.js";
import { externalDocumentErrors, readExternalDocument, type ExternalDocumentSource } from "./document-import.js";
import { CatalogLiveError } from "./http.js";
import { createCatalogIntegrationPlugin } from "./index.js";
import { CATALOG_MARKS } from "./marks.js";
import { CATALOG_LOCAL_MCP_SERVERS } from "./mcp-methods.js";
import { CATALOG_OAUTH_CALLBACK_ALIASES } from "./oauth-methods.js";
import { catalogWhoami, createCatalogProvider } from "./provider.js";
import type { CatalogConnectorSpec } from "./types.js";
import { githubDrivers } from "./services/github/drivers.js";
import { gmailDrivers } from "./services/gmail/drivers.js";
import { rssDrivers } from "./services/rss/drivers.js";
import { searchCatalogWeb } from "./web-search-read.js";

const byService = <T>(entry: (spec: CatalogConnectorSpec) => T | undefined): Readonly<Record<string, T>> =>
  Object.freeze(Object.fromEntries(CATALOG_CONNECTORS.flatMap(spec => {
    const value = entry(spec);
    return value ? [[spec.id, value]] : [];
  })));

const account = ({ id: connectorId, parseToken, source_available }: CatalogConnectorSpec): AccountDriver => ({
  check: "identity",
  identity: ({ token, context, fetch }) => catalogWhoami({ connectorId, token, authExtras: context, fetchImpl: fetch }),
  ...(source_available === false ? {} : { source: ({ token, context, fetch }) => createCatalogProvider({ connectorId, token, authExtras: context, fetchImpl: fetch }) }),
  ...(parseToken ? { token: parseToken } : {}),
});

const webSearch = ({ id: connectorId, web_search }: CatalogConnectorSpec): WebSearchDriver | undefined => web_search && {
  max_query_characters: web_search.max_query_characters,
  search: input => searchCatalogWeb(connectorId, input),
  failure: error => error instanceof CatalogLiveError ? error : null,
};

/**
 * One package's services joined by name; the same name declared twice is a build mistake that stops the Host as it starts, as the
 * Host's merge across packages treats it (an object spread would let the later one silently win).
 */
export const disjoint = <T>(what: string, ...parts: readonly Readonly<Record<string, T>>[]): Readonly<Record<string, T>> => {
  const result: Record<string, T> = {};
  for (const part of parts) for (const [service, value] of Object.entries(part)) {
    if (Object.hasOwn(result, service)) throw new Error(`the official integrations declare the ${what} of ${service} twice`);
    result[service] = value;
  }
  return Object.freeze(result);
};

/** The documents' refusal of a credential, by its own code. */
const DOCUMENT_REFUSED = externalDocumentErrors.needs_auth("").code;

/** The catalog's own services, each an integration over the Host's provider. */
const catalogIntegrations: NonNullable<IntegrationDrivers["integrations"]> = ({ provider, now }) => CATALOG_CONNECTORS.map(({ id: connectorId }) => createCatalogIntegrationPlugin({ connectorId, now,
    providerFor: provider(connectorId, account => createCatalogProvider({ connectorId, ...(account.bound ? {
      authExtras: () => account.context(),
      resolveToken: async (forceRefresh, control) => {
        const credential = await account.credential(control, forceRefresh);
        return credential.ok ? credential.token : null;
      },
    } : {}) })) }));

/**
 * What the official integrations declare the Host does for their services (D3 A, D5-07: one package): their integrations, listed RSS,
 * GitHub, Gmail and then the catalog's own; their accounts, documents and web search; their official CLIs and local MCP servers; their
 * OAuth return addresses; public-feed pulls, a published research library, and recent mail for onboarding.
 */
export const drivers: IntegrationDrivers = Object.freeze({
  integrations: ports => [
    ...rssDrivers.integrations(ports),
    ...githubDrivers.integrations(ports),
    ...gmailDrivers.integrations(ports),
    ...catalogIntegrations(ports),
  ],
  accounts: disjoint<AccountDriver>("account", githubDrivers.accounts, gmailDrivers.accounts, byService(account)),
  documents: {
    read: ({ source, url }, ports) => readExternalDocument({ source: source as ExternalDocumentSource, url }, ports),
    refused: error => error instanceof ActionError && error.code === DOCUMENT_REFUSED,
  },
  marks: disjoint<string>("mark", githubDrivers.marks, gmailDrivers.marks, CATALOG_MARKS, { lark: CATALOG_MARKS.feishu! }),
  web_search: byService(webSearch),
  cli: CATALOG_CLI_DRIVERS,
  local_mcp_servers: CATALOG_LOCAL_MCP_SERVERS,
  oauth_callback_aliases: [...gmailDrivers.oauth_callback_aliases, ...CATALOG_OAUTH_CALLBACK_ALIASES],
  public_feed: rssDrivers.public_feed,
  repository: githubDrivers.repository,
  mailbox: gmailDrivers.mailbox,
} satisfies IntegrationDrivers);

