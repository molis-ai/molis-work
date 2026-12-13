import { arraySchema, objectSchema, serviceAction, type ServiceCall } from "@molis-ai/molis-work-plugin-sdk";
import type { ServiceActions } from "../../service-actions.js";

const str = { type: "string", minLength: 1 } as const;
const cursor = { type: ["string", "null"] } as const;
const segment = { ...str, pattern: "^(?!\\.{1,2}$)[^/]+$" } as const;
const account = { service_id: "cloudflare", methods: ["oauth", "token"] } as const;
const item = objectSchema({ id: str, name: str });
const count = { type: "integer", minimum: 0 } as const;
const pageInfo = objectSchema({ page: count, total_pages: count });
const response = objectSchema({ success: { type: "boolean" }, result: arraySchema(item), result_info: pageInfo });
const output = objectSchema({ items: arraySchema(item), next_cursor: cursor });

async function list(path: string, params: URLSearchParams, { request, cursor, refuse }: ServiceCall) {
  params.set("page", cursor.read() ?? "1");
  const { data } = await request("/client/v4/" + path + "?" + params, { response });
  if (!data.success) return refuse("upstream");
  const { page, total_pages } = data.result_info;
  return { items: data.result.map(({ id, name }) => ({ id, name })), next_cursor: page < total_pages ? cursor.next(String(page + 1)) : null };
}

const zones = serviceAction("cloudflare.zone.list", {
  title: "Cloudflare · List zones", description: "List zones for a Cloudflare account ID.",
  title_text: { key: "cloudflare.zone.list" }, description_text: { key: "cloudflare.zone.list.help" },
  account, effect: "read", input: objectSchema({ accountId: segment, cursor }, ["accountId"]), output,
}, ({ accountId }, call) => list("zones", new URLSearchParams({ "account.id": accountId }), call));

const workers = serviceAction("cloudflare.worker.list", {
  title: "Cloudflare · List Workers", description: "List Workers for a Cloudflare account ID.",
  title_text: { key: "cloudflare.worker.list" }, description_text: { key: "cloudflare.worker.list.help" },
  account: { ...account, scopes: ["workers-scripts.read"] }, effect: "read",
  input: objectSchema({ accountId: segment, cursor }, ["accountId"]), output,
}, ({ accountId }, call) => list("accounts/" + encodeURIComponent(accountId) + "/workers/workers", new URLSearchParams(), call));

const send = { method: "POST", path: "/client/v4/zones/{zone}/purge_cache",
  definite_failures: { "400": "invalid", "401": "reauth_required", "404": "not_found", "429": "rate_limited" } } as const;
const receipt = objectSchema({ id: str });
const purge = serviceAction("cloudflare.cache.purge", {
  title: "Cloudflare · Purge zone cache", description: "Purge all cached files for one Cloudflare zone.",
  title_text: { key: "cloudflare.cache.purge" }, description_text: { key: "cloudflare.cache.purge.help" },
  account: { ...account, scopes: ["cache.purge"], send }, effect: "external_send",
  input: objectSchema({ zone: segment, purge_everything: { type: "boolean", const: true } }), output: receipt,
}, async ({ purge_everything }, { request }) => {
  const { data } = await request(send.path, { method: send.method, headers: { "content-type": "application/json" },
    body: JSON.stringify({ purge_everything }), response: objectSchema({ success: { type: "boolean", const: true }, result: receipt }) });
  return { id: data.result.id };
});

export default { actions: [zones, workers, purge], additional_scopes: ["workers-scripts.read", "cache.purge"], scope_upgrade: "reconnect" } satisfies ServiceActions;
