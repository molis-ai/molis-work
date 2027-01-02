import { asList, asRecord, CatalogLiveError, nestedText, text } from "../../http.js";
import { catalogFallback } from "../../fallback-text.js";
import { item, mapList, get, bareHeaders, spec, withParam, unixTime } from "../../catalog-entry.js";

const DAY = 24 * 60 * 60 * 1_000;

/**
 * A stretch of time read on its own. ClickUp's pages always hold 100 tasks, and with many custom fields they can be more than the Host reads at
 * once, so such a pull goes back in time stretch by stretch: a shorter one after an answer that was too large, a longer one after one that fit.
 * `from` is where the pull ends; `until` is empty for the newest stretch.
 */
interface Stretch { readonly from: number; readonly start: number; readonly until: number | ""; readonly length: number; readonly page: number }
const mark = ({ from, start, until, length, page }: Stretch): string => [from, start, until, length, page].join(".");
function stretch(page: string): Stretch | undefined {
  const parts = page.split(".");
  if (parts.length !== 5) return undefined;
  if (!parts.every((value, i) => i === 2 && !value || value !== "" && Number.isSafeInteger(Number(value)) && Number(value) >= 0)) {
    throw new CatalogLiveError("provider", undefined, "Invalid ClickUp time range");
  }
  const [from, start, until, length, number] = parts.map(part => part === "" ? "" : Number(part));
  return { from: from as number, start: start as number, until: until!, length: length as number, page: number as number };
}
const before = (from: number, until: number, length: number): Stretch => ({ from, start: Math.max(from, until - length), until, length, page: 0 });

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
    request: (ctx, { page, since }) => {
      const part = stretch(page), from = part ? part.start : since && Date.parse(since);
      const address = withParam(`https://api.clickup.com/api/v2/team/${encodeURIComponent(ctx.extra.team_id ?? "")}/task?order_by=updated&include_closed=true`,
        "date_updated_gt", from ? String(from - 1) : undefined);
      return get(withParam(withParam(address, "date_updated_lt", part?.until ? String(part.until) : undefined), "page", part ? String(part.page) : page || "0"), bareHeaders(ctx));
    },
    next: (json, _headers, page) => {
      const more = asRecord(json)?.last_page === false, part = stretch(page);
      if (!part) return more ? String(Number(page || "0") + 1) : "";
      if (more) return mark({ ...part, page: part.page + 1 });
      return part.start > part.from ? mark(before(part.from, part.start, part.length * 2)) : "";
    },
    smaller: (page, { since, now }) => {
      const part = stretch(page), from = since ? Date.parse(since) : 0;
      const length = Math.floor((part?.length ?? Math.min(now.getTime() - from, 60 * DAY)) / 2);
      if (length < 1_000) return "";
      return mark(part?.until ? before(part.from, part.until, length) : { from, start: Math.max(from, now.getTime() - length), until: "", length, page: 0 });
    },
    read: (json, ctx) => mapList(asRecord(json)?.tasks, "clickup", (row) => item("clickup", text(row.id), {
      title: text(row.name) || catalogFallback("catalog.fallback.clickup-task", undefined, ctx.locale),
      url: text(row.url) || undefined,
      occurredAt: unixTime(row.date_updated, 1),
    })),
  },
});
