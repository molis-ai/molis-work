import { MATERIAL_REF_SCHEMA } from "@molis-ai/molis-work-contracts/platform/project-materials";
import { ARTIFACT_REFERENCE_SCHEMA } from "@molis-ai/molis-work-contracts/modules/artifacts";
import { arraySchema, objectSchema, serviceAction } from "@molis-ai/molis-work-plugin-sdk";
import type { ServiceActions } from "../../service-actions.js";

const str = { type: "string", minLength: 1 } as const;
const cursor = { type: ["string", "null"] } as const;
const file = objectSchema({ id: str, name: str });
const count = { type: "integer", minimum: 0 } as const;
const response = objectSchema({ entries: arraySchema(file), total_count: count, offset: count, limit: { type: "integer", minimum: 1 } });
const account = { service_id: "box", methods: ["oauth", "token"] } as const;
const search = serviceAction("box.file.search", {
  title: "Search Box files", description: "Search files visible to the selected Box account.",
  title_text: { key: "box.file.search" }, description_text: { key: "box.file.search.description" },
  account: { ...account, scopes: ["root_readonly"] }, effect: "read",
  input: objectSchema({ query: str, cursor }, ["query"]),
  output: objectSchema({ items: arraySchema(file), next_cursor: cursor, total: count, incomplete: { type: "boolean" } }),
}, async ({ query }, { request, cursor }) => {
  const params = new URLSearchParams({ query, type: "file", fields: "id,name", offset: cursor.read() ?? "0" });
  const { data } = await request(`/2.0/search?${params}`, { response });
  const next = data.offset + data.limit;
  // Box Search rejects offsets above 10,000.
  const incomplete = next < data.total_count && next > 10_000;
  return { items: data.entries.map(({ id, name }) => ({ id, name })), total: data.total_count, incomplete,
    next_cursor: !incomplete && next < data.total_count ? cursor.next(String(next)) : null };
});

const fileId = { ...str, pattern: "^[0-9]+$" };
const material = objectSchema({ subject: objectSchema({ kind: str, id: str }),
  pin: objectSchema({ mode: { type: "string", const: "current" }, read_revision: str }) });
const read = serviceAction("box.file.read", {
  title: "Read a Box file", description: "Download the selected Box file as a material.",
  title_text: { key: "box.file.read" }, description_text: { key: "box.file.read.description" },
  account: { ...account, scopes: ["root_readonly"], response: { material: "box-file.bin" } }, effect: "read",
  input: objectSchema({ fileId }), output: objectSchema({ file: MATERIAL_REF_SCHEMA }),
}, async ({ fileId }, { request }) => {
  const { data } = await request("/2.0/files/" + fileId + "/content", { response: material });
  return { file: data };
});

const definite_failures = { 400: "invalid", 401: "reauth_required", 403: "forbidden", 404: "not_found", 409: "invalid", 429: "rate_limited" } as const;
const create = { method: "POST", path: "/api/2.0/files/content", origin: "https://upload.box.com", definite_failures,
  upload: { field: "file", content_type: "application/octet-stream", metadata_part: "attributes" } } as const;
const upload = serviceAction("box.file.upload", {
  title: "Upload to Box", description: "Upload the selected file under a new name in the specified Box folder.",
  title_text: { key: "box.file.upload" }, description_text: { key: "box.file.upload.description" },
  account: { ...account, scopes: ["root_readwrite"], send: create }, effect: "external_send",
  input: objectSchema({ name: str, parent: { ...objectSchema({ id: fileId }), additionalProperties: false },
    file: { oneOf: [MATERIAL_REF_SCHEMA, { ...ARTIFACT_REFERENCE_SCHEMA, additionalProperties: false }] } }), output: file,
}, async (_, { request, refuse }) => {
  const { data } = await request(create.path, { method: create.method, response: objectSchema({ entries: arraySchema(file) }) });
  const entry = data.entries[0];
  if (!entry) return refuse();
  return { id: entry.id, name: entry.name };
});

const send = { method: "PUT", path: "/2.0/files/{fileId}", definite_failures } as const;
const rename = serviceAction("box.file.rename", {
  title: "Rename a Box file", description: "Change the file name in its current Box folder.",
  title_text: { key: "box.file.rename" }, description_text: { key: "box.file.rename.description" },
  account: { ...account, scopes: ["root_readwrite"], send }, effect: "external_send",
  input: objectSchema({ fileId, name: str }), output: file,
}, async ({ name }, { request }) => {
  const { data } = await request(send.path, { method: send.method, headers: { "content-type": "application/json" },
    body: JSON.stringify({ name }), response: file });
  return { id: data.id, name: data.name };
});

export default { actions: [search, read, upload, rename], additional_scopes: ["root_readonly", "root_readwrite"], scope_upgrade: "reconnect" } satisfies ServiceActions;
