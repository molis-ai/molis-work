import { arraySchema, objectSchema, serviceAction } from "@molis-ai/molis-work-plugin-sdk";
import type { ServiceActions } from "../../service-actions.js";
import { messageText } from "./message-text.js";

const account = { service_id: "gmail", methods: ["oauth"], scopes: ["https://www.googleapis.com/auth/gmail.readonly"] } as const;
const str = { type: "string", minLength: 1 } as const;
const text = { type: "string" } as const;
const cursor = { type: ["string", "null"] } as const;
const ref = objectSchema({ id: str, threadId: str });
const search = serviceAction("gmail.message.search", {
  title: "Search Gmail", description: "Find message and thread IDs using a Gmail search query.",
  title_text: { key: "gmail.message.search" }, description_text: { key: "gmail.message.search.description" },
  account, effect: "read", input: objectSchema({ query: str, cursor }, ["query"]),
  output: objectSchema({ items: arraySchema(ref), next_cursor: cursor }),
}, async ({ query }, { request, cursor }) => {
  const params = new URLSearchParams({ q: query });
  const page = cursor.read();
  if (page) params.set("pageToken", page);
  const response = objectSchema({ messages: arraySchema(ref), nextPageToken: str, resultSizeEstimate: { type: "integer" } }, ["resultSizeEstimate"]);
  const { data } = await request(`/gmail/v1/users/me/messages?${params}`, { response });
  return { items: (data.messages ?? []).map(({ id, threadId }) => ({ id, threadId })),
    next_cursor: data.nextPageToken ? cursor.next(data.nextPageToken) : null };
});

const payload = objectSchema({ headers: arraySchema(objectSchema({ name: str, value: text })), mimeType: str,
  body: objectSchema({ data: text }, []), parts: arraySchema(objectSchema({})) }, ["headers", "mimeType"]);
const thread = serviceAction("gmail.thread.read", {
  title: "Read a Gmail thread", description: "Read the messages in a Gmail thread without attachments.",
  title_text: { key: "gmail.thread.read" }, description_text: { key: "gmail.thread.read.description" },
  account, effect: "read", input: objectSchema({ threadId: str }),
  output: objectSchema({ messages: arraySchema(objectSchema({ id: str, from: text, subject: text, date: text, body: text })) }),
}, async ({ threadId }, { request, refuse }) => {
  if (!/^[a-zA-Z0-9_-]+$/u.test(threadId)) return refuse("invalid");
  const response = objectSchema({ messages: arraySchema(objectSchema({ id: str, payload })) });
  const { data } = await request(`/gmail/v1/users/me/threads/${threadId}?format=full`, { response });
  return { messages: data.messages.map(({ id, payload }) => {
    const header = (name: string) => payload.headers.find(h => h.name.toLowerCase() === name)?.value ?? "";
    return { id, from: header("from"), subject: header("subject"), date: header("date"), body: messageText(payload) };
  }) };
});

export default { actions: [search, thread] } satisfies ServiceActions;
