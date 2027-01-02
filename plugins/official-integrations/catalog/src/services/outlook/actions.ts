import { arraySchema, objectSchema, serviceAction, serviceSubject } from "@molis-ai/molis-work-plugin-sdk";
import type { ServiceActions } from "../../service-actions.js";
import { graphNext, graphQuery } from "../microsoft-graph.js";
import { cursor, definite_failures, segment, str, stringSchema as text } from "../action-helpers.js";
import { conversationText } from "../thing-text.js";
import { OUTLOOK_CONVERSATION } from "./conversation.js";

const account = { service_id: "outlook", methods: ["oauth", "token"] } as const;
const mail = { ...account, scopes: ["Mail.Read"] };
const timestamp = { ...str, format: "date-time" } as const;
const message = objectSchema({ id: str, conversationId: str, subject: text, receivedDateTime: str });
/** Letters are the same letters here as in a feed: whoever goes without one goes without the other. */
const MAIL = ["feed:read"];
const search = serviceAction("outlook.message.search", {
  title: "Search Outlook mail", description: "Search Outlook mail and return message and conversation IDs. Microsoft returns up to 1,000 matches.",
  title_text: { key: "outlook.message.search" }, description_text: { key: "outlook.message.search.description" },
  account: mail, effect: "read", tells_of: MAIL, finds: true, input: objectSchema({ query: str, cursor }, ["query"]),
  output: objectSchema({ items: arraySchema(message), next_cursor: cursor }),
}, async ({ query }, call) => {
  const params = graphQuery(call, { $search: JSON.stringify(query), $select: "id,conversationId,subject,receivedDateTime" });
  const response = objectSchema({ value: arraySchema(message), "@odata.nextLink": str }, ["value"]);
  const { data } = await call.request(`/v1.0/me/messages?${params}`, { response });
  return { items: data.value.map(({ id, conversationId, subject, receivedDateTime }) => ({ id, conversationId, subject, receivedDateTime })),
    next_cursor: graphNext(call, data["@odata.nextLink"]) };
});

const address = objectSchema({ address: str });
const letter = objectSchema({ id: str, subject: text, receivedDateTime: str, from: objectSchema({ emailAddress: address }),
  body: objectSchema({ content: text }) }, ["id", "subject", "receivedDateTime", "body"]);
const thread = serviceAction("outlook.thread.read", {
  title: "Read an Outlook conversation", description: "Read Outlook messages by conversation ID without attachments.",
  title_text: { key: "outlook.thread.read" }, description_text: { key: "outlook.thread.read.description" },
  account: mail, effect: "read", tells_of: MAIL, input: objectSchema({ conversationId: str, cursor }, ["conversationId"]),
  output: objectSchema({ items: arraySchema(objectSchema({ id: str, subject: text, receivedDateTime: str, from: text, body: text })), next_cursor: cursor }),
}, async ({ conversationId }, call) => {
  const params = graphQuery(call, { $filter: `conversationId eq '${conversationId.replaceAll("'", "''")}'`, $select: "id,subject,receivedDateTime,from,body" });
  const response = objectSchema({ value: arraySchema(letter), "@odata.nextLink": str }, ["value"]);
  const { data } = await call.request(`/v1.0/me/messages?${params}`, { headers: { prefer: 'outlook.body-content-type="text"' }, response });
  return { items: data.value.map(({ id, subject, receivedDateTime, from, body }) =>
    ({ id, subject, receivedDateTime, from: from?.emailAddress.address ?? "", body: body.content })), next_cursor: graphNext(call, data["@odata.nextLink"]) };
});

const LATEST = 8;
const context = serviceSubject("outlook.conversation.context", OUTLOOK_CONVERSATION, {
  title: "Outlook · Read a conversation as text", description: "Read the latest mails of one Outlook conversation: who wrote each, when and what. Its subject id is <account>:<conversationId>, with the connection id of the Outlook account.",
  title_text: { key: "outlook.conversation.context" }, description_text: { key: "outlook.conversation.context.help" }, account: mail, tells_of: MAIL,
}, async (name, { request, refuse }) => {
  const of = `$filter=${encodeURIComponent(`conversationId eq '${name.replaceAll("'", "''")}'`)}`, listed = objectSchema({ id: str, receivedDateTime: str });
  // Outlook orders none of what it finds this way: when each came is asked for first, and what the latest say after that.
  const { data } = await request(`/v1.0/me/messages?${of}&$select=id,receivedDateTime&$top=500`, { response: objectSchema({ value: arraySchema(listed) }) });
  const all = [...data.value].sort((a, b) => Date.parse(a.receivedDateTime) - Date.parse(b.receivedDateTime)), latest = all.slice(-LATEST), letters = [];
  let subject = "";
  for (const { id, receivedDateTime } of latest) {
    const { data: one } = await request(`/v1.0/me/messages/${encodeURIComponent(id)}?$select=id,subject,receivedDateTime,from,body`, { headers: { prefer: 'outlook.body-content-type="text"' }, response: letter });
    subject ||= one.subject;
    letters.push({ from: one.from?.emailAddress.address ?? "", at: receivedDateTime, body: one.body.content });
  }
  return latest.length ? { title: subject || "(no subject)", revision: latest.at(-1)!.id, content: conversationText(subject || "(no subject)", letters, all.length - latest.length) } : refuse("not_found");
});

const time = objectSchema({ dateTime: str, timeZone: str });
const event = objectSchema({ id: str, subject: text, start: time, end: time });
const list = serviceAction("outlook.event.list", {
  title: "List Outlook events", description: "List Outlook events in the default calendar between two timestamps with offsets.",
  title_text: { key: "outlook.event.list" }, description_text: { key: "outlook.event.list.description" },
  account: { ...account, scopes: ["Calendars.ReadBasic"] }, effect: "read", result_items: { list: "items", id: "id", title: "subject" },
  input: objectSchema({ startDateTime: timestamp, endDateTime: timestamp, cursor }, ["startDateTime", "endDateTime"]),
  output: objectSchema({ items: arraySchema(event), next_cursor: cursor }),
}, async ({ startDateTime, endDateTime }, call) => {
  const params = graphQuery(call, { startDateTime, endDateTime, $select: "id,subject,start,end" });
  const response = objectSchema({ value: arraySchema(event), "@odata.nextLink": str }, ["value"]);
  const { data } = await call.request(`/v1.0/me/calendar/calendarView?${params}`, { response });
  return { items: data.value.map(({ id, subject, start, end }) => ({ id, subject, start, end })), next_cursor: graphNext(call, data["@odata.nextLink"]) };
});

const receipt = objectSchema({ id: str, webLink: str });
const draftSend = { method: "POST", path: "/v1.0/me/messages", definite_failures } as const;
const recipient = { ...objectSchema({ emailAddress: { ...address, additionalProperties: false } }), additionalProperties: false };
const body = { ...objectSchema({ contentType: { type: "string", const: "Text" }, content: text }), additionalProperties: false };
const draft = serviceAction("outlook.draft.create", {
  title: "Save an Outlook draft", description: "Save a plain text message to Outlook Drafts without sending it.",
  title_text: { key: "outlook.draft.create" }, description_text: { key: "outlook.draft.create.description" },
  account: { ...account, scopes: ["Mail.ReadWrite"], send: draftSend }, effect: "external_send",
  input: objectSchema({ subject: text, body, toRecipients: arraySchema(recipient) }, ["body"]), output: receipt,
}, async (input, { request }) => {
  const { data } = await request(draftSend.path, { method: draftSend.method, headers: { "content-type": "application/json" }, body: JSON.stringify(input), response: receipt });
  return { id: data.id, webLink: data.webLink };
});

const sending = { ...account, scopes: ["Mail.Send"], response: "empty" } as const;
const accepted = objectSchema({ accepted: { type: "boolean", const: true } });
const sendMail = { method: "POST", path: "/v1.0/me/sendMail", definite_failures } as const;
const send = serviceAction("outlook.message.send", {
  title: "Send an Outlook email", description: "Send plain text to the listed recipients. Acceptance does not guarantee delivery.",
  title_text: { key: "outlook.message.send" }, description_text: { key: "outlook.message.send.description" },
  account: { ...sending, send: sendMail }, effect: "external_send",
  input: objectSchema({ message: { ...objectSchema({ subject: text, body, toRecipients: { ...arraySchema(recipient), minItems: 1 } }),
    additionalProperties: false } }), output: accepted,
}, async (input, { request }) => {
  await request(sendMail.path, { method: sendMail.method, headers: { "content-type": "application/json" },
    body: JSON.stringify(input), response: { type: "null" } });
  return { accepted: true };
});

const replyMail = { method: "POST", path: "/v1.0/me/messages/{messageId}/reply", definite_failures } as const;
const reply = serviceAction("outlook.message.reply", {
  title: "Reply to an Outlook email", description: "Reply to the specified Outlook message using its reply address.",
  title_text: { key: "outlook.message.reply" }, description_text: { key: "outlook.message.reply.description" },
  account: { ...sending, send: replyMail }, effect: "external_send",
  input: objectSchema({ messageId: segment, comment: str }), output: accepted,
}, async ({ comment }, { request }) => {
  await request(replyMail.path, { method: replyMail.method, headers: { "content-type": "application/json" },
    body: JSON.stringify({ comment }), response: { type: "null" } });
  return { accepted: true };
});

const eventSend = { method: "POST", path: "/v1.0/me/events", definite_failures } as const;
const eventTime = { ...time, additionalProperties: false };
const create = serviceAction("outlook.event.create", {
  title: "Create an Outlook event", description: "Add an event to the default Outlook calendar with a start and end time and time zone.",
  title_text: { key: "outlook.event.create" }, description_text: { key: "outlook.event.create.description" },
  account: { ...account, scopes: ["Calendars.ReadWrite"], send: eventSend }, effect: "external_send",
  input: objectSchema({ subject: str, start: eventTime, end: eventTime, body }, ["subject", "start", "end"]), output: receipt,
}, async (input, { request }) => {
  const { data } = await request(eventSend.path, { method: eventSend.method, headers: { "content-type": "application/json" }, body: JSON.stringify(input), response: receipt });
  return { id: data.id, webLink: data.webLink };
});

export default { actions: [search, thread, context, list, draft, send, reply, create],
  additional_scopes: ["Calendars.ReadBasic", "Mail.ReadWrite", "Mail.Send", "Calendars.ReadWrite"],
  scope_upgrade: "incremental" } satisfies ServiceActions;
