import { asRecord, bearer, text } from "../../http.js";
import { catalogFallback } from "../../fallback-text.js";
import { graphPage } from "../microsoft-graph.js";
import { item, mapList, get, spec, readPages, homeAccount } from "../../catalog-entry.js";

export default spec("sharepoint", "SharePoint", "files", { key: "sharepoint.connection.summary" }, { key: "sharepoint.connection.inbound" }, {
  token_label: { key: "sharepoint.connection.token-label" },
  token_placeholder: "EwB…",
  auth_help: { key: "sharepoint.connection.auth-help" },
  permission_host: "graph.microsoft.com",
  account_id: homeAccount("/id"),
  identity: {
    request: (ctx) => get("https://graph.microsoft.com/v1.0/me", bearer(ctx)),
    read: (json) => text(asRecord(json)?.userPrincipalName, asRecord(json)?.displayName),
  },
  feed: {
    collect: (ctx, http) => readPages(http, page => get("https://graph.microsoft.com/v1.0/me/followedSites" + (page && `?${page}`), bearer(ctx)), json => ({
      items: mapList(json, "sharepoint", (row) => item({
        externalId: `sharepoint-${text(row.id)}`,
        title: text(row.displayName, row.name) || catalogFallback("catalog.fallback.sharepoint-site", undefined, ctx.locale),
        url: text(row.webUrl) || undefined,
        sourceCreatedAt: text(row.createdDateTime),
        sourceUpdatedAt: text(row.lastModifiedDateTime),
        occurredAt: text(row.lastModifiedDateTime, row.createdDateTime),
      })),
      next: graphPage(json),
    })),
  },
});
