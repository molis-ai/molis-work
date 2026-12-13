import { arraySchema, objectSchema, serviceAction } from "@molis-ai/molis-work-plugin-sdk";
import type { ServiceActions } from "../../service-actions.js";

const str = { type: "string", minLength: 1 } as const;
const cursor = { type: ["string", "null"] } as const;
const segment = { ...str, pattern: "^(?!\\.{1,2}$)[^/]+$" } as const;
const account = { service_id: "jira", methods: ["oauth", "token"] } as const;
const reader = { ...account, scopes: ["read:jira-work"] };
const fields = objectSchema({ summary: str, status: objectSchema({ name: str }) });
const issue = objectSchema({ key: str, fields });
const task = objectSchema({ key: str, summary: str, status: str });
const count = { type: "integer", minimum: 0 } as const;
const comment = objectSchema({ id: str, body: { type: "string" } });

const search = serviceAction("jira.task.search", {
  title: "Jira · Search tasks", description: "Search Jira issues using JQL.",
  title_text: { key: "jira.task.search" }, description_text: { key: "jira.task.search.help" },
  account: reader, effect: "read", input: objectSchema({ jql: str, cursor }, ["jql"]),
  output: objectSchema({ items: arraySchema(task), next_cursor: cursor }),
}, async ({ jql }, { request, cursor }) => {
  const params = new URLSearchParams({ jql, fields: "summary,status" });
  const token = cursor.read();
  if (token) params.set("nextPageToken", token);
  const { data } = await request("/rest/api/3/search/jql?" + params, {
    response: objectSchema({ issues: arraySchema(issue), nextPageToken: str }, ["issues"]),
  });
  return { items: data.issues.map(({ key, fields }) => ({ key, summary: fields.summary, status: fields.status.name })),
    next_cursor: data.nextPageToken ? cursor.next(data.nextPageToken) : null };
});

const read = serviceAction("jira.task.read", {
  title: "Jira · Read a task", description: "Read a Jira issue and comments by key.",
  title_text: { key: "jira.task.read" }, description_text: { key: "jira.task.read.help" },
  account: reader, effect: "read", input: objectSchema({ key: segment, cursor }, ["key"]),
  output: objectSchema({ ...task.properties, description: cursor, comments: arraySchema(comment), next_cursor: cursor }),
}, async ({ key }, { request, cursor }) => {
  // Jira v2 returns descriptions and comments as text.
  const path = "/rest/api/2/issue/" + encodeURIComponent(key);
  const start = Number(cursor.read() ?? "0");
  const { data } = await request(path + "?fields=summary,status,description", { response: issue });
  const { data: page } = await request(path + "/comment?startAt=" + start, {
    response: objectSchema({ comments: arraySchema(comment), total: count }),
  });
  const description = Reflect.get(data.fields, "description");
  const next = start + page.comments.length;
  return { key: data.key, summary: data.fields.summary, status: data.fields.status.name,
    description: typeof description === "string" ? description : null, comments: page.comments.map(({ id, body }) => ({ id, body })),
    next_cursor: next < page.total ? cursor.next(String(next)) : null };
});

const send = { method: "POST", path: "/rest/api/3/issue", definite_failures: {} } as const;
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

// Jira's fixed submission endpoints queue the change. Restrict each review to one issue and one change.
const selectedIssueIdsOrKeys = { ...arraySchema(str), minItems: 1, maxItems: 1 };
const sendBulkNotification = { type: "boolean", const: false } as const;
const submitted = objectSchema({ taskId: str });
const edit = { method: "POST", path: "/rest/api/3/bulk/issues/fields", definite_failures: {} } as const;
const assignee = objectSchema({ fieldId: { type: "string", const: "assignee" },
  user: { ...objectSchema({ accountId: str }), additionalProperties: false } });
const due = objectSchema({ fieldId: { type: "string", const: "duedate" },
  date: { ...objectSchema({ formattedDate: str }), additionalProperties: false } });
const update = serviceAction("jira.task.update", {
  title: "Jira · Submit a task edit", description: "Queue an assignee or due date change for one issue. Requires Jira bulk change permission.",
  title_text: { key: "jira.task.update" }, description_text: { key: "jira.task.update.help" },
  account: { ...account, scopes: ["write:jira-work"], send: edit }, effect: "external_send",
  input: { ...objectSchema({ selectedIssueIdsOrKeys, sendBulkNotification,
    selectedActions: { type: "array", items: str },
    editedFieldsInput: { ...objectSchema({
      singleSelectClearableUserPickerFields: { ...arraySchema({ ...assignee, additionalProperties: false }), minItems: 1, maxItems: 1 },
      datePickerFields: { ...arraySchema({ ...due, additionalProperties: false }), minItems: 1, maxItems: 1 },
    }, []), additionalProperties: false, maxProperties: 1 },
  }), oneOf: [
    { properties: { selectedActions: { const: ["assignee"] }, editedFieldsInput: { required: ["singleSelectClearableUserPickerFields"] } } },
    { properties: { selectedActions: { const: ["duedate"] }, editedFieldsInput: { required: ["datePickerFields"] } } },
  ] }, output: submitted,
}, async (input, { request }) => {
  const { data } = await request(edit.path, { method: edit.method, headers: { "content-type": "application/json" },
    body: JSON.stringify(input), response: submitted });
  return { taskId: data.taskId };
});

const transition = { method: "POST", path: "/rest/api/3/bulk/issues/transition", definite_failures: {} } as const;
const change = { ...objectSchema({ selectedIssueIdsOrKeys, transitionId: str }), additionalProperties: false };
const state = serviceAction("jira.task.transition", {
  title: "Jira · Submit a status change", description: "Queue a transition for one issue by transition ID. Requires Jira bulk change permission.",
  title_text: { key: "jira.task.transition" }, description_text: { key: "jira.task.transition.help" },
  account: { ...account, scopes: ["write:jira-work"], send: transition }, effect: "external_send",
  input: objectSchema({ bulkTransitionInputs: { ...arraySchema(change), minItems: 1, maxItems: 1 }, sendBulkNotification }),
  output: submitted,
}, async (input, { request }) => {
  const { data } = await request(transition.path, { method: transition.method, headers: { "content-type": "application/json" },
    body: JSON.stringify(input), response: submitted });
  return { taskId: data.taskId };
});

export default { actions: [search, read, create, update, state], additional_scopes: ["write:jira-work"], scope_upgrade: "reconnect" } satisfies ServiceActions;
