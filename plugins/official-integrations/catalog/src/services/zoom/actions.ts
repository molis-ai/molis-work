import { arraySchema, objectSchema, serviceAction } from "@molis-ai/molis-work-plugin-sdk";
import type { ServiceActions } from "../../service-actions.js";
import { cursor, definite_failures, positiveIntSchema as id, str, stringSchema as text } from "../action-helpers.js";

const account = { service_id: "zoom", methods: ["oauth", "token"] } as const;
const path = "/v2/users/me/meetings";
const meetings = "meeting:read:list_meetings", files = "cloud_recording:read:list_recording_files", write = "meeting:write:meeting";
const meeting = objectSchema({ id, topic: str, start_time: str }, ["id", "topic"]);
const list = serviceAction("zoom.meeting.list", {
  title: "List Zoom meetings", description: "List meetings scheduled by the selected Zoom account.",
  title_text: { key: "zoom.meeting.list" }, description_text: { key: "zoom.meeting.list.description" },
  account: { ...account, scopes: [meetings] }, effect: "read",
  input: objectSchema({ type: { type: "string", enum: ["scheduled", "live", "upcoming", "previous_meetings"] }, cursor }, ["type"]),
  output: objectSchema({ items: arraySchema(meeting), next_cursor: cursor }),
}, async ({ type }, { request, cursor }) => {
  const params = new URLSearchParams({ type });
  const page = cursor.read();
  if (page) params.set("next_page_token", page);
  const response = objectSchema({ meetings: arraySchema(meeting), next_page_token: { type: "string" } }, ["meetings"]);
  const { data } = await request(`${path}?${params}`, { response });
  return { items: data.meetings.map(({ id, topic, start_time }) => ({ id, topic, ...(start_time && { start_time }) })),
    next_cursor: data.next_page_token ? cursor.next(data.next_page_token) : null };
});

// Zoom never gives a caption (CC) or timeline file an id or a status: its type and the start of its recording tell it from the others. Any
// other file without an id has an empty key. It cannot be told apart yet, and a made-up key would change once Zoom gives it an id.
const file = objectSchema({ id: text, file_type: text, recording_start: text, status: text }, []);
const without_id = new Set(["CC", "TIMELINE"]);
const recordings = serviceAction("zoom.recording.list", {
  title: "List Zoom recordings and captions", description: "Check recording, transcript and caption files for a Zoom meeting without downloading them. Zoom gives caption (CC) and timeline files no id or status. Tell files apart by key. It is empty for a file that cannot be told apart yet.",
  title_text: { key: "zoom.recording.list" }, description_text: { key: "zoom.recording.list.description" },
  account: { ...account, scopes: [files] }, effect: "read", result_items: { list: "items", id: "key" }, input: objectSchema({ meetingId: id }),
  output: objectSchema({ items: arraySchema(objectSchema({ key: text, ...file.properties }, ["key"])) }),
}, async ({ meetingId }, { request, refuse }) => {
  const response = objectSchema({ id, recording_files: arraySchema(file) }, ["recording_files"]);
  const { data } = await request(`/v2/meetings/${meetingId}/recordings`, { response });
  if (data.id !== undefined && data.id !== meetingId) return refuse("upstream");
  return { items: data.recording_files.map(({ id, file_type, recording_start, status }) => ({ key: id || (file_type && recording_start && without_id.has(file_type) ? `${file_type} ${recording_start}` : ""),
    ...(id && { id }), ...(file_type && { file_type }), ...(recording_start && { recording_start }), ...(status && { status }) })) };
});

const send = { method: "POST", path,
  definite_failures } as const;
const receipt = objectSchema({ id, join_url: str });
const create = serviceAction("zoom.meeting.create", {
  title: "Schedule a Zoom meeting", description: "Schedule a Zoom meeting with a UTC start time and duration in minutes.",
  title_text: { key: "zoom.meeting.create" }, description_text: { key: "zoom.meeting.create.description" },
  account: { ...account, scopes: [write], send }, effect: "external_send",
  input: objectSchema({ topic: str, start_time: { ...str, format: "date-time" }, duration: { type: "integer", minimum: 1 }, agenda: str },
    ["topic", "start_time", "duration"]), output: receipt,
}, async (input, { request, refuse }) => {
  if (!input.start_time.endsWith("Z")) return refuse("invalid");
  const { data } = await request(path, { method: send.method, headers: { "content-type": "application/json" }, body: JSON.stringify(input), response: receipt });
  return { id: data.id, join_url: data.join_url };
});

export default { actions: [list, recordings, create], additional_scopes: [meetings, files, write], scope_upgrade: "reconnect" } satisfies ServiceActions;
