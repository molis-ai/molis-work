import type { PluginDefinition } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PluginConnectionMethod } from "@molis-ai/molis-work-contracts/platform/plugin-connections";
import type { ConnectorCallControl } from "@molis-ai/molis-work-contracts/services/connector-host";

/**
 * A worker's plugin definition, frozen. The Host checks the Manifest when it reads the package, so the worker does not check it again
 * (`definePlugin` would, and would bring the SDK's declaration checks into every plugin's bundle).
 */
export function pluginDefinition(definition: PluginDefinition): PluginDefinition {
  return Object.freeze(definition);
}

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
