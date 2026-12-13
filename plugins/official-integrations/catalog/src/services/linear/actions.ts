import { objectSchema, serviceAction, type ServiceCall } from "@molis-ai/molis-work-plugin-sdk";
import type { ServiceActions } from "../../service-actions.js";

const str = { type: "string", minLength: 1 } as const;
const fields = { title: str, stateId: str, assigneeId: str, dueDate: { type: "string", format: "date" } } as const;

const task = objectSchema({ id: str, identifier: str, title: str, url: str });
const post = { path: "/graphql", graphql: "query Issue($id: String!) { issue(id: $id) { id identifier title url } }", parameters: ["id"] };
const read = serviceAction("linear.task.read", {
  title: "Read a Linear issue", description: "Read a Linear issue by its ID or identifier.",
  title_text: { key: "linear.task.read" }, description_text: { key: "linear.task.read.help" },
  account: { service_id: "linear", methods: ["oauth", "token"], post }, effect: "read",
  input: objectSchema({ id: str }), output: task,
}, async ({ id }, { request }) => {
  const { data } = await request(post.path, { parameters: { id }, response: objectSchema({ data: objectSchema({ issue: task }) }) });
  return data.data.issue;
});

const send = { method: "POST", path: "/graphql", definite_failures: {} } as const;
const receipt = objectSchema({ id: str });
const response = objectSchema({ data: objectSchema({ result: objectSchema({ success: { type: "boolean", const: true }, record: receipt }) }) });

// Only the declared mutation and its variables may be submitted for review.
async function deliver(input: unknown, { request }: ServiceCall) {
  const { data } = await request(send.path, { method: send.method, headers: { "content-type": "application/json" },
    body: JSON.stringify(input), response });
  return { id: data.data.result.record.id };
}

const create = serviceAction("linear.task.create", {
  title: "Linear · Create a task", description: "Create an issue for a Linear team.",
  title_text: { key: "linear.task.create" }, description_text: { key: "linear.task.create.help" },
  account: { service_id: "linear", methods: ["oauth", "token"], scopes: ["issues:create"], send }, effect: "external_send",
  input: objectSchema({
    query: { type: "string", const: "mutation($input:IssueCreateInput!){result:issueCreate(input:$input){success record:issue{id}}}" },
    variables: { ...objectSchema({ input: { ...objectSchema({ teamId: str, title: str, description: str }, ["teamId", "title"]), additionalProperties: false } }), additionalProperties: false },
  }), output: receipt,
}, deliver);

const update = serviceAction("linear.task.update", {
  title: "Linear · Edit a task", description: "Change a Linear issue title, state, assignee or due date.",
  title_text: { key: "linear.task.update" }, description_text: { key: "linear.task.update.help" },
  account: { service_id: "linear", methods: ["oauth", "token"], scopes: ["issues:create"], send }, effect: "external_send",
  input: objectSchema({
    query: { type: "string", const: "mutation($id:String!,$input:IssueUpdateInput!){result:issueUpdate(id:$id,input:$input){success record:issue{id}}}" },
    variables: { ...objectSchema({ id: str, input: { ...objectSchema(fields, []), minProperties: 1, additionalProperties: false } }), additionalProperties: false },
  }), output: receipt,
}, deliver);

const comment = serviceAction("linear.task.comment", {
  title: "Linear · Comment on a task", description: "Post a comment on the specified Linear issue.",
  title_text: { key: "linear.task.comment" }, description_text: { key: "linear.task.comment.help" },
  account: { service_id: "linear", methods: ["oauth", "token"], scopes: ["comments:create"], send }, effect: "external_send",
  input: objectSchema({
    query: { type: "string", const: "mutation($input:CommentCreateInput!){result:commentCreate(input:$input){success record:comment{id}}}" },
    variables: { ...objectSchema({ input: { ...objectSchema({ issueId: str, body: str }), additionalProperties: false } }), additionalProperties: false },
  }), output: receipt,
}, deliver);

export default { actions: [read, create, update, comment], additional_scopes: ["issues:create", "comments:create"], scope_upgrade: "reconnect" } satisfies ServiceActions;
