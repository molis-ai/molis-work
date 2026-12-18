import { asRecord, bearer, nestedText, text } from "../../http.js";
import { catalogFallback } from "../../fallback-text.js";
import { item, mapList, get, spec } from "../../catalog-entry.js";

export default spec("box", "Box", "files", { key: "box.connection.summary" }, { key: "box.connection.inbound" }, {
  token_label: { key: "box.connection.token-label" },
  token_placeholder: "E…",
  auth_help: { key: "box.connection.auth-help" },
  permission_host: "api.box.com", additional_permission_hosts: ["upload.box.com", "dl.boxcloud.com"],
  identity: {
    request: (ctx) => get("https://api.box.com/2.0/users/me", bearer(ctx)),
    read: (json) => text(asRecord(json)?.login, asRecord(json)?.name),
  },
  feed: {
    request: (ctx) => get("https://api.box.com/2.0/folders/0/items?limit=20", bearer(ctx)),
    read: (json, ctx) => mapList(asRecord(json)?.entries, "box", (row) => item({
      externalId: `box-${text(row.id)}`,
      title: text(row.name) || catalogFallback("catalog.fallback.box-file", undefined, ctx.locale),
      summary: text(row.type),
      url: nestedText(asRecord(row), ["shared_link", "url"]) || undefined,
      occurredAt: text(row.modified_at),
    })),
  },
});
