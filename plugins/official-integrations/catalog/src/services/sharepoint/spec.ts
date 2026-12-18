import { asRecord, text } from "../../http.js";
import { catalogFallback } from "../../fallback-text.js";
import { item, mapList, get, graphHeaders, spec } from "../../catalog-entry.js";

export default spec("sharepoint", "SharePoint", "files", { key: "sharepoint.connection.summary" }, { key: "sharepoint.connection.inbound" }, {
  token_label: { key: "sharepoint.connection.token-label" },
  token_placeholder: "EwB…",
  auth_help: { key: "sharepoint.connection.auth-help" },
  permission_host: "graph.microsoft.com",
  identity: {
    request: (ctx) => get("https://graph.microsoft.com/v1.0/me", graphHeaders(ctx)),
    read: (json) => text(asRecord(json)?.userPrincipalName, asRecord(json)?.displayName),
  },
  feed: {
    request: (ctx) => get("https://graph.microsoft.com/v1.0/me/followedSites?$top=20", graphHeaders(ctx)),
    read: (json, ctx) => mapList(json, "sharepoint", (row) => item({
      externalId: `sharepoint-${text(row.id)}`,
      title: text(row.displayName, row.name) || catalogFallback("catalog.fallback.sharepoint-site", undefined, ctx.locale),
      url: text(row.webUrl) || undefined,
      sourceCreatedAt: text(row.createdDateTime),
      sourceUpdatedAt: text(row.lastModifiedDateTime),
      occurredAt: text(row.lastModifiedDateTime, row.createdDateTime),
    })),
  },
});
