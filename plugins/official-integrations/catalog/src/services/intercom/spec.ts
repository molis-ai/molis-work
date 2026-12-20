import { asRecord, bearer, nestedText, text } from "../../http.js";
import { catalogFallback } from "../../fallback-text.js";
import { item, mapList, get, spec } from "../../catalog-entry.js";

export default spec("intercom", "Intercom", "crm", { key: "intercom.connection.summary" }, { key: "intercom.connection.inbound" }, {
  token_label: { key: "intercom.connection.token-label" },
  token_placeholder: "dG9r…",
  auth_help: { key: "intercom.connection.auth-help" },
  permission_host: "api.intercom.io",
  identity: {
    request: (ctx) => get("https://api.intercom.io/me", bearer(ctx, { Accept: "application/json", "Intercom-Version": "2.13" })),
    read: (json) => text(asRecord(json)?.email, asRecord(json)?.name),
  },
  feed: {
    request: (ctx) => get("https://api.intercom.io/conversations?per_page=20", bearer(ctx, { Accept: "application/json", "Intercom-Version": "2.13" })),
    read: (json, ctx) => mapList(asRecord(json)?.conversations, "intercom", (row) => item({
      externalId: `intercom-${text(row.id)}`,
      title: text(nestedText(asRecord(row.source), ["subject"]), nestedText(asRecord(row.source), ["body"])) || catalogFallback("catalog.fallback.intercom-conversation", undefined, ctx.locale),
      occurredAt: typeof row.updated_at === "number" && Number.isFinite(row.updated_at * 1000) ? new Date(row.updated_at * 1000).toISOString() : text(row.updated_at),
      kind: "message",
    })),
  },
});
