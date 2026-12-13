/**
 * The catalog's official CLI drivers (D3 A, M11, specs/plugin-specials-demotion): for each service that signs in through its own
 * official command-line client, the fixed commands (sign in, set up, read who is signed in, one real read), the official page that
 * tells a person how to install the client, and how its account is read from what the client prints. The person installs the
 * client; the Host only looks for it on this machine, runs only these fixed commands and names no service: it asks the drivers
 * the built-in integrations register.
 */

import type { CliApiBridge, CliDriver, CliEnvironmentField } from "@molis-ai/molis-work-contracts/platform/integration-drivers";

export type { CliApiBridge, CliDriver, CliEnvironmentField };

const record = (value: unknown): Record<string, unknown> => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};

const graph = (scope: string, resource: string): CliDriver => ({ binary: "pwsh", powershell_module: "Microsoft.Graph.Authentication", install: "https://learn.microsoft.com/powershell/scripting/install/installing-powershell",
  login: ["-NoProfile", "-Command", `Import-Module Microsoft.Graph.Authentication; Connect-MgGraph -Scopes 'User.Read','${scope}' -UseDeviceCode -ContextScope CurrentUser -NoWelcome`],
  identity: ["-NoProfile", "-Command", "Import-Module Microsoft.Graph.Authentication; Connect-MgGraph -ContextScope CurrentUser -NoWelcome; Invoke-MgGraphRequest -Method GET -Uri 'https://graph.microsoft.com/v1.0/me' | ConvertTo-Json -Depth 8"],
  read: ["-NoProfile", "-Command", `Import-Module Microsoft.Graph.Authentication; Connect-MgGraph -ContextScope CurrentUser -NoWelcome; Invoke-MgGraphRequest -Method GET -Uri 'https://graph.microsoft.com/v1.0/${resource}' | ConvertTo-Json -Depth 12`],
  note: { owner: "workbench", key: "workbench.connector-cli.powershell" } });

const FEISHU_REFUSED = { status: 401, body: { code: 99991668, msg: "飞书 CLI 授权或权限不足，请检查连接" } };
const FEISHU_API: CliApiBridge = {
  origin: "https://open.feishu.cn",
  paths: [
    /^\/open-apis\/authen\/v1\/user_info$/u,
    /^\/open-apis\/im\/v1\/chats$/u,
    /^\/open-apis\/wiki\/v2\/spaces\/get_node$/u,
    /^\/open-apis\/docx\/v1\/documents\/[A-Za-z0-9_-]{10,128}$/u,
    /^\/open-apis\/docx\/v1\/documents\/[A-Za-z0-9_-]{10,128}\/raw_content$/u,
  ],
  args(url) {
    const args = ["api", "GET", url.pathname, "--as", "user", "--format", "json"];
    if (url.search) args.push("--params", JSON.stringify(Object.fromEntries(url.searchParams)));
    return args;
  },
  response(output) {
    const result = record(output);
    if (result.ok !== true) return FEISHU_REFUSED;
    const data = record(result.data);
    if (typeof data.code === "number" && data.code !== 0) return FEISHU_REFUSED;
    return { status: 200, body: data.code === 0 ? data : { code: 0, data } };
  },
};

const larkSuite = (brand: "feishu" | "lark"): CliDriver => ({ ...(brand === "feishu" ? { api: FEISHU_API } : {}), setup: ["config", "init", "--brand", brand],
  binary: "lark-cli",
  login: ["auth", "login", "--scope", "contact:user.base:readonly calendar:calendar:readonly calendar:calendar.event:read docx:document:readonly wiki:wiki:readonly im:chat:readonly offline_access"],
  identity: ["auth", "status", "--json", "--verify"], read: ["calendar", "+agenda", "--as", "user"], install: "https://github.com/larksuite/cli", note: { owner: "workbench", key: brand === "feishu" ? "workbench.connector-cli.feishu" : "workbench.connector-cli.lark" }, verify_read: true,
  account(value, refuse) {
    const obj = record(value), user = record(record(obj.identities).user);
    if (obj.brand !== brand || user.available !== true || user.verified !== true || !user.openId || !obj.appId) refuse("CLI 当前应用地区或用户身份不匹配；请配置对应地区应用并完成用户授权");
    return { label: user.userName || user.openId, stable: [obj.brand, obj.appId, user.openId] };
  } });

const appCredentials: readonly CliEnvironmentField[] = [{ name: "CLIENT_ID", label: { owner: "workbench", key: "workbench.connector-cli.app-client-id" }, secret: false }, { name: "CLIENT_SECRET", label: { owner: "workbench", key: "workbench.connector-cli.app-client-secret" }, secret: true }];
const SENTRY = "https://sentry.io";

export const CATALOG_CLI_DRIVERS: Readonly<Record<string, CliDriver>> = Object.freeze({
  github: { binary: "gh", login: ["auth", "login", "--web", "--hostname", "github.com", "--git-protocol", "https", "--skip-ssh-key", "--scopes", "notifications,read:user"], identity: ["api", "user"], read: ["api", "notifications"], install: "https://cli.github.com/" },
  gitlab: { binary: "glab", login: ["auth", "login", "--hostname", "gitlab.com", "--web"], identity: ["api", "user"], read: ["api", "events?per_page=20"], install: "https://docs.gitlab.com/cli/" },
  notion: { binary: "ntn", login: ["login"], identity: ["api", "v1/users/me", "-X", "GET"], read: ["api", "v1/users", "-X", "GET"], install: "https://developers.notion.com/cli/get-started/overview",
    account(value) {
      const data = record(record(value).data ?? value), bot = record(data.bot);
      return { label: bot.workspace_name || data.name || data.id, stable: data.id ? [bot.workspace_id || "", data.id] : undefined };
    } },
  box: { login_environment: appCredentials, binary: "box", login: ["login", "--default-box-app"], identity: ["users:get", "me", "--json"], read: ["folders:items", "0", "--json"], install: "https://developer.box.com/guides/cli/" },
  outlook: graph("Mail.Read", "me/messages?$top=20"), onedrive: graph("Files.Read.All", "me/drive/root/children?$top=20"), sharepoint: graph("Sites.Read.All", "sites?search=*"), teams: graph("Chat.Read", "me/chats?$top=20"),
  feishu: larkSuite("feishu"),
  lark: larkSuite("lark"),
  vercel: { binary: "vercel", login: ["login"], identity: ["whoami"], read: ["project", "ls", "--format=json"], install: "https://vercel.com/docs/cli" },
  cloudflare: { binary: "wrangler", login: ["login", "--scopes", "account:read", "user:read", "zone:read"], identity: ["whoami", "--json"], install: "https://developers.cloudflare.com/workers/wrangler/install-and-update/",
    account(value, refuse) {
      const obj = record(value);
      if (obj.loggedIn !== true) refuse("请先登录 Wrangler");
      const accounts = Array.isArray(obj.accounts) ? obj.accounts.map(record) : [];
      return { label: obj.email || accounts[0]?.name, stable: typeof obj.email === "string" ? obj.email.toLowerCase() : (obj.authType === "Account API Token" && accounts.length === 1 ? accounts[0]?.id : undefined) };
    } },
  huggingface: { environment: { HF_HUB_DISABLE_UPDATE_CHECK: "1" }, version: ["version"], binary: "hf", login: ["auth", "login"], identity: ["auth", "whoami"], install: "https://huggingface.co/docs/huggingface_hub/guides/cli" },
  sentry: { binary: "sentry", login: ["auth", "login", "--read-only", "--url", SENTRY], identity: ["auth", "whoami", "--json", "--fresh"], install: "https://cli.sentry.dev/", note: { owner: "workbench", key: "workbench.connector-cli.sentry" },
    environment: { SENTRY_HOST: SENTRY, SENTRY_URL: SENTRY },
    async complete(obj, run, refuse) {
      if (obj.type !== "org-auth-token") return;
      const organizations = await run(["org", "list", "--json", "--fresh"]);
      const found = Array.isArray(organizations) ? organizations.map(record).find(row => row.slug === obj.organization) : undefined;
      if (!found?.id) refuse("Sentry 未确认组织权限，请检查凭据");
      obj.organization_id = found!.id;
    },
    account(value) {
      const obj = record(value);
      return obj.type === "org-auth-token" ? { label: obj.organization, stable: obj.organization_id ? [SENTRY, obj.organization_id] : undefined }
        : { label: obj.email || obj.username || obj.name, stable: obj.id ? [SENTRY, obj.id] : undefined };
    } },
  supabase: { binary: "supabase", login: ["login"], identity: ["whoami", "--output-format", "json"], read: ["projects", "list", "--output", "json"], install: "https://supabase.com/docs/guides/local-development/cli/getting-started", note: { owner: "workbench", key: "workbench.connector-cli.supabase" } },
  salesforce: { environment: { SF_AUTOUPDATE_DISABLE: "true" }, binary: "sf", login: ["org", "login", "web", "--set-default"], identity: ["api", "request", "rest", "/services/oauth2/userinfo", "--method", "GET", "--json"], read: ["data", "query", "--query", "SELECT Id,Subject,LastModifiedDate FROM Task ORDER BY LastModifiedDate DESC LIMIT 20", "--json"], install: "https://developer.salesforce.com/tools/salesforcecli",
    account(value) {
      const result = record(record(record(value).result).body);
      return { label: result.preferred_username || result.email || result.user_id, stable: result.user_id && result.organization_id ? [result.organization_id, result.user_id] : undefined };
    } },
  stripe: { binary: "stripe", login: ["login"], identity: ["get", "/v1/account"], read: ["get", "/v1/events", "-d", "limit=20"], install: "https://docs.stripe.com/stripe-cli", note: { owner: "workbench", key: "workbench.connector-cli.stripe" } },
  jira: { binary: "acli", login: ["jira", "auth", "login", "--web"], identity: ["jira", "auth", "status"], read: ["jira", "workitem", "search", "--jql", "assignee=currentUser() ORDER BY updated DESC", "--limit", "20", "--json"], install: "https://developer.atlassian.com/cloud/acli/guides/introduction/", verify_read: true,
    account(value) {
      const text = typeof value === "string" ? value : "";
      const site = /^\s*Site:\s*(\S+)\s*$/mu.exec(text)?.[1], email = /^\s*Email:\s*(\S+)\s*$/mu.exec(text)?.[1];
      return { label: email, stable: site && email ? [new URL(site.startsWith("https:") ? site : `https://${site}`).origin, email.toLowerCase()] : undefined };
    } },
  hubspot: { environment: { HUBSPOT_NO_AUTO_UPGRADE: "1" }, binary: "hubspot", login: ["auth", "login"], identity: ["whoami"], read: ["objects", "list", "--type", "contacts", "--format", "json"], install: "https://developers.hubspot.com/docs/developer-tooling/local-development/agent-cli/guide",
    account(value) {
      const text = typeof value === "string" ? value : "";
      const user = /^\s*User:\s*(.+)$/mu.exec(text)?.[1]?.trim(), portal = /^\s*Portal:\s*(\d+)\s*$/mu.exec(text)?.[1];
      return { label: user === "(HUBSPOT_ACCESS_TOKEN)" ? `HubSpot · ${portal}` : user, stable: portal && user ? [portal, user === "(HUBSPOT_ACCESS_TOKEN)" ? "service-key" : user.toLowerCase()] : undefined };
    } },
  x: { login_environment: appCredentials, binary: "xurl", login: ["auth", "oauth2"], identity: ["--auth", "oauth2", "/2/users/me"], read: ["--auth", "oauth2", "/2/users/me"], install: "https://github.com/xdevplatform/xurl", note: { owner: "workbench", key: "workbench.connector-cli.x" } },
} satisfies Record<string, CliDriver>);
