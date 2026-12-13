import type {
  ConnectorRequestCredential,
  ConnectorRequestTenant,
  IntegrationSourceReadMethod,
  PluginConnectionServiceDeclaration,
} from "@molis-ai/molis-work-contracts/platform/plugin-integrations";

export type CatalogServiceRequestProfile = Pick<
  PluginConnectionServiceDeclaration,
  "origins" | "account_origins" | "tenant" | "parameter_headers" | "request_credential" | "refresh"
>;

const BEARER: { readonly token: ConnectorRequestCredential; readonly oauth: ConnectorRequestCredential } = {
  token: "bearer",
  oauth: "bearer",
};

/** Where an Atlassian OAuth token is sent for a site (`ConnectorRequestTenant.gateway`). */
export const ATLASSIAN_GATEWAY: NonNullable<ConnectorRequestTenant["gateway"]> = { origin: "https://api.atlassian.com", path: "/ex/{service}/{cloud_id}" };

const ATLASSIAN_SITE: ConnectorRequestTenant = {
  domain: "atlassian.net",
  site_keys: ["site_url", "site"],
  gateway: ATLASSIAN_GATEWAY,
};

const bearerHost = (
  origins: readonly string[],
  account_origins?: readonly string[],
): CatalogServiceRequestProfile => ({
  origins,
  ...(account_origins ? { account_origins } : {}),
  request_credential: BEARER,
  refresh: "host",
});

/**
 * Per-service Manifest request profiles declared by each catalog integration (C-04, S-69, S-95).
 * Replaces the former closed platform `CONNECTOR_REQUEST_SERVICES` / `CONNECTOR_ACCOUNT_ORIGINS` tables.
 */
export const CATALOG_SERVICE_REQUEST_PROFILES: Readonly<Record<string, CatalogServiceRequestProfile>> = {
  "brave-search": { origins: ["https://api.search.brave.com"], request_credential: { token: { header: "x-subscription-token" } } },
  "deepseek-search": bearerHost(["https://api.deepseek.com"]),
  tavily: bearerHost(["https://api.tavily.com"]),
  "google-calendar": bearerHost(["https://www.googleapis.com"], ["https://openidconnect.googleapis.com"]),
  "google-drive": bearerHost(["https://www.googleapis.com"], ["https://openidconnect.googleapis.com"]),
  outlook: bearerHost(["https://graph.microsoft.com"]),
  onedrive: bearerHost(["https://graph.microsoft.com"]),
  sharepoint: bearerHost(["https://graph.microsoft.com"]),
  teams: bearerHost(["https://graph.microsoft.com"]),
  dropbox: { ...bearerHost(["https://api.dropboxapi.com", "https://content.dropboxapi.com"]), parameter_headers: ["Dropbox-API-Arg"] },
  box: bearerHost(["https://api.box.com", "https://upload.box.com", "https://dl.boxcloud.com"]),
  notion: bearerHost(["https://api.notion.com"]),
  slack: bearerHost(["https://slack.com"]),
  zoom: bearerHost(["https://api.zoom.us"]),
  vercel: bearerHost(["https://api.vercel.com"]),
  cloudflare: bearerHost(["https://api.cloudflare.com", "https://dash.cloudflare.com"]),
  huggingface: bearerHost(["https://huggingface.co"]),
  sentry: bearerHost(["https://sentry.io"]),
  supabase: bearerHost(["https://api.supabase.com"]),
  asana: bearerHost(["https://app.asana.com"]),
  airtable: bearerHost(["https://api.airtable.com"]),
  canva: bearerHost(["https://api.canva.com"]),
  hubspot: bearerHost(["https://api.hubapi.com"]),
  intercom: bearerHost(["https://api.intercom.io"]),
  stripe: bearerHost(["https://api.stripe.com"]),
  x: bearerHost(["https://api.x.com"]),
  linkedin: bearerHost(["https://api.linkedin.com"]),
  salesforce: {
    tenant: { domain: "salesforce.com", site_keys: ["instance"] },
    request_credential: BEARER,
    refresh: "host",
  },
  jira: {
    tenant: ATLASSIAN_SITE,
    account_origins: ["https://api.atlassian.com"],
    request_credential: { token: "basic", oauth: "bearer" },
    refresh: "host",
  },
  confluence: {
    tenant: ATLASSIAN_SITE,
    account_origins: ["https://api.atlassian.com"],
    request_credential: { token: "basic", oauth: "bearer" },
    refresh: "host",
  },
  discord: {
    origins: ["https://discord.com"],
    request_credential: { token: "bot", oauth: "bearer" },
    refresh: "host",
  },
  gitlab: {
    origins: ["https://gitlab.com"],
    request_credential: { token: { header: "private-token" }, oauth: "bearer" },
    refresh: "host",
  },
  figma: {
    origins: ["https://api.figma.com"],
    request_credential: { token: { header: "x-figma-token" }, oauth: "bearer" },
    refresh: "host",
  },
  linear: {
    origins: ["https://api.linear.app"],
    request_credential: { token: "bare", oauth: "bearer" },
    refresh: "host",
  },
  clickup: {
    origins: ["https://api.clickup.com"],
    request_credential: { token: "bare", oauth: "bearer" },
    refresh: "host",
  },
  monday: {
    origins: ["https://api.monday.com"],
    request_credential: { token: "bare", oauth: "bare" },
    refresh: "host",
  },
  feishu: { origins: ["https://open.feishu.cn"], request_credential: BEARER },
  lark: { origins: ["https://open.larksuite.com"], request_credential: BEARER },
  wechat: { origins: ["https://qyapi.weixin.qq.com"], request_credential: { token: "bearer" } },
  bitbucket: { origins: ["https://api.bitbucket.org"], request_credential: { token: "basic", oauth: "bearer" }, refresh: "host" },
  adobe: { account_origins: ["https://ims-na1.adobelogin.com"] },
};

/** Catalog source integrations whose read-only query API requires HTTP POST (GraphQL / RPC search). */
export const CATALOG_SOURCE_READ_METHODS: Readonly<Record<string, readonly IntegrationSourceReadMethod[]>> = {
  dropbox: ["GET", "HEAD", "POST"],
  notion: ["GET", "HEAD", "POST"],
  linear: ["GET", "HEAD", "POST"],
  monday: ["GET", "HEAD", "POST"],
};
