import { asRecord, bearer, text } from "../../http.js";
import { catalogFallback } from "../../fallback-text.js";
import { item, mapList, get, spec, readPages, withParam, homeAccount } from "../../catalog-entry.js";

export default spec("zoom", "Zoom", "chat", { key: "zoom.connection.summary" }, { key: "zoom.connection.inbound" }, {
  token_label: { key: "zoom.connection.token-label" },
  token_placeholder: "eyJ…",
  auth_help: { key: "zoom.connection.auth-help" },
  permission_host: "api.zoom.us",
  account_id: homeAccount("/id"),
  identity: {
    request: (ctx) => get("https://api.zoom.us/v2/users/me", bearer(ctx)),
    read: (json) => text(asRecord(json)?.email, asRecord(json)?.display_name),
  },
  feed: {
    collect: (ctx, http) => readPages(http, page => get(withParam("https://api.zoom.us/v2/users/me/meetings?type=scheduled&page_size=300", "next_page_token", page), bearer(ctx)), json => ({
      items: mapList(asRecord(json)?.meetings, "zoom", (row) => item({
        externalId: `zoom-${text(row.id)}`,
        title: text(row.topic) || catalogFallback("catalog.fallback.zoom-meeting", undefined, ctx.locale),
        url: text(row.join_url) || undefined,
        occurredAt: text(row.start_time),
      })),
      next: text(asRecord(json)?.next_page_token),
    })),
  },
});
