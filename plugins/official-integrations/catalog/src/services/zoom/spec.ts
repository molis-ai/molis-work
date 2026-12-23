import { asRecord, bearer, text } from "../../http.js";
import { catalogFallback } from "../../fallback-text.js";
import { item, mapList, get, spec } from "../../catalog-entry.js";

export default spec("zoom", "Zoom", "chat", { key: "zoom.connection.summary" }, { key: "zoom.connection.inbound" }, {
  token_label: { key: "zoom.connection.token-label" },
  token_placeholder: "eyJ…",
  auth_help: { key: "zoom.connection.auth-help" },
  permission_host: "api.zoom.us",
  identity: {
    request: (ctx) => get("https://api.zoom.us/v2/users/me", bearer(ctx)),
    read: (json) => text(asRecord(json)?.email, asRecord(json)?.display_name),
  },
  feed: {
    request: (ctx) => get("https://api.zoom.us/v2/users/me/meetings?page_size=20", bearer(ctx)),
    read: (json, ctx) => mapList(asRecord(json)?.meetings, "zoom", (row) => item({
      externalId: `zoom-${text(row.id)}`,
      title: text(row.topic) || catalogFallback("catalog.fallback.zoom-meeting", undefined, ctx.locale),
      url: text(row.join_url) || undefined,
      occurredAt: text(row.start_time),
    })),
  },
});
