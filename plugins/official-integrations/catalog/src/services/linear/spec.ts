import { asRecord, nestedText, text } from "../../http.js";
import { item, mapList, pageToken, post, nestedTextList, bareHeaders, spec, homeAccount, closed, readPost } from "../../catalog-entry.js";

const API = "https://api.linear.app/graphql";
const VIEWER = { query: "{ viewer { id name email } }" };
const ISSUES = { query: "query Issues($after: String) { issues(first: 50, orderBy: updatedAt, after: $after) { nodes { id identifier title url updatedAt assignee { name } } pageInfo { hasNextPage endCursor } } }" };

export default spec("linear", "Linear", "work", { key: "linear.connection.summary" }, { key: "linear.connection.inbound" }, {
  token_label: { key: "linear.connection.token-label" },
  token_placeholder: "lin_api_…",
  auth_help: { key: "linear.connection.auth-help" },
  permission_host: "api.linear.app",
  account_id: homeAccount("/data/viewer/id"),
  read_posts: [readPost(API, VIEWER), readPost(API, ISSUES, { variables: closed({ after: { anyOf: [{ type: "string" }, { type: "null" }] } }) })],
  identity: {
    request: (ctx) => post(API, bareHeaders(ctx), VIEWER),
    read: (json) => text(nestedText(asRecord(json), ["data", "viewer", "name"]), nestedText(asRecord(json), ["data", "viewer", "email"])),
  },
  feed: {
    request: (ctx, { page }) => post(API, bareHeaders(ctx), { ...ISSUES, variables: { after: page || null } }),
    next: json => {
      const info = asRecord(nestedTextList(asRecord(json), ["data", "issues", "pageInfo"]));
      return info?.hasNextPage === true ? pageToken(true, text(info.endCursor)) : "";
    },
    read: (json) => mapList(nestedTextList(asRecord(json), ["data", "issues", "nodes"]), "linear", (row) => item("linear", text(row.id), {
      title: `${text(row.identifier)} ${text(row.title)}`.trim(),
      url: text(row.url) || undefined,
      occurredAt: text(row.updatedAt),
      author: nestedText(asRecord(row.assignee), ["name"]),
      kind: "issue",
    })),
  },
});
