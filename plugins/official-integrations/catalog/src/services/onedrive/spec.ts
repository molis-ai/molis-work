import { asRecord, bearer, nestedText, text } from "../../http.js";
import { catalogFallback } from "../../fallback-text.js";
import { item, mapList, get, spec, homeAccount } from "../../catalog-entry.js";

export default spec("onedrive", "OneDrive", "files", { key: "onedrive.connection.summary" }, { key: "onedrive.connection.inbound" }, {
  token_label: { key: "onedrive.connection.token-label" },
  token_placeholder: "EwB…",
  auth_help: { key: "onedrive.connection.auth-help" },
  permission_host: "graph.microsoft.com",
  account_id: homeAccount("/id"),
  identity: {
    request: (ctx) => get("https://graph.microsoft.com/v1.0/me", bearer(ctx)),
    read: (json) => text(asRecord(json)?.userPrincipalName, asRecord(json)?.displayName),
  },
  feed: {
    changes: {
      // The whole drive's changes. Graph hands out the address of the next question itself, so that address is the position.
      request: (ctx, position) => get(position || "https://graph.microsoft.com/v1.0/me/drive/root/delta?token=latest", bearer(ctx)),
      next: json => {
        const answer = asRecord(json), more = text(answer?.["@odata.nextLink"]);
        const position = more || text(answer?.["@odata.deltaLink"]);
        return { position: position.startsWith("https://graph.microsoft.com/v1.0/") ? position : "", more: Boolean(more) };
      },
      read: (json, ctx) => mapList(json, "onedrive", (row) => row.file && !row.deleted ? item({
        externalId: `onedrive-${text(row.id)}`,
        title: text(row.name) || catalogFallback("catalog.fallback.untitled-file", undefined, ctx.locale),
        url: nestedText(asRecord(row), ["webUrl"]) || undefined,
        occurredAt: text(row.lastModifiedDateTime),
        author: nestedText(asRecord(row.lastModifiedBy), ["user", "displayName"]),
      }) : null),
    },
  },
});
