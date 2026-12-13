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

const send = { method: "PUT", path: "/2.0/files/{fileId}",
  definite_failures: { 400: "invalid", 401: "reauth_required", 403: "forbidden", 404: "not_found", 409: "invalid", 429: "rate_limited" } } as const;
const rename = serviceAction("box.file.rename", {
  title: "Rename a Box file", description: "Change the file name in its current Box folder.",
  title_text: { key: "box.file.rename" }, description_text: { key: "box.file.rename.description" },
  account: { ...account, scopes: ["root_readwrite"], send }, effect: "external_send",
  input: objectSchema({ fileId: { ...str, pattern: "^[0-9]+$" }, name: str }), output: file,
}, async ({ name }, { request }) => {
  const { data } = await request(send.path, { method: send.method, headers: { "content-type": "application/json" },
    body: JSON.stringify({ name }), response: file });
  return { id: data.id, name: data.name };
});

export default { actions: [search, rename], additional_scopes: ["root_readonly", "root_readwrite"], scope_upgrade: "reconnect" } satisfies ServiceActions;
