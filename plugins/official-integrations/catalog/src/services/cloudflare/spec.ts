import { catalogFallback } from "../../fallback-text.js";
import { asRecord, bearer, CatalogLiveError, text } from "../../http.js";
import { item, mapList, get, spec, withParam, homeAccount } from "../../catalog-entry.js";

export default spec("cloudflare", "Cloudflare", "code", { key: "cloudflare.connection.summary" }, { key: "cloudflare.connection.inbound" }, {
  token_label: { key: "cloudflare.connection.token-label" },
  token_placeholder: "…",
  auth_help: { key: "cloudflare.connection.auth-help" },
  permission_host: "api.cloudflare.com", additional_permission_hosts: ["dash.cloudflare.com"],
  account_id: homeAccount("/id", "/sub"),
  identity: {
    request: (ctx) => get("https://api.cloudflare.com/client/v4/user/tokens/verify", bearer(ctx)),
    read: (json) => {
      const result = asRecord(asRecord(json)?.result);
      if (asRecord(json)?.success !== true || result?.status !== "active") throw new CatalogLiveError("needs_auth", 401, "Cloudflare token is inactive");
      return text(result.id);
    },
  },
  // Cloudflare verifies pasted tokens and OAuth identities separately at connection time. Reading the zones checks both kinds of account.
  identity_needs_token: true,
  feed: {
    list: {
      request: (ctx, page) => get(withParam("https://api.cloudflare.com/client/v4/zones?per_page=50", "page", page), bearer(ctx)),
      read: (json, ctx) => {
        const zones = asRecord(json);
        if (zones?.success !== true || !Array.isArray(zones.result)) throw new CatalogLiveError("provider", 200, "Invalid Cloudflare zone list");
        return mapList(zones.result, "cloudflare", (row) => item({
          externalId: `cloudflare-${text(row.id)}`,
          title: text(row.name) || catalogFallback("catalog.fallback.cloudflare-zone", undefined, ctx.locale),
          summary: text(row.status),
        }));
      },
      next: json => {
        const { page, total_pages } = asRecord(asRecord(json)?.result_info) ?? {};
        return typeof page === "number" && typeof total_pages === "number" && page < total_pages ? String(page + 1) : "";
      },
    },
  },
});
