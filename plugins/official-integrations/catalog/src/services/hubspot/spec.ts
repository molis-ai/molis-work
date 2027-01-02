import { asList, asRecord, bearer, CatalogLiveError, nestedText, text } from "../../http.js";
import { catalogFallback } from "../../fallback-text.js";
import { item, mapList, pageToken, get, post, spec, homeAccount, closed, readPost } from "../../catalog-entry.js";

const SEARCH = "https://api.hubapi.com/crm/v3/objects/contacts/search";
/** HubSpot searches no further than this many results, so a longer absence goes on from the time of the last one read. */
const REACH = 10_000;
const PAGE = 50;
const NEWEST = {
  sorts: [{ propertyName: "lastmodifieddate", direction: "DESCENDING" }],
  properties: ["email", "firstname", "lastname", "lastmodifieddate"],
  limit: PAGE,
};

export default spec("hubspot", "HubSpot", "crm", { key: "hubspot.connection.summary" }, { key: "hubspot.connection.inbound" }, {
  token_label: { key: "hubspot.connection.token-label" },
  token_placeholder: { key: "hubspot.connection.token-placeholder" },
  auth_help: { key: "hubspot.connection.auth-help" },
  permission_host: "api.hubapi.com",
  account_id: homeAccount("/portalId"),
  read_posts: [readPost(SEARCH, NEWEST, {
    after: { type: "string" },
    filterGroups: { type: "array", maxItems: 1, items: closed({ filters: { type: "array", maxItems: 1, items: closed({
      propertyName: { type: "string", const: "lastmodifieddate" }, operator: { type: "string", const: "LTE" }, value: { type: "string" },
    }) } }) },
  }, ["after", "filterGroups"])],
  identity: {
    request: (ctx) => get("https://api.hubapi.com/integrations/v1/me", bearer(ctx)),
    read: (json) => text(asRecord(json)?.hub_domain, asRecord(json)?.hub_id, asRecord(json)?.portalId),
  },
  feed: {
    // The contact list comes oldest first and takes no sort. The search does, so the contacts added or changed last come first.
    // The mark is HubSpot's own offset, behind the time the results are read up to: `<time>:<offset>`, either part empty.
    request: (ctx, { page }) => {
      const [until, after] = page.split(":");
      return post(SEARCH, bearer(ctx), { ...NEWEST, ...(after ? { after } : {}),
        ...(until ? { filterGroups: [{ filters: [{ propertyName: "lastmodifieddate", operator: "LTE", value: until }] }] } : {}) });
    },
    next: (json, _headers, page) => {
      const next = asRecord(asRecord(json)?.paging)?.next;
      const after = pageToken(next != null, text(asRecord(next)?.after)), [until = ""] = page.split(":");
      if (!after || Number(after) + PAGE <= REACH) return after && `${until}:${after}`;
      const last = Date.parse(nestedText(asRecord(asList(asRecord(json)?.results).at(-1)), ["properties", "lastmodifieddate"]));
      if (!Number.isFinite(last)) throw new CatalogLiveError("provider", undefined, "HubSpot result has no time to go on from");
      // Ten thousand contacts of one and the same moment: the ones before it come next.
      return `${String(last) === until ? last - 1 : last}:`;
    },
    read: (json, ctx) => mapList(asRecord(json)?.results, "hubspot", (row) => {
      const properties = asRecord(row.properties);
      const name = [text(properties?.firstname), text(properties?.lastname)].filter(Boolean).join(" ");
      return item("hubspot", text(row.id), {
        title: name || text(properties?.email) || catalogFallback("catalog.fallback.hubspot-contact", undefined, ctx.locale),
        summary: text(properties?.email),
        occurredAt: text(properties?.lastmodifieddate, row.updatedAt),
      });
    }),
  },
});
