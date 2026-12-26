import { asList, asRecord, CatalogLiveError, nestedText, text } from "../../http.js";
import { catalogFallback } from "../../fallback-text.js";
import { item, mapList, get, bareHeaders, spec, withParam, unixTime } from "../../catalog-entry.js";

export default spec("clickup", "ClickUp", "work", { key: "clickup.connection.summary" }, { key: "clickup.connection.inbound" }, {
  token_label: { key: "clickup.connection.token-label" },
  token_placeholder: "pk_…",
  auth_help: { key: "clickup.connection.auth-help" },
  permission_host: "api.clickup.com",
  account_id: [[], ["identity:/user/id"], ["literal:workspaces"], ["context:authorized_workspaces"]],
  identity: {
    request: (ctx) => get("https://api.clickup.com/api/v2/user", bareHeaders(ctx)),
    read: (json) => text(nestedText(asRecord(json), ["user", "username"]), nestedText(asRecord(json), ["user", "email"])),
  },
  async prepare(ctx, http) {
    const teams = await http.json(get("https://api.clickup.com/api/v2/team", bareHeaders(ctx)));
    const team = text(asRecord(asList(asRecord(teams.json)?.teams)[0])?.id);
    if (!team) throw new CatalogLiveError("provider", teams.status, "ClickUp answered no workspace");
    ctx.extra.team_id = team;
  },
  feed: {
    // The tasks of the first workspace. ClickUp does not say which way `order_by` runs, so a later pull asks only for what changed since.
    request: (ctx, { page, since }) => get(withParam(withParam(`https://api.clickup.com/api/v2/team/${encodeURIComponent(ctx.extra.team_id ?? "")}/task?order_by=updated&include_closed=true`,
      "date_updated_gt", since && String(Date.parse(since) - 1)), "page", page || "0"), bareHeaders(ctx)),
    next: (json, _headers, page) => asRecord(json)?.last_page === false ? String(Number(page || "0") + 1) : "",
    read: (json, ctx) => mapList(asRecord(json)?.tasks, "clickup", (row) => item({
      externalId: `clickup-${text(row.id)}`,
      title: text(row.name) || catalogFallback("catalog.fallback.clickup-task", undefined, ctx.locale),
      url: text(row.url) || undefined,
      occurredAt: unixTime(row.date_updated, 1),
    })),
  },
});
