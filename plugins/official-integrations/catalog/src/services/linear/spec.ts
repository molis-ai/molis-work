import { asRecord, nestedText, text } from "../../http.js";
import { item, mapList, post, nestedTextList, bareHeaders, spec } from "../../catalog-entry.js";

export default spec("linear", "Linear", "work", { key: "linear.connection.summary" }, { key: "linear.connection.inbound" }, {
  token_label: { key: "linear.connection.token-label" },
  token_placeholder: "lin_api_…",
  auth_help: { key: "linear.connection.auth-help" },
  permission_host: "api.linear.app",
  identity: {
    request: (ctx) => post("https://api.linear.app/graphql", bareHeaders(ctx), { query: "{ viewer { id name email } }" }),
    read: (json) => text(nestedText(asRecord(json), ["data", "viewer", "name"]), nestedText(asRecord(json), ["data", "viewer", "email"])),
  },
  feed: {
    request: (ctx) => post("https://api.linear.app/graphql", bareHeaders(ctx), {
      query: "{ issues(first: 20) { nodes { id identifier title url updatedAt assignee { name } } } }",
    }),
    read: (json) => mapList(nestedTextList(asRecord(json), ["data", "issues", "nodes"]), "linear", (row) => item({
      externalId: `linear-${text(row.id)}`,
      title: `${text(row.identifier)} ${text(row.title)}`.trim(),
      url: text(row.url) || undefined,
      occurredAt: text(row.updatedAt),
      author: nestedText(asRecord(row.assignee), ["name"]),
      kind: "issue",
    })),
  },
});
