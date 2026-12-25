import { asList, asRecord, bearer, nestedText, text, type CatalogAuthContext } from "../../http.js";
import { catalogFallback } from "../../fallback-text.js";
import { item, mapList, get, spec, homeAccount } from "../../catalog-entry.js";

const entry = (row: Record<string, unknown>, ctx: CatalogAuthContext) => item({
  externalId: `box-${text(row.id)}`,
  title: text(row.name) || catalogFallback("catalog.fallback.box-file", undefined, ctx.locale),
  url: nestedText(row, ["shared_link", "url"]) || undefined,
  occurredAt: text(row.modified_at),
});

export default spec("box", "Box", "files", { key: "box.connection.summary" }, { key: "box.connection.inbound" }, {
  token_label: { key: "box.connection.token-label" },
  token_placeholder: "E…",
  auth_help: { key: "box.connection.auth-help" },
  permission_host: "api.box.com", additional_permission_hosts: ["upload.box.com", "dl.boxcloud.com"],
  account_id: homeAccount("/id"),
  identity: {
    request: (ctx) => get("https://api.box.com/2.0/users/me", bearer(ctx)),
    read: (json) => text(asRecord(json)?.login, asRecord(json)?.name),
  },
  feed: {
    changes: {
      // Every folder's changes. A folder's own list holds folders first and nothing of what is inside them.
      request: (ctx, position) => get(`https://api.box.com/2.0/events?stream_type=changes&limit=100&stream_position=${encodeURIComponent(position || "now")}`, bearer(ctx)),
      next: json => {
        const answer = asRecord(json);
        return { position: text(answer?.next_stream_position), more: asList(answer?.entries).length > 0 };
      },
      read: (json, ctx) => mapList(asRecord(json)?.entries, "box", ({ source }) => {
        const file = asRecord(source);
        return file?.type === "file" ? entry(file, ctx) : null;
      }),
      listing: ctx => get("https://api.box.com/2.0/folders/0/items?limit=50&sort=date&direction=DESC&fields=id,type,name,modified_at,shared_link", bearer(ctx)),
      listed: (json, ctx) => mapList(asRecord(json)?.entries, "box", row => entry(row, ctx)),
    },
  },
});
