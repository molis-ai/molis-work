import { arraySchema, objectSchema, serviceAction } from "@molis-ai/molis-work-plugin-sdk";
import type { ServiceActions } from "../../service-actions.js";
import { accessFailures, cursor, deliverMutation, graphErrors, idReceiptSchema as receipt, str } from "../action-helpers.js";

const fields = { title: str, stateId: str, assigneeId: str, dueDate: { type: "string", format: "date" } } as const;

const task = objectSchema({ id: str, identifier: str, title: str, url: str });
const pageInfo = objectSchema({ hasNextPage: { type: "boolean" } });
const account = { service_id: "linear", methods: ["oauth", "token"] } as const;
const find = { path: "/graphql", parameters: ["term", "after"],
  graphql: `query Search($term: String!, $after: String) {
    searchIssues(term: $term, first: 50, after: $after) { nodes { id identifier title url } pageInfo { hasNextPage endCursor } }
  }` };
const search = serviceAction("linear.task.search", {
  title: "Linear · Search tasks", description: "Find Linear issues matching the search text.",
  title_text: { key: "linear.task.search" }, description_text: { key: "linear.task.search.help" },
  account: { ...account, post: find }, effect: "read", finds: true, result_items: { list: "items", id: "id", title: "title" },
  input: objectSchema({ query: { ...str, maxLength: 1024 }, cursor }, ["query"]),
  output: objectSchema({ items: arraySchema(task), next_cursor: cursor }),
}, async ({ query }, { request, cursor, refuse }) => {
  const { data } = await request(find.path, { parameters: { term: query, after: cursor.read() },
    response: objectSchema({ data: objectSchema({ searchIssues: objectSchema({ nodes: arraySchema(task), pageInfo }) }) }) });
  const { nodes, pageInfo: page } = data.data.searchIssues;
  const end = Reflect.get(page, "endCursor");
  if (graphErrors(data) || page.hasNextPage && (typeof end !== "string" || !end || end === cursor.read())) return refuse("upstream");
  return { items: nodes.map(({ id, identifier, title, url }) => ({ id, identifier, title, url })), next_cursor: page.hasNextPage ? cursor.next(end) : null };
});

const message = objectSchema({ id: str, body: { type: "string" } });
const detail = objectSchema({ ...task.properties, comments: objectSchema({ nodes: arraySchema(message), pageInfo }) }, task.required);
const post = { path: "/graphql", parameters: ["id", "after"],
  graphql: `query Issue($id: String!, $after: String) {
    issue(id: $id) { id identifier title url comments(first: 50, after: $after) { nodes { id body } pageInfo { hasNextPage endCursor } } }
  }` };
const read = serviceAction("linear.task.read", {
  title: "Read a Linear issue", description: "Read a Linear issue and its comments by ID or identifier.",
  title_text: { key: "linear.task.read" }, description_text: { key: "linear.task.read.help" },
  account: { ...account, post }, effect: "read",
  input: objectSchema({ id: str, cursor }, ["id"]),
  output: objectSchema({ ...task.properties, comments: arraySchema(message), next_cursor: cursor }, task.required),
}, async ({ id }, { request, cursor, refuse }) => {
  const after = cursor.read();
  const { data } = await request(post.path, { parameters: { id, ...(after && { after }) },
    response: objectSchema({ data: objectSchema({ issue: detail }) }) });
  const { comments, identifier, title, url, id: actual } = data.data.issue;
  if (graphErrors(data) || id !== actual && id.toUpperCase() !== identifier.toUpperCase()) return refuse("upstream");
  const issue = { id: actual, identifier, title, url };
  if (!comments) return issue;
  const end = Reflect.get(comments.pageInfo, "endCursor");
  if (comments.pageInfo.hasNextPage && (typeof end !== "string" || !end || end === after)) return refuse("upstream");
  return { ...issue, comments: comments.nodes.map(({ id, body }) => ({ id, body })), next_cursor: comments.pageInfo.hasNextPage ? cursor.next(end) : null };
});

const send = { method: "POST", path: "/graphql", definite_failures: accessFailures } as const;
const response = objectSchema({ data: objectSchema({ result: objectSchema({ success: { type: "boolean", const: true }, record: receipt }) }) });

const { deliver, deliverTo } = deliverMutation(send.path, response, data => data.data.result.record.id);

const create = serviceAction("linear.task.create", {
  title: "Linear · Create a task", description: "Create an issue for a Linear team.",
  title_text: { key: "linear.task.create" }, description_text: { key: "linear.task.create.help" },
  account: { ...account, scopes: ["issues:create"], send }, effect: "external_send",
  input: objectSchema({
    query: { type: "string", const: "mutation($input:IssueCreateInput!){result:issueCreate(input:$input){success record:issue{id}}}" },
    variables: { ...objectSchema({ input: { ...objectSchema({ teamId: str, title: str, description: str }, ["teamId", "title"]), additionalProperties: false } }), additionalProperties: false },
  }), output: receipt,
}, deliver);

const update = serviceAction("linear.task.update", {
  title: "Linear · Edit a task", description: "Change a Linear issue title, state, assignee or due date.",
  title_text: { key: "linear.task.update" }, description_text: { key: "linear.task.update.help" },
  account: { ...account, scopes: ["issues:create"], send }, effect: "external_send",
  input: objectSchema({
    query: { type: "string", const: "mutation($id:String!,$input:IssueUpdateInput!){result:issueUpdate(id:$id,input:$input){success record:issue{id}}}" },
    variables: { ...objectSchema({ id: str, input: { ...objectSchema(fields, []), minProperties: 1, additionalProperties: false } }), additionalProperties: false },
  }), output: receipt,
}, (input, call) => deliverTo(input, call, input.variables.id));

const comment = serviceAction("linear.task.comment", {
  title: "Linear · Comment on a task", description: "Post a comment on the specified Linear issue.",
  title_text: { key: "linear.task.comment" }, description_text: { key: "linear.task.comment.help" },
  account: { ...account, scopes: ["comments:create"], send }, effect: "external_send",
  input: objectSchema({
    query: { type: "string", const: "mutation($input:CommentCreateInput!){result:commentCreate(input:$input){success record:comment{id}}}" },
    variables: { ...objectSchema({ input: { ...objectSchema({ issueId: str, body: str }), additionalProperties: false } }), additionalProperties: false },
  }), output: receipt,
}, deliver);

export default { actions: [search, read, create, update, comment], additional_scopes: ["issues:create", "comments:create"], scope_upgrade: "reconnect" } satisfies ServiceActions;
