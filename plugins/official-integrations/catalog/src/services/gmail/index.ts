import { accountFetch, pluginDefinition } from "../../account-fetch.js";
import gmailActions from "./actions.js";
import { gmailHealthResponse } from "./provider.js";
import { GMAIL_HOST, GMAIL_THREAD, gmailRecentMail, PROFILE_PATH } from "./provider-sync.js";
import type {
  IntegrationProviderPort,
  PluginAccountReader,
  PluginDefinition,
  PluginManifest,
} from "@molis-ai/molis-work-contracts/platform/plugin";
import type { IntegrationBinding, SourcePresentation } from "@molis-ai/molis-work-contracts/platform/plugin-integrations";
import { pollingSource } from "@molis-ai/molis-work-plugin-sdk";
import {
  classifyGmailHttpBoundaryFailure, gmailAccountPresentation, gmailConnectionGuide, gmailConnectionLinks,
  GMAIL_SCOPE_PRESETS, gmailSays,
} from "./scope.js";

export const gmailSourcePresentation = (): SourcePresentation => ({ scope_options: GMAIL_SCOPE_PRESETS.map(({ value, label_key }) => ({ value, label: gmailSays(label_key) })) });

export {
  classifyGmailForbiddenPayload,
  createGmailProvider,
  type GmailFetch,
  type GmailForbiddenDisposition,
  type GmailUsableTokenResult,
} from "./provider.js";

export const gmailIntegrationManifest = {
  plugin_uuid: "141b6974-4801-4c93-a485-4b4349aa2342",
  name: "Gmail",
  summary: "Connect your account on this computer. Feed reads your email without changing it.",
  summary_text: { key: "gmail.connection.summary" },
  publisher: { publisher_id: "io.adeptify" },
  source_presentations: ["gmail-scope"],
  runtime: { scope: "home" },
  entrypoints: [{ deployment: "local", entrypoint: "./index.mjs" }],
  permissions: [
    { permission: "network:googleapis.com", reason: "Read Gmail messages and, with your approval, save drafts, send, and reply", reason_text: { key: "gmail.permission.network.reason" } },
    { permission: "secret:gmail", reason: "Use your Gmail connection credentials stored separately per account", reason_text: { key: "gmail.permission.secret.reason" } },
    { permission: "connections:use", reason: "Use the account you choose to read source updates and run actions you request", reason_text: { key: "gmail.permission.connections.reason" } },
  ],
  artifacts: { produces: [], consumes: [] },
  ui: { contributions: ["settings.integration.gmail"], locales: { default: "zh", available: ["zh", "en", "ja"], text_prefix: "gmail" } },
  actions: gmailActions.actions.map(action => action.definition),
  connection_services: [{
    guides: gmailConnectionGuide,
    service_id: "gmail",
    additional_scopes: gmailActions.additional_scopes,
    scope_upgrade: gmailActions.scope_upgrade,
    account_reader: {},
    mark: { svg_path: "assets/marks/gmail.svg" },
    title: "Gmail",
    group_id: "mail",
    summary: { key: "gmail.connection.summary" },
    auth_kind: "oauth",
    categories: ["email"],
    tells_of: ["feed:read"],
    // R8 catalog data. This service brings in organization work.
    category: "organization",
    card: { purpose: { key: "gmail.connection.purpose" }, provider: "Google", does: { things: { key: "gmail.does.things" }, writes: { key: "gmail.does.writes" }, watches: { key: "gmail.does.watches" } } },
    auth: { methods: [{
      kind: "oauth", grant: "authorization_code", authorize_url: "https://accounts.google.com/o/oauth2/v2/auth",
      callback: { path: "/api/feed/connectors/gmail/oauth/callback", project: true },
      token_url: "https://oauth2.googleapis.com/token", scopes: ["openid", "email", "https://www.googleapis.com/auth/gmail.readonly"], pkce: "S256",
      parameters: { access_type: "offline", prompt: "consent" },
      note: { key: "gmail.oauth.note" },
      identity: { url: "{account}/v1/userinfo", account_id: [["identity:/sub"]], label: ["identity:/email", "identity:/name", "identity:/sub"] },
    }, { kind: "mcp", endpoint: "https://gmailmcp.googleapis.com/mcp/v1", auth: "either", registration: "manual" }] },
    capabilities: [
      { label: { key: "gmail.connection.inbound" }, fulfillment: "live" },
      { label: { key: "gmail.connection.send-mail" }, fulfillment: "live" },
    ],
    outbound_note: { key: "gmail.connection.outbound" },
    setup_links: gmailConnectionLinks,
    origins: ["https://gmail.googleapis.com"],
    account_origins: ["https://openidconnect.googleapis.com"],
    request_credential: { token: "bearer", oauth: "bearer" },
    refresh: "host",
  }],
  integrations: [{ integration_id: "gmail", kind: "source", service_id: "gmail", title: { key: "gmail.source.endpoint" }, presentation: "gmail-scope",
      // All that comes in, read elsewhere or not by the time it is asked for.
      messages: [{ kind: GMAIL_THREAD, settings: { scope: "in:inbox" } }] },
    { integration_id: "gmail-recent", kind: "recent_mail", service_id: "gmail" }],
} as const satisfies PluginManifest;

const gmailAccountReader: PluginAccountReader = {
  async identity(control) {
    const response = await accountFetch(control)(`https://${GMAIL_HOST}${PROFILE_PATH}`);
    if (!response.ok) {
      const boundary = await classifyGmailHttpBoundaryFailure(response, "profile");
      if (boundary) {
        return {
          ok: false,
          failure: boundary.failure,
          http_status: response.status,
          message: boundary.message,
          ...(boundary.retryAfterAt ? { retryAfterAt: boundary.retryAfterAt } : {}),
        };
      }
    }
    const health = await gmailHealthResponse(response);
    return health.ok && health.account ? { ok: true, login: health.account.login }
      : { ok: false, failure: health.failure ?? "provider", http_status: response.status, message: health.message, retryAfterAt: health.retryAfterAt };
  },
};

export function createGmailIntegrationPlugin(input: {
  providerFor(binding: IntegrationBinding): IntegrationProviderPort;
  now?: () => Date;
}): PluginDefinition {
  const manifest = gmailIntegrationManifest;
  return pluginDefinition({
    manifest,
    async start(context) {
      return {
        actions: gmailActions.actions.map(action => action.handler),
        accounts: { gmail: gmailAccountReader },
        recent_mail: { "gmail-recent": gmailRecentMail },
        presentSource: gmailSourcePresentation,
        sources: { gmail: pollingSource({
          manifest, now: input.now,
          createProvider(binding) {
            context.requireGrant("network:googleapis.com");
            context.requireGrant("secret:gmail");
            return input.providerFor(binding);
          },
          presentAccount: (cursor, label, binding) => gmailAccountPresentation(cursor, label, binding.config.scope),
        }) },
      };
    },
  });
}
