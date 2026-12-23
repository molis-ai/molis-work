import type { IntegrationConnectionGuide, PluginConnectionLink } from "@molis-ai/molis-work-contracts/platform/plugin-integrations";
import type { TextRef } from "@molis-ai/molis-work-contracts/platform/ui";
import type { CatalogConnectorSpec } from "./http.js";

/**
 * What each service stands in for and what in a project points at it (§13.7; automation suggestions §7), as this plugin declares them.
 * Categories use the words skills write in `connector_categories`; hints are matched against a project's Git remotes, files and
 * dependencies. A service with nothing to say is left out.
 */
export const SERVICE_TRAITS: Readonly<Record<string, Pick<CatalogConnectorSpec, "categories" | "project_hints">>> = {
  "google-calendar": { categories: ["calendar"] },
  outlook: { categories: ["email", "calendar"] },
  "google-drive": { categories: ["cloud-storage"] },
  onedrive: { categories: ["cloud-storage"] },
  sharepoint: { categories: ["cloud-storage", "knowledge-base"] },
  dropbox: { categories: ["cloud-storage"], project_hints: { dependencies: ["dropbox"] } },
  box: { categories: ["cloud-storage"] },
  notion: { categories: ["knowledge-base"], project_hints: { dependencies: ["@notionhq/client", "notion-client"] } },
  slack: { categories: ["chat"], project_hints: { dependencies: ["@slack/*", "slack-sdk", "slack-bolt"] } },
  teams: { categories: ["chat"] },
  discord: { categories: ["chat"], project_hints: { dependencies: ["discord.js", "discord.py"] } },
  feishu: { categories: ["chat", "knowledge-base"], project_hints: { dependencies: ["@larksuiteoapi/node-sdk", "lark-oapi"] } },
  lark: { categories: ["chat", "knowledge-base"] },
  wechat: { categories: ["chat"] },
  zoom: { categories: ["meetings"] },
  gitlab: { categories: ["source-control"], project_hints: { git_hosts: ["gitlab.com"], files: [".gitlab-ci.yml"] } },
  bitbucket: { categories: ["source-control"], project_hints: { git_hosts: ["bitbucket.org"], files: ["bitbucket-pipelines.yml"] } },
  vercel: { categories: ["deployment"], project_hints: { files: ["vercel.json", ".vercel/"] } },
  cloudflare: { categories: ["deployment"], project_hints: { files: ["wrangler.toml", "wrangler.jsonc", "wrangler.json"], dependencies: ["wrangler"] } },
  huggingface: { categories: ["ml-models"], project_hints: { dependencies: ["transformers", "huggingface-hub", "@huggingface/*"] } },
  sentry: { categories: ["error-monitoring"], project_hints: { files: ["sentry.properties", ".sentryclirc"], dependencies: ["@sentry/*", "sentry-sdk"] } },
  supabase: { categories: ["database"], project_hints: { files: ["supabase/"], dependencies: ["@supabase/supabase-js", "supabase"] } },
  linear: { categories: ["project-tracker"], project_hints: { dependencies: ["@linear/sdk"] } },
  jira: { categories: ["project-tracker"], project_hints: { dependencies: ["jira-client", "jira.js"] } },
  confluence: { categories: ["knowledge-base"] },
  asana: { categories: ["project-tracker"], project_hints: { dependencies: ["asana"] } },
  clickup: { categories: ["project-tracker"] },
  monday: { categories: ["project-tracker"] },
  airtable: { categories: ["database"], project_hints: { dependencies: ["airtable", "pyairtable"] } },
  loom: { categories: ["meetings"] },
  figma: { categories: ["design"], project_hints: { dependencies: ["@figma/*"] } },
  canva: { categories: ["design"], project_hints: { dependencies: ["@canva/*"] } },
  adobe: { categories: ["design"] },
  salesforce: { categories: ["crm"], project_hints: { files: ["sfdx-project.json"], dependencies: ["jsforce", "simple-salesforce"] } },
  hubspot: { categories: ["crm"], project_hints: { dependencies: ["@hubspot/*", "hubspot-api-client"] } },
  intercom: { categories: ["customer-support"], project_hints: { dependencies: ["intercom-client", "@intercom/*"] } },
  stripe: { categories: ["payments"], project_hints: { dependencies: ["stripe", "@stripe/*"] } },
  x: { categories: ["social"] },
  linkedin: { categories: ["social"] },
};

// Each service owns the label even where several services use the same official address.
const CONNECTOR_SETUP_LINKS: Readonly<Record<string, readonly PluginConnectionLink[]>> = {
  "google-calendar": [{ label: { key: "google-calendar.setup.enable-calendar-api" }, url: "https://console.cloud.google.com/apis/library/calendar-json.googleapis.com" }, { label: { key: "google-calendar.setup.create-oauth-client" }, url: "https://console.cloud.google.com/apis/credentials" }, { label: { key: "google-calendar.setup.get-a-token-in-oauth-playground" }, url: "https://developers.google.com/oauthplayground" }],
  outlook: [{ label: { key: "outlook.setup.get-a-token-in-graph-explorer" }, url: "https://developer.microsoft.com/graph/graph-explorer" }, { label: { key: "outlook.setup.register-azure-app" }, url: "https://portal.azure.com/#view/Microsoft_AAD_RegisteredApps/ApplicationsListBlade" }],
  "google-drive": [{ label: { key: "google-drive.setup.enable-drive-api" }, url: "https://console.cloud.google.com/apis/library/drive.googleapis.com" }, { label: { key: "google-drive.setup.create-oauth-client" }, url: "https://console.cloud.google.com/apis/credentials" }, { label: { key: "google-drive.setup.get-a-token-in-oauth-playground" }, url: "https://developers.google.com/oauthplayground" }],
  onedrive: [{ label: { key: "onedrive.setup.get-a-token-in-graph-explorer" }, url: "https://developer.microsoft.com/graph/graph-explorer" }, { label: { key: "onedrive.setup.register-azure-app" }, url: "https://portal.azure.com/#view/Microsoft_AAD_RegisteredApps/ApplicationsListBlade" }],
  sharepoint: [{ label: { key: "sharepoint.setup.get-a-token-in-graph-explorer" }, url: "https://developer.microsoft.com/graph/graph-explorer" }, { label: { key: "sharepoint.setup.register-azure-app" }, url: "https://portal.azure.com/#view/Microsoft_AAD_RegisteredApps/ApplicationsListBlade" }],
  dropbox: [{ label: { key: "dropbox.setup.open-dropbox-app-console" }, url: "https://www.dropbox.com/developers/apps" }],
  box: [{ label: { key: "box.setup.open-box-developer-console" }, url: "https://app.box.com/developers/console" }],
  notion: [{ label: { key: "notion.setup.create-notion-integration" }, url: "https://www.notion.so/my-integrations" }, { label: { key: "notion.setup.notion-oauth-setup-guide" }, url: "https://developers.notion.com/guides/get-started/authorization" }],
  slack: [{ label: { key: "slack.setup.open-slack-app-dashboard" }, url: "https://api.slack.com/apps" }],
  teams: [{ label: { key: "teams.setup.get-a-token-in-graph-explorer" }, url: "https://developer.microsoft.com/graph/graph-explorer" }, { label: { key: "teams.setup.register-azure-app" }, url: "https://portal.azure.com/#view/Microsoft_AAD_RegisteredApps/ApplicationsListBlade" }],
  discord: [{ label: { key: "discord.setup.open-discord-developer-portal" }, url: "https://discord.com/developers/applications" }],
  feishu: [{ label: { key: "feishu.setup.open-feishu-open-platform" }, url: "https://open.feishu.cn/app" }, { label: { key: "feishu.setup.install-and-configure-the-official-feishu-cli" }, url: "https://github.com/larksuite/cli" }],
  lark: [{ label: { key: "lark.setup.open-lark-open-platform" }, url: "https://open.larksuite.com/app" }],
  wechat: [{ label: { key: "wechat.setup.open-the-wecom-admin-console" }, url: "https://work.weixin.qq.com/wework_admin/frame#apps" }, { label: { key: "wechat.setup.view-wecom-developer-documentation" }, url: "https://developer.work.weixin.qq.com/document/path/90665" }],
  zoom: [{ label: { key: "zoom.setup.open-zoom-app-marketplace" }, url: "https://marketplace.zoom.us/develop/create" }],
  gitlab: [{ label: { key: "gitlab.setup.create-gitlab-personal-access-token" }, url: "https://gitlab.com/-/user_settings/personal_access_tokens" }],
  bitbucket: [{ label: { key: "bitbucket.setup.create-atlassian-api-token" }, url: "https://id.atlassian.com/manage-profile/security/api-tokens" }],
  vercel: [{ label: { key: "vercel.setup.create-vercel-token" }, url: "https://vercel.com/account/tokens" }],
  cloudflare: [{ label: { key: "cloudflare.setup.create-cloudflare-api-token" }, url: "https://dash.cloudflare.com/profile/api-tokens" }],
  huggingface: [{ label: { key: "huggingface.setup.create-hugging-face-access-token" }, url: "https://huggingface.co/settings/tokens" }],
  sentry: [{ label: { key: "sentry.setup.create-sentry-auth-token" }, url: "https://sentry.io/settings/account/api/auth-tokens/" }],
  supabase: [{ label: { key: "supabase.setup.create-supabase-access-token" }, url: "https://supabase.com/dashboard/account/tokens" }],
  linear: [{ label: { key: "linear.setup.open-linear-api-settings" }, url: "https://linear.app/settings/account/security" }],
  jira: [{ label: { key: "jira.setup.create-atlassian-api-token" }, url: "https://id.atlassian.com/manage-profile/security/api-tokens" }, { label: { key: "jira.setup.view-jira-cloud-authentication-guide" }, url: "https://developer.atlassian.com/cloud/jira/platform/basic-auth-for-rest-apis/" }],
  confluence: [{ label: { key: "confluence.setup.create-atlassian-api-token" }, url: "https://id.atlassian.com/manage-profile/security/api-tokens" }, { label: { key: "confluence.setup.view-confluence-authentication-guide" }, url: "https://developer.atlassian.com/cloud/confluence/basic-auth-for-rest-apis/" }],
  asana: [{ label: { key: "asana.setup.create-asana-personal-access-token" }, url: "https://app.asana.com/0/developer-console" }],
  clickup: [{ label: { key: "clickup.setup.open-clickup-apps-settings" }, url: "https://app.clickup.com/settings/apps" }],
  monday: [{ label: { key: "monday.setup.open-monday-developer-dashboard" }, url: "https://monday.com/developers" }, { label: { key: "monday.setup.view-monday-com-authentication-guide" }, url: "https://developer.monday.com/api-reference/docs/authentication" }],
  airtable: [{ label: { key: "airtable.setup.create-airtable-personal-access-token" }, url: "https://airtable.com/create/tokens" }],
  loom: [{ label: { key: "loom.setup.view-loom-api-guide" }, url: "https://support.atlassian.com/loom/docs/does-loom-have-an-open-api/" }],
  figma: [{ label: { key: "figma.setup.open-figma-account-settings" }, url: "https://www.figma.com/settings" }],
  canva: [{ label: { key: "canva.setup.open-canva-developer-platform" }, url: "https://www.canva.com/developers/integrations" }],
  adobe: [{ label: { key: "adobe.setup.open-adobe-developer-console" }, url: "https://developer.adobe.com/console" }],
  salesforce: [{ label: { key: "salesforce.setup.view-salesforce-connected-app-guide" }, url: "https://help.salesforce.com/s/articleView?id=sf.connected_app_create.htm" }],
  hubspot: [{ label: { key: "hubspot.setup.view-hubspot-service-key-setup" }, url: "https://developers.hubspot.com/changelog/service-keys" }],
  intercom: [{ label: { key: "intercom.setup.open-intercom-developer-hub" }, url: "https://app.intercom.com/a/developer-signup" }],
  stripe: [{ label: { key: "stripe.setup.open-stripe-api-keys" }, url: "https://dashboard.stripe.com/apikeys" }],
  x: [{ label: { key: "x.setup.open-x-developer-portal" }, url: "https://developer.x.com/en/portal/dashboard" }],
  linkedin: [{ label: { key: "linkedin.setup.open-linkedin-developer-dashboard" }, url: "https://www.linkedin.com/developers/apps" }],
  "brave-search": [{ label: { key: "brave-search.setup.open-brave-search-api-keys" }, url: "https://api-dashboard.search.brave.com/app/keys" }],
  "deepseek-search": [{ label: { key: "deepseek-search.setup.open-deepseek-api-keys" }, url: "https://platform.deepseek.com/api_keys" }],
  tavily: [{ label: { key: "tavily.setup.open-tavily-api-keys" }, url: "https://app.tavily.com/home" }],
};

export function setupLinksFor(connectorId: string): readonly PluginConnectionLink[] {
  return Object.hasOwn(CONNECTOR_SETUP_LINKS, connectorId) ? CONNECTOR_SETUP_LINKS[connectorId]! : [];
}

const OAUTH_EXT: TextRef = { key: "common.connector.oauth-external" };
const CLI_EXT: TextRef = { key: "common.connector.cli-external" };
const MCP_EXT: TextRef = { key: "common.connector.mcp-external" };
const PASTE_TOKEN: TextRef = { key: "common.connector.paste-token" };
const MS_AGENT_365_URL = "https://learn.microsoft.com/en-us/microsoft-agent-365/tooling-servers-overview";
const MS_OAUTH_URL = "https://learn.microsoft.com/en-us/graph/auth-register-app-v2";
const MS_CLI_URL = "https://learn.microsoft.com/powershell/microsoftgraph/authentication-commands";
const ROVO_MCP_URL = "https://developer.atlassian.com/cloud/rovo-mcp/";
const LARK_CLI_URL = "https://github.com/larksuite/cli";
const LARK_MCP_URL = "https://github.com/larksuite/lark-openapi-mcp";
const GOOGLE_OAUTH_URL = "https://console.cloud.google.com/apis/credentials";

const guide = (
  kind: IntegrationConnectionGuide["kind"],
  key: string,
  url: string,
  extra?: Pick<IntegrationConnectionGuide, "note" | "connected_note"> & { support?: IntegrationConnectionGuide["support"] },
): IntegrationConnectionGuide => ({
  kind,
  support: extra?.support ?? "external",
  ...(extra?.note ? { note: extra.note } : {}),
  ...(extra?.connected_note ? { connected_note: extra.connected_note } : {}),
  links: [{ label: { key }, url }],
});
const oauth = (key: string, url: string, note: TextRef | null = OAUTH_EXT, support: "external" | "in_app" = "external") =>
  guide("oauth", key, url, { support, ...(note ? { note } : {}) });
const cli = (key: string, url: string, note?: TextRef, support: "external" | "in_app" = "external") =>
  guide("cli", key, url, { support, ...(note ? { note } : {}) });
const mcp = (key: string, url: string, extra?: Pick<IntegrationConnectionGuide, "note" | "connected_note">) =>
  guide("mcp", key, url, extra);
const token = (id: string, noteKey?: string, linkIndex = 0): IntegrationConnectionGuide => ({
  kind: "token",
  support: "paste",
  note: noteKey ? { key: noteKey } : PASTE_TOKEN,
  links: [setupLinksFor(id)[linkIndex]!],
});
const microsoftGuides = (id: string, mcpKey: string, mcpNoteKey: string, oauthKey: string, cliKey: string, tokenNoteKey: string) => [
  mcp(mcpKey, MS_AGENT_365_URL, { note: { key: mcpNoteKey }, connected_note: { key: mcpNoteKey } }),
  oauth(oauthKey, MS_OAUTH_URL),
  cli(cliKey, MS_CLI_URL),
  token(id, tokenNoteKey),
];

/** Guide choices of the actual catalog service declarations. Dedicated integration packages own their own choices. */
export const OFFICIAL_CONNECTOR_METHODS: Readonly<Record<string, readonly IntegrationConnectionGuide[]>> = {
  "google-calendar": [
    oauth("google-calendar.guide.oauth-link", GOOGLE_OAUTH_URL),
    token("google-calendar", "google-calendar.guide.token-note", 2),
    mcp("google-calendar.guide.mcp-link", "https://developers.google.com/workspace/calendar/api/guides/configure-mcp-server", { connected_note: { key: "google-calendar.guide.mcp-connected-note" } }),
  ],
  outlook: microsoftGuides("outlook", "outlook.guide.mcp-link", "outlook.guide.mcp-note", "outlook.guide.oauth-link", "outlook.guide.cli-link", "outlook.guide.token-note"),
  "google-drive": [
    oauth("google-drive.guide.oauth-link", GOOGLE_OAUTH_URL),
    token("google-drive", "google-drive.guide.token-note", 2),
    mcp("google-drive.guide.mcp-link", "https://developers.google.com/workspace/drive/api/guides/configure-mcp-server", { connected_note: { key: "google-drive.guide.mcp-connected-note" } }),
  ],
  onedrive: microsoftGuides("onedrive", "onedrive.guide.mcp-link", "onedrive.guide.mcp-note", "onedrive.guide.oauth-link", "onedrive.guide.cli-link", "onedrive.guide.token-note"),
  sharepoint: microsoftGuides("sharepoint", "sharepoint.guide.mcp-link", "sharepoint.guide.mcp-note", "sharepoint.guide.oauth-link", "sharepoint.guide.cli-link", "sharepoint.guide.token-note"),
  dropbox: [
    oauth("dropbox.guide.oauth-link", "https://developers.dropbox.com/oauth-guide"),
    token("dropbox", "dropbox.guide.token-note"),
    mcp("dropbox.guide.mcp-link", "https://help.dropbox.com/integrations/connect-dropbox-mcp-server", { connected_note: { key: "dropbox.guide.mcp-connected-note" } }),
  ],
  box: [
    oauth("box.guide.oauth-link", "https://developer.box.com/guides/authentication/oauth2/"),
    cli("box.guide.cli-link", "https://developer.box.com/guides/cli/", CLI_EXT),
    token("box", "box.guide.token-note"),
    mcp("box.guide.mcp-link", "https://developer.box.com/guides/box-mcp/", { connected_note: { key: "box.guide.mcp-connected-note" } }),
  ],
  notion: [
    oauth("notion.guide.oauth-link", "https://developers.notion.com/guides/get-started/authorization", null, "in_app"),
    cli("notion.guide.cli-link", "https://developers.notion.com/cli/get-started/overview"),
    token("notion", "notion.guide.token-note"),
    mcp("notion.guide.mcp-link", "https://developers.notion.com/guides/mcp/get-started-with-mcp", { connected_note: { key: "notion.guide.mcp-connected-note" } }),
  ],
  slack: [
    oauth("slack.guide.oauth-link", "https://api.slack.com/apps"),
    token("slack", "slack.guide.token-note"),
    mcp("slack.guide.mcp-link", "https://docs.slack.dev/ai/slack-mcp-server/", { connected_note: { key: "slack.guide.mcp-connected-note" } }),
  ],
  teams: microsoftGuides("teams", "teams.guide.mcp-link", "teams.guide.mcp-note", "teams.guide.oauth-link", "teams.guide.cli-link", "teams.guide.token-note"),
  discord: [
    oauth("discord.guide.oauth-link", "https://discord.com/developers/docs/topics/oauth2", null),
    token("discord", "discord.guide.token-note"),
  ],
  feishu: [
    oauth("feishu.guide.oauth-link", "https://open.feishu.cn/document/authentication-management/access-token/get-user-access-token", null),
    cli("feishu.guide.cli-link", LARK_CLI_URL, undefined, "in_app"),
    token("feishu", "feishu.guide.token-note"),
    mcp("feishu.guide.mcp-link", LARK_MCP_URL, { note: MCP_EXT }),
  ],
  lark: [
    oauth("lark.guide.oauth-link", "https://open.larksuite.com/document/server-docs/authentication-management/access-token/get-user-access-token"),
    cli("lark.guide.cli-link", LARK_CLI_URL),
    token("lark", "lark.guide.token-note"),
    mcp("lark.guide.mcp-link", LARK_MCP_URL, { note: MCP_EXT }),
  ],
  wechat: [token("wechat", "wechat.guide.token-note")],
  zoom: [
    oauth("zoom.guide.oauth-link", "https://developers.zoom.us/docs/integrations/oauth/"),
    token("zoom", "zoom.guide.token-note"),
    mcp("zoom.guide.mcp-link", "https://developers.zoom.us/docs/mcp/servers/", { note: MCP_EXT }),
  ],
  gitlab: [
    oauth("gitlab.guide.oauth-link", "https://docs.gitlab.com/integration/oauth_provider/"),
    cli("gitlab.guide.cli-link", "https://docs.gitlab.com/cli/", CLI_EXT),
    token("gitlab", "gitlab.guide.token-note"),
    mcp("gitlab.guide.mcp-link", "https://docs.gitlab.com/user/model_context_protocol/mcp_server/", { connected_note: { key: "gitlab.guide.mcp-connected-note" } }),
  ],
  bitbucket: [
    oauth("bitbucket.guide.oauth-link", "https://developer.atlassian.com/cloud/bitbucket/rest/intro/#authentication"),
    token("bitbucket", "bitbucket.guide.token-note"),
    mcp("bitbucket.guide.mcp-link", ROVO_MCP_URL, { connected_note: { key: "bitbucket.guide.mcp-connected-note" } }),
  ],
  vercel: [
    oauth("vercel.guide.oauth-link", "https://vercel.com/docs/integrations/create-integration/vercel-api-integrations"),
    cli("vercel.guide.cli-link", "https://vercel.com/docs/cli", CLI_EXT),
    token("vercel"),
    mcp("vercel.guide.mcp-link", "https://vercel.com/docs/agent-resources/vercel-mcp", { connected_note: { key: "vercel.guide.mcp-connected-note" } }),
  ],
  cloudflare: [
    oauth("cloudflare.guide.oauth-link", "https://developers.cloudflare.com/fundamentals/oauth/"),
    cli("cloudflare.guide.cli-link", "https://developers.cloudflare.com/workers/wrangler/", CLI_EXT),
    token("cloudflare"),
    mcp("cloudflare.guide.mcp-link", "https://developers.cloudflare.com/agents/model-context-protocol/cloudflare/servers-for-cloudflare/", { note: MCP_EXT }),
  ],
  huggingface: [
    oauth("huggingface.guide.oauth-link", "https://huggingface.co/docs/hub/oauth"),
    cli("huggingface.guide.cli-link", "https://huggingface.co/docs/huggingface_hub/guides/cli", CLI_EXT),
    token("huggingface"),
    mcp("huggingface.guide.mcp-link", "https://huggingface.co/docs/hub/agents-mcp", { note: MCP_EXT }),
  ],
  sentry: [
    cli("sentry.guide.cli-link", "https://cli.sentry.dev/", CLI_EXT),
    oauth("sentry.guide.oauth-link", "https://docs.sentry.io/organization/integrations/integration-platform/"),
    token("sentry"),
    mcp("sentry.guide.mcp-link", "https://github.com/getsentry/sentry-mcp", { note: MCP_EXT }),
  ],
  supabase: [
    oauth("supabase.guide.oauth-link", "https://supabase.com/docs/guides/integrations/build-a-supabase-integration"),
    cli("supabase.guide.cli-link", "https://supabase.com/docs/guides/local-development/cli/getting-started", CLI_EXT),
    token("supabase"),
    mcp("supabase.guide.mcp-link", "https://supabase.com/docs/guides/ai-tools/mcp", { note: MCP_EXT }),
  ],
  linear: [
    oauth("linear.guide.oauth-link", "https://linear.app/developers/oauth-2-0-authentication"),
    token("linear"),
    mcp("linear.guide.mcp-link", "https://linear.app/docs/mcp", { note: MCP_EXT }),
  ],
  jira: [
    cli("jira.guide.cli-link", "https://developer.atlassian.com/cloud/acli/guides/introduction/", CLI_EXT),
    oauth("jira.guide.oauth-link", "https://developer.atlassian.com/cloud/jira/platform/oauth-2-3lo-apps/"),
    token("jira"),
    mcp("jira.guide.mcp-link", ROVO_MCP_URL, { note: MCP_EXT }),
  ],
  confluence: [
    oauth("confluence.guide.oauth-link", "https://developer.atlassian.com/cloud/confluence/oauth-2-3lo-apps/"),
    token("confluence"),
    mcp("confluence.guide.mcp-link", ROVO_MCP_URL, { note: MCP_EXT }),
  ],
  asana: [
    oauth("asana.guide.oauth-link", "https://developers.asana.com/docs/oauth"),
    token("asana"),
    mcp("asana.guide.mcp-link", "https://developers.asana.com/docs/integrating-with-asanas-mcp-server", { connected_note: { key: "asana.guide.mcp-connected-note" } }),
  ],
  clickup: [
    oauth("clickup.guide.oauth-link", "https://developer.clickup.com/docs/authentication"),
    token("clickup"),
    mcp("clickup.guide.mcp-link", "https://developer.clickup.com/docs/connect-an-ai-assistant-to-clickups-mcp-server", { connected_note: { key: "clickup.guide.mcp-connected-note" } }),
  ],
  monday: [
    oauth("monday.guide.oauth-link", "https://developer.monday.com/apps/docs/oauth"),
    token("monday"),
    mcp("monday.guide.mcp-link", "https://developer.monday.com/api-reference/docs/integrate-with-monday-mcp", { note: MCP_EXT }),
  ],
  airtable: [
    oauth("airtable.guide.oauth-link", "https://airtable.com/developers/web/api/oauth-reference"),
    token("airtable"),
    mcp("airtable.guide.mcp-link", "https://support.airtable.com/articles/9897799762-using-the-airtable-mcp-server", { note: MCP_EXT }),
  ],
  loom: [mcp("loom.guide.mcp-link", ROVO_MCP_URL, { note: { key: "loom.guide.mcp-note" }, connected_note: { key: "loom.guide.mcp-note" } })],
  figma: [
    oauth("figma.guide.oauth-link", "https://developers.figma.com/docs/rest-api/authentication/"),
    token("figma"),
    mcp("figma.guide.mcp-link", "https://developers.figma.com/docs/figma-mcp-server/", { note: { key: "figma.guide.mcp-note" }, connected_note: { key: "figma.guide.mcp-note" } }),
  ],
  canva: [
    oauth("canva.guide.oauth-link", "https://www.canva.dev/docs/connect/authentication/"),
    token("canva", "canva.guide.token-note"),
    mcp("canva.guide.mcp-link", "https://www.canva.dev/docs/apps/mcp/", { note: MCP_EXT }),
  ],
  adobe: [
    oauth("adobe.guide.oauth-link", "https://developer.adobe.com/developer-console/docs/guides/authentication/UserAuthentication/"),
    token("adobe", "adobe.guide.token-note"),
  ],
  salesforce: [
    oauth("salesforce.guide.oauth-link", "https://help.salesforce.com/s/articleView?id=sf.remoteaccess_oauth_flows.htm"),
    cli("salesforce.guide.cli-link", "https://developer.salesforce.com/docs/platform/salesforce-cli-reference/guide/cli_reference_org_login_web.html"),
    token("salesforce", "salesforce.guide.token-note"),
    mcp("salesforce.guide.mcp-link", "https://developer.salesforce.com/docs/platform/hosted-mcp-servers/guide/hosted-mcp-servers-overview.html", { connected_note: { key: "salesforce.guide.mcp-connected-note" } }),
  ],
  hubspot: [
    cli("hubspot.guide.cli-link", "https://developers.hubspot.com/docs/developer-tooling/local-development/agent-cli/guide", CLI_EXT),
    oauth("hubspot.guide.oauth-link", "https://developers.hubspot.com/docs/apps/developer-platform/build-apps/authentication/oauth"),
    token("hubspot", "hubspot.guide.token-note"),
    mcp("hubspot.guide.mcp-link", "https://developers.hubspot.com/ai-tools/mcp", { note: MCP_EXT }),
  ],
  intercom: [
    oauth("intercom.guide.oauth-link", "https://developers.intercom.com/docs/build-an-integration/learn-more/authentication/setting-up-oauth"),
    token("intercom", "intercom.guide.token-note"),
    mcp("intercom.guide.mcp-link", "https://developers.intercom.com/docs/guides/mcp", { connected_note: { key: "intercom.guide.mcp-connected-note" } }),
  ],
  stripe: [
    oauth("stripe.guide.oauth-link", "https://docs.stripe.com/connect/oauth-reference"),
    cli("stripe.guide.cli-link", "https://docs.stripe.com/stripe-cli", CLI_EXT),
    token("stripe", "stripe.guide.token-note"),
    mcp("stripe.guide.mcp-link", "https://docs.stripe.com/mcp", { note: MCP_EXT }),
  ],
  x: [
    mcp("x.guide.mcp-link", "https://github.com/xdevplatform/xurl", { note: MCP_EXT }),
    cli("x.guide.cli-link", "https://github.com/xdevplatform/xurl", CLI_EXT),
    oauth("x.guide.oauth-link", "https://docs.x.com/fundamentals/authentication/oauth-2-0/authorization-code", null),
    token("x", "x.guide.token-note"),
  ],
  linkedin: [
    oauth("linkedin.guide.oauth-link", "https://learn.microsoft.com/en-us/linkedin/shared/authentication/authorization-code-flow"),
    token("linkedin", "linkedin.guide.token-note"),
  ],
  "brave-search": [token("brave-search")],
  "deepseek-search": [token("deepseek-search")],
  tavily: [token("tavily")],
};

export function officialMethodsFor(connectorId: string): readonly IntegrationConnectionGuide[] {
  return Object.hasOwn(OFFICIAL_CONNECTOR_METHODS, connectorId) ? OFFICIAL_CONNECTOR_METHODS[connectorId]! : [];
}
