import { services } from "../../service-actions.js";
import { githubAccountReader } from "../../extension-entry.js";
import { cliMethods } from "../../cli-methods.js";
import { researchSource } from "./research-source.js";
import { providerLocale } from "../../provider-locale.js";
import { connectionGuide, connectionLinks } from "./connection-guide.js";
import type {
  IntegrationProviderPort,
  PluginManifest,
} from "@molis-ai/molis-work-contracts/platform/plugin";
import type { IntegrationBinding } from "@molis-ai/molis-work-contracts/platform/plugin-integrations";
import { definePlugin, pollingSource } from "@molis-ai/molis-work-plugin-sdk";
import { githubAccountPresentation } from "./account-presentation.js";

export { createGithubProvider, githubWhoami, type GithubFetch, type GithubWhoamiResult } from "./provider.js";
export { readResearchLibrary, type ResearchLibraryEntry } from "./research-library.js";

export const githubIntegrationManifest = {
  plugin_uuid: "07f1ab23-3499-4e60-b804-8c6150d9c277",
  name: "GitHub",
  publisher: {
    publisher_id: "io.adeptify",
  },
  runtime: { scope: "home" },
  entrypoints: [{ deployment: "local", entrypoint: "./dist/index.js" }],
  permissions: [
    { permission: "sources:read_repository", reason: "读取你输入的仓库里的文件，包括本机 Git 有权读取的私有仓库", reason_text: { key: "github.repository.read" } },
    { permission: "network:github.com", reason: "读取 GitHub 账号信息与未读通知", reason_text: { key: "github.permission.network.reason" } },
    { permission: "secret:github", reason: "使用已安全保存的 GitHub 连接凭据", reason_text: { key: "github.permission.secret.reason" } },
    { permission: "connections:use", reason: "通过本人选好的 GitHub 账号读取通知" },
  ],
  capabilities: {
    provides: ["connector.driver.github.v1", "signal.adapter.github.v1"],
  },
  artifacts: { produces: [], consumes: [] },
  ui: { contributions: ["settings.integration.github"], locales: { default: "zh", available: ["zh", "en", "ja"], text_prefix: "github" } },
  actions: services.get("github")?.actions.map(action => action.definition),
  connection_services: [{
    guides: connectionGuide,
    service_id: "github",
    additional_scopes: services.get("github")?.additional_scopes,
    scope_upgrade: services.get("github")?.scope_upgrade,
    mark: { svg_path: "assets/marks/github.svg" },
    title: "GitHub",
    group_id: "code",
    summary: { key: "github.connection.summary" },
    auth_kind: "oauth",
    categories: ["source-control", "project-tracker"],
    // R8 catalog data. This service brings in organization work.
    category: "organization",
    project_hints: { git_hosts: ["github.com"], files: [".github/"] },
    card: { purpose: { key: "github.connection.purpose" } },
    // Two ways to sign in, side by side: the web flow for a client of the person's own, and the device flow for the product's (the person
    // types a code on GitHub's page). Both read the account the same way.
    account_reader: {},
    auth: { methods: [...cliMethods("github"), {
      kind: "oauth", grant: "authorization_code", authorize_url: "https://github.com/login/oauth/authorize",
      token_url: "https://github.com/login/oauth/access_token", scopes: ["notifications", "read:user"], pkce: "S256",
      identity: { url: "{service}/user", account_id: [["identity:/id"]], label: ["identity:/login"] },
    }, {
      kind: "oauth", grant: "device", device_authorization_url: "https://github.com/login/device/code",
      token_url: "https://github.com/login/oauth/access_token", scopes: ["notifications", "read:user"], client_secret: "optional", client_auth: "post",
      identity: { url: "{service}/user", account_id: [["identity:/id"]], label: ["identity:/login"] },
    }, { kind: "mcp", endpoint: "https://api.githubcopilot.com/mcp/", auth: "either", registration: "manual" }] },
    capabilities: [
      { label: { key: "github.connection.inbound" }, fulfillment: "live" },
      { label: { key: "common.connector.check-current-account" }, fulfillment: "live" },
    ],
    outbound_note: { key: "github.connection.outbound" },
    setup_links: connectionLinks,
    origins: ["https://api.github.com"],
    request_credential: { token: "bearer", oauth: "bearer" },
    refresh: "host",
  }, {
    service_id: "github-repositories", title: { key: "github.repository.library" }, summary: { key: "github.repository.read" }, group_id: "code",
    auth_kind: "none", auth: { methods: [] }, origins: ["https://github.com"],
    capabilities: [{ label: { key: "github.repository.library" }, fulfillment: "live" }],
  }],
  integrations: [
    { integration_id: "github", kind: "source", service_id: "github" },
    { integration_id: "research-library", kind: "source", service_id: "github-repositories", setup: {
      fields: [
        { key: "repository", label: { key: "github.repository.name" }, default: "molis-ai/research-library" },
        { key: "research_source", label: { key: "github.repository.source" }, pattern: "^[a-z0-9][a-z0-9_-]{0,79}$", default: "twitter-ai-observation" },
      ],
      target: { transport: "git", origin: "https://github.com", repository_field: "repository" },
    } },
  ],
} as const satisfies PluginManifest;

export function createGithubIntegrationPlugin(input: {
  /** The provider for one source's binding; the Host decides where the credential comes from. */
  providerFor(binding: IntegrationBinding): IntegrationProviderPort;
  now?: () => Date;
}) {
  const manifest = githubIntegrationManifest;
  const definition = definePlugin({
    manifest,
    async start(context) {
      return {
        actions: services.get("github")?.actions.map(action => action.handler),
        accounts: { github: githubAccountReader },
        sources: { "research-library": researchSource(manifest), github: pollingSource({
          manifest, now: input.now,
          createProvider(binding) {
            context.requireGrant("network:github.com");
            context.requireGrant("secret:github");
            return input.providerFor(binding);
          },
          presentAccount: (cursor, label) => githubAccountPresentation(cursor, label),
        }) },
      };
    },
  });
  return { ...definition, connectionText: { readLocale: (path: string) => providerLocale("github", path) } };
}
