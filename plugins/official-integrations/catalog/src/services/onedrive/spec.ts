import { asRecord, nestedText, text } from "../../http.js";
import { catalogFallback } from "../../fallback-text.js";
import { item, mapList, get, graphHeaders, spec } from "../../catalog-entry.js";

export default spec("onedrive", "OneDrive", "files", { key: "onedrive.connection.summary" }, { key: "onedrive.connection.inbound" }, {
  token_label: { key: "onedrive.connection.token-label" },
  token_placeholder: "EwB…",
  auth_help: { key: "onedrive.connection.auth-help" },
  permission_host: "graph.microsoft.com",
  identity: {
    request: (ctx) => get("https://graph.microsoft.com/v1.0/me", graphHeaders(ctx)),
    read: (json) => text(asRecord(json)?.userPrincipalName, asRecord(json)?.displayName),
  },
  feed: {
    request: (ctx) => get("https://graph.microsoft.com/v1.0/me/drive/recent", graphHeaders(ctx)),
    read: (json, ctx) => mapList(json, "onedrive", (row) => item({
      externalId: `onedrive-${text(row.id)}`,
      title: text(row.name) || catalogFallback("catalog.fallback.untitled-file", undefined, ctx.locale),
      url: nestedText(asRecord(row), ["webUrl"]) || undefined,
      occurredAt: text(row.lastModifiedDateTime),
      author: nestedText(asRecord(row.lastModifiedBy), ["user", "displayName"]),
    })),
  },
});
