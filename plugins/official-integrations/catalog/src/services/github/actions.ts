import { arraySchema, objectSchema, serviceAction, type ServiceCall } from "@molis-ai/molis-work-plugin-sdk";
import type { ServiceActions } from "../../service-actions.js";

const str = { type: "string", minLength: 1 } as const;
const count = { type: "integer", minimum: 0 } as const;
const cursor = { type: ["string", "null"] } as const;
const issue = objectSchema({ number: count, title: str, html_url: str, state: str });
const results = objectSchema({ items: arraySchema(issue), total_count: count, incomplete_results: { type: "boolean" } });

const segment = { ...str, pattern: "^(?!\\.{1,2}$)[^/]+$" } as const;
const account = { service_id: "github", methods: ["oauth", "token"] } as const;
const searchInput = objectSchema({ query: str, cursor }, ["query"]);
const searchOutput = objectSchema({ items: arraySchema(issue), next_cursor: cursor, total: count, incomplete: { type: "boolean" }, omitted: count });

async function find(query: string, { request, cursor }: ServiceCall) {
  // GitHub Search returns at most 1,000 hits. Keep pages small enough for issues with long bodies.
  const page = Number(cursor.read() ?? "1");
  const params = new URLSearchParams({ q: query, per_page: "25", page: String(page) });
  const { data, hasNext } = await request(`/search/issues?${params}`, { headers: { accept: "application/vnd.github+json" }, response: results });
  return { items: data.items.map(({ number, title, html_url, state }) => ({ number, title, html_url, state })),
    next_cursor: hasNext && page < 40 ? cursor.next(String(page + 1)) : null,
    total: data.total_count, incomplete: data.incomplete_results, omitted: Math.max(0, data.total_count - 1000) };
}

const search = serviceAction("github.issue.search", {
  title: "Search issues", description: "Search GitHub issues visible to the selected account.",
  title_text: { key: "github.issue.search" }, description_text: { key: "github.issue.description" },
  account, effect: "read", input: searchInput, output: searchOutput,
}, ({ query }, call) => find(query + " is:issue", call));

const pulls = serviceAction("github.pull.search", {
  title: "GitHub · Search pull requests", description: "Search GitHub pull requests visible to this account.",
  title_text: { key: "github.pull.search" }, description_text: { key: "github.pull.search.help" },
  account, effect: "read", input: searchInput, output: searchOutput,
}, ({ query }, call) => find(query + " is:pr", call));

const repo = { owner: segment, repository: segment };
const detail = objectSchema({ ...issue.properties, node_id: str, repository_url: str });
const comment = objectSchema({ body: { type: "string" }, html_url: str });

const read = serviceAction("github.issue.read", {
  title: "GitHub · Read an issue or pull request", description: "Read the description and conversation comments on GitHub.",
  title_text: { key: "github.issue.read" }, description_text: { key: "github.issue.read.help" },
  account, effect: "read",
  input: objectSchema({ ...repo, number: { type: "integer", minimum: 1 }, cursor }, ["owner", "repository", "number"]),
  output: objectSchema({ ...detail.properties, body: cursor, comments: arraySchema(comment), next_cursor: cursor }),
}, async ({ owner, repository, number }, { request, cursor }) => {
  const path = `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repository)}/issues/${number}`;
  const page = Number(cursor.read() ?? "1");
  const { data } = await request(path, { response: detail });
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
}, async ({ owner, repository, path, ref }, { request }) => {
  const route = `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repository)}/contents/${path.map(encodeURIComponent).join("/")}`;
  const { data: { path: filename, sha, content, encoding } } = await request(route + (ref ? "?ref=" + encodeURIComponent(ref) : ""), { response: file });
  return { path: filename, sha, content, encoding };
});

const definite_failures = { "401": "reauth_required", "429": "rate_limited" } as const;
const send = { method: "POST", path: "/graphql", definite_failures } as const;
const receipt = objectSchema({ id: str });
const response = objectSchema({ data: objectSchema({ result: objectSchema({ record: receipt }) }) });

// Only the declared mutation and its variables may be submitted for review.
async function deliver(input: unknown, { request }: ServiceCall) {
  const { data } = await request(send.path, { method: send.method, headers: { "content-type": "application/json" },
    body: JSON.stringify(input), response });
  return { id: data.data.result.record.id };
}

const create = serviceAction("github.issue.create", {
  title: "GitHub · Create an issue", description: "Create a GitHub issue in the repository identified by its node ID.",
  title_text: { key: "github.issue.create" }, description_text: { key: "github.issue.create.help" },
  account: { service_id: "github", methods: ["oauth", "token"], scopes: ["repo"], send }, effect: "external_send",
  input: objectSchema({
    query: { type: "string", const: "mutation($repositoryId:ID!,$title:String!,$body:String){result:createIssue(input:{repositoryId:$repositoryId,title:$title,body:$body}){record:issue{id}}}" },
    variables: { ...objectSchema({ repositoryId: str, title: str, body: str }, ["repositoryId", "title"]), additionalProperties: false },
  }), output: receipt,
}, deliver);

const postComment = serviceAction("github.issue.comment", {
  title: "GitHub · Add a comment", description: "Comment on the specified GitHub issue or pull request.",
  title_text: { key: "github.issue.comment" }, description_text: { key: "github.issue.comment.help" },
  account: { service_id: "github", methods: ["oauth", "token"], scopes: ["repo"], send }, effect: "external_send",
  input: objectSchema({
    query: { type: "string", const: "mutation($subjectId:ID!,$body:String!){result:addComment(input:{subjectId:$subjectId,body:$body}){record:subject{id}}}" },
    variables: { ...objectSchema({ subjectId: str, body: str }), additionalProperties: false },
  }), output: receipt,
}, deliver);

const close = { method: "PATCH", path: "/repos/{owner}/{repository}/issues/{number}",
  definite_failures: { ...definite_failures, "404": "not_found", "422": "invalid" } } as const;
const closeIssue = serviceAction("github.issue.close", {
  title: "GitHub · Close issue", description: "Close a GitHub issue by repository and issue number.",
  title_text: { key: "github.issue.close" }, description_text: { key: "github.issue.close.help" },
  account: { ...account, scopes: ["repo"], send: close }, effect: "external_send",
  input: objectSchema({ ...repo, number: { type: "integer", minimum: 1 }, state: { type: "string", const: "closed" } }), output: receipt,
}, async ({ state }, { request }) => {
  const { data } = await request(close.path, { method: close.method, headers: { "content-type": "application/json" },
    body: JSON.stringify({ state }), response: objectSchema({ node_id: str, state: { type: "string", const: "closed" } }) });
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
}, deliver);

const closePullRequest = serviceAction("github.pull.close", {
  title: "GitHub · Close pull request", description: "Close the GitHub pull request identified by its node ID.",
  title_text: { key: "github.pull.close" }, description_text: { key: "github.pull.close.help" },
  account: { service_id: "github", methods: ["oauth", "token"], scopes: ["repo"], send }, effect: "external_send",
  input: objectSchema({
    query: { type: "string", const: "mutation($id:ID!){result:closePullRequest(input:{pullRequestId:$id}){record:pullRequest{id}}}" },
    variables: { ...objectSchema({ id: str }), additionalProperties: false },
  }), output: receipt,
}, deliver);

const reopenPullRequest = serviceAction("github.pull.reopen", {
  title: "GitHub · Reopen pull request", description: "Reopen the GitHub pull request identified by its node ID.",
  title_text: { key: "github.pull.reopen" }, description_text: { key: "github.pull.reopen.help" },
  account: { service_id: "github", methods: ["oauth", "token"], scopes: ["repo"], send }, effect: "external_send",
  input: objectSchema({
    query: { type: "string", const: "mutation($id:ID!){result:reopenPullRequest(input:{pullRequestId:$id}){record:pullRequest{id}}}" },
    variables: { ...objectSchema({ id: str }), additionalProperties: false },
  }), output: receipt,
}, deliver);

export default { actions: [search, pulls, read, readFile, create, postComment, closeIssue, reopenIssue, closePullRequest, reopenPullRequest], additional_scopes: ["repo"], scope_upgrade: "incremental" } satisfies ServiceActions;
