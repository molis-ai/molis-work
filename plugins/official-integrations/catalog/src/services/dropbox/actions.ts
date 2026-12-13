import { MATERIAL_REF_SCHEMA } from "@molis-ai/molis-work-contracts/platform/project-materials";
import { ARTIFACT_REFERENCE_SCHEMA } from "@molis-ai/molis-work-contracts/modules/artifacts";
import { arraySchema, objectSchema, serviceAction } from "@molis-ai/molis-work-plugin-sdk";
import type { ServiceActions } from "../../service-actions.js";

const str = { type: "string", minLength: 1 } as const;
const scopes = ["files.content.write"];
const account = { service_id: "dropbox", methods: ["oauth", "token"] } as const;
const definite_failures = { 400: "invalid", 401: "reauth_required", 403: "forbidden", 409: "invalid", 429: "rate_limited" } as const;
const cursor = { type: ["string", "null"] } as const;
const hit = objectSchema({ id: str, name: str });
const metadata = objectSchema({ ...hit.properties, ".tag": str });
const file = objectSchema({ id: str, name: str, path_display: str });
const post = { path: "/2/files/search_v2", fixed: {}, parameters: ["query"], cursor_path: "/2/files/search/continue_v2" };
const search = serviceAction("dropbox.file.search", {
  title: "Search Dropbox files", description: "Find files by name or content. Dropbox returns up to 10,000 matches including folders.",
  title_text: { key: "dropbox.file.search" }, description_text: { key: "dropbox.file.search.description" },
  account: { ...account, scopes: ["files.metadata.read"], post }, effect: "read",
  input: objectSchema({ query: str, cursor }, ["query"]), output: objectSchema({ items: arraySchema(hit), next_cursor: cursor }),
}, async ({ query }, { request, cursor, refuse }) => {
  const position = cursor.read();
  const match = objectSchema({ metadata: objectSchema({ metadata }) });
  const { data } = await request(position ? post.cursor_path : post.path, { parameters: position ? { cursor: position } : { query },
    response: objectSchema({ matches: arraySchema(match), has_more: { type: "boolean" }, cursor: str }, ["matches", "has_more"]) });
  if (data.has_more && !data.cursor) return refuse("upstream");
  const items = data.matches.map(item => item.metadata.metadata).filter(item => item[".tag"] === "file").map(({ id, name }) => ({ id, name }));
  return { items, next_cursor: data.has_more ? cursor.next(data.cursor!) : null };
});

const origin = "https://content.dropboxapi.com";
const json_header = "Dropbox-API-Arg";
const download = { path: "/2/files/download", origin, json_header, fixed: {}, parameters: ["path"] };
const material = objectSchema({ subject: objectSchema({ kind: str, id: str }),
  pin: objectSchema({ mode: { type: "string", const: "current" }, read_revision: str }) });
const read = serviceAction("dropbox.file.read", {
  title: "Read a Dropbox file", description: "Get a Dropbox file as a material by path or file ID.",
  title_text: { key: "dropbox.file.read" }, description_text: { key: "dropbox.file.read.description" },
  account: { ...account, scopes: ["files.content.read"], post: download, response: { material: "dropbox-file.bin" } }, effect: "read",
  input: objectSchema({ path: str }), output: objectSchema({ file: MATERIAL_REF_SCHEMA }),
}, async ({ path }, { request }) => {
  const { data } = await request(download.path, { parameters: { path }, response: material });
  return { file: data };
});

const put = { method: "POST", path: "/2/files/upload", origin, definite_failures,
  upload: { field: "file", content_type: "application/octet-stream", json_header } } as const;
const upload = serviceAction("dropbox.file.upload", {
  title: "Upload to Dropbox", description: "Upload the selected file to a new Dropbox path including its file name.",
  title_text: { key: "dropbox.file.upload" }, description_text: { key: "dropbox.file.upload.description" },
  account: { ...account, scopes, send: put }, effect: "external_send",
  input: objectSchema({ path: { ...str, pattern: "^/.+" },
    file: { oneOf: [MATERIAL_REF_SCHEMA, { ...ARTIFACT_REFERENCE_SCHEMA, additionalProperties: false }] } }), output: file,
}, async (_, { request }) => {
  const { data } = await request(put.path, { method: put.method, response: file });
  const { id, name, path_display } = data;
  return { id, name, path_display };
});

const send = { method: "POST", path: "/2/files/move_v2", definite_failures } as const;
const rename = serviceAction("dropbox.file.rename", {
  title: "Rename a Dropbox file", description: "Rename an item in the same Dropbox folder using its full old and new paths.",
  title_text: { key: "dropbox.file.rename" }, description_text: { key: "dropbox.file.rename.description" },
  account: { ...account, scopes, send }, effect: "external_send",
  input: objectSchema({ from_path: str, to_path: str }), output: file,
}, async (input, { request, refuse }) => {
  // Dropbox move_v2 also accepts IDs and moves across folders. Only allow a change of name.
  const { from_path, to_path } = input;
  const parent = from_path.slice(0, from_path.lastIndexOf("/") + 1);
  if (!parent.startsWith("/") || parent !== to_path.slice(0, to_path.lastIndexOf("/") + 1) ||
      from_path.endsWith("/") || to_path.endsWith("/")) return refuse("invalid");
  const { data } = await request(send.path, { method: send.method, headers: { "content-type": "application/json" },
    body: JSON.stringify(input), response: objectSchema({ metadata: file }) });
  const { id, name, path_display } = data.metadata;
  return { id, name, path_display };
});

export default { actions: [search, read, upload, rename], additional_scopes: scopes, scope_upgrade: "incremental" } satisfies ServiceActions;
