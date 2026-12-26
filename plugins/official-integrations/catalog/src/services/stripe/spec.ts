import { asList, asRecord, bearer, CatalogLiveError, text } from "../../http.js";
import { catalogFallback } from "../../fallback-text.js";
import { item, mapList, get, spec, unixTime, withParam, homeAccount } from "../../catalog-entry.js";

export default spec("stripe", "Stripe", "crm", { key: "stripe.connection.summary" }, { key: "stripe.connection.inbound" }, {
  token_label: { key: "stripe.connection.token-label" },
  token_placeholder: { key: "stripe.connection.token-placeholder" },
  auth_help: { key: "stripe.connection.auth-help" },
  permission_host: "api.stripe.com",
  account_id: homeAccount("/id"),
  identity: {
    request: (ctx) => get("https://api.stripe.com/v1/account", bearer(ctx)),
    read: (json) => text(asRecord(json)?.display_name, asRecord(json)?.email, asRecord(json)?.id),
  },
  feed: {
    request: (ctx, { page }) => get(withParam("https://api.stripe.com/v1/events?limit=20", "starting_after", page), bearer(ctx)),
    next: json => {
      const result = asRecord(json);
      if (!result?.has_more) return "";
      const last = text(asRecord(asList(result.data).at(-1))?.id);
      if (!last) throw new CatalogLiveError("provider", undefined, "Missing Stripe pagination event ID");
      return last;
    },
    read: (json, ctx) => mapList(asRecord(json)?.data, "stripe", (row) => item({
      externalId: `stripe-${text(row.id)}`,
      title: text(row.type) || catalogFallback("catalog.fallback.stripe-event", undefined, ctx.locale),
      occurredAt: unixTime(row.created, 1000),
    })),
  },
});
