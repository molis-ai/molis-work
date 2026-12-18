import { asRecord, bearer, text } from "../../http.js";
import { catalogFallback } from "../../fallback-text.js";
import { item, mapList, get, spec } from "../../catalog-entry.js";

export default spec("hubspot", "HubSpot", "crm", { key: "hubspot.connection.summary" }, { key: "hubspot.connection.inbound" }, {
  token_label: { key: "hubspot.connection.token-label" },
  token_placeholder: { key: "hubspot.connection.token-placeholder" },
  auth_help: { key: "hubspot.connection.auth-help" },
  permission_host: "api.hubapi.com",
  identity: {
    request: (ctx) => get("https://api.hubapi.com/integrations/v1/me", bearer(ctx)),
    read: (json) => text(asRecord(json)?.hub_domain, asRecord(json)?.hub_id, asRecord(json)?.portalId),
  },
  feed: {
    request: (ctx) => get("https://api.hubapi.com/crm/v3/objects/contacts?limit=20&properties=email,firstname,lastname,lastmodifieddate", bearer(ctx)),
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
