import { services } from "./service-actions.js";
import type { TextRef } from "@molis-ai/molis-work-contracts/platform/ui";
import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import type {
  PluginConnectionCardDeclaration, PluginConnectionDoesDeclaration,
  PluginConnectionCredentialDeclaration,
  PluginConnectionServiceDeclaration,
  PluginIntegrationDeclaration,
} from "@molis-ai/molis-work-contracts/platform/plugin-integrations";
import type { ConnectorMethodKind } from "@molis-ai/molis-work-contracts/services/connector-host";
import { getCatalogSpec, type CatalogConnectorId } from "./catalog.js";
import { catalogOAuthMethod } from "./oauth-methods.js";
import { cliMethods } from "./cli-methods.js";
import { catalogMcpMethod } from "./mcp-methods.js";
import { officialMethodsFor } from "./methods.js";
import { catalogPluginUuid } from "./plugin-uuids.js";
import { CATALOG_SERVICE_REQUEST_PROFILES } from "./request-profiles.js";

/** What is read from a mailbox is the person's letters, like those of a feed (`tells_of`). */
const MAIL = ["feed:read"];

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
    exchange: { url: "https://open.feishu.cn/open-apis/auth/v3/tenant_access_token/internal", username: "app_id", secret: "app_secret", result: "tenant_access_token", expires_in: "expire", expired: { field: "code", codes: [99991663] } } } },
  lark: { own_app: true, credential: { ...credential(":", ["username", { key: "lark.credential.app-id" }, "text", "cli_…"], ["secret", { key: "lark.credential.app-secret" }, "password"]),
    exchange: { url: "https://open.larksuite.com/open-apis/auth/v3/tenant_access_token/internal", username: "app_id", secret: "app_secret", result: "tenant_access_token", expires_in: "expire", expired: { field: "code", codes: [99991663] } } } },
  wechat: { preferred_method: "token", credential: { ...credential(":", ["username", { key: "wechat.credential.corp-id" }, "text", "ww…"], ["secret", { key: "wechat.credential.corp-secret" }, "password"]),
    exchange: { url: "https://qyapi.weixin.qq.com/cgi-bin/gettoken", username: "corpid", secret: "corpsecret", result: "access_token", expires_in: "expires_in", as_query: "access_token", expired: { field: "errcode", codes: [40014, 42001] } } } },
  bitbucket: { credential: credential(":", ["username", { key: "bitbucket.credential.atlassian-email" }, "email"], ["secret", { key: "bitbucket.credential.api-token" }, "password"]) },
  jira: { credential: credential("|", ["site", { key: "jira.credential.site-domain" }, "text", "your-site.atlassian.net"], ["username", { key: "jira.credential.atlassian-email" }, "email"], ["secret", { key: "jira.credential.api-token" }, "password"]) },
  confluence: { credential: credential("|", ["site", { key: "confluence.credential.site-domain" }, "text", "your-site.atlassian.net"], ["username", { key: "confluence.credential.atlassian-email" }, "email"], ["secret", { key: "confluence.credential.api-token" }, "password"]) },
  salesforce: { credential: credential("|", ["site", { key: "salesforce.credential.instance-url" }, "url", "https://your.my.salesforce.com"], ["secret", { key: "salesforce.credential.access-token" }, "password"]) },
  adobe: { credential: credential("|", [{ header: "x-api-key", query: "client_id" }, { key: "adobe.credential.client-key" }, "text"], ["secret", { key: "adobe.credential.access-token" }, "password"]) },
};

/** What an account of each service works on here, for the one line the connections page says about it. */
const CONNECTION_DOES: Readonly<Record<string, PluginConnectionDoesDeclaration>> = {
  "google-calendar": { things: { key: "google-calendar.does.things" }, writes: { key: "google-calendar.does.writes" }, watches: { key: "google-calendar.does.watches" } },
  outlook: { things: { key: "outlook.does.things" }, writes: { key: "outlook.does.writes" }, watches: { key: "outlook.does.watches" } },
  "google-drive": { things: { key: "google-drive.does.things" }, writes: { key: "google-drive.does.writes" }, watches: { key: "google-drive.does.watches" } },
  onedrive: { things: { key: "onedrive.does.things" }, writes: { key: "onedrive.does.writes" }, watches: { key: "onedrive.does.watches" } },
  dropbox: { things: { key: "dropbox.does.things" }, writes: { key: "dropbox.does.writes" }, watches: { key: "dropbox.does.watches" } },
  box: { things: { key: "box.does.things" }, writes: { key: "box.does.writes" }, watches: { key: "box.does.watches" } },
  sharepoint: { things: { key: "sharepoint.does.things" }, writes: { key: "sharepoint.does.writes" }, watches: { key: "sharepoint.does.watches" } },
  notion: { things: { key: "notion.does.things" }, writes: { key: "notion.does.writes" }, watches: { key: "notion.does.watches" } },
  slack: { things: { key: "slack.does.things" }, writes: { key: "slack.does.writes" }, watches: { key: "slack.does.watches" } },
  teams: { things: { key: "teams.does.things" }, writes: { key: "teams.does.writes" }, watches: { key: "teams.does.watches" } },
  discord: { things: { key: "discord.does.things" }, writes: { key: "discord.does.writes" }, watches: { key: "discord.does.watches" } },
  feishu: { things: { key: "feishu.does.things" }, writes: { key: "feishu.does.writes" } },
  lark: { things: { key: "lark.does.things" }, writes: { key: "lark.does.writes" } },
  wechat: { things: { key: "wechat.does.things" }, writes: { key: "wechat.does.writes" } },
  zoom: { things: { key: "zoom.does.things" }, writes: { key: "zoom.does.writes" }, watches: { key: "zoom.does.watches" } },
  gitlab: { things: { key: "gitlab.does.things" }, writes: { key: "gitlab.does.writes" }, watches: { key: "gitlab.does.watches" } },
  bitbucket: { things: { key: "bitbucket.does.things" }, writes: { key: "bitbucket.does.writes" } },
  vercel: { things: { key: "vercel.does.things" }, writes: { key: "vercel.does.writes" }, watches: { key: "vercel.does.watches" } },
  cloudflare: { things: { key: "cloudflare.does.things" }, writes: { key: "cloudflare.does.writes" }, watches: { key: "cloudflare.does.watches" } },
  huggingface: { things: { key: "huggingface.does.things" }, watches: { key: "huggingface.does.watches" } },
  sentry: { things: { key: "sentry.does.things" }, writes: { key: "sentry.does.writes" }, watches: { key: "sentry.does.watches" } },
  supabase: { things: { key: "supabase.does.things" }, watches: { key: "supabase.does.watches" } },
  linear: { things: { key: "linear.does.things" }, writes: { key: "linear.does.writes" }, watches: { key: "linear.does.watches" } },
  jira: { things: { key: "jira.does.things" }, writes: { key: "jira.does.writes" }, watches: { key: "jira.does.watches" } },
  asana: { things: { key: "asana.does.things" }, writes: { key: "asana.does.writes" }, watches: { key: "asana.does.watches" } },
  clickup: { things: { key: "clickup.does.things" }, writes: { key: "clickup.does.writes" }, watches: { key: "clickup.does.watches" } },
  monday: { things: { key: "monday.does.things" }, writes: { key: "monday.does.writes" }, watches: { key: "monday.does.watches" } },
  confluence: { things: { key: "confluence.does.things" }, writes: { key: "confluence.does.writes" }, watches: { key: "confluence.does.watches" } },
  airtable: { things: { key: "airtable.does.things" }, writes: { key: "airtable.does.writes" }, watches: { key: "airtable.does.watches" } },
  figma: { things: { key: "figma.does.things" }, writes: { key: "figma.does.writes" } },
  canva: { things: { key: "canva.does.things" }, writes: { key: "canva.does.writes" }, watches: { key: "canva.does.watches" } },
  salesforce: { things: { key: "salesforce.does.things" }, writes: { key: "salesforce.does.writes" }, watches: { key: "salesforce.does.watches" } },
  hubspot: { things: { key: "hubspot.does.things" }, writes: { key: "hubspot.does.writes" }, watches: { key: "hubspot.does.watches" } },
  intercom: { things: { key: "intercom.does.things" }, writes: { key: "intercom.does.writes" }, watches: { key: "intercom.does.watches" } },
  stripe: { things: { key: "stripe.does.things" }, watches: { key: "stripe.does.watches" } },
  x: { things: { key: "x.does.things" }, writes: { key: "x.does.writes" }, watches: { key: "x.does.watches" } },
  linkedin: { writes: { key: "linkedin.does.writes" } },
};

const READ_AND_POST = ["GET", "HEAD", "POST"] as const;

/** The service this connector is, and the card shown for it where a person connects accounts. */
function catalogConnectionService(connectorId: string): PluginConnectionServiceDeclaration {
  const spec = getCatalogSpec(connectorId);
  const actions = services.get(connectorId);
  const feed = spec.source_available !== false;
  const oauth = catalogOAuthMethod(connectorId);
  const mcp = catalogMcpMethod(connectorId);
  const profile = CATALOG_SERVICE_REQUEST_PROFILES[connectorId];
  const origin = !profile?.origins && !profile?.tenant ? profile?.account_origins?.[0] : undefined;
  const read_methods = spec.read_posts && READ_AND_POST;
  const hasDocumentImport = Object.values(DOCUMENT_SOURCES).some(source => source.service === connectorId);
  const hasInboundCapability = feed || Boolean(spec.web_search) || hasDocumentImport || Boolean(mcp);
  const capabilities = hasInboundCapability
    ? [
        { label: spec.inbound, fulfillment: "live" as const },
        { label: { key: "common.connector.check-current-account" }, fulfillment: "live" as const },
      ]
    : [{ label: spec.inbound, fulfillment: "live" as const }];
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
    capabilities,
    outbound_note: { key: "common.connector.account-available-actions" },
    setup_links: spec.setup_links,
    ...(profile ?? {}),
    ...(spec.categories?.length ? { categories: spec.categories } : {}),
    ...(spec.categories?.includes("email") ? { tells_of: MAIL } : {}),
    ...(spec.project_hints ? { project_hints: spec.project_hints } : {}),
        ...(CONNECTION_CARDS[connectorId] || CONNECTION_DOES[connectorId]
      ? { card: { ...CONNECTION_CARDS[connectorId], ...(CONNECTION_DOES[connectorId] ? { does: CONNECTION_DOES[connectorId] } : {}) } } : {}),
  };
}

/** The sources, web search and document imports this connector offers. */
function catalogIntegrations(connectorId: string): PluginIntegrationDeclaration[] {
  const integrations: PluginIntegrationDeclaration[] = [];
  if (getCatalogSpec(connectorId).source_available !== false) {
    const { read_posts, messages } = getCatalogSpec(connectorId);
    integrations.push({ integration_id: connectorId, kind: "source", service_id: connectorId, ...(messages ? { messages } : {}), ...(read_posts ? { read_methods: READ_AND_POST, read_posts } : {}) });
  }
  const { things, web_search: search } = getCatalogSpec(connectorId);
  if (things) integrations.push({ integration_id: `${connectorId}-things`, kind: "source", service_id: connectorId, only_messages: true, messages: things.messages, ...(things.read_posts ? { read_methods: READ_AND_POST, read_posts: things.read_posts } : {}) });
  if (search) integrations.push({ integration_id: `${connectorId}-web`, kind: "web_search", service_id: connectorId, read_methods: [search.read_method],
    ...(search.max_query_characters !== undefined ? { max_query_characters: search.max_query_characters } : {}) });
  for (const [source, { service, methods, title }] of Object.entries(DOCUMENT_SOURCES)) {
    if (service === connectorId) integrations.push({ integration_id: source === connectorId ? `${source}-documents` : source, kind: "document_import",
      service_id: connectorId, document_source: source, ...(title ? { title } : {}), connection_methods: methods });
  }
  return integrations;
}

const PERMISSION_REASONS: Readonly<Record<CatalogConnectorId, { network: TextRef; secret: TextRef; connections?: TextRef }>> = {
  "google-calendar": { network: { key: "google-calendar.permission.network.reason" }, secret: { key: "google-calendar.permission.secret.reason" }, connections: { key: "google-calendar.permission.connections.reason" } },
  outlook: { network: { key: "outlook.permission.network.reason" }, secret: { key: "outlook.permission.secret.reason" }, connections: { key: "outlook.permission.connections.reason" } },
  "google-drive": { network: { key: "google-drive.permission.network.reason" }, secret: { key: "google-drive.permission.secret.reason" }, connections: { key: "google-drive.permission.connections.reason" } },
  onedrive: { network: { key: "onedrive.permission.network.reason" }, secret: { key: "onedrive.permission.secret.reason" }, connections: { key: "onedrive.permission.connections.reason" } },
  sharepoint: { network: { key: "sharepoint.permission.network.reason" }, secret: { key: "sharepoint.permission.secret.reason" }, connections: { key: "sharepoint.permission.connections.reason" } },
  dropbox: { network: { key: "dropbox.permission.network.reason" }, secret: { key: "dropbox.permission.secret.reason" }, connections: { key: "dropbox.permission.connections.reason" } },
  box: { network: { key: "box.permission.network.reason" }, secret: { key: "box.permission.secret.reason" }, connections: { key: "box.permission.connections.reason" } },
  notion: { network: { key: "notion.permission.network.reason" }, secret: { key: "notion.permission.secret.reason" }, connections: { key: "notion.permission.connections.reason" } },
  slack: { network: { key: "slack.permission.network.reason" }, secret: { key: "slack.permission.secret.reason" }, connections: { key: "slack.permission.connections.reason" } },
  teams: { network: { key: "teams.permission.network.reason" }, secret: { key: "teams.permission.secret.reason" }, connections: { key: "teams.permission.connections.reason" } },
  discord: { network: { key: "discord.permission.network.reason" }, secret: { key: "discord.permission.secret.reason" }, connections: { key: "discord.permission.connections.reason" } },
  feishu: { network: { key: "feishu.permission.network.reason" }, secret: { key: "feishu.permission.secret.reason" }, connections: { key: "feishu.permission.connections.reason" } },
  lark: { network: { key: "lark.permission.network.reason" }, secret: { key: "lark.permission.secret.reason" }, connections: { key: "lark.permission.connections.reason" } },
  wechat: { network: { key: "wechat.permission.network.reason" }, secret: { key: "wechat.permission.secret.reason" }, connections: { key: "wechat.permission.connections.reason" } },
  zoom: { network: { key: "zoom.permission.network.reason" }, secret: { key: "zoom.permission.secret.reason" }, connections: { key: "zoom.permission.connections.reason" } },
  gitlab: { network: { key: "gitlab.permission.network.reason" }, secret: { key: "gitlab.permission.secret.reason" }, connections: { key: "gitlab.permission.connections.reason" } },
  bitbucket: { network: { key: "bitbucket.permission.network.reason" }, secret: { key: "bitbucket.permission.secret.reason" }, connections: { key: "bitbucket.permission.connections.reason" } },
  vercel: { network: { key: "vercel.permission.network.reason" }, secret: { key: "vercel.permission.secret.reason" }, connections: { key: "vercel.permission.connections.reason" } },
  cloudflare: { network: { key: "cloudflare.permission.network.reason" }, secret: { key: "cloudflare.permission.secret.reason" }, connections: { key: "cloudflare.permission.connections.reason" } },
  huggingface: { network: { key: "huggingface.permission.network.reason" }, secret: { key: "huggingface.permission.secret.reason" }, connections: { key: "huggingface.permission.connections.reason" } },
  sentry: { network: { key: "sentry.permission.network.reason" }, secret: { key: "sentry.permission.secret.reason" }, connections: { key: "sentry.permission.connections.reason" } },
  supabase: { network: { key: "supabase.permission.network.reason" }, secret: { key: "supabase.permission.secret.reason" }, connections: { key: "supabase.permission.connections.reason" } },
  linear: { network: { key: "linear.permission.network.reason" }, secret: { key: "linear.permission.secret.reason" }, connections: { key: "linear.permission.connections.reason" } },
  jira: { network: { key: "jira.permission.network.reason" }, secret: { key: "jira.permission.secret.reason" }, connections: { key: "jira.permission.connections.reason" } },
  confluence: { network: { key: "confluence.permission.network.reason" }, secret: { key: "confluence.permission.secret.reason" }, connections: { key: "confluence.permission.connections.reason" } },
  asana: { network: { key: "asana.permission.network.reason" }, secret: { key: "asana.permission.secret.reason" }, connections: { key: "asana.permission.connections.reason" } },
  clickup: { network: { key: "clickup.permission.network.reason" }, secret: { key: "clickup.permission.secret.reason" }, connections: { key: "clickup.permission.connections.reason" } },
  monday: { network: { key: "monday.permission.network.reason" }, secret: { key: "monday.permission.secret.reason" }, connections: { key: "monday.permission.connections.reason" } },
  airtable: { network: { key: "airtable.permission.network.reason" }, secret: { key: "airtable.permission.secret.reason" }, connections: { key: "airtable.permission.connections.reason" } },
  loom: { network: { key: "loom.permission.network.reason" }, secret: { key: "loom.permission.secret.reason" } },
  figma: { network: { key: "figma.permission.network.reason" }, secret: { key: "figma.permission.secret.reason" }, connections: { key: "figma.permission.connections.reason" } },
  canva: { network: { key: "canva.permission.network.reason" }, secret: { key: "canva.permission.secret.reason" }, connections: { key: "canva.permission.connections.reason" } },
  adobe: { network: { key: "adobe.permission.network.reason" }, secret: { key: "adobe.permission.secret.reason" }, connections: { key: "adobe.permission.connections.reason" } },
  salesforce: { network: { key: "salesforce.permission.network.reason" }, secret: { key: "salesforce.permission.secret.reason" }, connections: { key: "salesforce.permission.connections.reason" } },
  hubspot: { network: { key: "hubspot.permission.network.reason" }, secret: { key: "hubspot.permission.secret.reason" }, connections: { key: "hubspot.permission.connections.reason" } },
  intercom: { network: { key: "intercom.permission.network.reason" }, secret: { key: "intercom.permission.secret.reason" }, connections: { key: "intercom.permission.connections.reason" } },
  stripe: { network: { key: "stripe.permission.network.reason" }, secret: { key: "stripe.permission.secret.reason" }, connections: { key: "stripe.permission.connections.reason" } },
  x: { network: { key: "x.permission.network.reason" }, secret: { key: "x.permission.secret.reason" }, connections: { key: "x.permission.connections.reason" } },
  linkedin: { network: { key: "linkedin.permission.network.reason" }, secret: { key: "linkedin.permission.secret.reason" }, connections: { key: "linkedin.permission.connections.reason" } },
  "brave-search": { network: { key: "brave-search.permission.network.reason" }, secret: { key: "brave-search.permission.secret.reason" }, connections: { key: "brave-search.permission.connections.reason" } },
  "deepseek-search": { network: { key: "deepseek-search.permission.network.reason" }, secret: { key: "deepseek-search.permission.secret.reason" }, connections: { key: "deepseek-search.permission.connections.reason" } },
  tavily: { network: { key: "tavily.permission.network.reason" }, secret: { key: "tavily.permission.secret.reason" }, connections: { key: "tavily.permission.connections.reason" } },
};

const CATALOG_SUMMARIES: Readonly<Record<CatalogConnectorId, string>> = {
  "google-calendar": "Events and meetings.",
  outlook: "Mail and calendars.",
  "google-drive": "Drive, Docs, Sheets, and Slides.",
  onedrive: "Files in the selected account’s OneDrive.",
  sharepoint: "Sites and document libraries.",
  dropbox: "Cloud files.",
  box: "Cloud files.",
  notion: "Pages and databases.",
  slack: "Channels and messages.",
  teams: "Messages, channels, and chats.",
  discord: "Servers and channels.",
  feishu: "Messages, documents, and calendars.",
  lark: "Messages and documents from Lark.",
  wechat: "Look up WeCom members and send app messages.",
  zoom: "Meetings and recordings.",
  gitlab: "Repositories, issues, and merge requests.",
  bitbucket: "Repositories and pull requests.",
  vercel: "Deployments and previews.",
  cloudflare: "Zones, Workers, and cache purging.",
  huggingface: "Models, datasets, and READMEs.",
  sentry: "Issues and stack traces.",
  supabase: "Projects and database table schemas.",
  linear: "Issues and comments.",
  jira: "Issues and projects.",
  confluence: "Wikis and pages.",
  asana: "Tasks and comments.",
  clickup: "Tasks and comments.",
  monday: "Boards, items, and updates.",
  airtable: "Tables and records.",
  loom: "Read recordings from a linked site through Atlassian Rovo MCP.",
  figma: "Designs and annotations.",
  canva: "Design details and comments.",
  adobe: "Creative tools.",
  salesforce: "CRM objects and records.",
  hubspot: "Contacts, companies, and deals.",
  intercom: "Customer conversations.",
  stripe: "Payments and customers.",
  x: "Posts and accounts.",
  linkedin: "Professional networking.",
  "brave-search": "Uses Brave’s own web index. Pricing depends on your plan.",
  "deepseek-search": "Search the web with DeepSeek. Current service rates apply.",
  tavily: "Web search for AI. Limits and pricing depend on your Tavily plan.",
};

export function catalogIntegrationManifest(connectorId: string): PluginManifest {
  const spec = getCatalogSpec(connectorId);
  const integrations = catalogIntegrations(connectorId);
  const reasons = PERMISSION_REASONS[spec.id];
  const actions = services.get(connectorId)?.actions;
  return {
    plugin_uuid: catalogPluginUuid(connectorId),
    name: spec.title,
    ...(connectorId === "feishu" ? { name_text: { key: "feishu.directory.name" } } : connectorId === "wechat" ? { name_text: { key: "wechat.directory.name" } } : {}),
    summary: CATALOG_SUMMARIES[spec.id],
    summary_text: typeof spec.summary === "string" ? { literal: spec.summary } : spec.summary,
    publisher: { publisher_id: "io.adeptify" },
    runtime: { scope: "home" },
    entrypoints: [{ deployment: "local", entrypoint: "./index.mjs" }],
    permissions: [
      ...[spec.permission_host, ...(spec.additional_permission_hosts ?? [])].map(host => ({
        permission: `network:${host}`,
        reason: spec.web_search ? `Use ${spec.title} for web search and account checks`
          : actions ? `Read ${spec.title} account data and run external actions with your approval` : `Read ${spec.title} account information`,
        reason_text: reasons.network,
      })),
      {
        permission: `secret:${connectorId}`,
        reason: `Use your securely stored ${spec.title} connection credentials`,
        reason_text: reasons.secret,
      },
      ...(spec.token_label || actions ? [{
        permission: "connections:use",
        reason: spec.web_search ? "Use the account you choose to search the web" : !actions ? "Check the connection status of the account you choose"
          : spec.source_available === false ? "Use the account you choose to run actions you request" : "Use the account you choose to read source updates and run actions you request",
        reason_text: reasons.connections,
      }] : []),
    ],
    artifacts: { produces: [], consumes: [] },
    ui: { contributions: [`settings.integration.${connectorId}`], locales: { default: "zh", available: ["zh", "en", "ja"], text_prefix: connectorId } },
    connection_services: [catalogConnectionService(connectorId)],
    ...(actions ? { actions: actions.map(action => action.definition) } : {}),
    ...(integrations.length > 0 ? { integrations } : {}),
  };
}

export { CATALOG_CONNECTORS, catalogConnectorIds, getCatalogSpec } from "./catalog.js";
export { officialMethodsFor, OFFICIAL_CONNECTOR_METHODS } from "./methods.js";
export { CATALOG_OAUTH_METHODS, catalogOAuthMethod } from "./oauth-methods.js";
export { CatalogLiveError, type CatalogFetch, type CatalogWebResult } from "./http.js";
export { externalDocumentErrors } from "./document-import.js";
export type { ExternalDocumentSource } from "./document-import.js";

// The services that came into the catalog's package (D5-07): GitHub, Gmail with its search scopes, and RSS.
export * from "./services/github/index.js";
export * from "./services/gmail/index.js";
export { GMAIL_DEFAULT_SCOPE, GMAIL_SCOPE_PRESETS, gmailScopeMatchesLabels, normalizeGmailScope, parseGmailScope, type GmailScope } from "./services/gmail/scope.js";
export * from "./services/rss/index.js";
