import { catalogFallback } from "../../fallback-text.js";
import { asRecord, bearer, text } from "../../http.js";
import { item, mapList, get, spec } from "../../catalog-entry.js";

export default spec("airtable", "Airtable", "work", { key: "airtable.connection.summary" }, { key: "airtable.connection.inbound" }, {
  token_label: { key: "airtable.connection.token-label" },
  token_placeholder: "pat…",
  auth_help: { key: "airtable.connection.auth-help" },
  permission_host: "api.airtable.com",
  identity: {
    request: (ctx) => get("https://api.airtable.com/v0/meta/whoami", bearer(ctx)),
    read: (json) => text(asRecord(json)?.email, asRecord(json)?.id),
  },
  feed: {
    request: (ctx) => get("https://api.airtable.com/v0/meta/bases", bearer(ctx)),
    read: (json, ctx) => mapList(asRecord(json)?.bases, "airtable", (row) => item({
      externalId: `airtable-${text(row.id)}`,
      title: text(row.name) || catalogFallback("catalog.fallback.airtable-base", undefined, ctx.locale),
      summary: text(row.permissionLevel),
    })),
  },
});
