import { arraySchema, objectSchema, serviceAction, type ServiceCall } from "@molis-ai/molis-work-plugin-sdk";
import type { ServiceActions } from "../../service-actions.js";
import { authAndRateFailures, cursor, cutPosition, deliverMutation, idReceiptSchema as receipt, nonNegativeIntSchema as count, segment, str } from "../action-helpers.js";
import { pullReads } from "./pull-actions.js";
import { pullWrites } from "./pull-writes.js";

const issue = objectSchema({ number: count, title: str, html_url: str, state: str });
// Numbers repeat across repositories and addresses change when one is renamed. The node ID does neither.
const hit = objectSchema({ node_id: str, ...issue.properties });
const results = objectSchema({ items: arraySchema(hit), total_count: count, incomplete_results: { type: "boolean" } });

const account = { service_id: "github", methods: ["oauth", "token"] } as const;
const searchInput = objectSchema({ query: str, cursor }, ["query"]);
const searchOutput = objectSchema({ items: arraySchema(hit), next_cursor: cursor, more: { type: "boolean" }, total: count, incomplete: { type: "boolean" }, omitted: count });

async function find(query: string, { request, cursor }: ServiceCall) {
  // GitHub Search returns at most 1,000 hits. Keep pages small enough for issues with long bodies.
  const position = cutPosition(cursor), page = Number(position.at ?? "1");
  const params = new URLSearchParams({ q: query, per_page: "25", page: String(page) });
  const { data, hasNext } = await request(`/search/issues?${params}`, { headers: { accept: "application/vnd.github+json" }, response: results });
  // GitHub marks an answer incomplete when it ran out of time, one page at a time.
  const goes = hasNext && page < 40, cut = position.cut || data.incomplete_results, omitted = Math.max(0, data.total_count - 1000);
  return { items: data.items.map(({ node_id, number, title, html_url, state }) => ({ node_id, number, title, html_url, state })),
    next_cursor: goes ? position.next(String(page + 1), cut) : null, more: goes || cut || omitted > 0,
    total: data.total_count, incomplete: data.incomplete_results, omitted };
}

const search = serviceAction("github.issue.search", {
  title: "Search issues", description: "Search GitHub issues visible to the selected account.",
  title_text: { key: "github.issue.search" }, description_text: { key: "github.issue.description" },
  account, effect: "read", finds: true, result_items: { list: "items", id: "node_id", title: "title" }, input: searchInput, output: searchOutput,
}, ({ query }, call) => find(query + " is:issue", call));

const pulls = serviceAction("github.pull.search", {
  title: "GitHub · Search pull requests", description: "Search GitHub pull requests visible to this account.",
  title_text: { key: "github.pull.search" }, description_text: { key: "github.pull.search.help" },
  account, effect: "read", finds: true, result_items: { list: "items", id: "node_id", title: "title" }, input: searchInput, output: searchOutput,
}, ({ query }, call) => find(query + " is:pr", call));

const repo = { owner: segment, repository: segment };
const detail = objectSchema({ ...hit.properties, repository_url: str });
const comment = objectSchema({ body: { type: "string" }, html_url: str });

const read = serviceAction("github.issue.read", {
  title: "GitHub · Read an issue or pull request", description: "Read the description and conversation comments on GitHub.",
  title_text: { key: "github.issue.read" }, description_text: { key: "github.issue.read.help" },
  account, effect: "read",
  input: objectSchema({ ...repo, number: { type: "integer", minimum: 1 }, cursor }, ["owner", "repository", "number"]),
  output: objectSchema({ ...detail.properties, body: cursor, comments: arraySchema(comment), next_cursor: cursor }),
}, async ({ owner, repository, number }, { request, cursor, refuse }) => {
  const path = `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repository)}/issues/${number}`;
  const page = Number(cursor.read() ?? "1");
  const { data } = await request(path, { response: detail });
  if (data.number !== number) return refuse("upstream");
  const { data: comments, hasNext } = await request(path + "/comments?page=" + page, { response: arraySchema(comment) });
  const { title, html_url, state, node_id, repository_url } = data;
  const body = Reflect.get(data, "body");
  return { number, title, html_url, state, node_id, repository_url, body: typeof body === "string" ? body : null,
    comments: comments.map(({ body, html_url }) => ({ body, html_url })), next_cursor: hasNext ? cursor.next(String(page + 1)) : null };
});

const file = objectSchema({ path: str, sha: str, content: { type: "string" }, encoding: { type: "string", const: "base64" } });

const readFile = serviceAction("github.file.read", {
  title: "GitHub · Read a repository file", description: "Read a GitHub file as Base64 at a branch, tag or commit.",
  title_text: { key: "github.file.read" }, description_text: { key: "github.file.read.help" },
  account, effect: "read",
  input: objectSchema({ ...repo, path: { ...arraySchema(segment), minItems: 1 }, ref: str }, ["owner", "repository", "path"]), output: file,
}, async ({ owner, repository, path, ref }, { request, refuse }) => {
  const route = `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repository)}/contents/${path.map(encodeURIComponent).join("/")}`;
  const { data: { path: filename, sha, content, encoding } } = await request(route + (ref ? "?ref=" + encodeURIComponent(ref) : ""), { response: file });
  if (filename !== path.join("/")) return refuse("upstream");
  return { path: filename, sha, content, encoding };
});

const send = { method: "POST", path: "/graphql", definite_failures: authAndRateFailures } as const;
const response = objectSchema({ data: objectSchema({ result: objectSchema({ record: receipt }) }) });

const { deliver, deliverTo } = deliverMutation(send.path, response, data => data.data.result.record.id);

const create = serviceAction("github.issue.create", {
  title: "GitHub · Create an issue", description: "Create a GitHub issue in the repository identified by its node ID.",
  title_text: { key: "github.issue.create" }, description_text: { key: "github.issue.create.help" },
  account: { service_id: "github", methods: ["oauth", "token"], scopes: ["repo"], send }, effect: "external_send",
  input: objectSchema({
    query: { type: "string", const: "mutation($repositoryId:ID!,$title:String!,$body:String){result:createIssue(input:{repositoryId:$repositoryId,title:$title,body:$body}){record:issue{id}}}" },
    variables: { ...objectSchema({ repositoryId: str, title: str, body: str }, ["repositoryId", "title"]), additionalProperties: false },
  }), output: receipt,
}, deliver);

const close = { method: "PATCH", path: "/repos/{owner}/{repository}/issues/{number}",
  definite_failures: { ...authAndRateFailures, 404: "not_found", 422: "invalid" } } as const;
const closeIssue = serviceAction("github.issue.close", {
  title: "GitHub · Close issue", description: "Close a GitHub issue by repository and issue number.",
  title_text: { key: "github.issue.close" }, description_text: { key: "github.issue.close.help" },
  account: { ...account, scopes: ["repo"], send: close }, effect: "external_send",
  input: objectSchema({ ...repo, number: { type: "integer", minimum: 1 }, state: { type: "string", const: "closed" } }), output: receipt,
}, async ({ number, state }, { request, refuse }) => {
  const { data } = await request(close.path, { method: close.method, headers: { "content-type": "application/json" },
    body: JSON.stringify({ state }), response: objectSchema({ node_id: str, number: count, state: { type: "string", const: "closed" } }, ["node_id", "state"]) });
  if (data.number !== undefined && data.number !== number) return refuse();
  return { id: data.node_id };
});

const reopenIssue = serviceAction("github.issue.reopen", {
  title: "GitHub · Reopen issue", description: "Reopen the GitHub issue identified by its node ID.",
  title_text: { key: "github.issue.reopen" }, description_text: { key: "github.issue.reopen.help" },
  account: { service_id: "github", methods: ["oauth", "token"], scopes: ["repo"], send }, effect: "external_send",
  input: objectSchema({
    query: { type: "string", const: "mutation($id:ID!){result:reopenIssue(input:{issueId:$id}){record:issue{id}}}" },
    variables: { ...objectSchema({ id: str }), additionalProperties: false },
  }), output: receipt,
}, (input, call) => deliverTo(input, call, input.variables.id));

const closePullRequest = serviceAction("github.pull.close", {
  title: "GitHub · Close pull request", description: "Close the GitHub pull request identified by its node ID.",
  title_text: { key: "github.pull.close" }, description_text: { key: "github.pull.close.help" },
  account: { service_id: "github", methods: ["oauth", "token"], scopes: ["repo"], send }, effect: "external_send",
  input: objectSchema({
    query: { type: "string", const: "mutation($id:ID!){result:closePullRequest(input:{pullRequestId:$id}){record:pullRequest{id}}}" },
    variables: { ...objectSchema({ id: str }), additionalProperties: false },
  }), output: receipt,
}, (input, call) => deliverTo(input, call, input.variables.id));

const reopenPullRequest = serviceAction("github.pull.reopen", {
  title: "GitHub · Reopen pull request", description: "Reopen the GitHub pull request identified by its node ID.",
  title_text: { key: "github.pull.reopen" }, description_text: { key: "github.pull.reopen.help" },
  account: { service_id: "github", methods: ["oauth", "token"], scopes: ["repo"], send }, effect: "external_send",
  input: objectSchema({
    query: { type: "string", const: "mutation($id:ID!){result:reopenPullRequest(input:{pullRequestId:$id}){record:pullRequest{id}}}" },
    variables: { ...objectSchema({ id: str }), additionalProperties: false },
  }), output: receipt,
}, (input, call) => deliverTo(input, call, input.variables.id));

export default { actions: [search, pulls, ...pullReads, ...pullWrites, read, readFile, create, closeIssue, reopenIssue, closePullRequest, reopenPullRequest], additional_scopes: ["repo"], scope_upgrade: "incremental" } satisfies ServiceActions;
