import { asRecord, bearer, nestedText, text } from "../../http.js";
import { atlassianBase } from "../../targets.js";
import { catalogFallback } from "../../fallback-text.js";
import { item, mapList, get, jiraHost, spec } from "../../catalog-entry.js";

export default spec("confluence", "Confluence", "work", { key: "confluence.connection.summary" }, { key: "confluence.connection.inbound" }, {
  token_label: { key: "confluence.connection.token-label" },
  token_placeholder: "your-site.atlassian.net|you@email|api-token",
  auth_help: { key: "confluence.connection.auth-help" },
  permission_host: "atlassian.net", additional_permission_hosts: ["api.atlassian.com"],
  identity: {
    request: (ctx) => get(`${atlassianBase(ctx, "confluence")}/wiki/rest/api/user/current`, bearer(ctx)),
    read: (json) => text(asRecord(json)?.displayName, asRecord(json)?.email),
  },
  feed: {
    request: (ctx) => get(`${atlassianBase(ctx, "confluence")}/wiki/rest/api/content/search?cql=${encodeURIComponent("type=page order by lastmodified desc")}&limit=20`, bearer(ctx)),
    read: (json, ctx) => mapList(asRecord(json)?.results, "confluence", (row) => {
      const path = nestedText(asRecord(row._links), ["webui"]);
      return item({
        externalId: `confluence-${text(row.id)}`,
        title: text(row.title) || catalogFallback("catalog.fallback.confluence-page", undefined, ctx.locale),
        url: path ? `https://${jiraHost(ctx)}/wiki${path.startsWith("/") ? path : `/${path}`}` : undefined,
        occurredAt: nestedText(asRecord(row.version), ["when"]),
      });
    }),
  },
});
