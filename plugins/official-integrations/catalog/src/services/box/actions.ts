import { arraySchema, objectSchema, serviceAction } from "@molis-ai/molis-work-plugin-sdk";
import type { ServiceActions } from "../../service-actions.js";

const str = { type: "string", minLength: 1 } as const;
const cursor = { type: ["string", "null"] } as const;
const file = objectSchema({ id: str, name: str });
const count = { type: "integer", minimum: 0 } as const;
const response = objectSchema({ entries: arraySchema(file), total_count: count, offset: count, limit: { type: "integer", minimum: 1 } });
const scopes = ["root_readonly"];
const search = serviceAction("box.file.search", {
  title: "Search Box files", description: "Search files visible to the selected Box account.",
  title_text: { key: "box.file.search" }, description_text: { key: "box.file.search.description" },
  account: { service_id: "box", methods: ["oauth", "token"], scopes }, effect: "read",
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

export default { actions: [search], additional_scopes: scopes, scope_upgrade: "reconnect" } satisfies ServiceActions;
