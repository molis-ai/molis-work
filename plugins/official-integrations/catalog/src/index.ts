import { catalogDocuments } from "./document-import.js";
import { services } from "./service-actions.js";
import { catalogAccounts } from "./extension-entry.js";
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
import { getCatalogSpec, type CatalogConnectorId } from "./catalog.js";
import { catalogOAuthMethod } from "./oauth-methods.js";
import { cliMethods } from "./cli-methods.js";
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
const credential = (separator: ":" | "|", ...fields: readonly [role: PluginConnectionCredentialDeclaration["fields"][number]["role"], label: { key: string }, type: "text" | "email" | "url" | "password", placeholder?: string][]): PluginConnectionCredentialDeclaration => ({
  separator, fields: fields.map(([role, label, type, placeholder]) => ({ role, label, type, ...(placeholder ? { placeholder } : {}) })),
});
/** What some of the services' cards say or ask beyond the shared shape. */
const CONNECTION_CARDS: Readonly<Record<string, PluginConnectionCardDeclaration>> = {
  loom: { purpose: { key: "loom.connection.purpose" } },
  figma: { purpose: { key: "figma.connection.purpose" }, preferred_method: "mcp" },
  feishu: { preferred_method: "cli", client_note: { key: "feishu.connection.client-note" }, own_app: true, credential: { ...credential(":", ["username", { key: "feishu.credential.app-id" }, "text", "cli_…"], ["secret", { key: "feishu.credential.app-secret" }, "password"]),
    exchange: { url: "https://open.feishu.cn/open-apis/auth/v3/tenant_access_token/internal", username: "app_id", secret: "app_secret", result: "tenant_access_token", expires_in: "expire" } } },
  lark: { own_app: true, credential: { ...credential(":", ["username", { key: "lark.credential.app-id" }, "text", "cli_…"], ["secret", { key: "lark.credential.app-secret" }, "password"]),
    exchange: { url: "https://open.larksuite.com/open-apis/auth/v3/tenant_access_token/internal", username: "app_id", secret: "app_secret", result: "tenant_access_token", expires_in: "expire" } } },
  wechat: { preferred_method: "token", credential: { ...credential(":", ["username", { key: "wechat.credential.corp-id" }, "text", "ww…"], ["secret", { key: "wechat.credential.corp-secret" }, "password"]),
    exchange: { url: "https://qyapi.weixin.qq.com/cgi-bin/gettoken", username: "corpid", secret: "corpsecret", result: "access_token", expires_in: "expires_in", as_query: "access_token" } } },
  bitbucket: { credential: credential(":", ["username", { key: "bitbucket.credential.atlassian-email" }, "email"], ["secret", { key: "bitbucket.credential.api-token" }, "password"]) },
  jira: { credential: credential("|", ["site", { key: "jira.credential.site-domain" }, "text", "your-site.atlassian.net"], ["username", { key: "jira.credential.atlassian-email" }, "email"], ["secret", { key: "jira.credential.api-token" }, "password"]) },
  confluence: { credential: credential("|", ["site", { key: "confluence.credential.site-domain" }, "text", "your-site.atlassian.net"], ["username", { key: "confluence.credential.atlassian-email" }, "email"], ["secret", { key: "confluence.credential.api-token" }, "password"]) },
  salesforce: { credential: credential("|", ["site", { key: "salesforce.credential.instance-url" }, "url", "https://your.my.salesforce.com"], ["secret", { key: "salesforce.credential.access-token" }, "password"]) },
  adobe: { credential: credential("|", [{ header: "x-api-key", query: "client_id" }, { key: "adobe.credential.client-key" }, "text"], ["secret", { key: "adobe.credential.access-token" }, "password"]) },
};

/** The service this connector is, and the card shown for it where a person connects accounts. */
function catalogConnectionService(connectorId: string): PluginConnectionServiceDeclaration {
  const spec = getCatalogSpec(connectorId);
  const actions = services.get(connectorId);
  const feed = spec.source_available !== false;
  const oauth = catalogOAuthMethod(connectorId);
  const mcp = catalogMcpMethod(connectorId);
  const profile = CATALOG_SERVICE_REQUEST_PROFILES[connectorId];
  const origin = !profile?.origins && !profile?.tenant ? profile?.account_origins?.[0] : undefined;
  const read_methods = CATALOG_SOURCE_READ_METHODS[connectorId];
  return {
    service_id: connectorId,
    ...(actions?.additional_scopes ? { additional_scopes: actions.additional_scopes, scope_upgrade: actions.scope_upgrade } : {}),
    ...(!spec.web_search ? { mark: { svg_path: `assets/marks/${connectorId === "lark" ? "feishu" : connectorId}.svg` } } : {}),
    title: connectorId === "wechat" ? { key: "wechat.connection.title" } : connectorId === "feishu" ? { key: "feishu.connection.title" } : spec.title,
    group_id: spec.group_id,
    summary: spec.summary,
    guides: officialMethodsFor(connectorId),
    auth_kind: connectorId === "loom" ? "none" : connectorId === "notion" ? "oauth" : "token",
    // A connector with no token to paste (Loom) is reached through MCP only. A service that connects by OAuth declares its flow as data.
    ...(spec.token_label ? { account_reader: { ...(origin ? { origin } : {}), ...(read_methods ? { read_methods } : {}) } } : {}),
    auth: { methods: [...cliMethods(connectorId), ...spec.token_label ? [{ kind: "token" as const, label: spec.token_label, placeholder: spec.token_placeholder }] : [],
      ...oauth ? [oauth] : [], ...mcp ? [mcp] : []] },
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

const PERMISSION_REASONS = {
  "google-calendar": { network: "google-calendar.permission.network.reason", secret: "google-calendar.permission.secret.reason" },
  outlook: { network: "outlook.permission.network.reason", secret: "outlook.permission.secret.reason" },
  "google-drive": { network: "google-drive.permission.network.reason", secret: "google-drive.permission.secret.reason" },
  onedrive: { network: "onedrive.permission.network.reason", secret: "onedrive.permission.secret.reason" },
  sharepoint: { network: "sharepoint.permission.network.reason", secret: "sharepoint.permission.secret.reason" },
  dropbox: { network: "dropbox.permission.network.reason", secret: "dropbox.permission.secret.reason" },
  box: { network: "box.permission.network.reason", secret: "box.permission.secret.reason" },
  notion: { network: "notion.permission.network.reason", secret: "notion.permission.secret.reason" },
  slack: { network: "slack.permission.network.reason", secret: "slack.permission.secret.reason" },
  teams: { network: "teams.permission.network.reason", secret: "teams.permission.secret.reason" },
  discord: { network: "discord.permission.network.reason", secret: "discord.permission.secret.reason" },
  feishu: { network: "feishu.permission.network.reason", secret: "feishu.permission.secret.reason" },
  lark: { network: "lark.permission.network.reason", secret: "lark.permission.secret.reason" },
  wechat: { network: "wechat.permission.network.reason", secret: "wechat.permission.secret.reason" },
  zoom: { network: "zoom.permission.network.reason", secret: "zoom.permission.secret.reason" },
  gitlab: { network: "gitlab.permission.network.reason", secret: "gitlab.permission.secret.reason" },
  bitbucket: { network: "bitbucket.permission.network.reason", secret: "bitbucket.permission.secret.reason" },
  vercel: { network: "vercel.permission.network.reason", secret: "vercel.permission.secret.reason" },
  cloudflare: { network: "cloudflare.permission.network.reason", secret: "cloudflare.permission.secret.reason" },
  huggingface: { network: "huggingface.permission.network.reason", secret: "huggingface.permission.secret.reason" },
  sentry: { network: "sentry.permission.network.reason", secret: "sentry.permission.secret.reason" },
  supabase: { network: "supabase.permission.network.reason", secret: "supabase.permission.secret.reason" },
  linear: { network: "linear.permission.network.reason", secret: "linear.permission.secret.reason" },
  jira: { network: "jira.permission.network.reason", secret: "jira.permission.secret.reason" },
  confluence: { network: "confluence.permission.network.reason", secret: "confluence.permission.secret.reason" },
  asana: { network: "asana.permission.network.reason", secret: "asana.permission.secret.reason" },
  clickup: { network: "clickup.permission.network.reason", secret: "clickup.permission.secret.reason" },
  monday: { network: "monday.permission.network.reason", secret: "monday.permission.secret.reason" },
  airtable: { network: "airtable.permission.network.reason", secret: "airtable.permission.secret.reason" },
  loom: { network: "loom.permission.network.reason", secret: "loom.permission.secret.reason" },
  figma: { network: "figma.permission.network.reason", secret: "figma.permission.secret.reason" },
  canva: { network: "canva.permission.network.reason", secret: "canva.permission.secret.reason" },
  adobe: { network: "adobe.permission.network.reason", secret: "adobe.permission.secret.reason" },
  salesforce: { network: "salesforce.permission.network.reason", secret: "salesforce.permission.secret.reason" },
  hubspot: { network: "hubspot.permission.network.reason", secret: "hubspot.permission.secret.reason" },
  intercom: { network: "intercom.permission.network.reason", secret: "intercom.permission.secret.reason" },
  stripe: { network: "stripe.permission.network.reason", secret: "stripe.permission.secret.reason" },
  x: { network: "x.permission.network.reason", secret: "x.permission.secret.reason" },
  linkedin: { network: "linkedin.permission.network.reason", secret: "linkedin.permission.secret.reason" },
  "brave-search": { network: "brave-search.permission.network.reason", secret: "brave-search.permission.secret.reason" },
  "deepseek-search": { network: "deepseek-search.permission.network.reason", secret: "deepseek-search.permission.secret.reason" },
  tavily: { network: "tavily.permission.network.reason", secret: "tavily.permission.secret.reason" },
} as const satisfies Record<CatalogConnectorId, { network: string; secret: string }>;

export function catalogIntegrationManifest(connectorId: string): PluginManifest {
  const spec = getCatalogSpec(connectorId);
  const integrations = catalogIntegrations(connectorId);
  const reasons = PERMISSION_REASONS[spec.id];
  return {
    plugin_uuid: catalogPluginUuid(connectorId),
    name: spec.title,
    ...(connectorId === "feishu" ? { name_text: { key: "feishu.connection.title" } } : connectorId === "wechat" ? { name_text: { key: "wechat.directory.name" } } : {}),
    publisher: { publisher_id: "io.adeptify" },
    runtime: { scope: "home" },
    entrypoints: [{ deployment: "local", entrypoint: "./dist/index.js" }],
    permissions: [
      ...[spec.permission_host, ...(spec.additional_permission_hosts ?? [])].map(host => ({
        permission: `network:${host}`,
        reason: spec.web_search ? `使用 ${spec.title} 进行网页搜索与账号状态检查` : `读取 ${spec.title} 账号信息与最新动态`,
        reason_text: { key: reasons.network },
      })),
      {
        permission: `secret:${connectorId}`,
        reason: `使用已安全保存的 ${spec.title} 连接凭据`,
        reason_text: { key: reasons.secret },
      },
      ...(spec.token_label || services.has(connectorId) ? [{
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
    actions: services.get(connectorId)?.actions.map(action => action.definition),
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
        actions: services.get(input.connectorId)?.actions.map(action => action.handler),
        accounts: catalogAccounts(input.connectorId, manifest),
        documents: catalogDocuments(manifest),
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
export { CATALOG_OAUTH_METHODS, catalogOAuthMethod } from "./oauth-methods.js";
export { catalogWhoami, createCatalogProvider, type CatalogWhoamiResult } from "./provider.js";
export { CatalogLiveError } from "./http.js";
export type { CatalogFetch } from "./types.js";
export { externalDocumentErrors } from "./document-import.js";
export type { CatalogWebResult } from "./types.js";
export type { ExternalDocumentSource } from "./document-import.js";

// The services that came into the catalog's package (D5-07): GitHub, Gmail with its search scopes, and RSS.
export * from "./services/github/index.js";
export * from "./services/gmail/index.js";
export { GMAIL_DEFAULT_SCOPE, GMAIL_SCOPE_PRESETS, gmailScopeMatchesLabels, normalizeGmailScope, parseGmailScope, type GmailScope } from "./services/gmail/scope.js";
export * from "./services/rss/index.js";
