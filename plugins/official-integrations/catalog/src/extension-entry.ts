/**
 * Confined ExtensionHost worker runtime for all shipped official integrations (RSS, GitHub, Gmail, and catalog connectors).
 * Imports ZERO Node filesystem/network/process modules: every account HTTP request runs exclusively through the Host-provided
 * `control.account.request(...)`, keeping credentials strictly in the Host (C-02) and requests confined to Manifest origins (C-04, C-10).
 */
import type { PluginAccountReader, PluginDefinition, PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { SourcePresentation } from "@molis-ai/molis-work-contracts/platform/plugin-integrations";
import type { PluginConnectionMethod } from "@molis-ai/molis-work-contracts/platform/plugin-connections";
import type { ConnectorCallControl } from "@molis-ai/molis-work-contracts/services/connector-host";
import { definePlugin, pollingSource } from "@molis-ai/molis-work-plugin-sdk";
import { gmailRecentMail } from "./services/gmail/recent-mail.js";
import { catalogDocuments } from "./document-import.js";
import { siteReaders } from "./material-sites/index.js";
import { catalogWebSearchDrivers } from "./web-search-read.js";
import { catalogConnectorIds } from "./catalog.js";
import { catalogPluginUuid } from "./plugin-uuids.js";
import { cliAccount } from "./cli-account.js";
import { catalogAccountPresentation, catalogWhoami, createCatalogProvider } from "./provider.js";
import { CATALOG_SERVICE_REQUEST_PROFILES } from "./request-profiles.js";
import { researchSource } from "./services/github/research-source.js";
import { githubAccountPresentation } from "./services/github/account-presentation.js";
import { createGithubProvider, githubWhoami } from "./services/github/provider.js";
import { gmailAccountPresentation } from "./services/gmail/account-presentation.js";
import { createGmailProvider } from "./services/gmail/provider.js";
import { GMAIL_SCOPE_PRESETS } from "./services/gmail/scope.js";
import { GMAIL_HOST, PROFILE_PATH } from "./services/gmail/provider-sync.js";
import { gmailHealthResponse } from "./services/gmail/health-response.js";
import { gmailSays } from "./services/gmail/words.js";
import { rssSources, rssSourcePresentation } from "./services/rss/sources.js";

const RSS_PLUGIN_UUID = "92a2b080-d770-485a-b695-0bac9e9c0c46";
const GITHUB_PLUGIN_UUID = "07f1ab23-3499-4e60-b804-8c6150d9c277";
const GMAIL_PLUGIN_UUID = "141b6974-4801-4c93-a485-4b4349aa2342";

/** Headers the Host owns (credentials & transport); stripped before forwarding to `control.account.request`. */
const STRIPPED_HEADERS = new Set([
  "authorization", "proxy-authorization", "cookie", "private-token", "x-figma-token", "x-subscription-token", "x-api-key",
  "host", "connection", "content-length", "transfer-encoding", "upgrade", "keep-alive", "te", "trailer", "proxy-connection", "expect",
  "user-agent",
]);

function extractHeaders(raw: RequestInit["headers"]): Record<string, string> {
  const out: Record<string, string> = {};
  if (!raw) return out;
  if (raw instanceof Headers) {
    raw.forEach((value, key) => {
      const lower = key.toLowerCase();
      if (!STRIPPED_HEADERS.has(lower)) out[lower] = value;
    });
    return out;
  }
  const entries = Array.isArray(raw) ? raw : Object.entries(raw);
  for (const [key, value] of entries) {
    const lower = String(key).toLowerCase();
    if (!STRIPPED_HEADERS.has(lower) && value !== undefined) out[lower] = String(value);
  }
  return out;
}

/** Routes provider HTTP calls strictly through `control.account.request(...)` so secrets never enter the worker. */
function accountFetch(control: ConnectorCallControl) {
  return async (input: string, init?: RequestInit): Promise<Response> => {
    if (!control.account) throw new Error("source account is unavailable");
    const method = (init?.method ?? "GET").toUpperCase() as PluginConnectionMethod;
    const headers = extractHeaders(init?.headers);
    const body = typeof init?.body === "string" ? init.body : undefined;
    const response = await control.account.request({
      url: input,
      method,
      headers,
      ...(body !== undefined ? { body } : {}),
    });
    return new Response(response.body, { status: response.status, headers: response.headers });
  };
}

export const githubAccountReader: PluginAccountReader = {
  identity: control => githubWhoami({ token: "host-account", fetchImpl: accountFetch(control) }),
  cli: output => cliAccount("github", output),
};

export const gmailAccountReader: PluginAccountReader = {
  async identity(control) {
    const response = await accountFetch(control)(`https://${GMAIL_HOST}${PROFILE_PATH}`);
    const health = await gmailHealthResponse(response);
    return health.ok && health.account ? { ok: true, login: health.account.login }
      : { ok: false, failure: health.failure ?? "provider", http_status: response.status, message: health.message, retryAfterAt: health.retryAfterAt };
  },
};

async function authExtras(id: string, control: ConnectorCallControl) {
  const origin = CATALOG_SERVICE_REQUEST_PROFILES[id]?.tenant ? (await control.account?.describe())?.origin : undefined;
  return origin ? { instance: origin, site_url: origin, site: origin } : undefined;
}

export function catalogAccounts(id: string, manifest: PluginManifest): Record<string, PluginAccountReader> {
  const service = manifest.connection_services?.find(entry => entry.service_id === id);
  const cli = service?.auth.methods.some(method => method.kind === "cli");
  if (!service?.account_reader && !cli) return {};
  async function identity(control: ConnectorCallControl) {
    const exchange = service?.card?.credential?.exchange;
    if (exchange && !exchange.as_query) {
      const response = await accountFetch(control)(exchange.url);
      if (!response.ok) return { ok: false as const, failure: "provider", http_status: response.status, message: "无法读取账号" };
      return { ok: true as const, login: (await response.json() as { login: string }).login };
    }
    return catalogWhoami({ connectorId: id, token: "host-account", authExtras: await authExtras(id, control), fetchImpl: accountFetch(control) });
  }
  return { [id]: {
    ...(service?.account_reader ? { identity } : {}),
    ...(cli ? { cli: (output: unknown, extra?: unknown) => cliAccount(id, output, extra) } : {}),
  } };
}

function presentGmail(): SourcePresentation {
  return { scope_options: GMAIL_SCOPE_PRESETS.map(({ value, label_key }) => ({ value, label: gmailSays(label_key) })) };
}

const UUID_TO_CATALOG_ID = new Map<string, string>(
  catalogConnectorIds().map(id => [catalogPluginUuid(id), id]),
);

export function createOfficialIntegration(pluginUuid: string, manifest: PluginManifest): PluginDefinition {
  if (pluginUuid === RSS_PLUGIN_UUID) {
    return definePlugin({ manifest, async start() {
      return { site_readers: siteReaders, sources: rssSources(manifest), presentSource: (_id, request) => rssSourcePresentation(request) };
    } });
  }

  if (pluginUuid === GITHUB_PLUGIN_UUID) {
    return definePlugin({ manifest, async start() {
      return {
        accounts: { github: githubAccountReader },
        sources: { "research-library": researchSource(manifest), github: pollingSource({
          manifest,
          createProvider(binding) {
            return createGithubProvider({
              allowFixture: false,
              resolveToken: async control => (binding.has_account && control.account ? "host-account" : null),
              fetchForCall: control => accountFetch(control),
            });
          },
          presentAccount: (cursor, label) => githubAccountPresentation(cursor, label),
        }) },
      };
    } });
  }

  if (pluginUuid === GMAIL_PLUGIN_UUID) {
    return definePlugin({ manifest, async start() {
      return {
        accounts: { gmail: gmailAccountReader },
        recent_mail: { "gmail-recent": gmailRecentMail },
        presentSource: presentGmail,
        sources: { gmail: pollingSource({
          manifest,
          createProvider(binding) {
            return createGmailProvider({
              allowFixture: false,
              scope: typeof binding.config.scope === "string" ? binding.config.scope : undefined,
              resolveUsableToken: async ({ control }) =>
                binding.has_account && control.account
                  ? { ok: true, accessToken: "host-account" }
                  : { ok: false, status: "none" },
              fetchForCall: control => accountFetch(control),
            });
          },
          presentAccount: (cursor, label, binding) => gmailAccountPresentation(cursor, label, binding.config.scope),
        }) },
      };
    } });
  }

  const connectorId = UUID_TO_CATALOG_ID.get(pluginUuid);
  if (!connectorId) throw new Error(`Unknown official integration UUID: ${pluginUuid}`);
  return definePlugin({ manifest, async start() {
    const source = manifest.integrations?.find(entry => entry.kind === "source");
    const web_search = catalogWebSearchDrivers(connectorId);
    return {
      accounts: catalogAccounts(connectorId, manifest),
      documents: catalogDocuments(manifest),
      ...(web_search ? { web_search } : {}),
      ...(source ? { sources: { [source.integration_id]: pollingSource({
        manifest,
        createProvider(binding) {
          return createCatalogProvider({
            connectorId,
            resolveToken: (_forceRefresh, control) => (binding.has_account && control.account ? "host-account" : null),
            fetchForCall: control => accountFetch(control),
            resolveAuthExtras: control => authExtras(connectorId, control),
          });
        },
        presentAccount: (cursor, label) => catalogAccountPresentation(cursor, label),
      }) } } : {}),
    };
  } });
}
