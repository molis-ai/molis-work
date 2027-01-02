import { arraySchema, objectSchema, serviceAction, type ServiceCall } from "@molis-ai/molis-work-plugin-sdk";
import type { ServiceActions } from "../../service-actions.js";
import { definite_failures, str } from "../action-helpers.js";

// Intercom grants Read conversations and Read people in Developer Hub, not via OAuth scope parameters.
const account = { service_id: "intercom", methods: ["oauth", "token"], headers: { "intercom-version": "2.13" } } as const;
const id = { ...str, pattern: "^[0-9]+$" };
const nullable = { type: ["string", "null"] } as const;
const part = objectSchema({ id: str, part_type: str });
const source = objectSchema({ type: str });
const conversation = objectSchema({ id: str, state: str, source,
  conversation_parts: objectSchema({ total_count: { type: "integer" }, conversation_parts: arraySchema(part) }) });

const read = serviceAction("intercom.conversation.read", {
  title: "Read a conversation", description: "Read an Intercom conversation and its most recent messages.",
  title_text: { key: "intercom.conversation.read" }, description_text: { key: "intercom.conversation.read.description" },
  account, effect: "read", input: objectSchema({ id }),
  output: objectSchema({ id: str, state: str, subject: nullable, body: nullable,
    parts: arraySchema(objectSchema({ id: str, type: str, body: nullable })), incomplete: { type: "boolean" } }),
}, async ({ id }, { request, refuse }) => {
  const { data } = await request(`/conversations/${id}?display_as=plaintext`, { response: conversation });
  if (data.id !== id) return refuse("upstream");
  const { conversation_parts: parts, total_count } = data.conversation_parts;
  // Intercom returns at most the latest 500 parts.
  return { id: data.id, state: data.state, subject: text(data.source, "subject"), body: text(data.source, "body"),
    parts: parts.map(item => ({ id: item.id, type: item.part_type, body: text(item, "body") })),
    incomplete: total_count > parts.length || parts.length === 500 };
});

function text(row: Record<string, unknown>, key: string) {
  const value = row[key];
  return typeof value === "string" ? value : null;
}

const post = { path: "/conversations/search", fixed: {}, parameters: ["query", "pagination"], cursor_parameter: "pagination.starting_after" };
const search = serviceAction("intercom.conversation.search", {
  title: "Search conversations", description: "Find Intercom conversations by subject, message word or state.",
  title_text: { key: "intercom.conversation.search" }, description_text: { key: "intercom.conversation.search.description" },
  account: { ...account, post }, effect: "read", finds: true, result_items: { list: "items", id: "id", title: "subject" },
  input: objectSchema({ query: { ...objectSchema({ field: { type: "string", enum: ["source.subject", "source.body", "state"] },
    operator: { type: "string", const: "=" }, value: str }), additionalProperties: false }, cursor: nullable }, ["query"]),
  output: objectSchema({ items: arraySchema(objectSchema({ id: str, state: str, subject: nullable })), next_cursor: nullable }),
}, async ({ query }, { request, cursor, refuse }) => {
  const starting_after = cursor.read();
  const { data } = await request(post.path, { parameters: { query, ...(starting_after && { pagination: { starting_after } }) },
    response: objectSchema({ conversations: arraySchema(objectSchema({ id: str, state: str, source })), pages: objectSchema({}) }) });
  return { items: data.conversations.map(item => ({ id: item.id, state: item.state, subject: text(item.source, "subject") })),
    next_cursor: nextPage(data.pages, cursor, refuse) };
});

function nextPage(pages: Record<string, unknown>, cursor: ServiceCall["cursor"], refuse: ServiceCall["refuse"]) {
  const next = pages.next;
  const token = next && typeof next === "object" && "starting_after" in next ? next.starting_after : null;
  if (next != null && (typeof token !== "string" || !token || token === cursor.read())) return refuse("upstream");
  return typeof token === "string" ? cursor.next(token) : null;
}

const contacts = serviceAction("intercom.contact.list", {
  title: "List contacts", description: "List Intercom contacts with their names and email addresses.",
  title_text: { key: "intercom.contact.list" }, description_text: { key: "intercom.contact.list.description" },
  account, effect: "read", result_items: { list: "items", id: "id", title: "name" }, input: objectSchema({ cursor: nullable }, []),
  output: objectSchema({ items: arraySchema(objectSchema({ id: str, name: nullable, email: nullable })), next_cursor: nullable }),
}, async (_, { request, cursor, refuse }) => {
  const after = cursor.read();
  const query = after ? "?" + new URLSearchParams({ starting_after: after }) : "";
  const { data } = await request("/contacts" + query, { response: objectSchema({
    data: arraySchema(objectSchema({ id: str })), pages: objectSchema({}),
  }) });
  return { items: data.data.map(row => ({ id: row.id, name: text(row, "name"), email: text(row, "email") })),
    next_cursor: nextPage(data.pages, cursor, refuse) };
});

// Intercom grants write access in Developer Hub rather than via OAuth scope parameters (aligns with notion/actions.ts).
const writer = { ...account, methods: ["token"] } as const;
const scopes = ["write_conversations"];
const failures = { ...definite_failures, 422: "invalid" } as const;
const replyPath = { method: "POST", path: "/conversations/{id}/reply", definite_failures: failures } as const;
const parts = { method: "POST", path: "/conversations/{id}/parts", definite_failures: failures } as const;
const admin = { type: "string", const: "admin" } as const;
const receipt = objectSchema({ id: str, state: str });

async function deliver({ id, ...content }: { id: string; message_type: string }, { request, refuse }: ServiceCall) {
  const send = content.message_type === "comment" ? replyPath : parts;
  const { data } = await request(send.path, { method: send.method, headers: { "content-type": "application/json" },
    body: JSON.stringify(content), response: receipt });
  if (data.id !== id || content.message_type === "close" && data.state !== "closed" ||
    content.message_type === "open" && data.state !== "open") return refuse();
  return { id, state: data.state };
}

const reply = serviceAction("intercom.conversation.reply", {
  title: "Reply to a conversation", description: "Send an admin reply to an Intercom conversation.",
  title_text: { key: "intercom.conversation.reply" }, description_text: { key: "intercom.conversation.reply.description" },
  account: { ...writer, scopes, send: replyPath }, effect: "external_send",
  input: objectSchema({ id, admin_id: id, type: admin, message_type: { type: "string", const: "comment" }, body: str }),
  output: receipt,
}, deliver);

const close = serviceAction("intercom.conversation.close", {
  title: "Close a conversation", description: "Close the specified Intercom conversation as an admin.",
  title_text: { key: "intercom.conversation.close" }, description_text: { key: "intercom.conversation.close.description" },
  account: { ...writer, scopes, send: parts }, effect: "external_send",
  input: objectSchema({ id, admin_id: id, type: admin, message_type: { type: "string", const: "close" } }), output: receipt,
}, deliver);

const reopen = serviceAction("intercom.conversation.reopen", {
  title: "Reopen a conversation", description: "Reopen the specified Intercom conversation as an admin.",
  title_text: { key: "intercom.conversation.reopen" }, description_text: { key: "intercom.conversation.reopen.description" },
  account: { ...writer, scopes, send: parts }, effect: "external_send",
  input: objectSchema({ id, admin_id: id, type: admin, message_type: { type: "string", const: "open" } }), output: receipt,
}, deliver);

export default { actions: [search, read, contacts, reply, close, reopen], additional_scopes: scopes, scope_upgrade: "reconnect" } satisfies ServiceActions;
