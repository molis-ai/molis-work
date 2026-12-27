import { asList, asRecord, bearer, nestedText, text } from "../../http.js";
import { catalogFallback } from "../../fallback-text.js";
import { item, mapList, pageToken, get, nestedTextList, readPages, spec, homeAccount } from "../../catalog-entry.js";

export default spec("asana", "Asana", "work", { key: "asana.connection.summary" }, { key: "asana.connection.inbound" }, {
  token_label: { key: "asana.connection.token-label" },
  token_placeholder: "2/…",
  auth_help: { key: "asana.connection.auth-help" },
  permission_host: "app.asana.com",
  account_id: homeAccount("/data/gid"),
  identity: {
    request: (ctx) => get("https://app.asana.com/api/1.0/users/me", bearer(ctx)),
    read: (json) => text(nestedText(asRecord(json), ["data", "name"]), nestedText(asRecord(json), ["data", "email"])),
  },
  feed: {
    collect: async (ctx, http) => {
      const me = await http.json(get("https://app.asana.com/api/1.0/users/me", bearer(ctx)));
      const workspaceId = text(asRecord(asList(nestedTextList(asRecord(me.json), ["data", "workspaces"]))[0])?.gid);
      if (!workspaceId) return [];
      // Asana documents no order for this list, so all of it is read: the tasks assigned to the person that are not finished.
      const tasks = `https://app.asana.com/api/1.0/tasks?assignee=me&workspace=${encodeURIComponent(workspaceId)}&completed_since=now&limit=100&opt_fields=name,modified_at,permalink_url,assignee.name`;
      return readPages(http, page => get(page ? `${tasks}&offset=${encodeURIComponent(page)}` : tasks, bearer(ctx)), json => ({
        items: mapList(asRecord(json)?.data, "asana", (row) => item("asana", text(row.gid, row.id), {
          title: text(row.name) || catalogFallback("catalog.fallback.asana-task", undefined, ctx.locale),
          url: text(row.permalink_url) || undefined,
          occurredAt: text(row.modified_at),
          author: nestedText(asRecord(row.assignee), ["name"]),
        })),
        next: pageToken(asRecord(json)?.next_page != null, nestedText(asRecord(json), ["next_page", "offset"])),
      }));
    },
  },
});
