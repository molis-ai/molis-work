import { asRecord, bearer, nestedText, text } from "../../http.js";
import { catalogFallback } from "../../fallback-text.js";
import { item, mapList, post, spec, homeAccount } from "../../catalog-entry.js";

export default spec("dropbox", "Dropbox", "files", { key: "dropbox.connection.summary" }, { key: "dropbox.connection.inbound" }, {
  token_label: { key: "dropbox.connection.token-label" },
  token_placeholder: "sl.…",
  auth_help: { key: "dropbox.connection.auth-help" },
  permission_host: "api.dropboxapi.com", additional_permission_hosts: ["content.dropboxapi.com"],
  account_id: homeAccount("/account_id"),
  identity: {
    request: (ctx) => post("https://api.dropboxapi.com/2/users/get_current_account", bearer(ctx), null),
    read: (json) => text(nestedText(asRecord(json), ["email"]), nestedText(asRecord(json), ["name", "display_name"])),
  },
  feed: {
    changes: {
      // The whole Dropbox, subfolders included. Dropbox keeps no order a list could be read by, only a position its changes are told from.
      request: (ctx, position) => position ? post("https://api.dropboxapi.com/2/files/list_folder/continue", bearer(ctx), { cursor: position })
        : post("https://api.dropboxapi.com/2/files/list_folder/get_latest_cursor", bearer(ctx), { path: "", recursive: true }),
      next: json => ({ position: text(asRecord(json)?.cursor), more: asRecord(json)?.has_more === true }),
      read: (json, ctx) => mapList(asRecord(json)?.entries, "dropbox", (row) => row[".tag"] === "file" ? item({
        externalId: `dropbox-${text(row.id, row.path_lower)}`,
        title: text(row.name, row.path_display) || catalogFallback("catalog.fallback.dropbox-file", undefined, ctx.locale),
        summary: text(row.path_display),
        occurredAt: text(row.server_modified, row.client_modified),
      }) : null),
    },
  },
});
