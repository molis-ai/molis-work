import { MATERIAL_REF_SCHEMA } from "@molis-ai/molis-work-contracts/platform/project-materials";
import { ARTIFACT_REFERENCE_SCHEMA } from "@molis-ai/molis-work-contracts/modules/artifacts";
import { arraySchema, objectSchema, serviceAction } from "@molis-ai/molis-work-plugin-sdk";
import type { ServiceActions } from "../../service-actions.js";

const str = { type: "string", minLength: 1 } as const;
const cursor = { type: ["string", "null"] } as const;
const file = objectSchema({ id: str, name: str, mimeType: str });
const response = objectSchema({ files: arraySchema(file), nextPageToken: str, incompleteSearch: { type: "boolean" } }, ["files", "incompleteSearch"]);
const search = serviceAction("google-drive.file.search", {
  title: "Search Google Drive files", description: "Search Google Drive file names and contents, excluding folders and trash.",
  title_text: { key: "google-drive.file.search" }, description_text: { key: "google-drive.file.search.description" },
  account: { service_id: "google-drive", methods: ["oauth", "token"], scopes: ["https://www.googleapis.com/auth/drive.readonly"] }, effect: "read",
  input: objectSchema({ query: str, cursor }, ["query"]),
  output: objectSchema({ items: arraySchema(file), next_cursor: cursor, incomplete: { type: "boolean" } }),
}, async ({ query }, { request, cursor }) => {
  // Drive query literals escape backslashes and apostrophes with a backslash.
  const term = query.replaceAll("\\", "\\\\").replaceAll("'", "\\'");
  const params = new URLSearchParams({ q: `trashed = false and mimeType != 'application/vnd.google-apps.folder' and fullText contains '${term}'`,
    fields: "files(id,name,mimeType),nextPageToken,incompleteSearch", supportsAllDrives: "true", includeItemsFromAllDrives: "true" });
  const page = cursor.read();
  if (page) params.set("pageToken", page);
  const { data } = await request(`/drive/v3/files?${params}`, { response });
  return { items: data.files.map(({ id, name, mimeType }) => ({ id, name, mimeType })), incomplete: data.incompleteSearch,
    next_cursor: data.nextPageToken ? cursor.next(data.nextPageToken) : null };
});

const send = { method: "POST", path: "/upload/drive/v3/files", query: { uploadType: "media" },
  upload: { field: "file", content_type: "application/octet-stream" } } as const;
const scopes = ["https://www.googleapis.com/auth/drive.file"];
const upload = serviceAction("google-drive.file.upload", {
  title: "Upload a file to Google Drive", description: "Upload a selected file to Google Drive using a simple media upload.",
  title_text: { key: "google-drive.file.upload" }, description_text: { key: "google-drive.file.upload.help" },
  account: { service_id: "google-drive", methods: ["oauth", "token"], scopes, send }, effect: "external_send",
  input: objectSchema({ file: { oneOf: [MATERIAL_REF_SCHEMA, { ...ARTIFACT_REFERENCE_SCHEMA, additionalProperties: false }] } }), output: file,
}, async (_, { request }) => {
  const { data: { id, name, mimeType } } = await request(send.path, { method: send.method, response: file });
  return { id, name, mimeType };
});

export default { actions: [search, upload], additional_scopes: scopes, scope_upgrade: "incremental" } satisfies ServiceActions;
