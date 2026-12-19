import { asList, asRecord, nestedText, text } from "../../http.js";
import { catalogFallback } from "../../fallback-text.js";
import { item, mapList, get, bareHeaders, spec } from "../../catalog-entry.js";

export default spec("clickup", "ClickUp", "work", { key: "clickup.connection.summary" }, { key: "clickup.connection.inbound" }, {
  token_label: { key: "clickup.connection.token-label" },
  token_placeholder: "pk_…",
  auth_help: { key: "clickup.connection.auth-help" },
  permission_host: "api.clickup.com",
  identity: {
    request: (ctx) => get("https://api.clickup.com/api/v2/user", bareHeaders(ctx)),
    read: (json) => text(nestedText(asRecord(json), ["user", "username"]), nestedText(asRecord(json), ["user", "email"])),
  },
  feed: {
    collect: async (ctx, http) => {
      const teams = await http.json(get("https://api.clickup.com/api/v2/team", bareHeaders(ctx)));
      const team = asRecord(asList(asRecord(teams.json)?.teams)[0]);
      const teamId = text(team?.id);
      if (!teamId) return [];
      const tasks = await http.json(get(`https://api.clickup.com/api/v2/team/${encodeURIComponent(teamId)}/task?page=0`, bareHeaders(ctx)));
      return mapList(asRecord(tasks.json)?.tasks, "clickup", (row) => item({
        externalId: `clickup-${text(row.id)}`,
        title: text(row.name) || catalogFallback("catalog.fallback.clickup-task", undefined, ctx.locale),
        url: text(row.url) || undefined,
        occurredAt: typeof row.date_updated === "string" || typeof row.date_updated === "number"
          ? new Date(Number(row.date_updated)).toISOString()
          : undefined,
      }));
    },
  },
});
