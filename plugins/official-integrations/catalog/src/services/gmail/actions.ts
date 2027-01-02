import { MATERIAL_REF_SCHEMA } from "@molis-ai/molis-work-contracts/platform/project-materials";
import { ARTIFACT_REFERENCE_SCHEMA } from "@molis-ai/molis-work-contracts/modules/artifacts";
import { arraySchema, objectSchema, serviceAction, serviceSubject } from "@molis-ai/molis-work-plugin-sdk";
import { askingGoogle } from "../../refusals.js";
import type { ServiceActions } from "../../service-actions.js";
import { conversationText, ifTooLarge, type Letter } from "../thing-text.js";
import { GMAIL_THREAD, readMessageBody } from "./provider-sync.js";
import { gmailSays } from "./scope.js";
import { accessFailures, cursor, definite_failures, idReceiptSchema as receipt, str, stringSchema as text } from "../action-helpers.js";

const account = { service_id: "gmail", methods: ["oauth"] } as const;
const read = { ...account, scopes: ["https://www.googleapis.com/auth/gmail.readonly"] } as const;
const ref = objectSchema({ id: str, threadId: str });
/** Letters are the same letters here as in a feed: whoever goes without one goes without the other. */
const MAIL = ["feed:read"];
const search = serviceAction("gmail.message.search", {
  title: "Search Gmail", description: "Find message and thread IDs using a Gmail search query.",
  title_text: { key: "gmail.message.search" }, description_text: { key: "gmail.message.search.description" },
  account: read, effect: "read", tells_of: MAIL, finds: true, result_items: { list: "items", id: "id" }, input: objectSchema({ query: str, cursor }, ["query"]),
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
  account: read, effect: "read", tells_of: MAIL, result_items: { list: "messages", id: "id", title: "subject" }, input: objectSchema({ threadId: str }),
  output: objectSchema({ messages: arraySchema(objectSchema({ id: str, message_id: str, from: text, subject: text, date: text, body: text }, ["id", "from", "subject", "date", "body"])) }),
}, async ({ threadId }, { request, refuse }) => {
  if (!/^[a-zA-Z0-9_-]+$/u.test(threadId)) return refuse("invalid");
  const response = objectSchema({ messages: arraySchema(objectSchema({ id: str, payload })) });
  const { data } = await request(`/gmail/v1/users/me/threads/${threadId}?format=full`, { response });
  const messages = [];
  const getPart = async (path: string) => (await request(path, { response: objectSchema({ data: text }) })).data;
  for (const { id, payload } of data.messages) {
    const header = (name: string) => payload.headers.find(h => h.name.toLowerCase() === name)?.value ?? "";
    const message_id = header("message-id");
    const { body, reason } = await readMessageBody(id, payload, getPart);
    messages.push({ id, ...(message_id && { message_id }), from: header("from"), subject: header("subject"), date: header("date"), body: reason ?? body });
  }
  return { messages };
});

const LATEST = 8, LEFT_OUT = new Set(["DRAFT", "TRASH", "SPAM"]);
const context = serviceSubject("gmail.thread.context", GMAIL_THREAD, {
  title: "Gmail · Read a conversation as text", description: "Read the latest mails of one Gmail conversation: who wrote each, when and what. Its subject id is <account>:<threadId>, with the connection id of the Gmail account.",
  title_text: { key: "gmail.thread.context" }, description_text: { key: "gmail.thread.context.help" }, account: read, tells_of: MAIL,
}, async (name, call) => {
  const { request, refuse } = askingGoogle(call);
  if (!/^[a-zA-Z0-9_-]{1,128}$/u.test(name)) return refuse("not_found");
  const listed = objectSchema({ id: str, internalDate: text, labelIds: arraySchema(str) }, ["id"]);
  const { data: { messages } } = await request(`/gmail/v1/users/me/threads/${name}?format=minimal`, { response: objectSchema({ messages: arraySchema(listed) }) });
  // What was not sent, or was thrown away, was said to nobody.
  const all = messages.filter(({ labelIds = [] }) => !labelIds.some(label => LEFT_OUT.has(label))), latest = all.slice(-LATEST), letters: Letter[] = [], getPart = async (path: string) => (await request(path, { response: objectSchema({ data: text }) })).data;
  if (!latest.length) return refuse("not_found");
  let subject = "";
  // One by one: a whole conversation may be more than one answer brings.
  for (const { id, internalDate } of latest) {
    const read = async (format: string) => (await request(`/gmail/v1/users/me/messages/${id}?format=${format}`, { response: objectSchema({ payload, snippet: text }, ["payload"]) })).data;
    const mail = await read("full").then(async one => { const { body, text: words } = await readMessageBody(id, one.payload, getPart); return { ...one, words, cut: body !== words }; }).catch(ifTooLarge(async () => { const one = await read("metadata"); return { ...one, words: one.snippet ?? "", cut: true }; }));
    const header = (wanted: string) => mail.payload.headers.find(one => one.name.toLowerCase() === wanted)?.value ?? "";
    subject ||= header("subject");
    letters.push({ from: header("from"), at: internalDate && /^\d{1,16}$/u.test(internalDate) ? new Date(Number(internalDate)).toISOString() : header("date"), body: mail.words, cut: mail.cut });
  }
  // Its version is the latest that came in: what the person writes in it is no news to who waits for an answer.
  const title = subject || gmailSays("gmail.mail.no-subject"), came = [...all].reverse().find(({ labelIds = [] }) => !labelIds.includes("SENT") || labelIds.includes("INBOX"));
  return { title, revision: came?.id ?? "none", content: conversationText(title, letters, all.length - latest.length) };
});

const scopes = ["https://www.googleapis.com/auth/gmail.compose"];
const send = { method: "POST", path: "/upload/gmail/v1/users/me/drafts?uploadType=media",
  upload: { field: "file", content_type: "message/rfc822" },
  definite_failures: accessFailures } as const;
const draft = serviceAction("gmail.draft.create", {
  title: "Save a Gmail draft", description: "Save the selected .eml message to Gmail Drafts without sending it.",
  title_text: { key: "gmail.draft.create" }, description_text: { key: "gmail.draft.create.description" },
  account: { ...account, scopes, send }, effect: "external_send",
  input: objectSchema({ file: { oneOf: [MATERIAL_REF_SCHEMA, { ...ARTIFACT_REFERENCE_SCHEMA, additionalProperties: false }] } }), output: receipt,
}, async (_, { request }) => {
  const { data } = await request(send.path, { method: send.method, response: receipt });
  return { id: data.id };
});

const deliver = { method: "POST", path: "/gmail/v1/users/me/messages/send", encoding: "rfc5322",
  definite_failures } as const;
const writer = { ...account, scopes: ["https://www.googleapis.com/auth/gmail.send"], send: deliver };
const mail = { to: str, cc: str, subject: str, text };
const message = serviceAction("gmail.message.send", {
  title: "Send a Gmail message", description: "Send a plain-text email to the listed recipients, with optional Cc.",
  title_text: { key: "gmail.message.send" }, description_text: { key: "gmail.message.send.description" },
  account: writer, effect: "external_send",
  input: objectSchema(mail, ["to", "subject", "text"]), output: ref,
}, async (_, { request }) => {
  const { data } = await request(deliver.path, { method: deliver.method, response: ref });
  return { id: data.id, threadId: data.threadId };
});

const reply = serviceAction("gmail.message.reply", {
  title: "Reply in Gmail", description: "Use the original subject, threadId and the message_id header as in_reply_to for a plain-text reply.",
  title_text: { key: "gmail.message.reply" }, description_text: { key: "gmail.message.reply.description" },
  account: writer, effect: "external_send",
  input: objectSchema({ ...mail, threadId: { ...str, pattern: "^[a-zA-Z0-9_-]+$" }, in_reply_to: { ...str, pattern: "^<[^<>\\s]+@[^<>\\s]+>$" } },
    ["to", "subject", "text", "threadId", "in_reply_to"]), output: ref,
}, async (_, { request }) => {
  const { data } = await request(deliver.path, { method: deliver.method, response: ref });
  return { id: data.id, threadId: data.threadId };
});

export default { actions: [search, thread, context, draft, message, reply], additional_scopes: [...scopes, ...writer.scopes], scope_upgrade: "reconnect" } satisfies ServiceActions;
