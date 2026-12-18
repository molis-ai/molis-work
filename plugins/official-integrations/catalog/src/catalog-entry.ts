import type { ConnectorDirectoryGroupId } from "@molis-ai/molis-work-contracts/services/connector-host";
import type { IntegrationProviderItem } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PluginConnectionWord } from "@molis-ai/molis-work-contracts/platform/plugin-integrations";
import { asList, asRecord, bearer, USER_AGENT } from "./http.js";
import { catalogCloudOrigin } from "./targets.js";
import type { CatalogAuthContext, CatalogHttpRequest, CatalogServiceSpec } from "./types.js";

/*
 * What the services' catalog entries (`services/<service>/spec.ts`) are written with. Each entry is its own module, so a service's plugin
 * bundles only its own (plugin.ts); catalog.ts lists them all for the Manifests.
 */

type CatalogFeedItemInput = Omit<IntegrationProviderItem, "summary"> & { summary?: string };

export function item(input: CatalogFeedItemInput): IntegrationProviderItem {
  return {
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
  return asList(json).flatMap((entry) => {
    const row = asRecord(entry);
    if (!row) return [];
    const mapped = pick(row);
    if (!mapped?.externalId || !mapped.title) return [];
    return [{ ...mapped, tags: [...new Set(["catalog", connectorId, ...(mapped.tags ?? [])])] }];
  });
}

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

export function googleBearer(ctx: CatalogAuthContext): Record<string, string> {
  return bearer(ctx);
}

export function graphHeaders(ctx: CatalogAuthContext): Record<string, string> {
  return bearer(ctx);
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
