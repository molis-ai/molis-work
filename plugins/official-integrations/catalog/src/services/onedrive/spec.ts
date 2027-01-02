import { asRecord, bearer, nestedText, text, type CatalogAuthContext } from "../../http.js";
import { catalogFallback } from "../../fallback-text.js";
import { item, mapList, get, spec, homeAccount } from "../../catalog-entry.js";

const DRIVE = "https://graph.microsoft.com/v1.0/me/drive";
const FIELDS = "$select=id,name,file,deleted,webUrl,lastModifiedDateTime,lastModifiedBy";

const entry = (row: Record<string, unknown>, ctx: CatalogAuthContext) => item("onedrive", text(row.id), {
  title: text(row.name) || catalogFallback("catalog.fallback.untitled-file", undefined, ctx.locale),
  url: nestedText(asRecord(row), ["webUrl"]) || undefined,
  occurredAt: text(row.lastModifiedDateTime),
  author: nestedText(asRecord(row.lastModifiedBy), ["user", "displayName"]),
});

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
      // The whole drive's changes. Graph hands out the address of the next question itself, so that address is the position, the page size and the fields included.
      request: (ctx, position) => get(position || `${DRIVE}/root/delta?token=latest&$top=200&${FIELDS}`, bearer(ctx)),
      next: json => {
        const answer = asRecord(json), more = text(answer?.["@odata.nextLink"]);
        const position = more || text(answer?.["@odata.deltaLink"]);
        return { position: position.startsWith("https://graph.microsoft.com/v1.0/") ? position : "", more: Boolean(more) };
      },
      read: (json, ctx) => mapList(asRecord(json)?.value, "onedrive", row => row.file && !row.deleted ? entry(row, ctx) : null),
      listing: ctx => get(`${DRIVE}/root/children?$top=50&$orderby=lastModifiedDateTime%20desc&${FIELDS}`, bearer(ctx)),
      listed: (json, ctx) => mapList(asRecord(json)?.value, "onedrive", row => entry(row, ctx)),
    },
  },
});
