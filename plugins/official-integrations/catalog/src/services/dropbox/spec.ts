import { asRecord, bearer, nestedText, text, type CatalogAuthContext } from "../../http.js";
import { catalogFallback } from "../../fallback-text.js";
import { item, mapList, post, spec, homeAccount, readPost } from "../../catalog-entry.js";

const API = "https://api.dropboxapi.com/2";
/** `limit` holds for every page the cursor leads to. */
const WHOLE = { path: "", recursive: true, limit: 500 };
const TOP = { path: "", recursive: false, limit: 50 };

const entry = (row: Record<string, unknown>, ctx: CatalogAuthContext) => item("dropbox", text(row.id, row.path_lower), {
  title: text(row.name, row.path_display) || catalogFallback("catalog.fallback.dropbox-file", undefined, ctx.locale),
  summary: text(row.path_display),
  occurredAt: text(row.server_modified, row.client_modified),
});

export default spec("dropbox", "Dropbox", "files", { key: "dropbox.connection.summary" }, { key: "dropbox.connection.inbound" }, {
  token_label: { key: "dropbox.connection.token-label" },
  token_placeholder: "sl.…",
  auth_help: { key: "dropbox.connection.auth-help" },
  permission_host: "api.dropboxapi.com", additional_permission_hosts: ["content.dropboxapi.com"],
  account_id: homeAccount("/account_id"),
  read_posts: [readPost(`${API}/users/get_current_account`, null), readPost(`${API}/files/list_folder/get_latest_cursor`, WHOLE),
    readPost(`${API}/files/list_folder`, TOP),
    readPost(`${API}/files/list_folder/continue`, {}, { cursor: { type: "string" } })],
  identity: {
    request: (ctx) => post(`${API}/users/get_current_account`, bearer(ctx), null),
    read: (json) => text(nestedText(asRecord(json), ["email"]), nestedText(asRecord(json), ["name", "display_name"])),
  },
  feed: {
    changes: {
      // The whole Dropbox, subfolders included. Dropbox keeps no order a list could be read by, only a position its changes are told from.
      request: (ctx, position) => position ? post(`${API}/files/list_folder/continue`, bearer(ctx), { cursor: position })
        : post(`${API}/files/list_folder/get_latest_cursor`, bearer(ctx), WHOLE),
      next: json => ({ position: text(asRecord(json)?.cursor), more: asRecord(json)?.has_more === true }),
      // get_latest_cursor returns just the cursor. Every subsequent /continue page must include entries.
      read: (json, ctx, position) => position
        ? mapList(asRecord(json)?.entries, "dropbox", row => row[".tag"] === "file" ? entry(row, ctx) : null)
        : [],
      listing: ctx => post(`${API}/files/list_folder`, bearer(ctx), TOP),
      listed: (json, ctx) => mapList(asRecord(json)?.entries, "dropbox", row => entry(row, ctx)),
    },
  },
});
