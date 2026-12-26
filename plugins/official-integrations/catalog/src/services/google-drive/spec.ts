import { asList, asRecord, bearer, nestedText, text } from "../../http.js";
import { catalogFallback } from "../../fallback-text.js";
import { item, mapList, get, spec, withParam } from "../../catalog-entry.js";

export default spec("google-drive", "Google Drive", "files", { key: "google-drive.connection.summary" }, { key: "google-drive.connection.inbound" }, {
  token_label: { key: "google-drive.connection.token-label" },
  token_placeholder: "ya29.…",
  auth_help: { key: "google-drive.connection.auth-help" },
  permission_host: "googleapis.com",
  account_id: [["identity:/sub", "identity:/user/permissionId"]],
  identity: {
    request: (ctx) => get("https://www.googleapis.com/drive/v3/about?fields=user", bearer(ctx)),
    read: (json) => nestedText(asRecord(json), ["user", "emailAddress"]) || nestedText(asRecord(json), ["user", "displayName"]),
  },
  feed: {
    request: (ctx, { page }) => get(withParam(`https://www.googleapis.com/drive/v3/files?pageSize=50&q=${encodeURIComponent("trashed = false")}&orderBy=${encodeURIComponent("modifiedTime desc")}&fields=nextPageToken,files(id,name,modifiedTime,webViewLink,owners)`, "pageToken", page), bearer(ctx)),
    next: json => text(asRecord(json)?.nextPageToken),
    read: (json, ctx) => mapList(json, "google-drive", (row) => item({
      externalId: `gdrive-${text(row.id)}`,
      title: text(row.name) || catalogFallback("catalog.fallback.untitled-file", undefined, ctx.locale),
      summary: text(row.modifiedTime),
      url: text(row.webViewLink) || undefined,
      occurredAt: text(row.modifiedTime),
      author: nestedText(asRecord(asList(row.owners)[0]), ["emailAddress"]),
    })),
  },
});
