import { arraySchema, objectSchema, serviceAction } from "@molis-ai/molis-work-plugin-sdk";
import type { ServiceActions } from "../../service-actions.js";
import { cursor, nonNegativeIntSchema as count, requestFailures, segment, str } from "../action-helpers.js";

const account = { service_id: "jira", methods: ["oauth", "token"] } as const;
const reader = { ...account, scopes: ["read:jira-work"] };
const fields = objectSchema({ summary: str, status: objectSchema({ name: str }) });
const issue = objectSchema({ key: str, fields });
const task = objectSchema({ key: str, summary: str, status: str });
// Moving an issue to another project changes its key and keeps its id.
const found = objectSchema({ id: str, ...task.properties });
const comment = objectSchema({ id: str, body: { type: "string" } });

const search = serviceAction("jira.task.search", {
  title: "Jira · Search tasks", description: "Search Jira issues using JQL.",
  title_text: { key: "jira.task.search" }, description_text: { key: "jira.task.search.help" },
  account: reader, effect: "read", finds: true, result_items: { list: "items", id: "id", title: "summary" }, input: objectSchema({ jql: str, cursor }, ["jql"]),
  output: objectSchema({ items: arraySchema(found), next_cursor: cursor }),
}, async ({ jql }, { request, cursor, refuse }) => {
  const params = new URLSearchParams({ jql, fields: "summary,status" });
  const token = cursor.read();
  if (token) params.set("nextPageToken", token);
  const { data } = await request("/rest/api/3/search/jql?" + params, {
    response: objectSchema({ issues: arraySchema(objectSchema({ id: str, ...issue.properties })), nextPageToken: str, isLast: { type: "boolean" } }, ["issues"]),
  });
  if (data.isLast === false && !data.nextPageToken || token && data.nextPageToken === token) return refuse("upstream");
  return { items: data.issues.map(({ id, key, fields }) => ({ id, key, summary: fields.summary, status: fields.status.name })),
    next_cursor: data.nextPageToken ? cursor.next(data.nextPageToken) : null };
});

const read = serviceAction("jira.task.read", {
  title: "Jira · Read a task", description: "Read a Jira issue and comments by key.",
  title_text: { key: "jira.task.read" }, description_text: { key: "jira.task.read.help" },
  account: reader, effect: "read", input: objectSchema({ key: segment, cursor }, ["key"]),
  output: objectSchema({ ...task.properties, description: cursor, comments: arraySchema(comment), next_cursor: cursor }),
}, async ({ key }, { request, cursor, refuse }) => {
  // Jira v2 returns descriptions and comments as text.
  const path = "/rest/api/2/issue/" + encodeURIComponent(key);
  const start = Number(cursor.read() ?? "0");
  const { data } = await request(path + "?fields=summary,status,description", { response: issue });
  const { data: page } = await request(path + "/comment?startAt=" + start, {
    response: objectSchema({ comments: arraySchema(comment), total: count }),
  });
  const description = Reflect.get(data.fields, "description");
  const next = start + page.comments.length;
  if (next < page.total && next === start) return refuse("upstream");
  return { key: data.key, summary: data.fields.summary, status: data.fields.status.name,
    description: typeof description === "string" ? description : null, comments: page.comments.map(({ id, body }) => ({ id, body })),
    next_cursor: next < page.total ? cursor.next(String(next)) : null };
});

const send = { definite_failures: requestFailures, method: "POST", path: "/rest/api/3/issue" } as const;
const receipt = objectSchema({ id: str, key: str });

const reference = { ...objectSchema({ id: str }), additionalProperties: false };
const create = serviceAction("jira.task.create", {
  title: "Jira · Create a task", description: "Create a Jira issue with a project ID, issue type ID and summary.",
  title_text: { key: "jira.task.create" }, description_text: { key: "jira.task.create.help" },
  account: { ...account, scopes: ["write:jira-work"], send }, effect: "external_send",
  input: objectSchema({ fields: { ...objectSchema({
    project: reference, issuetype: reference, summary: str,
  }), additionalProperties: false } }), output: receipt,
}, async (input, { request }) => {
  const { data: { id, key } } = await request(send.path, { method: send.method,
    headers: { "content-type": "application/json" }, body: JSON.stringify(input), response: receipt });
  return { id, key };
});

const empty = { ...account, scopes: ["write:jira-work"], response: "empty" } as const;
const changed = objectSchema({ issue: str });
const edit = { method: "PUT", path: "/rest/api/3/issue/{issue}", definite_failures: requestFailures } as const;
const update = serviceAction("jira.task.update", {
  title: "Jira · Edit a task", description: "Change a Jira issue's summary, assignee or due date.",
  title_text: { key: "jira.task.update" }, description_text: { key: "jira.task.update.help" },
  account: { ...empty, send: edit }, effect: "external_send",
  input: objectSchema({ issue: segment, fields: { ...objectSchema({
    summary: str, assignee: { ...objectSchema({ accountId: str }), additionalProperties: false }, duedate: { type: "string", format: "date" },
  }, []), minProperties: 1, additionalProperties: false } }), output: changed,
}, async ({ issue, fields }, { request }) => {
  await request(edit.path, { method: edit.method, headers: { "content-type": "application/json" },
    body: JSON.stringify({ fields }), response: { type: "null" } });
  return { issue };
});

const transition = { method: "POST", path: "/rest/api/3/issue/{issue}/transitions", definite_failures: requestFailures } as const;
const state = serviceAction("jira.task.transition", {
  title: "Jira · Change task status", description: "Apply a workflow transition to one Jira issue by transition ID.",
  title_text: { key: "jira.task.transition" }, description_text: { key: "jira.task.transition.help" },
  account: { ...empty, send: transition }, effect: "external_send",
  input: objectSchema({ issue: segment, transition: reference }), output: changed,
}, async ({ issue, transition: change }, { request }) => {
  await request(transition.path, { method: transition.method, headers: { "content-type": "application/json" },
    body: JSON.stringify({ transition: change }), response: { type: "null" } });
  return { issue };
});

const post = { method: "POST", path: "/rest/api/2/issue/{issue}/comment", definite_failures: requestFailures } as const;
const postComment = serviceAction("jira.task.comment", {
  title: "Jira · Comment on a task", description: "Post a text comment on a Jira issue by key or ID.",
  title_text: { key: "jira.task.comment" }, description_text: { key: "jira.task.comment.help" },
  account: { ...account, scopes: ["write:jira-work"], send: post }, effect: "external_send",
  input: objectSchema({ issue: segment, body: str }), output: objectSchema({ id: str }),
}, async ({ body }, { request }) => {
  const { data } = await request(post.path, { method: post.method, headers: { "content-type": "application/json" },
    body: JSON.stringify({ body }), response: objectSchema({ id: str }) });
  return { id: data.id };
});

export default { actions: [search, read, create, update, state, postComment], additional_scopes: ["write:jira-work"], scope_upgrade: "reconnect" } satisfies ServiceActions;
