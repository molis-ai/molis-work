import { objectSchema, serviceAction, type ServiceCall } from "@molis-ai/molis-work-plugin-sdk";
import type { ServiceActions } from "../../service-actions.js";

const str = { type: "string", minLength: 1 } as const;

const send = { method: "POST", path: "/v2", definite_failures: {} } as const;
const receipt = objectSchema({ id: str });
const response = objectSchema({ data: objectSchema({ result: receipt }) });

// Only the declared mutation and its variables may be submitted for review.
async function deliver(input: unknown, { request }: ServiceCall) {
  const { data } = await request(send.path, { method: send.method, headers: { "content-type": "application/json" },
    body: JSON.stringify(input), response });
  return { id: data.data.result.id };
}

const create = serviceAction("monday.task.create", {
  title: "monday · Create an item", description: "Add an item to the specified monday board.",
  title_text: { key: "monday.task.create" }, description_text: { key: "monday.task.create.help" },
  account: { service_id: "monday", methods: ["oauth", "token"], scopes: ["boards:write"], send }, effect: "external_send",
  input: objectSchema({
    query: { type: "string", const: "mutation($board:ID!,$title:String!){result:create_item(board_id:$board,item_name:$title){id}}" },
    variables: { ...objectSchema({ board: str, title: str }), additionalProperties: false },
  }), output: receipt,
}, deliver);

const update = serviceAction("monday.task.update", {
  title: "monday · Edit an item", description: "Set the name, status, person or date column on a monday item using its text value.",
  title_text: { key: "monday.task.update" }, description_text: { key: "monday.task.update.help" },
  account: { service_id: "monday", methods: ["oauth", "token"], scopes: ["boards:write"], send }, effect: "external_send",
  input: objectSchema({
    query: { type: "string", const: "mutation($board:ID!,$item:ID!,$column:String!,$value:String!){result:change_simple_column_value(board_id:$board,item_id:$item,column_id:$column,value:$value){id}}" },
    variables: { ...objectSchema({ board: str, item: str, column: { type: "string", enum: ["name", "status", "person", "date"] }, value: str }), additionalProperties: false },
  }), output: receipt,
}, deliver);

const comment = serviceAction("monday.task.comment", {
  title: "monday · Comment on an item", description: "Post an update on the specified monday item.",
  title_text: { key: "monday.task.comment" }, description_text: { key: "monday.task.comment.help" },
  account: { service_id: "monday", methods: ["oauth", "token"], scopes: ["updates:write"], send }, effect: "external_send",
  input: objectSchema({
    query: { type: "string", const: "mutation($item:ID!,$body:String!){result:create_update(item_id:$item,body:$body){id}}" },
    variables: { ...objectSchema({ item: str, body: str }), additionalProperties: false },
  }), output: receipt,
}, deliver);

export default { actions: [create, update, comment], additional_scopes: ["boards:write", "updates:write"], scope_upgrade: "reconnect" } satisfies ServiceActions;
