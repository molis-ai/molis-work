import { catalogFallback } from "../../fallback-text.js";
import { asList, asRecord, bearer, text, type CatalogAuthContext } from "../../http.js";
import { item, mapList, get, spec, linkedPage, withParam } from "../../catalog-entry.js";

/** The organization the sign-in chose, or for a pasted token the first one by its id, so the same token keeps the same account. */
function organization(json: unknown, ctx: CatalogAuthContext): Record<string, unknown> | undefined {
  const all = asList(json).map(asRecord).filter(row => row !== null);
  if (ctx.extra.auth_method === "oauth") {
    const id = ctx.extra.org_id;
    if (!id) return undefined;
    const selected = all.filter(row => text(row.id) === id);
    return selected.length === 1 ? selected[0] : undefined;
  }
  return all.sort((a, b) => text(a.id).localeCompare(text(b.id)))[0];
}

export default spec("sentry", "Sentry", "code", { key: "sentry.connection.summary" }, { key: "sentry.connection.inbound" }, {
  token_label: { key: "sentry.connection.token-label" },
  token_placeholder: "sntrys_…",
  auth_help: { key: "sentry.connection.auth-help" },
  permission_host: "sentry.io",
  account_id: [[], ["identity:/id"], ["context:oauth_user_id"]],
  account_entry: organization,
  cursor_account_id: ctx => ctx.extra.org_id,
  identity: {
    request: (ctx) => get("https://sentry.io/api/0/organizations/", bearer(ctx)),
    read: (json, ctx) => {
      const chosen = organization(json, ctx), slug = text(chosen?.slug);
      if (!slug) return "";
      ctx.extra.org = slug;
      return text(chosen?.name, chosen?.slug);
    },
  },
  feed: {
    // Ordered by when an issue was last seen.
    request: (ctx, { page }) => get(withParam(`https://sentry.io/api/0/organizations/${encodeURIComponent(ctx.extra.org || "")}/issues/?limit=50&sort=date`, "cursor", page), bearer(ctx)),
    next: (_json, headers) => linkedPage(headers, "cursor"),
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
