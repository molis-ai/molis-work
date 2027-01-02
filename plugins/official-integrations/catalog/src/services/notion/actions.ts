import { arraySchema, objectSchema, serviceAction } from "@molis-ai/molis-work-plugin-sdk";
import { normalizeNotionId, NOTION_VERSION } from "./document.js";
import type { ServiceActions } from "../../service-actions.js";
import { cursor, idReceiptSchema as receipt, jsonContentTypeHeader as headers, requestFailures, segment, str, stringSchema as text } from "../action-helpers.js";

const account = { service_id: "notion", methods: ["oauth", "token"], headers: { "notion-version": NOTION_VERSION } } as const;
const hit = objectSchema({ id: str, object: str, url: str, title: text });
const title = arraySchema(objectSchema({ plain_text: text }));
const result = objectSchema({ id: str, object: str, url: str, title, properties: objectSchema({}) }, ["id", "object", "url"]);
const post = { path: "/v1/search", fixed: {}, parameters: ["query", "start_cursor"], cursor_parameter: "start_cursor" };
const search = serviceAction("notion.content.search", {
  title: "Search Notion titles", description: "Search shared pages and data sources by title.",
  title_text: { key: "notion.content.search" }, description_text: { key: "notion.content.search.help" },
  account: { ...account, post }, effect: "read", finds: true, result_items: { list: "items", id: "id", title: "title" },
  input: objectSchema({ query: str, cursor }, ["query"]), output: objectSchema({ items: arraySchema(hit), next_cursor: cursor }),
}, async ({ query }, { request, cursor, refuse }) => {
  const start_cursor = cursor.read();
  const { data } = await request(post.path, { parameters: { query, ...(start_cursor && { start_cursor }) },
    response: objectSchema({ results: arraySchema(result), has_more: { type: "boolean" } }) });
  const next = "next_cursor" in data && data.next_cursor;
  if (data.has_more && (typeof next !== "string" || !next)) return refuse("upstream");
  // Page titles live in a property named by the workspace. Data sources have a top-level title.
  const items = data.results.map(({ id, object, url, properties, title }) => {
    const property = Object.values(properties ?? {}).find(value => value && typeof value === "object" && "title" in value);
    const parts = title ?? (property && typeof property === "object" && "title" in property && property.title);
    if (!Array.isArray(parts)) return refuse("upstream");
    return { id, object, url, title: parts.map(part => typeof part?.plain_text === "string" ? part.plain_text : refuse("upstream")).join("") };
  });
  return { items, next_cursor: data.has_more && typeof next === "string" ? cursor.next(next) : null };
});

const dataSource = { path: "/v1/data_sources/{data_source_id}/query", fixed: {}, parameters: ["filter", "sorts", "start_cursor"], cursor_parameter: "start_cursor" };
const row = objectSchema({ id: str, url: str, properties: objectSchema({}) });
const query = serviceAction("notion.data-source.query", {
  title: "Query a Notion data source", description: "Read rows and their properties, optionally filtering and sorting them.",
  title_text: { key: "notion.data-source.query" }, description_text: { key: "notion.data-source.query.help" },
  account: { ...account, post: dataSource }, effect: "read", finds: true, result_items: { list: "items", id: "id" },
  input: objectSchema({ data_source_id: segment, filter: objectSchema({}), sorts: arraySchema(objectSchema({})), cursor }, ["data_source_id"]),
  output: objectSchema({ items: arraySchema(row), next_cursor: cursor, more: { type: "boolean" } }),
}, async ({ filter, sorts }, { request, cursor, refuse }) => {
  const start_cursor = cursor.read();
  const { data } = await request(dataSource.path, { parameters: { filter, sorts, ...(start_cursor && { start_cursor }) },
    response: objectSchema({ results: arraySchema(row), has_more: { type: "boolean" },
      request_status: objectSchema({ type: str }) }, ["results", "has_more"]) });
  const next = "next_cursor" in data && data.next_cursor;
  if (data.has_more && (typeof next !== "string" || !next)) return refuse("upstream");
  // Notion stops at 10,000 rows and then says so on every page.
  return { items: data.results.map(({ id, url, properties }) => ({ id, url, properties })), more: data.has_more || data.request_status?.type === "incomplete",
    next_cursor: data.has_more && typeof next === "string" ? cursor.next(next) : null };
});

const page = objectSchema({ id: str, markdown: { type: "string" }, truncated: { type: "boolean" }, unknown_block_ids: arraySchema(str) });

const read = serviceAction("notion.page.read", {
  title: "Read a Notion page", description: "Read Notion page content as Markdown. Check truncated and unknown_block_ids for omitted content.",
  title_text: { key: "notion.page.read" }, description_text: { key: "notion.page.read.description" },
  // Notion grants Read content on the integration and shares individual pages, without OAuth scopes.
  account, effect: "read",
  input: objectSchema({ page_id: segment }), output: page,
}, async ({ page_id }, { request, refuse }) => {
  const { data } = await request(`/v1/pages/${encodeURIComponent(page_id)}/markdown`, {
    response: page,
  });
  const { id, markdown, truncated, unknown_block_ids } = data;
  if (normalizeNotionId(id) !== normalizeNotionId(page_id)) return refuse("upstream");
  return { id, markdown, truncated, unknown_block_ids };
});

// Notion grants capabilities to the integration, not through OAuth scope parameters.
const writer = { ...account, methods: ["token"] } as const;
const definite_failures = { ...requestFailures, 403: "scope_required", 409: "invalid" } as const;
const parent = { ...objectSchema({ page_id: str }), additionalProperties: false };
const rich_text = { ...arraySchema({ ...objectSchema({ type: { type: "string", const: "text" },
  text: { ...objectSchema({ content: str }), additionalProperties: false } }), additionalProperties: false }), minItems: 1 };

const pages = { method: "POST", path: "/v1/pages", definite_failures } as const;
const create = serviceAction("notion.page.create", {
  title: "Create a Notion page", description: "Create a child page with the specified title under a shared Notion page.",
  title_text: { key: "notion.page.create" }, description_text: { key: "notion.page.create.help" },
  account: { ...writer, scopes: ["insert_content"], send: pages }, effect: "external_send",
  input: objectSchema({ parent, properties: { ...objectSchema({ title: { ...objectSchema({ title: rich_text }),
    additionalProperties: false } }), additionalProperties: false } }), output: receipt,
}, async (input, { request }) => {
  const { data } = await request(pages.path, { method: pages.method, headers, body: JSON.stringify(input), response: receipt });
  return { id: data.id };
});

const blocks = { method: "PATCH", path: "/v1/blocks/{page_id}/children", definite_failures } as const;
const paragraph = { ...objectSchema({ object: { type: "string", const: "block" }, type: { type: "string", const: "paragraph" },
  paragraph: { ...objectSchema({ rich_text }), additionalProperties: false } }), additionalProperties: false };
const append = serviceAction("notion.page.append", {
  title: "Append to a Notion page", description: "Append text paragraphs at the end of a shared Notion page.",
  title_text: { key: "notion.page.append" }, description_text: { key: "notion.page.append.help" },
  account: { ...writer, scopes: ["insert_content"], send: blocks }, effect: "external_send",
  input: objectSchema({ page_id: segment, children: { ...arraySchema(paragraph), minItems: 1 } }), output: objectSchema({ block_ids: arraySchema(str) }),
}, async ({ children }, { request, refuse }) => {
  const { data } = await request(blocks.path, { method: blocks.method, headers, body: JSON.stringify({ children }),
    response: objectSchema({ results: arraySchema(receipt) }) });
  if (data.results.length !== children.length) return refuse();
  return { block_ids: data.results.map(block => block.id) };
});

const edit = { method: "PATCH", path: "/v1/pages/{page_id}", definite_failures } as const;
const update = serviceAction("notion.page.update", {
  title: "Update Notion properties", description: "Set page properties by name using Notion property values.",
  title_text: { key: "notion.page.update" }, description_text: { key: "notion.page.update.help" },
  account: { ...writer, scopes: ["update_content"], send: edit }, effect: "external_send",
  input: objectSchema({ page_id: segment, properties: { ...objectSchema({}), minProperties: 1, additionalProperties: { type: "object" } } }), output: receipt,
}, async ({ page_id, properties }, { request, refuse }) => {
  const { data } = await request(edit.path, { method: edit.method, headers, body: JSON.stringify({ properties }), response: receipt });
  if (normalizeNotionId(data.id) !== normalizeNotionId(page_id)) return refuse();
  return { id: data.id };
});

const comments = { method: "POST", path: "/v1/comments", definite_failures } as const;
const comment = serviceAction("notion.page.comment", {
  title: "Comment on a Notion page", description: "Post a text comment on the selected Notion page.",
  title_text: { key: "notion.page.comment" }, description_text: { key: "notion.page.comment.help" },
  account: { ...writer, scopes: ["insert_comments"], send: comments }, effect: "external_send",
  input: objectSchema({ parent, rich_text }), output: receipt,
}, async (input, { request }) => {
  const { data } = await request(comments.path, { method: comments.method, headers, body: JSON.stringify(input), response: receipt });
  return { id: data.id };
});

export default { actions: [search, read, query, create, append, update, comment],
  additional_scopes: ["insert_content", "update_content", "insert_comments"], scope_upgrade: "reconnect" } satisfies ServiceActions;
