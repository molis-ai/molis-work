import type { IntegrationProviderItem } from "@molis-ai/molis-work-contracts/platform/plugin";
import { connectorGatewayBase, type ConnectorRequestTenant, type PluginConnectionWord, type SourceReadPost } from "@molis-ai/molis-work-contracts/platform/plugin-integrations";
import type { JsonSchema, JsonValue } from "@molis-ai/molis-work-contracts/platform/json";
import type { ConnectorDirectoryGroupId } from "@molis-ai/molis-work-contracts/services/connector-host";
import { oauthTenantSiteOrigin } from "@molis-ai/molis-work-plugin-sdk/oauth";
import { asRecord, CatalogLiveError, USER_AGENT, type CatalogAuthContext, type CatalogHttp, type CatalogHttpRequest, type CatalogServiceSpec } from "./http.js";

/**
 * Where an Atlassian OAuth token is sent for a site (`ConnectorRequestTenant.gateway`). It lives here, not with the request profiles, so the
 * workers that check it do not carry every service's profile.
 */
export const ATLASSIAN_GATEWAY: NonNullable<ConnectorRequestTenant["gateway"]> = { origin: "https://api.atlassian.com", path: "/ex/{service}/{cloud_id}" };

/** Cloud origins only: no URL-normalized paths, credentials, ports or look-alike suffixes. */
export function catalogCloudOrigin(raw: string, domain: "atlassian.net" | "salesforce.com"): string {
  const origin = oauthTenantSiteOrigin(domain, raw);
  if (!origin) throw new CatalogLiveError("configuration", undefined, "Invalid tenant origin");
  return origin;
}

export function atlassianBase(ctx: CatalogAuthContext, service: "jira" | "confluence"): string {
  const site = catalogCloudOrigin(ctx.extra.site_url ?? ctx.extra.site ?? "", "atlassian.net");
  if (!ctx.extra.base) return site;
  if (ctx.extra.auth_method !== "oauth" || !/^[a-zA-Z0-9-]{1,128}$/u.test(ctx.extra.cloud_id ?? "")
    || ctx.extra.base !== connectorGatewayBase(ATLASSIAN_GATEWAY, service, ctx.extra.cloud_id ?? "")) {
    throw new CatalogLiveError("configuration", undefined, "Invalid Atlassian gateway configuration");
  }
  return ctx.extra.base;
}

/*
 * What the services' catalog entries (`services/<service>/spec.ts`) are written with. Each entry is its own module, so a service's plugin
 * bundles only its own (plugin.ts); catalog.ts lists them all for the Manifests.
 */

type CatalogFeedItemInput = Omit<IntegrationProviderItem, "summary" | "externalId"> & { summary?: string };

export function item(prefix: string, id: string, input: CatalogFeedItemInput): IntegrationProviderItem {
  // Without the provider's id, unrelated entries collapse into one and the next pull skips them.
  if (!id) throw new CatalogLiveError("provider", undefined, "Catalog item has no id");
  return {
    externalId: `${prefix}-${id}`,
    kind: "update",
    priority: "medium",
    tags: [],
    summary: "",
    ...input,
  };
}

export function mapList(
  json: unknown,
  connectorId: string,
  pick: (row: Record<string, unknown>) => IntegrationProviderItem | null,
): IntegrationProviderItem[] {
  // A genuinely empty page can advance the position. A response without the requested collection cannot.
  if (!Array.isArray(json)) throw new CatalogLiveError("provider", undefined, "Catalog answer has no list");
  return json.flatMap((entry) => {
    const row = asRecord(entry);
    if (!row) throw new CatalogLiveError("provider", undefined, "Invalid catalog list entry");
    const mapped = pick(row);
    if (!mapped) return [];
    if (!mapped.externalId || !mapped.title) throw new CatalogLiveError("provider", undefined, "Incomplete catalog list entry");
    return [{ ...mapped, tags: [...new Set(["catalog", connectorId, ...(mapped.tags ?? [])])] }];
  });
}

/**
 * A listing read to its end, for an entry whose service cannot answer newest first: `next` is the service's token for the following page,
 * empty after the last one.
 */
export async function readPages(
  http: CatalogHttp,
  request: (page: string) => CatalogHttpRequest,
  read: (json: unknown) => { items: IntegrationProviderItem[]; next: string },
): Promise<IntegrationProviderItem[]> {
  const items = new Map<string, IntegrationProviderItem>();
  const asked = new Set<string>();
  let page = "";
  do {
    asked.add(page);
    const found = read((await http.json(request(page))).json);
    for (const entry of found.items) items.set(entry.externalId, entry);
    page = found.next;
    if (page && asked.has(page)) throw new CatalogLiveError("provider", undefined, "Catalog pagination returned a repeated page");
  } while (page);
  return [...items.values()];
}

/** One query parameter of the `next` address in an answer's `Link` header (RFC 8288), empty on the last page. */
export function linkedPage(headers: Headers, parameter: string): string {
  for (const part of headers.get("link")?.split(/,\s*(?=<)/u) ?? []) {
    const address = /^<([^>]+)>(?=.*;\s*rel="?next"?)/iu.exec(part)?.[1];
    // Sentry always names a next page and says beside it whether it holds anything.
    if (address && !/;\s*results="false"/iu.test(part) && URL.canParse(address)) return new URL(address).searchParams.get(parameter) ?? "";
  }
  return "";
}

/** When the service reports another page, a missing token must not commit an incomplete pull. */
export function pageToken(more: boolean, token: string): string {
  if (more && !token) throw new CatalogLiveError("provider", undefined, "Missing next page token");
  return token;
}

/** An address with one more parameter, unless its value is empty. */
export const withParam = (url: string, name: string, value: string | undefined): string =>
  value ? `${url}${url.includes("?") ? "&" : "?"}${encodeURIComponent(name)}=${encodeURIComponent(value)}` : url;

/** A service's time in seconds or milliseconds since 1970, as ours. */
export function unixTime(value: unknown, unit: 1 | 1000): string | undefined {
  const at = typeof value === "number" || typeof value === "string" && value.trim() ? Number(value) * unit : Number.NaN;
  const date = new Date(at);
  return Number.isFinite(date.getTime()) ? date.toISOString() : undefined;
}

/** The usual account id: no prefix, then the first of these places in the identity answer that holds something. */
export const homeAccount = (...places: `/${string}`[]): NonNullable<CatalogServiceSpec["account_id"]> => [[], places.map(place => `identity:${place}` as const)];

/** The schema that takes this value and no other. */
function only(value: JsonValue): JsonSchema {
  if (value === null) return { type: "null" };
  if (Array.isArray(value)) return { type: "array", items: value.length ? kindOf(value[0]!) : { type: "null" }, const: value };
  if (typeof value === "object") return { ...kindOf(value), const: value };
  return { ...kindOf(value), const: value };
}

function kindOf(value: JsonValue): JsonSchema {
  if (value === null) return { type: "null" };
  if (Array.isArray(value)) return { type: "array", items: value.length ? kindOf(value[0]!) : { type: "null" } };
  if (typeof value === "object") return closed(Object.fromEntries(Object.entries(value).map(([name, field]) => [name, only(field!)])));
  return { type: typeof value as "string" | "number" | "boolean" };
}

/** An object with these fields and no others, all there unless `optional` names them. */
export const closed = (properties: Record<string, JsonSchema>, optional: readonly string[] = []): JsonSchema =>
  ({ type: "object", properties, required: Object.keys(properties).filter(name => !optional.includes(name)), additionalProperties: false });

/**
 * One read a service takes by POST, as its Manifest declares it. `body` is always sent as it is written here; `open` names the fields that hold
 * another value from one request to the next, and `optional` those of them a request may leave out.
 */
export const readPost = (url: string, body: null | Record<string, JsonValue>, open: Record<string, JsonSchema> = {}, optional: readonly string[] = []): SourceReadPost =>
  ({ url, body: body === null ? { type: "null" } : closed({ ...Object.fromEntries(Object.entries(body).map(([name, value]) => [name, only(value)])), ...open }, optional) });

export function get(url: string, headers: Record<string, string>): CatalogHttpRequest {
  return { url, headers };
}

export function post(url: string, headers: Record<string, string>, body: unknown): CatalogHttpRequest {
  return { url, method: "POST", headers: { "content-type": "application/json", ...headers }, body };
}

export function spec<Id extends string>(
  id: Id,
  title: string,
  group_id: ConnectorDirectoryGroupId,
  summary: PluginConnectionWord,
  inbound: PluginConnectionWord,
  rest: Omit<CatalogServiceSpec, "id" | "title" | "group_id" | "summary" | "inbound">,
): CatalogServiceSpec & { id: Id } {
  return {
    id,
    title,
    group_id,
    summary,
    inbound,
    ...rest,
  };
}

export function nestedTextList(record: Record<string, unknown> | null, path: string[]): unknown {
  let current: unknown = record;
  for (const key of path) {
    const next = asRecord(current);
    if (!next) return current;
    current = next[key];
  }
  return current;
}

export function bareHeaders(ctx: CatalogAuthContext): Record<string, string> {
  return { Authorization: ctx.accessToken, Accept: "application/json", "User-Agent": USER_AGENT };
}

export function jiraHost(ctx: CatalogAuthContext): string {
  return catalogCloudOrigin(ctx.extra.site_url ?? ctx.extra.site ?? "", "atlassian.net").slice(8);
}
