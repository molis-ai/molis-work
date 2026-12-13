import { arraySchema, objectSchema, serviceAction, type InferActionInput } from "@molis-ai/molis-work-plugin-sdk";
import type { ServiceActions } from "../../service-actions.js";

const account = { service_id: "google-calendar", methods: ["oauth", "token"] } as const;
const read = { ...account, scopes: ["https://www.googleapis.com/auth/calendar.readonly"] };
const scopes = ["https://www.googleapis.com/auth/calendar.events.owned"];
const str = { type: "string", minLength: 1 } as const;
const timestamp = { ...str, format: "date-time" } as const;
const cursor = { type: ["string", "null"] } as const;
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
  account: read, effect: "read", input: objectSchema({ timeMin: timestamp, timeMax: timestamp, cursor }, ["timeMin", "timeMax"]),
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
  account: read, effect: "read", input: objectSchema({ eventId: str }), output: event,
}, async ({ eventId }, { request, refuse }) => {
  if (eventId === "." || eventId === "..") return refuse("invalid");
  const { data } = await request(`${path}/${encodeURIComponent(eventId)}?fields=${fields}`, { response: event });
  return details(data);
});

const definite_failures = { 400: "invalid", 401: "reauth_required", 403: "forbidden", 404: "not_found", 429: "rate_limited" } as const;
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
  input: objectSchema({ eventId: { ...str, pattern: "^(?!\\.{1,2}$)[^/]+$" }, ...fieldsToWrite }, ["eventId"]), output: receipt,
}, async ({ eventId: _, ...changes }, { request, refuse }) => {
  if (!Object.keys(changes).length) return refuse("invalid");
  const { data } = await request(patch.path, { method: patch.method, headers: { "content-type": "application/json" },
    body: JSON.stringify(changes), response: receipt });
  return { id: data.id, htmlLink: data.htmlLink };
});

export default { actions: [list, get, create, update], additional_scopes: scopes, scope_upgrade: "reconnect" } satisfies ServiceActions;
