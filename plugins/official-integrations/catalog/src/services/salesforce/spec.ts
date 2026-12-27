import { asRecord, bearer, text, type CatalogAuthContext } from "../../http.js";
import { catalogCloudOrigin, item, mapList, pageToken, get, spec } from "../../catalog-entry.js";
import { catalogFallback } from "../../fallback-text.js";

const queryPage = /^\/services\/data\/v60\.0\/query\/[\w-]+$/u;

function salesforceInstance(ctx: CatalogAuthContext): string {
  return catalogCloudOrigin(ctx.extra.instance ?? "", "salesforce.com");
}

export default spec("salesforce", "Salesforce", "crm", { key: "salesforce.connection.summary" }, { key: "salesforce.connection.inbound" }, {
  token_label: { key: "salesforce.connection.token-label" },
  token_placeholder: "https://your.my.salesforce.com|00D…",
  auth_help: { key: "salesforce.connection.auth-help" },
  permission_host: "salesforce.com",
  account_id: [["identity:/organization_id"], ["identity:/sub", "identity:/user_id"]],
  identity: {
    request: (ctx) => get(`${salesforceInstance(ctx)}/services/oauth2/userinfo`, bearer(ctx)),
    read: (json) => text(asRecord(json)?.preferred_username, asRecord(json)?.name),
  },
  feed: {
    // Salesforce keeps the answer and names each following part of it by an address of its own.
    request: (ctx, { page }) => get(`${salesforceInstance(ctx)}${queryPage.test(page) ? page
      : `/services/data/v60.0/query?q=${encodeURIComponent("SELECT Id,Subject,LastModifiedDate FROM Task ORDER BY LastModifiedDate DESC")}`}`,
    bearer(ctx, { "Sforce-Query-Options": "batchSize=200" })),
    next: json => {
      const url = text(asRecord(json)?.nextRecordsUrl);
      return pageToken(!!url || asRecord(json)?.done === false, queryPage.test(url) ? url : "");
    },
    read: (json, ctx) => mapList(asRecord(json)?.records, "salesforce", (row) => item("sfdc", text(row.Id), {
      title: text(row.Subject, row.Id) || catalogFallback("catalog.fallback.salesforce-record", undefined, ctx.locale),
      occurredAt: text(row.LastModifiedDate),
    })),
  },
});
