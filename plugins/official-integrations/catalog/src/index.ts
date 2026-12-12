import { catalogWebSearchDrivers } from "./web-search-read.js";
import type {
  IntegrationProviderPort,
  PluginDefinition,
  PluginManifest,
} from "@molis-ai/molis-work-contracts/platform/plugin";
import type {
  IntegrationBinding,
  PluginConnectionCardDeclaration,
  PluginConnectionCredentialDeclaration,
  PluginConnectionServiceDeclaration,
  PluginIntegrationDeclaration,
} from "@molis-ai/molis-work-contracts/platform/plugin-integrations";
import type { ConnectorMethodKind } from "@molis-ai/molis-work-contracts/services/connector-host";
import { definePlugin, pollingSource } from "@molis-ai/molis-work-plugin-sdk";
import { getCatalogSpec } from "./catalog.js";
import { catalogOAuthMethod } from "./oauth-methods.js";
import { catalogMcpMethod } from "./mcp-methods.js";
import { catalogAccountPresentation } from "./provider.js";
import { officialMethodsFor } from "./methods.js";
import { catalogPluginUuid } from "./plugin-uuids.js";
import { providerLocale } from "./provider-locale.js";
import { CATALOG_SERVICE_REQUEST_PROFILES, CATALOG_SOURCE_READ_METHODS } from "./request-profiles.js";

/** The version of the two types every catalog connector provides. */
const CONNECTOR_DRIVER_VERSION = 1;
const SIGNAL_ADAPTER_VERSION = 1;

/**
 * The document sources the 成果库 can import through a connected service, the service each reads with, and the ways of connecting its
 * reading works with: an API token or an OAuth grant everywhere, and Feishu's own CLI login as well.
 */
const DOCUMENT_SOURCES: Readonly<Record<string, { service: string; methods: readonly ConnectorMethodKind[]; title?: string }>> = {
  notion: { service: "notion", methods: ["token", "oauth"] },
  feishu: { service: "feishu", methods: ["token", "oauth", "cli"] },
  lark: { service: "lark", methods: ["token", "oauth"] },
  "google-docs": { service: "google-drive", methods: ["token", "oauth"], title: "Google Docs" },
};

/** The fields a credential is pasted in, each labelled by the service's own `credential.<field>` word. */
const credential = (service: string, separator: ":" | "|", ...fields: readonly [field: string, type: "text" | "email" | "url" | "password", placeholder?: string][]): PluginConnectionCredentialDeclaration => ({
  separator, fields: fields.map(([field, type, placeholder]) => ({ label: { key: `${service}.credential.${field}` }, type, ...(placeholder ? { placeholder } : {}) })),
});
const atlassianSite = (service: string) => credential(service, "|", ["site-domain", "text", "your-site.atlassian.net"], ["atlassian-email", "email"], ["api-token", "password"]);
const larkApp = (service: string) => credential(service, ":", ["app-id", "text", "cli_…"], ["app-secret", "password"]);

/** What some of the services' cards say or ask beyond the shared shape. */
const CONNECTION_CARDS: Readonly<Record<string, PluginConnectionCardDeclaration>> = {
  loom: { purpose: { key: "loom.connection.purpose" } },
  figma: { purpose: { key: "figma.connection.purpose" }, preferred_method: "mcp" },
  feishu: { preferred_method: "cli", client_note: { key: "feishu.connection.client-note" }, own_app: true, credential: larkApp("feishu") },
  lark: { own_app: true, credential: larkApp("lark") },
  wechat: { preferred_method: "token", credential: credential("wechat", ":", ["corp-id", "text", "ww…"], ["corp-secret", "password"]) },
  bitbucket: { credential: credential("bitbucket", ":", ["atlassian-email", "email"], ["api-token", "password"]) },
  jira: { credential: atlassianSite("jira") },
  confluence: { credential: atlassianSite("confluence") },
  salesforce: { credential: credential("salesforce", "|", ["instance-url", "url", "https://your.my.salesforce.com"], ["access-token", "password"]) },
  adobe: { credential: credential("adobe", "|", ["client-key", "text"], ["access-token", "password"]) },
};

/** The service this connector is, and the card shown for it where a person connects accounts. */
function catalogConnectionService(connectorId: string): PluginConnectionServiceDeclaration {
  const spec = getCatalogSpec(connectorId);
  const feed = spec.source_available !== false;
  const oauth = catalogOAuthMethod(connectorId);
  const mcp = catalogMcpMethod(connectorId);
  const profile = CATALOG_SERVICE_REQUEST_PROFILES[connectorId];
  return {
    service_id: connectorId,
    title: connectorId === "wechat" || connectorId === "feishu" ? { key: connectorId + ".connection.title" } : spec.title,
    group_id: spec.group_id,
    summary: spec.summary,
    guides: officialMethodsFor(connectorId),
    auth_kind: connectorId === "loom" ? "none" : connectorId === "notion" ? "oauth" : "token",
    // A connector with no token to paste (Loom) is reached through MCP only. A service that connects by OAuth declares its flow as data.
    auth: { methods: [...spec.token_label ? [{ kind: "token" as const, label: spec.token_label, placeholder: spec.token_placeholder }] : [],
      ...oauth ? [oauth] : [], ...mcp ? [mcp] : !spec.token_label || connectorId === "feishu" || connectorId === "lark" ? [{ kind: "mcp" as const }] : []] },
    auth_help: spec.auth_help,
    capabilities: [
      { label: spec.inbound, fulfillment: feed || spec.web_search ? "live" : "unfulfilled" },
      { label: { key: "common.connector.check-current-account" }, fulfillment: "live" },
    ],
    outbound_note: { key: "common.connector.account-available-actions" },
    setup_links: spec.setup_links,
    ...(profile ?? {}),
    ...(spec.categories?.length ? { categories: spec.categories } : {}),
    ...(spec.project_hints ? { project_hints: spec.project_hints } : {}),
    ...(CONNECTION_CARDS[connectorId] ? { card: CONNECTION_CARDS[connectorId] } : {}),
  };
}

/** The sources, web search and document imports this connector offers. */
function catalogIntegrations(connectorId: string): PluginIntegrationDeclaration[] {
  const integrations: PluginIntegrationDeclaration[] = [];
  if (getCatalogSpec(connectorId).source_available !== false) {
    const readMethods = CATALOG_SOURCE_READ_METHODS[connectorId];
    integrations.push({ integration_id: connectorId, kind: "source", service_id: connectorId, ...(readMethods ? { read_methods: readMethods } : {}) });
  }
  const search = getCatalogSpec(connectorId).web_search;
  if (search) integrations.push({ integration_id: `${connectorId}-web`, kind: "web_search", service_id: connectorId, read_methods: [search.read_method],
    ...(search.max_query_characters !== undefined ? { max_query_characters: search.max_query_characters } : {}) });
  for (const [source, { service, methods, title }] of Object.entries(DOCUMENT_SOURCES)) {
    if (service === connectorId) integrations.push({ integration_id: source === connectorId ? `${source}-documents` : source, kind: "document_import",
      service_id: connectorId, document_source: source, ...(title ? { title } : {}), connection_methods: methods });
  }
  return integrations;
}

export function catalogIntegrationManifest(connectorId: string): PluginManifest {
  const spec = getCatalogSpec(connectorId);
  const integrations = catalogIntegrations(connectorId);
  return {
    plugin_uuid: catalogPluginUuid(connectorId),
    name: spec.title,
    ...(connectorId === "feishu" ? { name_text: { key: "feishu.connection.title" } } : connectorId === "wechat" ? { name_text: { key: "wechat.directory.name" } } : {}),
    publisher: { publisher_id: "io.adeptify" },
    entrypoints: [{ deployment: "local", entrypoint: "./dist/index.js" }],
    permissions: [
      ...[spec.permission_host, ...(spec.additional_permission_hosts ?? [])].map(host => ({
        permission: `network:${host}`,
        reason: spec.web_search ? `使用 ${spec.title} 进行网页搜索与账号状态检查` : `读取 ${spec.title} 账号信息与最新动态`,
        reason_text: { key: `${connectorId}.permission.network.reason` },
      })),
      {
        permission: `secret:${connectorId}`,
        reason: `使用已安全保存的 ${spec.title} 连接凭据`,
        reason_text: { key: `${connectorId}.permission.secret.reason` },
      },
      ...(spec.source_available !== false || spec.web_search ? [{
        permission: "connections:use",
        reason: `通过本人选好的 ${spec.title} 账号读取来源动态`,
      }] : []),
    ],
    capabilities: {
      provides: [`connector.driver.${connectorId}.v${CONNECTOR_DRIVER_VERSION}`, `signal.adapter.${connectorId}.v${SIGNAL_ADAPTER_VERSION}`],
    },
    artifacts: { produces: [], consumes: [] },
    ui: { contributions: [`settings.integration.${connectorId}`], locales: { default: "zh", available: ["zh", "en", "ja"], text_prefix: connectorId } },
    connection_services: [catalogConnectionService(connectorId)],
    ...(integrations.length > 0 ? { integrations } : {}),
  };
}

export function createCatalogIntegrationPlugin(input: {
  connectorId: string;
  /** The provider for one source's binding; the Host decides where the credential comes from. */
  providerFor(binding: IntegrationBinding): IntegrationProviderPort;
  now?: () => Date;
}): PluginDefinition & { connectionText: { readLocale(path: string): string | null } } {
  const spec = getCatalogSpec(input.connectorId);
  const manifest = catalogIntegrationManifest(input.connectorId);
  const definition = definePlugin({
    manifest,
    async start(context) {
      const source = manifest.integrations?.find(entry => entry.kind === "source");
      const web_search = catalogWebSearchDrivers(input.connectorId);
      return {
        ...(web_search ? { web_search } : {}),
        ...(source ? { sources: { [source.integration_id]: pollingSource({
          manifest, now: input.now,
          createProvider(binding) {
            for (const host of [spec.permission_host, ...(spec.additional_permission_hosts ?? [])]) context.requireGrant(`network:${host}`);
            context.requireGrant(`secret:${input.connectorId}`);
            return input.providerFor(binding);
          },
          presentAccount: (cursor, label) => catalogAccountPresentation(cursor, label),
        }) } } : {}),
      };
    },
  });
  const connectionText = { readLocale: (path: string) => providerLocale(spec.id, path) };
  return { ...definition, connectionText };
}

export { CATALOG_CONNECTORS, catalogConnectorIds, getCatalogSpec, isCatalogConnectorId } from "./catalog.js";
export { setupLinksFor } from "./setup-links.js";
export { officialMethodsFor, OFFICIAL_CONNECTOR_METHODS } from "./methods.js";
export { CATALOG_OAUTH_CALLBACK_ALIASES, CATALOG_OAUTH_METHODS, catalogOAuthMethod } from "./oauth-methods.js";
export { catalogWhoami, createCatalogProvider, type CatalogWhoamiResult } from "./provider.js";
export { CatalogLiveError } from "./http.js";
export type { CatalogFetch } from "./types.js";
export { readExternalDocument, externalDocumentErrors } from "./document-import.js";
export type { CatalogWebResult } from "./types.js";
export type { ExternalDocument, ExternalDocumentSource, ExternalDocumentImportErrorCode } from "./document-import.js";
export { CATALOG_LOCAL_MCP_SERVERS } from "./mcp-methods.js";

// The services that came into the catalog's package (D5-07): GitHub, Gmail with its search scopes, and RSS.
export * from "./services/github/index.js";
export * from "./services/gmail/index.js";
export { GMAIL_DEFAULT_SCOPE, GMAIL_SCOPE_PRESETS, gmailScopeMatchesLabels, normalizeGmailScope, parseGmailScope, type GmailScope } from "./services/gmail/scope.js";
export * from "./services/rss/index.js";
