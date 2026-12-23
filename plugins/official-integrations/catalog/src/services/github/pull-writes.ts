import { arraySchema, nullableSchema, objectSchema, serviceAction } from "@molis-ai/molis-work-plugin-sdk";
import type { ActionSchema } from "@molis-ai/molis-work-contracts/platform/actions";
import { authAndRateFailures, idReceiptSchema as receipt, jsonContentTypeHeader, segment, str } from "../action-helpers.js";
import { flag } from "./pull-actions.js";

/**
 * What a person sends to a pull request. Every field goes out as it stands on the card they approve, so each is one GitHub takes, and what
 * GitHub refuses for sure is told apart from an answer that never came.
 */
const word = (key: string) => ({ title_text: { key: "github.field." + key } });
const repo = { owner: { ...segment, title: "Owner", ...word("owner") }, repository: { ...segment, title: "Repository", ...word("repository") } };
const number = { type: "integer", minimum: 1, title: "Pull request", ...word("number") } as const;
/** Text a person writes, as Markdown. */
const body = { type: "string", pattern: "\\S", contentMediaType: "text/markdown", title: "Comment", ...word("body") } as const;
const commit_id = { ...str, title: "Commit", ...word("commit") } as const, path = { ...str, title: "File", ...word("path") } as const;
const line = { type: "integer", minimum: 1, title: "Line", ...word("line") } as const, side = { type: "string", enum: ["LEFT", "RIGHT"], title: "Side", ...word("side") } as const;
const failures = { ...authAndRateFailures, 404: "not_found", 422: "invalid" } as const;
const made = objectSchema({ node_id: str, html_url: str });
const written = objectSchema({ id: str, url: nullableSchema(str) });

type Failures = Readonly<Record<string, "reauth_required" | "rate_limited" | "not_found" | "invalid">>;
const account = (method: "POST" | "PUT", at: string, definite_failures: Failures = failures) => ({ service_id: "github", methods: ["oauth", "token"], scopes: ["repo"], send: { method, path: at, definite_failures } }) as const;
const described = (id: string, title: string, description: string) => ({ title: `GitHub · ${title}`, description, title_text: { key: id }, description_text: { key: id + ".help" } });

/** A write whose fields, without those in its path, are the body GitHub gets. */
function post<const S extends ActionSchema>(id: string, title: string, description: string, at: string, input: S) {
  const use = account("POST", at), inPath = [...at.matchAll(/\{(\w+)\}/gu)].map(match => match[1]!);
  return serviceAction(id, { ...described(id, title, description), account: use, effect: "external_send", input, output: written }, async (fields, { request }) => {
    const content = Object.fromEntries(Object.entries(fields as Record<string, unknown>).filter(([name]) => !inPath.includes(name)));
    const { data } = await request(at, { method: "POST", headers: jsonContentTypeHeader, body: JSON.stringify(content), response: made });
    return { id: data.node_id, url: data.html_url };
  });
}

const comment = post("github.issue.comment", "Add a comment", "Comment on an issue or a pull request.", "/repos/{owner}/{repository}/issues/{number}/comments", objectSchema({ ...repo, number, body }));
const reply = post("github.pull.reply", "Reply in a thread", "Answer a thread on a pull request's code. `comment_id` is the thread's, from `github.pull.discussion`.",
  "/repos/{owner}/{repository}/pulls/{number}/comments/{comment_id}/replies", objectSchema({ ...repo, number, comment_id: { type: "integer", minimum: 1, title: "Thread", ...word("thread") }, body }));
const commentLine = post("github.pull.comment", "Comment on a line", "Start a thread on one line of a pull request's change, at the commit it was read at. `side` is LEFT for a removed line.",
  "/repos/{owner}/{repository}/pulls/{number}/comments", objectSchema({ ...repo, number, commit_id, path, line, side, body }));
const review = post("github.pull.review", "Review a pull request", "Post one review with its verdict and any comments on lines, at the commit it was read at.", "/repos/{owner}/{repository}/pulls/{number}/reviews",
  objectSchema({ ...repo, number, commit_id, event: { type: "string", enum: ["COMMENT", "APPROVE", "REQUEST_CHANGES"], title: "Verdict", ...word("verdict") }, body: { type: "string", contentMediaType: "text/markdown", title: "Summary", ...word("summary") },
    comments: { ...arraySchema(objectSchema({ path, line, side, body })), title: "Comments", ...word("comments") } }, ["owner", "repository", "number", "commit_id", "event"]));

const PULLS = "/repos/{owner}/{repository}/pulls";
const create = serviceAction("github.pull.create", {
  ...described("github.pull.create", "Open a pull request", "Open a pull request from a branch that is already on GitHub."), account: account("POST", PULLS), effect: "external_send",
  input: objectSchema({ ...repo, title: { ...str, title: "Title", ...word("title") }, head: { ...str, title: "From", ...word("head") }, base: { ...str, title: "Into", ...word("base") }, body: { type: "string", contentMediaType: "text/markdown", title: "Description", ...word("description") }, draft: { ...flag, title: "Draft", ...word("draft") } }),
  output: objectSchema({ id: str, number: { type: "integer" }, url: str }),
}, async ({ owner: _owner, repository: _repository, ...content }, { request }) => {
  const { data } = await request(PULLS, { method: "POST", headers: jsonContentTypeHeader, body: JSON.stringify(content), response: objectSchema({ node_id: str, number: { type: "integer" }, html_url: str }) });
  return { id: data.node_id, number: data.number, url: data.html_url };
});

const MERGE = "/repos/{owner}/{repository}/pulls/{number}/merge";
const merge = serviceAction("github.pull.merge", {
  ...described("github.pull.merge", "Merge a pull request", "Merge a pull request at the commit it was read at. GitHub refuses when its head has moved since."),
  // 405: it cannot be merged now; 409: the head is no longer this commit.
  account: account("PUT", MERGE, { ...failures, 405: "invalid", 409: "invalid" }), effect: "external_send",
  input: objectSchema({ ...repo, number, sha: { ...str, title: "Commit", ...word("commit") }, merge_method: { type: "string", enum: ["merge", "squash", "rebase"], title: "Method", ...word("method") } }), output: objectSchema({ id: str }),
}, async ({ sha, merge_method }, { request }) => {
  const { data } = await request(MERGE, { method: "PUT", headers: jsonContentTypeHeader, body: JSON.stringify({ sha, merge_method }), response: objectSchema({ sha: str, merged: { type: "boolean", const: true } }) });
  return { id: data.sha };
});

const RERUN = "/repos/{owner}/{repository}/actions/jobs/{job_id}/rerun";
const rerun = serviceAction("github.check.rerun", {
  ...described("github.check.rerun", "Run a check again", "Run one GitHub Actions job again on the same commit. `job_id` is the check's, from `github.pull.read`."),
  account: account("POST", RERUN), effect: "external_send",
  input: objectSchema({ ...repo, job_id: { type: "integer", minimum: 1, title: "Job", ...word("job") } }), output: objectSchema({ id: str }),
}, async ({ job_id }, { request }) => {
  await request(RERUN, { method: "POST", headers: jsonContentTypeHeader, body: "{}", response: objectSchema({}) });
  return { id: String(job_id) };
});

/** `resolveReviewThread` and its opposite exist in GraphQL only. */
const settling = (id: string, title: string, description: string, mutation: string) => {
  const document = `mutation($thread_id:ID!){result:${mutation}(input:{threadId:$thread_id}){record:thread{id}}}`;
  return serviceAction(id, { ...described(id, title, description), effect: "external_send", input: objectSchema({ thread_id: { ...str, title: "Thread", ...word("thread") } }), output: receipt,
    account: { service_id: "github", methods: ["oauth", "token"], scopes: ["repo"], send: { method: "POST", path: "/graphql", graphql: document, definite_failures: authAndRateFailures } } },
  async (variables, { request }) => {
    const { data } = await request("/graphql", { method: "POST", headers: jsonContentTypeHeader, body: JSON.stringify({ query: document, variables }), response: objectSchema({ data: objectSchema({ result: objectSchema({ record: receipt }) }) }) });
    return { id: data.data.result.record.id };
  });
};
const resolve = settling("github.thread.resolve", "Mark a thread as resolved", "Mark one thread on a pull request's code as resolved.", "resolveReviewThread");
const unresolve = settling("github.thread.unresolve", "Open a thread again", "Open a resolved thread on a pull request's code again.", "unresolveReviewThread");

export const pullWrites = [comment, reply, commentLine, review, create, merge, rerun, resolve, unresolve];
