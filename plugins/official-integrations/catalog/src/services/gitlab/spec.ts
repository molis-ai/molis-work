import { asRecord, CatalogLiveError, nestedText, text, USER_AGENT } from "../../http.js";
import { catalogFallback } from "../../fallback-text.js";
import { item, mapList, get, spec } from "../../catalog-entry.js";

export default spec("gitlab", "GitLab", "code", { key: "gitlab.connection.summary" }, { key: "gitlab.connection.inbound" }, {
  token_label: { key: "gitlab.connection.token-label" },
  token_placeholder: "glpat-…",
  auth_help: { key: "gitlab.connection.auth-help" },
  permission_host: "gitlab.com",
  identity: {
    request: (ctx) => get("https://gitlab.com/api/v4/user", { "PRIVATE-TOKEN": ctx.accessToken, Accept: "application/json", "User-Agent": USER_AGENT }),
    read: (json) => text(asRecord(json)?.username, asRecord(json)?.name),
  },
  feed: {
    request: (ctx) => get("https://gitlab.com/api/v4/events?per_page=20", { "PRIVATE-TOKEN": ctx.accessToken, Accept: "application/json", "User-Agent": USER_AGENT }),
    nextPage: (_json, headers) => {
      const page = headers.get("x-next-page")?.trim();
      if (!page) return null;
      if (!/^[1-9][0-9]*$/u.test(page)) throw new CatalogLiveError("provider", undefined, "Invalid GitLab page number");
      return { page };
    },
    read: (json, ctx) => mapList(json, "gitlab", (row) => item({
      externalId: `gitlab-${text(row.id)}`,
      title: text(row.action_name, nestedText(asRecord(row.target_title ? { t: row.target_title } : row), ["t"])) || catalogFallback("catalog.fallback.gitlab-activity", undefined, ctx.locale),
      summary: text(nestedText(asRecord(row.project), ["path_with_namespace"]), row.target_type),
      occurredAt: text(row.created_at),
      author: nestedText(asRecord(row.author), ["username"]),
      kind: text(row.target_type) === "MergeRequest" ? "pr" : text(row.target_type) === "Issue" ? "issue" : "update",
    })),
  },
});
