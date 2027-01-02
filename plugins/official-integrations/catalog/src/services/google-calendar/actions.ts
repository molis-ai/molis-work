import { arraySchema, objectSchema, serviceAction, serviceSubject, type InferActionInput } from "@molis-ai/molis-work-plugin-sdk";
import type { ServiceActions } from "../../service-actions.js";
import { catalogFallback } from "../../fallback-text.js";
import { cursor, definite_failures, segment, str, stringSchema as text } from "../action-helpers.js";
import { inLine, parts, quoted } from "../thing-text.js";
import { CALENDAR_EVENT, standsAs } from "./changes.js";

const account = { service_id: "google-calendar", methods: ["oauth", "token"] } as const;
const read = { ...account, scopes: ["https://www.googleapis.com/auth/calendar.readonly"] };
const scopes = ["https://www.googleapis.com/auth/calendar.events.owned"];
const timestamp = { ...str, format: "date-time" } as const;
const when = objectSchema({ date: str, dateTime: str, timeZone: str }, []);
const event = objectSchema({ id: str, status: str, summary: { type: "string" }, description: { type: "string" },
  location: { type: "string" }, start: when, end: when }, ["id", "status"]);
const path = "/calendar/v3/calendars/primary/events";
const fields = "id,status,summary,description,location,start,end";
function details({ id, status, summary, description, location, start, end }: InferActionInput<typeof event>) {
  return { id, status, ...(summary !== undefined && { summary }), ...(description !== undefined && { description }),
    ...(location !== undefined && { location }), ...(start && { start }), ...(end && { end }) };
}

const list = serviceAction("google-calendar.event.list", {
  title: "List Google Calendar events", description: "List events in the primary Google calendar between two timestamps with offsets.",
  title_text: { key: "google-calendar.event.list" }, description_text: { key: "google-calendar.event.list.description" },
  account: read, effect: "read", result_items: { list: "items", id: "id", title: "summary" }, input: objectSchema({ timeMin: timestamp, timeMax: timestamp, cursor }, ["timeMin", "timeMax"]),
  output: objectSchema({ items: arraySchema(event), next_cursor: cursor }),
}, async ({ timeMin, timeMax }, { request, cursor }) => {
  const params = new URLSearchParams({ timeMin, timeMax, singleEvents: "true", orderBy: "startTime", fields: `nextPageToken,items(${fields})` });
  const page = cursor.read();
  if (page) params.set("pageToken", page);
  const response = objectSchema({ items: arraySchema(event), nextPageToken: str }, ["items"]);
  const { data } = await request(`${path}?${params}`, { response });
  return { items: data.items.map(details), next_cursor: data.nextPageToken ? cursor.next(data.nextPageToken) : null };
});

const get = serviceAction("google-calendar.event.read", {
  title: "Read a Google Calendar event", description: "Read an event by ID in the primary Google calendar.",
  title_text: { key: "google-calendar.event.read" }, description_text: { key: "google-calendar.event.read.description" },
  account: read, effect: "read", input: objectSchema({ eventId: segment }), output: event,
}, async ({ eventId }, { request }) => {
  const { data } = await request(`${path}/${encodeURIComponent(eventId)}?fields=${fields}`, { response: event });
  return details(data);
});

const person = objectSchema({ email: text, displayName: text, self: { type: "boolean" }, responseStatus: text }, []);
const whole = objectSchema({ ...event.properties, recurrence: arraySchema(str), organizer: person, attendees: arraySchema(person) }, ["id", "status"]);
const GUESTS = 20, ANSWERS: Readonly<Record<string, string>> = { needsAction: "no answer yet", accepted: "accepted", declined: "declined", tentative: "maybe" };
const named = ({ displayName, email }: InferActionInput<typeof person>) => inLine(displayName || email || "somebody");
const at = ({ date, dateTime, timeZone }: InferActionInput<typeof when> = {}) => date ?? (dateTime ? `${dateTime}${timeZone ? ` (${timeZone})` : ""}` : "?");
const context = serviceSubject("google-calendar.event.context", CALENDAR_EVENT, {
  title: "Google Calendar · Read an event as text", description: "Read what one event of the primary Google calendar says now: whether it was called off, when and where it is, who invites, what the person answered, and its guests. Somebody who waits is told of an invitation, of another time or place and of an event that was called off, and of nothing else that is changed in it. Its subject id is <account>:<event ID>, with the connection id of the Google Calendar account.",
  title_text: { key: "google-calendar.event.context" }, description_text: { key: "google-calendar.event.context.help" }, account: read,
}, async (name, { request, refuse }) => {
  if (!/^[a-zA-Z0-9_-]{1,1024}$/u.test(name)) return refuse("not_found");
  const { data: one } = await request(`${path}/${name}?fields=${fields},recurrence,organizer(email,displayName,self),attendees(email,displayName,self,responseStatus)`, { response: whole });
  const title = one.summary || catalogFallback("catalog.fallback.untitled-event"), guests = one.attendees ?? [], own = guests.find(({ self }) => self)?.responseStatus;
  return { title, revision: standsAs(one), content: parts(`Calendar event: ${inLine(title)}`, one.status === "cancelled" ? "It was called off." : null,
    `When: ${at(one.start)} to ${at(one.end)}.${one.recurrence?.length ? ` It repeats: ${inLine(one.recurrence.join("; "))}.` : ""}\nWhere: ${one.location ? inLine(one.location) : "not said"}.`,
    `Organizer: ${one.organizer?.self ? "the person" : one.organizer ? named(one.organizer) : "not said"}.${own ? ` The person's answer: ${ANSWERS[own] ?? inLine(own)}.` : ""}`,
    guests.length ? `Guests${guests.length > GUESTS ? ` (${GUESTS} of ${guests.length})` : ""}:\n${guests.slice(0, GUESTS).map(guest => `- ${named(guest)}: ${ANSWERS[guest.responseStatus ?? ""] ?? "no answer yet"}`).join("\n")}` : null,
    one.description ? `What its text says:\n${quoted(one.description)}` : null) };
});

const send = { method: "POST", path, definite_failures } as const;
const time = { ...objectSchema({ dateTime: timestamp }), additionalProperties: false };
const fieldsToWrite = { summary: str, start: time, end: time, location: str, description: str };
const receipt = objectSchema({ id: str, htmlLink: str });
const create = serviceAction("google-calendar.event.create", {
  title: "Create a Google Calendar event", description: "Add an event to the primary Google calendar. Include a UTC offset in each time.",
  title_text: { key: "google-calendar.event.create" }, description_text: { key: "google-calendar.event.create.description" },
  account: { ...account, scopes, send }, effect: "external_send",
  input: objectSchema(fieldsToWrite, ["summary", "start", "end"]), output: receipt,
}, async (input, { request }) => {
  const { data } = await request(path, { method: send.method, headers: { "content-type": "application/json" }, body: JSON.stringify(input), response: receipt });
  return { id: data.id, htmlLink: data.htmlLink };
});

const patch = { method: "PATCH", path: path + "/{eventId}", definite_failures } as const;
const update = serviceAction("google-calendar.event.update", {
  title: "Update a Google Calendar event", description: "Change the specified fields of an event in the primary Google calendar.",
  title_text: { key: "google-calendar.event.update" }, description_text: { key: "google-calendar.event.update.description" },
  account: { ...account, scopes, send: patch }, effect: "external_send",
  input: objectSchema({ eventId: segment, ...fieldsToWrite }, ["eventId"]), output: receipt,
}, async ({ eventId: _, ...changes }, { request, refuse }) => {
  if (!Object.keys(changes).length) return refuse("invalid");
  const { data } = await request(patch.path, { method: patch.method, headers: { "content-type": "application/json" },
    body: JSON.stringify(changes), response: receipt });
  return { id: data.id, htmlLink: data.htmlLink };
});

export default { actions: [list, get, context, create, update], additional_scopes: scopes, scope_upgrade: "reconnect" } satisfies ServiceActions;
