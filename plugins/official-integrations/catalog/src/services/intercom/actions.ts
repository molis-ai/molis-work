import { arraySchema, objectSchema, serviceAction } from "@molis-ai/molis-work-plugin-sdk";
import type { ServiceActions } from "../../service-actions.js";

// Intercom grants Read conversations and Read people in Developer Hub, not via OAuth scope parameters.
const account = { service_id: "intercom", methods: ["oauth", "token"] } as const;
const headers = { "intercom-version": "2.13" };
const str = { type: "string", minLength: 1 } as const;
const nullable = { type: ["string", "null"] } as const;
const part = objectSchema({ id: str, part_type: str });
const source = objectSchema({ type: str });
const conversation = objectSchema({ id: str, state: str, source,
  conversation_parts: objectSchema({ total_count: { type: "integer" }, conversation_parts: arraySchema(part) }) });

const read = serviceAction("intercom.conversation.read", {
  title: "Read a conversation", description: "Read an Intercom conversation and its most recent messages.",
  title_text: { key: "intercom.conversation.read" }, description_text: { key: "intercom.conversation.read.description" },
  account, effect: "read", input: objectSchema({ id: { ...str, pattern: "^[0-9]+$" } }),
  output: objectSchema({ id: str, state: str, subject: nullable, body: nullable,
    parts: arraySchema(objectSchema({ id: str, type: str, body: nullable })), incomplete: { type: "boolean" } }),
}, async ({ id }, { request }) => {
  const { data } = await request(`/conversations/${id}?display_as=plaintext`, { headers, response: conversation });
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

const contacts = serviceAction("intercom.contact.list", {
  title: "List contacts", description: "List Intercom contacts with their names and email addresses.",
  title_text: { key: "intercom.contact.list" }, description_text: { key: "intercom.contact.list.description" },
  account, effect: "read", input: objectSchema({ cursor: nullable }, []),
  output: objectSchema({ items: arraySchema(objectSchema({ id: str, name: nullable, email: nullable })), next_cursor: nullable }),
}, async (_, { request, cursor, refuse }) => {
  const after = cursor.read();
  const query = after ? "?" + new URLSearchParams({ starting_after: after }) : "";
  const { data } = await request("/contacts" + query, { headers, response: objectSchema({
    data: arraySchema(objectSchema({ id: str })), pages: objectSchema({}),
  }) });
  const next = "next" in data.pages ? data.pages.next : null;
  const token = next && typeof next === "object" && "starting_after" in next ? next.starting_after : null;
  if (next && (typeof token !== "string" || !token)) return refuse("upstream");
  return { items: data.data.map(row => ({ id: row.id, name: text(row, "name"), email: text(row, "email") })),
    next_cursor: typeof token === "string" ? cursor.next(token) : null };
});

export default { actions: [read, contacts] } satisfies ServiceActions;
