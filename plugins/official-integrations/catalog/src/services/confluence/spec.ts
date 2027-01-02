import { asRecord, bearer, nestedText, text } from "../../http.js";
import { atlassianBase, item, mapList, pageToken, get, jiraHost, spec, withParam } from "../../catalog-entry.js";
import { catalogFallback } from "../../fallback-text.js";

export default spec("confluence", "Confluence", "work", { key: "confluence.connection.summary" }, { key: "confluence.connection.inbound" }, {
  token_label: { key: "confluence.connection.token-label" },
  token_placeholder: "your-site.atlassian.net|you@email|api-token",
  auth_help: { key: "confluence.connection.auth-help" },
  permission_host: "atlassian.net", additional_permission_hosts: ["api.atlassian.com"],
  account_id: [["context:cloud_id"], ["identity:/accountId"]],
  identity: {
    request: (ctx) => get(`${atlassianBase(ctx, "confluence")}/wiki/rest/api/user/current`, bearer(ctx)),
    read: (json) => text(asRecord(json)?.displayName, asRecord(json)?.email),
  },
  feed: {
    // Without `expand` a page comes without its version, and so without the time it changed.
    request: (ctx, { page }) => get(withParam(`${atlassianBase(ctx, "confluence")}/wiki/rest/api/content/search?cql=${encodeURIComponent("type=page order by lastmodified desc")}&expand=version&limit=50`, "cursor", page), bearer(ctx)),
    next: json => {
      const link = nestedText(asRecord(json), ["_links", "next"]);
      return pageToken(!!link, new URLSearchParams(link.split("?")[1]).get("cursor") ?? "");
    },
    read: (json, ctx) => mapList(asRecord(json)?.results, "confluence", (row) => {
      const path = nestedText(asRecord(row._links), ["webui"]);
      return item("confluence", text(row.id), {
        title: text(row.title) || catalogFallback("catalog.fallback.confluence-page", undefined, ctx.locale),
        url: path ? `https://${jiraHost(ctx)}/wiki${path.startsWith("/") ? path : `/${path}`}` : undefined,
        occurredAt: nestedText(asRecord(row.version), ["when"]),
      });
    }),
  },
});
