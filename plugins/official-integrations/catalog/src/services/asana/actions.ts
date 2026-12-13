import { arraySchema, objectSchema, serviceAction, isRecord } from "@molis-ai/molis-work-plugin-sdk";
import type { ServiceActions } from "../../service-actions.js";

const str = { type: "string", minLength: 1 } as const;
const cursor = { type: ["string", "null"] } as const;
const segment = { ...str, pattern: "^(?!\\.{1,2}$)[^/]+$" } as const;
const account = { service_id: "asana", methods: ["oauth", "token"] } as const;
const task = objectSchema({ gid: str, name: str, completed: { type: "boolean" } });
const result = objectSchema({ ...task.properties, created_at: str });
const detail = objectSchema({ ...task.properties, notes: { type: "string" } });
const story = objectSchema({ gid: str, resource_subtype: str, text: { type: "string" } });
const comment = objectSchema({ gid: str, text: { type: "string" } });

const search = serviceAction("asana.task.search", {
  title: "Asana · Search tasks", description: "Search an Asana workspace by text, newest first.",
  title_text: { key: "asana.task.search" }, description_text: { key: "asana.task.search.help" },
  account: { ...account, scopes: ["tasks:read"] }, effect: "read",
  input: objectSchema({ workspace: segment, query: str, cursor }, ["workspace", "query"]),
  output: objectSchema({ items: arraySchema(result), next_cursor: cursor }),
}, async ({ workspace, query }, { request, cursor }) => {
  // Asana search uses creation time instead of offsets, with up to 100 results per page.
  const params = new URLSearchParams({ text: query, sort_by: "created_at", sort_ascending: "false", limit: "100",
    opt_fields: "name,completed,created_at" });
  const before = cursor.read();
  if (before) params.set("created_at.before", before);
  const { data } = await request("/api/1.0/workspaces/" + encodeURIComponent(workspace) + "/tasks/search?" + params,
    { response: objectSchema({ data: arraySchema(result) }) });
  const items = data.data.map(({ gid, name, completed, created_at }) => ({ gid, name, completed, created_at }));
  return { items, next_cursor: items.length === 100 ? cursor.next(items[99]!.created_at) : null };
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

const send = { method: "POST", path: "/api/1.0/tasks" } as const;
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

export default { actions: [search, read, create], additional_scopes: ["stories:read", "tasks:write"], scope_upgrade: "reconnect" } satisfies ServiceActions;
