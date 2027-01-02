import { arraySchema, objectSchema, serviceAction } from "@molis-ai/molis-work-plugin-sdk";
import type { ServiceActions } from "../../service-actions.js";
import { cursor, nonNegativeIntSchema as count, str } from "../action-helpers.js";

const account = { service_id: "supabase", methods: ["oauth", "token"] } as const;
const project = objectSchema({ ref: str, name: str, region: str, status: str });
const schema = objectSchema({ definitions: objectSchema({}) });

const projects = serviceAction("supabase.project.list", {
  title: "Supabase · List projects", description: "List projects, regions and status by Supabase organization slug.",
  title_text: { key: "supabase.project.list" }, description_text: { key: "supabase.project.list.help" },
  account: { ...account, scopes: ["projects:read"] }, effect: "read", result_items: { list: "items", id: "ref", title: "name" },
  input: objectSchema({ organization: { ...str, pattern: "^[a-z0-9-]+$" }, cursor }, ["organization"]),
  output: objectSchema({ items: arraySchema(project), next_cursor: cursor }),
}, async ({ organization }, { request, cursor, refuse }) => {
  const offset = cursor.read() ?? "0";
  const url = `/v1/organizations/${organization}/projects?offset=${offset}`;
  const { data } = await request(url, { response: objectSchema({
    projects: arraySchema(project), pagination: objectSchema({ count, offset: count }),
  }) });
  const next = data.pagination.offset + data.projects.length;
  if (String(data.pagination.offset) !== offset || (next < data.pagination.count && !data.projects.length)) return refuse("upstream");
  return { items: data.projects.map(({ ref, name, region, status }) => ({ ref, name, region, status })),
    next_cursor: next < data.pagination.count ? cursor.next(String(next)) : null };
});

const tables = serviceAction("supabase.table.schema", {
  title: "Supabase · Read table schemas", description: "Read table definitions exposed by the Supabase project’s Data API.",
  title_text: { key: "supabase.table.schema" }, description_text: { key: "supabase.table.schema.help" },
  account: { ...account, scopes: ["database:read"] }, effect: "read",
  input: objectSchema({ ref: { ...str, pattern: "^[a-z]{20}$" }, schema: str }, ["ref"]), output: schema,
}, async ({ ref, schema: name }, { request }) => {
  const path = `/v1/projects/${ref}/database/openapi` + (name ? "?schema=" + encodeURIComponent(name) : "");
  const { data } = await request(path, { response: schema });
  return { definitions: data.definitions };
});

export default { actions: [projects, tables], additional_scopes: ["projects:read", "database:read"], scope_upgrade: "reconnect" } satisfies ServiceActions;
