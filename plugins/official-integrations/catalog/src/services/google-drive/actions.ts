import { MATERIAL_REF_SCHEMA } from "@molis-ai/molis-work-contracts/platform/project-materials";
import { ARTIFACT_REFERENCE_SCHEMA } from "@molis-ai/molis-work-contracts/modules/artifacts";
import { arraySchema, objectSchema, serviceAction } from "@molis-ai/molis-work-plugin-sdk";
import type { ServiceActions } from "../../service-actions.js";

const str = { type: "string", minLength: 1 } as const;
const fileId = { ...str, pattern: "^(?!\\.{1,2}$)[^/]+$" } as const;
const account = { service_id: "google-drive", methods: ["oauth", "token"] } as const;
const read = { ...account, scopes: ["https://www.googleapis.com/auth/drive.readonly"] };
const cursor = { type: ["string", "null"] } as const;
const file = objectSchema({ id: str, name: str, mimeType: str });
const response = objectSchema({ files: arraySchema(file), nextPageToken: str, incompleteSearch: { type: "boolean" } }, ["files", "incompleteSearch"]);
const search = serviceAction("google-drive.file.search", {
  title: "Search Google Drive files", description: "Search Google Drive file names and contents, excluding folders and trash.",
  title_text: { key: "google-drive.file.search" }, description_text: { key: "google-drive.file.search.description" },
  account: read, effect: "read",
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

const material = objectSchema({ subject: objectSchema({ kind: str, id: str }),
  pin: objectSchema({ mode: { type: "string", const: "current" }, read_revision: str }) });
const download = serviceAction("google-drive.file.read", {
  title: "Read a Google Drive file", description: "Get a file as a material. Choose PDF for Google Docs, Sheets and Slides.",
  title_text: { key: "google-drive.file.read" }, description_text: { key: "google-drive.file.read.description" },
  account: { ...read, response: { material: "drive-file.bin" } }, effect: "read",
  input: objectSchema({ fileId, format: { type: "string", enum: ["original", "pdf"] } }), output: objectSchema({ file: MATERIAL_REF_SCHEMA }),
}, async ({ fileId, format }, { request }) => {
  const path = "/drive/v3/files/" + encodeURIComponent(fileId);
  const target = format === "pdf" ? path + "/export?mimeType=application%2Fpdf" : path + "?alt=media&supportsAllDrives=true";
  const { data } = await request(target, { response: material });
  return { file: data };
});

const definite_failures = { 400: "invalid", 401: "reauth_required", 403: "forbidden", 404: "not_found", 429: "rate_limited" } as const;
const send = { method: "POST", definite_failures, path: "/upload/drive/v3/files", query: { uploadType: "multipart" },
  upload: { field: "file", content_type: "application/octet-stream", metadata_part: { filename: "name" } } } as const;
const scopes = ["https://www.googleapis.com/auth/drive.file"];
const upload = serviceAction("google-drive.file.upload", {
  title: "Upload a file to Google Drive", description: "Upload the selected file to Google Drive under its original name.",
  title_text: { key: "google-drive.file.upload" }, description_text: { key: "google-drive.file.upload.help" },
  account: { ...account, scopes, send }, effect: "external_send",
  input: objectSchema({ file: { oneOf: [MATERIAL_REF_SCHEMA, { ...ARTIFACT_REFERENCE_SCHEMA, additionalProperties: false }] } }), output: file,
}, async (_, { request }) => {
  const { data: { id, name, mimeType } } = await request(send.path, { method: send.method, response: file });
  return { id, name, mimeType };
});

const patch = { method: "PATCH", path: "/drive/v3/files/{fileId}", query: { supportsAllDrives: "true" }, definite_failures } as const;
const rename = serviceAction("google-drive.file.rename", {
  title: "Rename a Google Drive file", description: "Change the name of a file created or opened with this app.",
  title_text: { key: "google-drive.file.rename" }, description_text: { key: "google-drive.file.rename.description" },
  account: { ...account, scopes, send: patch }, effect: "external_send",
  input: objectSchema({ fileId, name: str }), output: file,
}, async ({ name }, { request }) => {
  const { data } = await request(patch.path, { method: patch.method, headers: { "content-type": "application/json" },
    body: JSON.stringify({ name }), response: file });
  return { id: data.id, name: data.name, mimeType: data.mimeType };
});

export default { actions: [search, download, upload, rename], additional_scopes: scopes, scope_upgrade: "incremental" } satisfies ServiceActions;
