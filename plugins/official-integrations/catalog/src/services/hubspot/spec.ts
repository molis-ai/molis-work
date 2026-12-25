import { asRecord, bearer, nestedText, text } from "../../http.js";
import { catalogFallback } from "../../fallback-text.js";
import { item, mapList, get, post, spec, homeAccount, readPost } from "../../catalog-entry.js";

const SEARCH = "https://api.hubapi.com/crm/v3/objects/contacts/search";
const NEWEST = {
  sorts: [{ propertyName: "lastmodifieddate", direction: "DESCENDING" }],
  properties: ["email", "firstname", "lastname", "lastmodifieddate"],
  limit: 50,
};

export default spec("hubspot", "HubSpot", "crm", { key: "hubspot.connection.summary" }, { key: "hubspot.connection.inbound" }, {
  token_label: { key: "hubspot.connection.token-label" },
  token_placeholder: { key: "hubspot.connection.token-placeholder" },
  auth_help: { key: "hubspot.connection.auth-help" },
  permission_host: "api.hubapi.com",
  account_id: homeAccount("/portalId"),
  read_posts: [readPost(SEARCH, NEWEST, { after: { type: "string" } }, ["after"])],
  identity: {
    request: (ctx) => get("https://api.hubapi.com/integrations/v1/me", bearer(ctx)),
    read: (json) => text(asRecord(json)?.hub_domain, asRecord(json)?.hub_id, asRecord(json)?.portalId),
  },
  feed: {
    // The contact list comes oldest first and takes no sort. The search does, so the contacts added or changed last come first.
    request: (ctx, { page }) => post(SEARCH, bearer(ctx), { ...NEWEST, ...(page ? { after: page } : {}) }),
    next: json => nestedText(asRecord(json), ["paging", "next", "after"]),
    read: (json, ctx) => mapList(asRecord(json)?.results, "hubspot", (row) => {
      const properties = asRecord(row.properties);
      const name = [text(properties?.firstname), text(properties?.lastname)].filter(Boolean).join(" ");
      return item({
        externalId: `hubspot-${text(row.id)}`,
        title: name || text(properties?.email) || catalogFallback("catalog.fallback.hubspot-contact", undefined, ctx.locale),
        summary: text(properties?.email),
        occurredAt: text(properties?.lastmodifieddate, row.updatedAt),
      });
    }),
  },
});
