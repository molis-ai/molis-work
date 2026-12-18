import { asRecord, bearer, text } from "../../http.js";
import { catalogFallback } from "../../fallback-text.js";
import { item, mapList, get, spec } from "../../catalog-entry.js";

export default spec("supabase", "Supabase", "code", { key: "supabase.connection.summary" }, { key: "supabase.connection.inbound" }, {
  token_label: { key: "supabase.connection.token-label" },
  token_placeholder: "sbp_…",
  auth_help: { key: "supabase.connection.auth-help" },
  permission_host: "api.supabase.com",
  identity: {
    request: (ctx) => get("https://api.supabase.com/v1/profile", bearer(ctx)),
    read: (json) => text(asRecord(json)?.primary_email, asRecord(json)?.username, asRecord(json)?.gotrue_id),
  },
  feed: {
    request: (ctx) => get("https://api.supabase.com/v1/projects", bearer(ctx)),
    read: (json, ctx) => mapList(json, "supabase", (row) => item({
      externalId: `supabase-${text(row.id, row.ref)}`,
      title: text(row.name) || catalogFallback("catalog.fallback.supabase-project", undefined, ctx.locale),
      summary: text(row.region, row.status),
      occurredAt: text(row.created_at),
    })),
  },
});
