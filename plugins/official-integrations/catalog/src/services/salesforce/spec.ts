import { asRecord, bearer, text } from "../../http.js";
import { catalogCloudOrigin } from "../../targets.js";
import { catalogFallback } from "../../fallback-text.js";
import { item, mapList, get, spec } from "../../catalog-entry.js";
import type { CatalogAuthContext } from "../../types.js";

function salesforceInstance(ctx: CatalogAuthContext): string {
  return catalogCloudOrigin(ctx.extra.instance ?? "", "salesforce.com");
}

export default spec("salesforce", "Salesforce", "crm", { key: "salesforce.connection.summary" }, { key: "salesforce.connection.inbound" }, {
  token_label: { key: "salesforce.connection.token-label" },
  token_placeholder: "https://your.my.salesforce.com|00D…",
  auth_help: { key: "salesforce.connection.auth-help" },
  permission_host: "salesforce.com",
  identity: {
    request: (ctx) => get(`${salesforceInstance(ctx)}/services/oauth2/userinfo`, bearer(ctx)),
    read: (json) => text(asRecord(json)?.preferred_username, asRecord(json)?.name),
  },
  feed: {
    request: (ctx) => get(`${salesforceInstance(ctx)}/services/data/v60.0/query?q=${encodeURIComponent("SELECT Id,Subject,LastModifiedDate FROM Task ORDER BY LastModifiedDate DESC LIMIT 20")}`, bearer(ctx)),
    read: (json, ctx) => mapList(asRecord(json)?.records, "salesforce", (row) => item({
      externalId: `sfdc-${text(row.Id)}`,
      title: text(row.Subject, row.Id) || catalogFallback("catalog.fallback.salesforce-record", undefined, ctx.locale),
      occurredAt: text(row.LastModifiedDate),
    })),
  },
});
