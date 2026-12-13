import { arraySchema, objectSchema, serviceAction } from "@molis-ai/molis-work-plugin-sdk";
import type { ServiceActions } from "../../service-actions.js";

const str = { type: "string", minLength: 1 } as const;
const cursor = { type: ["string", "null"] } as const;
const segment = { ...str, pattern: "^(?!\\.{1,2}$)[^/]+$" } as const;
const account = { service_id: "clickup", methods: ["oauth", "token"] } as const;
const task = objectSchema({ id: str, name: str, status: objectSchema({ status: str }), url: str });
const summary = objectSchema({ id: str, name: str, status: str, url: str });
const comment = objectSchema({ id: str, date: str, comment_text: { type: "string" } });

const search = serviceAction("clickup.task.search", {
  title: "ClickUp · Find tasks", description: "Filter ClickUp workspace tasks by status, assignee or tag.",
  title_text: { key: "clickup.task.search" }, description_text: { key: "clickup.task.search.help" },
  account, effect: "read",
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
}, async ({ id }, { request, cursor }) => {
  const path = "/api/v2/task/" + encodeURIComponent(id);
  const start = cursor.read();
  const { data } = await request(path, { response: objectSchema({ ...task.properties, description: { type: "string" } }) });
  const { data: { comments } } = await request(path + "/comment" + (start ? "?" + start : ""),
    { response: objectSchema({ comments: arraySchema(comment) }) });
  // ClickUp returns 25 comments per page and requires both the time and ID of the last one.
  const last = comments.at(-1);
  const next = last && comments.length === 25 ? new URLSearchParams({ start: last.date, start_id: last.id }) : null;
  return { id: data.id, name: data.name, status: data.status.status, url: data.url, description: data.description,
    comments: comments.map(({ id, date, comment_text }) => ({ id, date, comment_text })), next_cursor: next ? cursor.next(String(next)) : null };
});

export default { actions: [search, read] } satisfies ServiceActions;
