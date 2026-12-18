import { asList, asRecord, bearer, nestedText, text } from "../../http.js";
import { catalogFallback } from "../../fallback-text.js";
import { item, mapList, get, nestedTextList, spec } from "../../catalog-entry.js";

export default spec("asana", "Asana", "work", { key: "asana.connection.summary" }, { key: "asana.connection.inbound" }, {
  token_label: { key: "asana.connection.token-label" },
  token_placeholder: "2/…",
  auth_help: { key: "asana.connection.auth-help" },
  permission_host: "app.asana.com",
  identity: {
    request: (ctx) => get("https://app.asana.com/api/1.0/users/me", bearer(ctx)),
    read: (json) => text(nestedText(asRecord(json), ["data", "name"]), nestedText(asRecord(json), ["data", "email"])),
  },
  feed: {
    collect: async (ctx, http) => {
      const me = await http.json(get("https://app.asana.com/api/1.0/users/me", bearer(ctx)));
      const workspaceId = text(asRecord(asList(nestedTextList(asRecord(me.json), ["data", "workspaces"]))[0])?.gid);
      if (!workspaceId) return [];
      const tasks = await http.json(get(
        `https://app.asana.com/api/1.0/tasks?assignee=me&workspace=${encodeURIComponent(workspaceId)}&completed_since=now&limit=20&opt_fields=name,modified_at,permalink_url,assignee.name`,
        bearer(ctx),
      ));
      return mapList(asRecord(tasks.json)?.data, "asana", (row) => item({
        externalId: `asana-${text(row.gid, row.id)}`,
        title: text(row.name) || catalogFallback("catalog.fallback.asana-task", undefined, ctx.locale),
        url: text(row.permalink_url) || undefined,
        occurredAt: text(row.modified_at),
        author: nestedText(asRecord(row.assignee), ["name"]),
      }));
    },
  },
});
