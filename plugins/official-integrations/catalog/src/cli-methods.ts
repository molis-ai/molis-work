import type { PluginCliMethodDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin-integrations";

type Commands = Omit<PluginCliMethodDeclaration, "kind" | "version"> & { version?: readonly string[] };

const user: Commands["account"] = [{
  label: ["/login", "/username", "/email", "/name", "/id"],
  stable: [{ from: ["/id", "/user_id", "/login", "/username", "/email"] }],
}];
const name = ["line:username", "line:user", "line:email", "line:logged in as", "line:"];
const textUser: Commands["account"] = [{ label: name, stable: [{ from: name }] }];

const graph = (note: { key: string }, scope: string, resource: string): Commands => ({
  account: [{ label: ["/displayName", "/userPrincipalName", "/name", "/id"], stable: [{ from: ["/id"] }] }],
  binary: "pwsh", powershell_module: "Microsoft.Graph.Authentication", install: "https://learn.microsoft.com/powershell/scripting/install/installing-powershell",
  version: ["-NoProfile", "-NonInteractive", "-Command",
    "if (-not (Get-Module -ListAvailable -Name 'Microsoft.Graph.Authentication')) { exit 3 }; Import-Module 'Microsoft.Graph.Authentication' -ErrorAction Stop; (Get-Module 'Microsoft.Graph.Authentication').Version.ToString()"],
  login: ["-NoProfile", "-Command", `Import-Module Microsoft.Graph.Authentication; Connect-MgGraph -Scopes 'User.Read','${scope}' -UseDeviceCode -ContextScope CurrentUser -NoWelcome`],
  identity: ["-NoProfile", "-Command", "Import-Module Microsoft.Graph.Authentication; Connect-MgGraph -ContextScope CurrentUser -NoWelcome; Invoke-MgGraphRequest -Method GET -Uri 'https://graph.microsoft.com/v1.0/me' | ConvertTo-Json -Depth 8"],
  read: ["-NoProfile", "-Command", `Import-Module Microsoft.Graph.Authentication; Connect-MgGraph -ContextScope CurrentUser -NoWelcome; Invoke-MgGraphRequest -Method GET -Uri 'https://graph.microsoft.com/v1.0/${resource}' | ConvertTo-Json -Depth 12`],
  note });

const FEISHU_API: Commands["api"] = {
  origin: "https://open.feishu.cn",
  paths: [
    "/open-apis/authen/v1/user_info",
    "/open-apis/im/v1/chats",
    "/open-apis/wiki/v2/spaces/get_node",
    "/open-apis/docx/v1/documents/[A-Za-z0-9_-]{10,100}",
    "/open-apis/docx/v1/documents/[A-Za-z0-9_-]{10,100}/raw_content",
  ],
  args: ["api", "GET", "{path}", "--as", "user", "--format", "json"],
  params: "--params",
};

const larkSuite = (brand: "feishu" | "lark"): Commands => ({ ...(brand === "feishu" ? { api: FEISHU_API } : {}), setup: ["config", "init", "--brand", brand],
  account: [{ when: { "/brand": brand, "/identities/user/available": true, "/identities/user/verified": true },
    label: ["/identities/user/userName", "/identities/user/openId"],
    stable: [{ from: ["/brand"] }, { from: ["/appId"] }, { from: ["/identities/user/openId"] }] }],
  binary: "lark-cli",
  login: ["auth", "login", "--scope", "contact:user.base:readonly calendar:calendar:readonly calendar:calendar.event:read docx:document:readonly wiki:wiki:readonly im:chat:readonly offline_access"],
  identity: ["auth", "status", "--json", "--verify"], read: ["calendar", "+agenda", "--as", "user"], install: "https://github.com/larksuite/cli", note: brand === "feishu" ? { key: "feishu.cli.note" } : { key: "lark.cli.note" }, verify_read: true,
});

const appCredentials = (id: { key: string }, secret: { key: string }) => [{ name: "CLIENT_ID", label: id, secret: false }, { name: "CLIENT_SECRET", label: secret, secret: true }];
const SENTRY = "https://sentry.io";

const commands: Readonly<Record<string, Commands>> = {
  github: { account: user, binary: "gh", login: ["auth", "login", "--web", "--hostname", "github.com", "--git-protocol", "https", "--skip-ssh-key", "--scopes", "notifications,read:user"], identity: ["api", "user"], read: ["api", "notifications"], install: "https://cli.github.com/" },
  gitlab: { account: user, binary: "glab", login: ["auth", "login", "--hostname", "gitlab.com", "--web"], identity: ["api", "user"], read: ["api", "events?per_page=20"], install: "https://docs.gitlab.com/cli/" },
  notion: { account: [{ label: ["/bot/workspace_name", "/name", "/id"], stable: [{ from: ["/bot/workspace_id"], optional: true }, { from: ["/id"] }] }],
    binary: "ntn", login: ["login"], identity: ["api", "v1/users/me", "-X", "GET"], read: ["api", "v1/users", "-X", "GET"], install: "https://developers.notion.com/cli/get-started/overview" },
  box: { account: user, login_environment: appCredentials({ key: "box.cli.app-client-id" }, { key: "box.cli.app-client-secret" }), binary: "box", login: ["login", "--default-box-app"], identity: ["users:get", "me", "--json"], read: ["folders:items", "0", "--json"], install: "https://developer.box.com/guides/cli/" },
  outlook: graph({ key: "outlook.cli.powershell" }, "Mail.Read", "me/messages?$top=20"), onedrive: graph({ key: "onedrive.cli.powershell" }, "Files.Read.All", "me/drive/root/children?$top=20"), sharepoint: graph({ key: "sharepoint.cli.powershell" }, "Sites.Read.All", "sites?search=*"), teams: graph({ key: "teams.cli.powershell" }, "Chat.Read", "me/chats?$top=20"),
  feishu: larkSuite("feishu"),
  lark: larkSuite("lark"),
  vercel: { account: textUser, binary: "vercel", login: ["login"], identity: ["whoami"], read: ["project", "ls", "--format=json"], install: "https://vercel.com/docs/cli" },
  cloudflare: { account: [
    { when: { "/loggedIn": true, "/authType": "Account API Token", "/accounts/length": 1 }, label: ["/accounts/0/name"], stable: [{ from: ["/accounts/0/id"] }] },
    { when: { "/loggedIn": true }, label: ["/email"], stable: [{ from: ["/email"], format: "lowercase" }] },
  ], binary: "wrangler", login: ["login", "--scopes", "account:read", "user:read", "zone:read"], identity: ["whoami", "--json"], install: "https://developers.cloudflare.com/workers/wrangler/install-and-update/" },
  huggingface: { account: textUser, environment: { HF_HUB_DISABLE_UPDATE_CHECK: "1" }, version: ["version"], binary: "hf", login: ["auth", "login"], identity: ["auth", "whoami"], install: "https://huggingface.co/docs/huggingface_hub/guides/cli" },
  sentry: { binary: "sentry", login: ["auth", "login", "--read-only", "--url", SENTRY], identity: ["auth", "whoami", "--json", "--fresh"], install: "https://cli.sentry.dev/", note: { key: "sentry.cli.note" },
    environment: { SENTRY_HOST: SENTRY, SENTRY_URL: SENTRY },
    account: [
      { when: { "/type": "org-auth-token" }, label: ["/organization"], stable: [],
        follow_up: { args: ["org", "list", "--json", "--fresh"], match: "/slug", id: "/id" } },
      { label: ["/email", "/username", "/name"], stable: [{ from: ["/id"] }] },
    ] },
  supabase: { account: user, binary: "supabase", login: ["login"], identity: ["whoami", "--output-format", "json"], read: ["projects", "list", "--output", "json"], install: "https://supabase.com/docs/guides/local-development/cli/getting-started", note: { key: "supabase.cli.note" } },
  salesforce: { account: [{ label: ["/result/body/preferred_username", "/result/body/email", "/result/body/user_id"],
    stable: [{ from: ["/result/body/organization_id"] }, { from: ["/result/body/user_id"] }] }],
    environment: { SF_AUTOUPDATE_DISABLE: "true" }, binary: "sf", login: ["org", "login", "web", "--set-default"], identity: ["api", "request", "rest", "/services/oauth2/userinfo", "--method", "GET", "--json"], read: ["data", "query", "--query", "SELECT Id,Subject,LastModifiedDate FROM Task ORDER BY LastModifiedDate DESC LIMIT 20", "--json"], install: "https://developer.salesforce.com/tools/salesforcecli" },
  stripe: { account: user, binary: "stripe", login: ["login"], identity: ["get", "/v1/account"], read: ["get", "/v1/events", "-d", "limit=20"], install: "https://docs.stripe.com/stripe-cli", note: { key: "stripe.cli.note" } },
  jira: { account: [{ label: ["line:Email"], stable: [{ from: ["line:Site"], format: "origin" }, { from: ["line:Email"], format: "lowercase" }] }],
    binary: "acli", login: ["jira", "auth", "login", "--web"], identity: ["jira", "auth", "status"], read: ["jira", "workitem", "search", "--jql", "assignee=currentUser() ORDER BY updated DESC", "--limit", "20", "--json"], install: "https://developer.atlassian.com/cloud/acli/guides/introduction/", verify_read: true },
  hubspot: { account: [
    { when: { "line:User": "(HUBSPOT_ACCESS_TOKEN)" }, label: ["line:Portal"], stable: [{ from: ["line:Portal"], format: "digits" }] },
    { label: ["line:User"], stable: [{ from: ["line:Portal"], format: "digits" }, { from: ["line:User"], format: "lowercase" }] },
  ], environment: { HUBSPOT_NO_AUTO_UPGRADE: "1" }, binary: "hubspot", login: ["auth", "login"], identity: ["whoami"], read: ["objects", "list", "--type", "contacts", "--format", "json"], install: "https://developers.hubspot.com/docs/developer-tooling/local-development/agent-cli/guide" },
  x: { account: [{ label: ["/data/username", "/data/name", "/data/id"], stable: [{ from: ["/data/id"] }] }],
    login_environment: appCredentials({ key: "x.cli.app-client-id" }, { key: "x.cli.app-client-secret" }), binary: "xurl", login: ["auth", "oauth2"], identity: ["--auth", "oauth2", "/2/users/me"], read: ["--auth", "oauth2", "/2/users/me"], install: "https://github.com/xdevplatform/xurl", note: { key: "x.cli.note" } },
};

export function cliMethods(id: string): PluginCliMethodDeclaration[] {
  const spec = commands[id];
  return spec ? [{ kind: "cli", version: ["--version"], ...spec }] : [];
}
