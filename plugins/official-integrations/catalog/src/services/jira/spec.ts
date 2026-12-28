import { asRecord, bearer, text } from "../../http.js";
import { atlassianBase, item, mapList, pageToken, get, jiraHost, spec, withParam } from "../../catalog-entry.js";

export default spec("jira", "Jira", "work", { key: "jira.connection.summary" }, { key: "jira.connection.inbound" }, {
  token_label: { key: "jira.connection.token-label" },
  token_placeholder: "your-site.atlassian.net|you@email|api-token",
  auth_help: { key: "jira.connection.auth-help" },
  permission_host: "atlassian.net", additional_permission_hosts: ["api.atlassian.com"],
  account_id: [["context:cloud_id"], ["identity:/accountId"]],
  identity: {
    request: (ctx) => get(`${atlassianBase(ctx, "jira")}/rest/api/3/myself`, bearer(ctx)),
    read: (json) => text(asRecord(json)?.displayName, asRecord(json)?.emailAddress),
  },
  feed: {
    request: (ctx, { page }) => get(withParam(`${atlassianBase(ctx, "jira")}/rest/api/3/search/jql?jql=${encodeURIComponent("assignee=currentUser() ORDER BY updated DESC")}&maxResults=50&fields=summary,updated`, "nextPageToken", page), bearer(ctx)),
    next: json => pageToken(asRecord(json)?.isLast === false, text(asRecord(json)?.nextPageToken)),
    read: (json, ctx) => mapList(asRecord(json)?.issues, "jira", (row) => {
      const fields = asRecord(row.fields);
      return item("jira", text(row.id, row.key), {
        title: `${text(row.key)} ${text(fields?.summary)}`.trim(),
        url: text(row.key) ? `https://${jiraHost(ctx)}/browse/${text(row.key)}` : undefined,
        occurredAt: text(fields?.updated),
        kind: "issue",
      });
    }),
  },
});
