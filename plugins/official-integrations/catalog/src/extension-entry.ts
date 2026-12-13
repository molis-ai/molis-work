/**
 * Confined ExtensionHost worker runtime for all shipped official integrations (RSS, GitHub, Gmail, and catalog connectors).
 * Imports ZERO Node filesystem/network/process modules: every account HTTP request runs exclusively through the Host-provided
 * `control.account.request(...)`, keeping credentials strictly in the Host (C-02) and requests confined to Manifest origins (C-04, C-10).
 */
import type { PluginDefinition, PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { SourcePresentation, SourcePresentationInput } from "@molis-ai/molis-work-contracts/platform/plugin-integrations";
import type { PluginConnectionMethod } from "@molis-ai/molis-work-contracts/platform/plugin-connections";
import type { ConnectorCallControl } from "@molis-ai/molis-work-contracts/services/connector-host";
import { definePlugin, pollingSource } from "@molis-ai/molis-work-plugin-sdk";
import { catalogWebSearchDrivers } from "./web-search-read.js";
import { catalogConnectorIds } from "./catalog.js";
import { catalogPluginUuid } from "./plugin-uuids.js";
import { catalogAccountPresentation, createCatalogProvider } from "./provider.js";
import { CATALOG_SERVICE_REQUEST_PROFILES } from "./request-profiles.js";
import { githubAccountPresentation } from "./services/github/account-presentation.js";
import { createGithubProvider } from "./services/github/provider.js";
import { gmailAccountPresentation } from "./services/gmail/account-presentation.js";
import { createGmailProvider } from "./services/gmail/provider.js";
import { GMAIL_SCOPE_PRESETS } from "./services/gmail/scope.js";
import { gmailSays } from "./services/gmail/words.js";
import { readRssHttpState } from "./services/rss/http-state.js";

const RSS_PLUGIN_UUID = "92a2b080-d770-485a-b695-0bac9e9c0c46";
const GITHUB_PLUGIN_UUID = "07f1ab23-3499-4e60-b804-8c6150d9c277";
const GMAIL_PLUGIN_UUID = "141b6974-4801-4c93-a485-4b4349aa2342";

/** Headers the Host owns (credentials & transport); stripped before forwarding to `control.account.request`. */
const STRIPPED_HEADERS = new Set([
  "authorization", "proxy-authorization", "cookie", "private-token", "x-figma-token",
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

function presentRss({ cursor }: SourcePresentationInput): SourcePresentation {
  const state = readRssHttpState(cursor);
  return {
    conditional_request: state.etag ? "etag" : state.last_modified ? "last-modified" : state.last_success_at ? "unvalidated" : "not-fetched",
    home_url: state.home_url ?? null,
  };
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
      return { presentSource: (_id, request) => presentRss(request) };
    } });
  }

  if (pluginUuid === GITHUB_PLUGIN_UUID) {
    return definePlugin({ manifest, async start() {
      return {
        sources: { github: pollingSource({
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
  const profile = CATALOG_SERVICE_REQUEST_PROFILES[connectorId];
  return definePlugin({ manifest, async start() {
    const source = manifest.integrations?.find(entry => entry.kind === "source");
    const web_search = catalogWebSearchDrivers(connectorId);
    return {
      ...(web_search ? { web_search } : {}),
      ...(source ? { sources: { [source.integration_id]: pollingSource({
        manifest,
        createProvider(binding) {
          return createCatalogProvider({
            connectorId,
            resolveToken: (_forceRefresh, control) => (binding.has_account && control.account ? "host-account" : null),
            fetchForCall: control => accountFetch(control),
            resolveAuthExtras: async control => {
              const info = await control.account?.describe();
              if (!info) return undefined;
              const extras: Record<string, string> = {};
              if (info.auth_context) Object.assign(extras, info.auth_context);
              if (info.auth_method === "oauth") extras.auth_method = "oauth";
              if (profile?.tenant && info.origin) {
                extras.auth_method ??= "oauth";
                extras.instance ??= info.origin;
                extras.site_url ??= info.origin;
                extras.site ??= info.origin;
              }
              return Object.keys(extras).length > 0 ? extras : undefined;
            },
          });
        },
        presentAccount: (cursor, label) => catalogAccountPresentation(cursor, label),
      }) } } : {}),
    };
  } });
}
