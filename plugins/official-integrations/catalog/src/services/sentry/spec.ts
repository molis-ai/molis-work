import { catalogFallback } from "../../fallback-text.js";
import { asList, asRecord, bearer, text } from "../../http.js";
import { item, mapList, get, spec } from "../../catalog-entry.js";

export default spec("sentry", "Sentry", "code", { key: "sentry.connection.summary" }, { key: "sentry.connection.inbound" }, {
  token_label: { key: "sentry.connection.token-label" },
  token_placeholder: "sntrys_…",
  auth_help: { key: "sentry.connection.auth-help" },
  permission_host: "sentry.io",
  identity: {
    request: (ctx) => get("https://sentry.io/api/0/organizations/", bearer(ctx)),
    read: (json, ctx) => {
      const organizations = asList(json).map(asRecord).filter(Boolean);
      const first = ctx.extra.org ? organizations.find(row => text(row?.slug) === ctx.extra.org) : organizations.slice().sort((a, b) => text(a?.id).localeCompare(text(b?.id)))[0];
      const slug = text(first?.slug);
      if (slug) ctx.extra.org = slug;
      if (first?.id) ctx.extra.account_id = `:${text(first.id)}`;
      return text(first?.name, first?.slug);
    },
  },
  feed: {
    request: (ctx) => get(`https://sentry.io/api/0/organizations/${encodeURIComponent(ctx.extra.org || "")}/issues/?limit=20`, bearer(ctx)),
    read: (json, ctx) => mapList(json, "sentry", (row) => item({
      externalId: `sentry-${text(row.id)}`,
      title: text(row.title, row.culprit) || catalogFallback("catalog.fallback.sentry-issue", undefined, ctx.locale),
      summary: text(row.shortId, row.status),
      url: text(row.permalink) || undefined,
      occurredAt: text(row.lastSeen),
      priority: text(row.level) === "error" || text(row.level) === "fatal" ? "high" : "medium",
      kind: "issue",
    })),
  },
});
