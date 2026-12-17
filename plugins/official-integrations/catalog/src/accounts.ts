import type { PluginAccountReader } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PluginConnectionServiceDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin-integrations";
import type { PluginConnectionMethod } from "@molis-ai/molis-work-contracts/platform/plugin-connections";
import type { ConnectorCallControl } from "@molis-ai/molis-work-contracts/services/connector-host";
import { catalogWhoami } from "./provider.js";
import { CATALOG_SERVICE_REQUEST_PROFILES } from "./request-profiles.js";
import { githubWhoami } from "./services/github/provider.js";
import { GMAIL_HOST, PROFILE_PATH } from "./services/gmail/provider-sync.js";
import { gmailHealthResponse } from "./services/gmail/health-response.js";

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
export function accountFetch(control: ConnectorCallControl) {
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
    const { status, headers: responseHeaders } = response;
    return new Response([204, 205, 304].includes(status) ? null : response.body, { status, headers: responseHeaders });
  };
}

export const githubAccountReader: PluginAccountReader = {
  identity: control => githubWhoami({ token: "host-account", fetchImpl: accountFetch(control) }),
};

export const gmailAccountReader: PluginAccountReader = {
  async identity(control) {
    const response = await accountFetch(control)(`https://${GMAIL_HOST}${PROFILE_PATH}`);
    const health = await gmailHealthResponse(response);
    return health.ok && health.account ? { ok: true, login: health.account.login }
      : { ok: false, failure: health.failure ?? "provider", http_status: response.status, message: health.message, retryAfterAt: health.retryAfterAt };
  },
};

export async function authExtras(id: string, control: ConnectorCallControl) {
  const info = await control.account?.describe();
  if (!info) return undefined;
  const extras: Record<string, string> = {};
  if (info.auth_context) Object.assign(extras, info.auth_context);
  if (info.auth_method === "oauth") extras.auth_method = "oauth";
  if (CATALOG_SERVICE_REQUEST_PROFILES[id]?.tenant && info.origin) {
    extras.auth_method ??= "oauth";
    extras.instance ??= info.origin;
    extras.site_url ??= info.origin;
    extras.site ??= info.origin;
  }
  return Object.keys(extras).length > 0 ? extras : undefined;
}

export function catalogAccounts(service: PluginConnectionServiceDeclaration): Record<string, PluginAccountReader> {
  if (!service.account_reader) return {};
  const id = service.service_id;
  async function identity(control: ConnectorCallControl) {
    const exchange = service.card?.credential?.exchange;
    if (exchange && !exchange.as_query) {
      const response = await accountFetch(control)(exchange.url);
      if (!response.ok) return { ok: false as const, failure: "provider", http_status: response.status, message: "Account identity request failed" };
      return { ok: true as const, login: (await response.json() as { login: string }).login };
    }
    return catalogWhoami({ connectorId: id, token: "host-account", authExtras: await authExtras(id, control), fetchImpl: accountFetch(control) });
  }
  return { [id]: { identity } };
}
