import { arraySchema, isRecord, objectSchema, serviceAction, type ServiceCall } from "@molis-ai/molis-work-plugin-sdk";
import type { ServiceActions } from "../../service-actions.js";
import { cursor, cutPosition, definite_failures, segment, str } from "../action-helpers.js";

const account = { service_id: "asana", methods: ["oauth", "token"] } as const;
const task = objectSchema({ gid: str, name: str, completed: { type: "boolean" } });
const result = objectSchema({ ...task.properties, created_at: { ...str, format: "date-time" } });
const detail = objectSchema({ ...task.properties, notes: { type: "string" } });
const story = objectSchema({ gid: str, resource_subtype: str, text: { type: "string" } });
const comment = objectSchema({ gid: str, text: { type: "string" } });

const search = serviceAction("asana.task.search", {
  title: "Asana · Search tasks", description: "Search an Asana workspace by text, newest first.",
  title_text: { key: "asana.task.search" }, description_text: { key: "asana.task.search.help" },
  account: { ...account, scopes: ["tasks:read"] }, effect: "read", finds: true, result_items: { list: "items", id: "gid", title: "name" },
  input: objectSchema({ workspace: segment, query: str, cursor }, ["workspace", "query"]),
  output: objectSchema({ items: arraySchema(result), next_cursor: cursor, more: { type: "boolean" } }),
}, async ({ workspace, query }, { request, cursor }) => {
  // Asana search has no pages: the next request asks for the tasks created before a moment, up to 100, those of one moment in any order.
  // So it takes in the last moment of the page before again and leaves out the tasks of it that were given.
  const position = cutPosition(cursor), [before, ...given] = position.at?.split(" ") ?? [];
  const params = new URLSearchParams({ text: query, sort_by: "created_at", sort_ascending: "false", limit: "100",
    opt_fields: "name,completed,created_at" });
  if (before) params.set("created_at.before", before);
  const { data: { data: found } } = await request("/api/1.0/workspaces/" + encodeURIComponent(workspace) + "/tasks/search?" + params,
    { response: objectSchema({ data: arraySchema(result) }) });
  const items = found.filter(({ gid }) => !given.includes(gid)).map(({ gid, name, completed, created_at }) => ({ gid, name, completed, created_at }));
  const full = found.length === 100, last = found.at(-1)?.created_at ?? "", tied = found.filter(({ created_at }) => created_at === last).map(({ gid }) => gid);
  // A page of one moment only may not hold all of it, and nothing asks for the others: go on before it. Tasks asked for again that do not
  // come mean Asana compares times less finely than it writes them, so others may be missing too.
  const stuck = full && tied.length === found.length, cut = position.cut || stuck || given.length > 0 && !found.some(({ gid }) => given.includes(gid));
  const from = stuck || !full ? last : new Date(Date.parse(last) + 1).toISOString();
  return { items, next_cursor: full && items.length ? position.next([from, ...tied].join(" "), cut) : null, more: full || cut };
});

const read = serviceAction("asana.task.read", {
  title: "Asana · Read a task", description: "Read an Asana task and its comments.",
  title_text: { key: "asana.task.read" }, description_text: { key: "asana.task.read.help" },
  account: { ...account, scopes: ["tasks:read", "stories:read"] }, effect: "read",
  input: objectSchema({ task: segment, cursor }, ["task"]),
  output: objectSchema({ ...detail.properties, comments: arraySchema(comment), next_cursor: cursor }),
}, async ({ task }, { request, cursor }) => {
  const path = "/api/1.0/tasks/" + encodeURIComponent(task);
  const offset = cursor.read();
  const { data: { data: { gid, name, completed, notes } } } = await request(path + "?opt_fields=name,completed,notes",
    { response: objectSchema({ data: detail }) });
  const params = new URLSearchParams({ opt_fields: "resource_subtype,text", limit: "100" });
  if (offset) params.set("offset", offset);
  const { data } = await request(path + "/stories?" + params, { response: objectSchema({ data: arraySchema(story) }) });
  const next = Reflect.get(data, "next_page");
  return { gid, name, completed, notes,
    comments: data.data.filter(row => row.resource_subtype === "comment_added").map(({ gid, text }) => ({ gid, text })),
    next_cursor: isRecord(next) && typeof next.offset === "string" ? cursor.next(next.offset) : null };
});

const send = { method: "POST", path: "/api/1.0/tasks", definite_failures } as const;
const receipt = objectSchema({ gid: str });

const create = serviceAction("asana.task.create", {
  title: "Asana · Create a task", description: "Create a named task with optional notes in an Asana workspace.",
  title_text: { key: "asana.task.create" }, description_text: { key: "asana.task.create.help" },
  account: { ...account, scopes: ["tasks:write"], send }, effect: "external_send",
  input: objectSchema({ data: { ...objectSchema({ workspace: str, name: str, notes: str }, ["workspace", "name"]), additionalProperties: false } }),
  output: receipt,
}, async (input, { request }) => {
  const { data } = await request(send.path, { method: send.method, headers: { "content-type": "application/json" },
    body: JSON.stringify(input), response: objectSchema({ data: receipt }) });
  return { gid: data.data.gid };
});

// The fixed batch endpoint carries one reviewed task operation. HTTP 200 alone is not its receipt.
const batch = { method: "POST", path: "/api/1.0/batch", definite_failures } as const;
const operation = objectSchema({ status_code: { type: "integer" }, body: objectSchema({ data: receipt }, []) });
const response = objectSchema({ data: { ...arraySchema(operation), minItems: 1, maxItems: 1 } });
async function deliver(input: unknown, { request, refuse }: ServiceCall) {
  const { data } = await request(batch.path, { method: batch.method, headers: { "content-type": "application/json" },
    body: JSON.stringify(input), response });
  const { status_code: status, body } = data.data[0]!;
  if (status < 200 || status >= 300) return refuse(String(status));
  if (!body.data) return refuse();
  return { gid: body.data.gid };
}

const edit = objectSchema({
  method: { type: "string", const: "put" }, relative_path: { type: "string", pattern: "^/tasks/[0-9]+$" },
  data: { ...objectSchema({ name: str, completed: { type: "boolean" }, assignee: str, due_on: { type: "string", format: "date" } }, []),
    minProperties: 1, additionalProperties: false },
});
const update = serviceAction("asana.task.update", {
  title: "Asana · Edit a task", description: "Edit one Asana task's name, completion, assignee or due date.",
  title_text: { key: "asana.task.update" }, description_text: { key: "asana.task.update.help" },
  account: { ...account, scopes: ["tasks:write"], send: batch }, effect: "external_send",
  input: objectSchema({ data: { ...objectSchema({
    actions: { ...arraySchema({ ...edit, additionalProperties: false }), minItems: 1, maxItems: 1 },
  }), additionalProperties: false } }), output: receipt,
}, deliver);

const post = objectSchema({
  method: { type: "string", const: "post" }, relative_path: { type: "string", pattern: "^/tasks/[0-9]+/stories$" },
  data: { ...objectSchema({ text: str }), additionalProperties: false },
});
const postComment = serviceAction("asana.task.comment", {
  title: "Asana · Comment on a task", description: "Post a comment to one Asana task.",
  title_text: { key: "asana.task.comment" }, description_text: { key: "asana.task.comment.help" },
  account: { ...account, scopes: ["stories:write"], send: batch }, effect: "external_send",
  input: objectSchema({ data: { ...objectSchema({
    actions: { ...arraySchema({ ...post, additionalProperties: false }), minItems: 1, maxItems: 1 },
  }), additionalProperties: false } }), output: receipt,
}, deliver);

export default {
  actions: [search, read, create, update, postComment],
  additional_scopes: ["stories:read", "tasks:write", "stories:write"], scope_upgrade: "reconnect",
} satisfies ServiceActions;
