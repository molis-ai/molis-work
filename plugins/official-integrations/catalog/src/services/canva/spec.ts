import { asRecord, bearer, nestedText, text } from "../../http.js";
import { catalogFallback } from "../../fallback-text.js";
import { item, mapList, get, spec } from "../../catalog-entry.js";

export default spec("canva", "Canva", "design", { key: "canva.connection.summary" }, { key: "canva.connection.inbound" }, {
  token_label: { key: "canva.connection.token-label" },
  token_placeholder: "…",
  auth_help: { key: "canva.connection.auth-help" },
  permission_host: "api.canva.com",
  identity: {
    request: (ctx) => get("https://api.canva.com/rest/v1/users/me", bearer(ctx)),
    read: (json) => text(nestedText(asRecord(json), ["team_user", "user_id"]), nestedText(asRecord(json), ["user", "display_name"]), nestedText(asRecord(json), ["profile", "display_name"])),
  },
  feed: {
    request: (ctx) => get("https://api.canva.com/rest/v1/designs?limit=20", bearer(ctx)),
    read: (json, ctx) => mapList(asRecord(json)?.items ?? asRecord(json)?.designs, "canva", (row) => item({
      externalId: `canva-${text(row.id)}`,
      title: text(row.title) || catalogFallback("catalog.fallback.canva-design", undefined, ctx.locale),
      url: nestedText(asRecord(row.urls), ["edit_url"]) || undefined,
      occurredAt: text(row.updated_at),
    })),
  },
});
