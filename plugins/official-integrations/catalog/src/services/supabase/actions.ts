import { arraySchema, objectSchema, serviceAction } from "@molis-ai/molis-work-plugin-sdk";
import type { ServiceActions } from "../../service-actions.js";

const str = { type: "string", minLength: 1 } as const;
const account = { service_id: "supabase", methods: ["oauth", "token"] } as const;
const project = objectSchema({ ref: str, name: str, region: str, status: str });
const schema = objectSchema({ definitions: objectSchema({}) });

const projects = serviceAction("supabase.project.list", {
  title: "Supabase · List projects", description: "List Supabase projects and their regions and status.",
  title_text: { key: "supabase.project.list" }, description_text: { key: "supabase.project.list.help" },
  account: { ...account, scopes: ["projects:read"] }, effect: "read", input: objectSchema({}), output: arraySchema(project),
}, async (_, { request }) => {
  const { data } = await request("/v1/projects", { response: arraySchema(project) });
  return data.map(({ ref, name, region, status }) => ({ ref, name, region, status }));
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
