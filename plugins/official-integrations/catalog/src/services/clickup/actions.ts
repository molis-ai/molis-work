import { arraySchema, objectSchema, serviceAction } from "@molis-ai/molis-work-plugin-sdk";
import type { ServiceActions } from "../../service-actions.js";
import { cursor, definite_failures, idReceiptSchema as receipt, jsonContentTypeHeader as headers, segment, str } from "../action-helpers.js";

const account = { service_id: "clickup", methods: ["oauth", "token"] } as const;
const task = objectSchema({ id: str, name: str, status: objectSchema({ status: str }), url: str });
const summary = objectSchema({ id: str, name: str, status: str, url: str });
const comment = objectSchema({ id: str, date: str, comment_text: { type: "string" } });

const search = serviceAction("clickup.task.search", {
  title: "ClickUp · Find tasks", description: "Filter ClickUp workspace tasks by status, assignee or tag.",
  title_text: { key: "clickup.task.search" }, description_text: { key: "clickup.task.search.help" },
  account, effect: "read", finds: true, result_items: { list: "items", id: "id", title: "name" },
  input: objectSchema({ workspace: segment, status: str, assignee: str, tag: str, cursor }, ["workspace"]),
  output: objectSchema({ items: arraySchema(summary), next_cursor: cursor }),
}, async ({ workspace, status, assignee, tag }, { request, cursor }) => {
  const page = Number(cursor.read() ?? "0");
  const params = new URLSearchParams({ page: String(page), include_closed: "true" });
  if (status) params.set("statuses[]", status);
  if (assignee) params.set("assignees[]", assignee);
  if (tag) params.set("tags[]", tag);
  const { data } = await request("/api/v2/team/" + encodeURIComponent(workspace) + "/task?" + params, {
    response: objectSchema({ tasks: arraySchema(task), last_page: { type: "boolean" } }),
  });
  return { items: data.tasks.map(({ id, name, status, url }) => ({ id, name, status: status.status, url })),
    next_cursor: data.last_page ? null : cursor.next(String(page + 1)) };
});

const read = serviceAction("clickup.task.read", {
  title: "ClickUp · Read a task", description: "Read one ClickUp task and its comments.",
  title_text: { key: "clickup.task.read" }, description_text: { key: "clickup.task.read.help" },
  account, effect: "read", input: objectSchema({ id: segment, cursor }, ["id"]),
  output: objectSchema({ ...summary.properties, description: { type: "string" }, comments: arraySchema(comment), next_cursor: cursor }),
}, async ({ id }, { request, cursor, refuse }) => {
  const path = "/api/v2/task/" + encodeURIComponent(id);
  const start = cursor.read();
  const { data } = await request(path, { response: objectSchema({ ...task.properties, description: { type: "string" } }) });
  if (data.id !== id) return refuse("upstream");
  const { data: { comments } } = await request(path + "/comment" + (start ? "?" + start : ""),
    { response: objectSchema({ comments: arraySchema(comment) }) });
  // ClickUp returns 25 comments per page and requires both the time and ID of the last one.
  const last = comments.at(-1);
  const next = last && comments.length === 25 ? new URLSearchParams({ start: last.date, start_id: last.id }) : null;
  if (next && String(next) === start) return refuse("upstream");
  return { id: data.id, name: data.name, status: data.status.status, url: data.url, description: data.description,
    comments: comments.map(({ id, date, comment_text }) => ({ id, date, comment_text })), next_cursor: next ? cursor.next(String(next)) : null };
});

// Access is granted per workspace. ClickUp does not issue scope strings.
const writer = { ...account, scopes: [] };
const users = arraySchema({ type: "integer" });
const fields = { name: str, status: str, due_date: { type: "integer" }, due_date_time: { type: "boolean" } } as const;
const add = { method: "POST", path: "/api/v2/list/{list_id}/task", definite_failures } as const;
const create = serviceAction("clickup.task.create", {
  title: "ClickUp · Create a task", description: "Create a task in a list. Supply due_date in Unix milliseconds.",
  title_text: { key: "clickup.task.create" }, description_text: { key: "clickup.task.create.help" },
  account: { ...writer, send: add }, effect: "external_send",
  input: objectSchema({ list_id: segment, ...fields, assignees: users }, ["list_id", "name"]), output: receipt,
}, async ({ list_id, ...body }, { request }) => {
  const { data } = await request(add.path, { method: add.method, headers, body: JSON.stringify(body), response: receipt });
  return { id: data.id };
});

const edit = { method: "PUT", path: "/api/v2/task/{task_id}", definite_failures } as const;
const update = serviceAction("clickup.task.update", {
  title: "ClickUp · Update a task", description: "Change the name, status, assignees or due date in Unix milliseconds.",
  title_text: { key: "clickup.task.update" }, description_text: { key: "clickup.task.update.help" },
  account: { ...writer, send: edit }, effect: "external_send",
  input: objectSchema({ task_id: segment, ...fields, assignees: { ...objectSchema({ add: users, rem: users }, []),
    minProperties: 1, additionalProperties: false } }, ["task_id"]), output: receipt,
}, async ({ task_id, ...body }, { request, refuse }) => {
  if (!Object.keys(body).length) return refuse("invalid");
  const { data } = await request(edit.path, { method: edit.method, headers, body: JSON.stringify(body), response: receipt });
  if (data.id !== task_id) return refuse();
  return { id: data.id };
});

const comments = { method: "POST", path: "/api/v2/task/{task_id}/comment", definite_failures } as const;
const post = serviceAction("clickup.task.comment", {
  title: "ClickUp · Comment on a task", description: "Post a plain-text comment. Other assignees and watchers are notified. Set notify_all to true to notify the comment author too.",
  title_text: { key: "clickup.task.comment" }, description_text: { key: "clickup.task.comment.help" },
  account: { ...writer, send: comments }, effect: "external_send",
  input: objectSchema({ task_id: segment, comment_text: str, notify_all: { type: "boolean", title: "Also notify the comment author", title_text: { key: "clickup.task.notify-author" } } }), output: receipt,
}, async ({ task_id, ...body }, { request, refuse }) => {
  const { data } = await request(comments.path, { method: comments.method, headers, body: JSON.stringify(body), response: objectSchema({}) });
  if (!("id" in data) || !(typeof data.id === "string" && data.id || Number.isSafeInteger(data.id))) return refuse();
  return { id: String(data.id) };
});

export default { actions: [search, read, create, update, post] } satisfies ServiceActions;
