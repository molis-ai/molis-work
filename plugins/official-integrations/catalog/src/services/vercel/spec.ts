import { asRecord, bearer, nestedText, text } from "../../http.js";
import { catalogFallback } from "../../fallback-text.js";
import { item, mapList, get, spec } from "../../catalog-entry.js";
import type { CatalogAuthContext } from "../../types.js";

function vercelUrl(path: string, ctx: CatalogAuthContext): string {
  const url = new URL(path, "https://api.vercel.com");
  if (ctx.extra.team_id) url.searchParams.set("teamId", ctx.extra.team_id);
  return url.href;
}

export default spec("vercel", "Vercel", "code", { key: "vercel.connection.summary" }, { key: "vercel.connection.inbound" }, {
  token_label: { key: "vercel.connection.token-label" },
  token_placeholder: "vercel_…",
  auth_help: { key: "vercel.connection.auth-help" },
  permission_host: "api.vercel.com",
  identity: {
    request: (ctx) => get(vercelUrl("/v2/user", ctx), bearer(ctx)),
    read: (json) => text(nestedText(asRecord(json), ["user", "username"]), nestedText(asRecord(json), ["user", "email"])),
  },
  feed: {
    request: (ctx) => get(vercelUrl("/v6/deployments?limit=20", ctx), bearer(ctx)),
    read: (json, ctx) => mapList(asRecord(json)?.deployments, "vercel", (row) => item({
      externalId: `vercel-${text(row.uid, row.id)}`,
      title: text(row.name, row.url) || catalogFallback("catalog.fallback.vercel-deployment", undefined, ctx.locale),
      summary: text(row.state, row.readyState),
      url: text(row.url) ? `https://${text(row.url)}` : undefined,
      occurredAt: typeof row.created === "number" && Number.isFinite(row.created) ? new Date(row.created).toISOString() : text(row.createdAt),
    })),
  },
});
