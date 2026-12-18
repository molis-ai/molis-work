import { asList, asRecord, nestedText, text } from "../../http.js";
import { catalogFallback } from "../../fallback-text.js";
import { item, mapList, get, googleBearer, spec } from "../../catalog-entry.js";

export default spec("google-drive", "Google Drive", "files", { key: "google-drive.connection.summary" }, { key: "google-drive.connection.inbound" }, {
  token_label: { key: "google-drive.connection.token-label" },
  token_placeholder: "ya29.…",
  auth_help: { key: "google-drive.connection.auth-help" },
  permission_host: "googleapis.com",
  identity: {
    request: (ctx) => get("https://www.googleapis.com/drive/v3/about?fields=user", googleBearer(ctx)),
    read: (json) => nestedText(asRecord(json), ["user", "emailAddress"]) || nestedText(asRecord(json), ["user", "displayName"]),
  },
  feed: {
    request: (ctx) => get(`https://www.googleapis.com/drive/v3/files?pageSize=20&orderBy=${encodeURIComponent("modifiedTime desc")}&fields=files(id,name,modifiedTime,webViewLink,owners)`, googleBearer(ctx)),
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
