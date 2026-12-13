import { githubAccountReader } from "../../extension-entry.js";
import { cliMethods } from "../../cli-methods.js";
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
    { permission: "network:github.com", reason: "读取 GitHub 账号信息与未读通知", reason_text: { key: "github.permission.network.reason" } },
    { permission: "secret:github", reason: "使用已安全保存的 GitHub 连接凭据", reason_text: { key: "github.permission.secret.reason" } },
    { permission: "connections:use", reason: "通过本人选好的 GitHub 账号读取通知" },
  ],
  capabilities: {
    provides: ["connector.driver.github.v1", "signal.adapter.github.v1"],
  },
  artifacts: { produces: [], consumes: [] },
  ui: { contributions: ["settings.integration.github"], locales: { default: "zh", available: ["zh", "en", "ja"], text_prefix: "github" } },
  connection_services: [{
    guides: connectionGuide,
    service_id: "github",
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
  }],
  integrations: [{ integration_id: "github", kind: "source", service_id: "github" }],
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
        accounts: { github: githubAccountReader },
        sources: { github: pollingSource({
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
