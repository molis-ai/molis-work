import { accountFetch, pluginDefinition } from "../../account-fetch.js";
import { cliMethods } from "../../cli-methods.js";
import githubActions from "./actions.js";
import { githubAccountPresentation, githubConnectionGuide, githubConnectionLinks, githubWhoami } from "./provider.js";
import { researchSource } from "./research-library.js";
import { createGithubThings, thingReads, THINGS } from "./things.js";
import type {
  IntegrationProviderPort,
  PluginAccountReader,
  PluginDefinition,
  PluginManifest,
} from "@molis-ai/molis-work-contracts/platform/plugin";
import type { IntegrationBinding } from "@molis-ai/molis-work-contracts/platform/plugin-integrations";
import { pollingSource } from "@molis-ai/molis-work-plugin-sdk";

export { createGithubProvider, githubWhoami, type GithubFetch, type GithubWhoamiResult } from "./provider.js";
export { readResearchLibrary, type ResearchLibraryEntry } from "./research-library.js";

export const githubIntegrationManifest = {
  plugin_uuid: "07f1ab23-3499-4e60-b804-8c6150d9c277",
  name: "GitHub",
  summary: "Use your GitHub account to read unread notifications, browse repositories, and work with pull requests.",
  summary_text: { key: "github.connection.summary" },
  publisher: {
    publisher_id: "io.adeptify",
  },
  runtime: { scope: "home" },
  entrypoints: [{ deployment: "local", entrypoint: "./index.mjs" }],
  permissions: [
    { permission: "sources:read_repository", reason: "Read files in repositories you enter, including private repositories accessible to your local Git", reason_text: { key: "github.repository.read" } },
    { permission: "network:github.com", reason: "Read GitHub notifications, repository files, issues, and pull requests. With your approval, manage issues and pull requests, comment, review, merge, or rerun checks", reason_text: { key: "github.permission.network.reason" } },
    { permission: "secret:github", reason: "Use your securely stored GitHub connection credentials", reason_text: { key: "github.permission.secret.reason" } },
    { permission: "connections:use", reason: "Use the account you choose to read source updates and run actions you request", reason_text: { key: "github.permission.connections.reason" } },
  ],
  artifacts: { produces: [], consumes: [] },
  ui: { contributions: ["settings.integration.github"], locales: { default: "zh", available: ["zh", "en", "ja"], text_prefix: "github" } },
  actions: githubActions.actions.map(action => action.definition),
  connection_services: [{
    guides: githubConnectionGuide,
    service_id: "github",
    additional_scopes: githubActions.additional_scopes,
    scope_upgrade: githubActions.scope_upgrade,
    mark: { svg_path: "assets/marks/github.svg" },
    title: "GitHub",
    group_id: "code",
    summary: { key: "github.connection.summary" },
    auth_kind: "oauth",
    categories: ["source-control", "project-tracker"],
    // R8 catalog data. This service brings in organization work.
    category: "organization",
    project_hints: { git_hosts: ["github.com"], files: [".github/"] },
    card: { purpose: { key: "github.connection.purpose" }, does: { things: { key: "github.does.things" }, writes: { key: "github.does.writes" }, watches: { key: "github.does.watches" } } },
    // Two ways to sign in, side by side: the web flow for a client of the person's own, and the device flow for the product's (the person
    // types a code on GitHub's page). Both read the account the same way.
    account_reader: {},
    auth: { methods: [...cliMethods("github"), {
      kind: "oauth", grant: "authorization_code", authorize_url: "https://github.com/login/oauth/authorize",
      token_url: "https://github.com/login/oauth/access_token", scopes: ["notifications", "read:user"], pkce: "S256",
      note: { key: "github.oauth.note" },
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
    setup_links: githubConnectionLinks,
    origins: ["https://api.github.com"],
    request_credential: { token: "bearer", oauth: "bearer" },
    refresh: "host",
  }, {
    service_id: "github-repositories", title: { key: "github.repository.library" }, summary: { key: "github.repository.read" }, group_id: "code",
    auth_kind: "none", auth: { methods: [] }, origins: ["https://github.com"],
    capabilities: [{ label: { key: "github.repository.library" }, fulfillment: "live" }],
  }],
  integrations: [
    { integration_id: "github", kind: "source", service_id: "github", title: { key: "github.source.endpoint" }, messages: [{ kind: "github_notification" }] },
    { integration_id: "github-things", kind: "source", service_id: "github", only_messages: true, messages: THINGS, read_methods: ["GET", "HEAD", "POST"], read_posts: thingReads },
    { integration_id: "research-library", kind: "source", service_id: "github-repositories", setup: {
      fields: [
        { key: "repository", label: { key: "github.repository.name" }, default: "molis-ai/research-library" },
        { key: "research_source", label: { key: "github.repository.source" }, pattern: "^[a-z0-9][a-z0-9_-]{0,79}$", default: "twitter-ai-observation" },
      ],
      target: { transport: "git", origin: "https://github.com", repository_field: "repository" },
    } },
  ],
} as const satisfies PluginManifest;

const githubAccountReader: PluginAccountReader = {
  identity: control => githubWhoami({ token: "host-account", fetchImpl: accountFetch(control) }),
};

export function createGithubIntegrationPlugin(input: {
  providerFor(binding: IntegrationBinding): IntegrationProviderPort;
  now?: () => Date;
}): PluginDefinition {
  const manifest = githubIntegrationManifest;
  return pluginDefinition({
    manifest,
    async start(context) {
      return {
        actions: githubActions.actions.map(action => action.handler),
        accounts: { github: githubAccountReader },
        sources: { "research-library": researchSource(manifest), github: pollingSource({
          manifest, now: input.now,
          createProvider(binding) {
            context.requireGrant("network:github.com");
            context.requireGrant("secret:github");
            return input.providerFor(binding);
          },
          presentAccount: (cursor, label) => githubAccountPresentation(cursor, label),
        }), "github-things": pollingSource({ manifest, now: input.now, createProvider(binding) { context.requireGrant("network:github.com"); context.requireGrant("secret:github"); return createGithubThings(binding.config); } }) },
      };
    },
  });
}
