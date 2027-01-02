import { arraySchema, objectSchema, serviceAction } from "@molis-ai/molis-work-plugin-sdk";
import type { ServiceActions } from "../../service-actions.js";
import { authAndRateFailures, cursor, deliverMutation, graphErrors, idReceiptSchema as receipt, str } from "../action-helpers.js";

const account = { service_id: "monday", methods: ["oauth", "token"] } as const;
const item = objectSchema({ id: str, name: str });
const find = { path: "/v2", parameters: ["board", "filter", "cursor"],
  graphql: `query Search($board: ID!, $filter: ItemsQuery, $cursor: String) {
    boards(ids: [$board]) { items_page(limit: 50, query_params: $filter, cursor: $cursor) { cursor items { id name } } }
  }` };
const board = objectSchema({ items_page: objectSchema({ items: arraySchema(item) }) });
const search = serviceAction("monday.task.search", {
  title: "monday · Search items", description: "Find items by name on a monday board.",
  title_text: { key: "monday.task.search" }, description_text: { key: "monday.task.search.help" },
  account: { ...account, scopes: ["boards:read"], post: find }, effect: "read", finds: true, result_items: { list: "items", id: "id", title: "name" },
  input: objectSchema({ board: str, query: str, cursor }, ["board", "query"]),
  output: objectSchema({ items: arraySchema(item), next_cursor: cursor }),
}, async ({ board: id, query }, { request, cursor, refuse }) => {
  const after = cursor.read();
  const filter = { rules: [{ column_id: "name", operator: "contains_text", compare_value: [query] }] };
  const { data } = await request(find.path, { parameters: { board: id, ...(after ? { cursor: after } : { filter }) },
    response: objectSchema({ data: objectSchema({ boards: arraySchema(board) }) }) });
  const page = data.data.boards[0]?.items_page;
  if (graphErrors(data) || data.data.boards.length > 1) return refuse("upstream");
  if (!page) return refuse("not_found");
  const next = Reflect.get(page, "cursor");
  if (next != null && (typeof next !== "string" || !next || next === after)) return refuse("upstream");
  return { items: page.items.map(({ id, name }) => ({ id, name })), next_cursor: typeof next === "string" ? cursor.next(next) : null };
});

const column = objectSchema({ id: str, title: { type: "string" }, type: str });
const layout = { path: "/v2", parameters: ["board"], graphql: `query Columns($board: ID!) { boards(ids: [$board]) { columns { id title type } } }` };
// monday makes up a column's ID when the column is added, so it cannot be told from the column's name.
const columns = serviceAction("monday.board.columns", {
  title: "monday · List a board's columns", description: "List the columns of a monday board with the IDs an item is edited by.",
  title_text: { key: "monday.board.columns" }, description_text: { key: "monday.board.columns.help" },
  account: { ...account, scopes: ["boards:read"], post: layout }, effect: "read", result_items: { list: "items", id: "id", title: "title" },
  input: objectSchema({ board: str }), output: objectSchema({ items: arraySchema(column) }),
}, async ({ board: id }, { request, refuse }) => {
  const { data } = await request(layout.path, { parameters: { board: id },
    response: objectSchema({ data: objectSchema({ boards: arraySchema(objectSchema({ columns: arraySchema(column) })) }) }) });
  if (graphErrors(data) || data.data.boards.length > 1) return refuse("upstream");
  return { items: data.data.boards[0]?.columns.map(({ id, title, type }) => ({ id, title, type })) ?? refuse("not_found") };
});

const message = objectSchema({ id: str, body: { type: "string" } });
const detail = objectSchema({ ...item.properties, updates: arraySchema(message) });
const post = { path: "/v2", parameters: ["id", "page"],
  graphql: `query Item($id: ID!, $page: Int!) {
    items(ids: [$id]) { id name updates(limit: 50, page: $page) { id body } }
  }` };
const read = serviceAction("monday.task.read", {
  title: "monday · Read an item", description: "Read a monday item and its updates by item ID.",
  title_text: { key: "monday.task.read" }, description_text: { key: "monday.task.read.help" },
  account: { ...account, scopes: ["boards:read", "updates:read"], post }, effect: "read",
  input: objectSchema({ id: str, cursor }, ["id"]),
  output: objectSchema({ ...item.properties, comments: arraySchema(message), next_cursor: cursor }),
}, async ({ id }, { request, cursor, refuse }) => {
  const page = Number(cursor.read() ?? "1");
  const { data } = await request(post.path, { parameters: { id, page },
    response: objectSchema({ data: objectSchema({ items: arraySchema(detail) }) }) });
  const row = data.data.items[0];
  if (graphErrors(data) || data.data.items.length > 1 || row && row.id !== id) return refuse("upstream");
  if (!row) return refuse("not_found");
  return { id: row.id, name: row.name, comments: row.updates.map(({ id, body }) => ({ id, body })),
    next_cursor: row.updates.length === 50 ? cursor.next(String(page + 1)) : null };
});

const send = { method: "POST", path: "/v2", definite_failures: authAndRateFailures } as const;
const response = objectSchema({ data: objectSchema({ result: receipt }) });

const { deliver, deliverTo } = deliverMutation(send.path, response, data => data.data.result.id);

const create = serviceAction("monday.task.create", {
  title: "monday · Create an item", description: "Add an item to the specified monday board.",
  title_text: { key: "monday.task.create" }, description_text: { key: "monday.task.create.help" },
  account: { ...account, scopes: ["boards:write"], send }, effect: "external_send",
  input: objectSchema({
    query: { type: "string", const: "mutation($board:ID!,$title:String!){result:create_item(board_id:$board,item_name:$title){id}}" },
    variables: { ...objectSchema({ board: str, title: str }), additionalProperties: false },
  }), output: receipt,
}, deliver);

const update = serviceAction("monday.task.update", {
  title: "monday · Edit an item", description: "Set one column on a monday item using its text value. The column is \"name\" or an ID from monday.board.columns.",
  title_text: { key: "monday.task.update" }, description_text: { key: "monday.task.update.help" },
  account: { ...account, scopes: ["boards:write"], send }, effect: "external_send",
  input: objectSchema({
    query: { type: "string", const: "mutation($board:ID!,$item:ID!,$column:String!,$value:String!){result:change_simple_column_value(board_id:$board,item_id:$item,column_id:$column,value:$value){id}}" },
    variables: { ...objectSchema({ board: str, item: str, column: { ...str, pattern: "^\\w+$" }, value: str }), additionalProperties: false },
  }), output: receipt,
}, (input, call) => deliverTo(input, call, input.variables.item));

const comment = serviceAction("monday.task.comment", {
  title: "monday · Comment on an item", description: "Post an update on the specified monday item.",
  title_text: { key: "monday.task.comment" }, description_text: { key: "monday.task.comment.help" },
  account: { ...account, scopes: ["updates:write"], send }, effect: "external_send",
  input: objectSchema({
    query: { type: "string", const: "mutation($item:ID!,$body:String!){result:create_update(item_id:$item,body:$body){id}}" },
    variables: { ...objectSchema({ item: str, body: str }), additionalProperties: false },
  }), output: receipt,
}, deliver);

export default { actions: [search, read, columns, create, update, comment], additional_scopes: ["boards:write", "updates:write"], scope_upgrade: "reconnect" } satisfies ServiceActions;
