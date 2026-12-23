import { asList, asRecord, bearer, CatalogLiveError, text } from "../../http.js";
import { catalogFallback } from "../../fallback-text.js";
import { item, mapList, get, spec } from "../../catalog-entry.js";

export default spec("stripe", "Stripe", "crm", { key: "stripe.connection.summary" }, { key: "stripe.connection.inbound" }, {
  token_label: { key: "stripe.connection.token-label" },
  token_placeholder: { key: "stripe.connection.token-placeholder" },
  auth_help: { key: "stripe.connection.auth-help" },
  permission_host: "api.stripe.com",
  identity: {
    request: (ctx) => get("https://api.stripe.com/v1/account", bearer(ctx)),
    read: (json) => text(asRecord(json)?.display_name, asRecord(json)?.email, asRecord(json)?.id),
  },
  feed: {
    request: (ctx) => get("https://api.stripe.com/v1/events?limit=20", bearer(ctx)),
    nextPage: json => {
      const result = asRecord(json);
      if (!result?.has_more) return null;
      const last = asRecord(asList(result.data).at(-1))?.id;
      if (typeof last !== "string" || !last) throw new CatalogLiveError("provider", undefined, "Missing Stripe pagination event ID");
      return { starting_after: last };
    },
    read: (json, ctx) => mapList(asRecord(json)?.data, "stripe", (row) => item({
      externalId: `stripe-${text(row.id)}`,
      title: text(row.type) || catalogFallback("catalog.fallback.stripe-event", undefined, ctx.locale),
      occurredAt: typeof row.created === "number" && Number.isFinite(row.created * 1000) ? new Date(row.created * 1000).toISOString() : undefined,
    })),
  },
});
