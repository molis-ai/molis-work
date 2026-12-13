import { arraySchema, objectSchema, serviceAction, type InferActionInput } from "@molis-ai/molis-work-plugin-sdk";
import type { ServiceActions } from "../../service-actions.js";

const str = { type: "string", minLength: 1 } as const;
const cursor = { type: ["string", "null"] } as const;
const account = { service_id: "canva", methods: ["oauth"], scopes: ["design:meta:read"] } as const;
const design = objectSchema({ id: str, title: { type: "string" }, created_at: { type: "integer" },
  updated_at: { type: "integer" }, page_count: { type: "integer" } }, ["id", "created_at", "updated_at"]);
const results = objectSchema({ items: arraySchema(design), continuation: str }, ["items"]);

// Return metadata without Canva's temporary access links.
function metadata({ id, title, created_at, updated_at, page_count }: InferActionInput<typeof design>) {
  return { id, created_at, updated_at, ...(title !== undefined && { title }), ...(page_count !== undefined && { page_count }) };
}

const search = serviceAction("canva.design.search", {
  title: "Find Canva designs", description: "Find Canva designs by keyword or list accessible designs.",
  title_text: { key: "canva.design.search" }, description_text: { key: "canva.design.search.description" },
  account, effect: "read", input: objectSchema({ query: str, cursor }, []),
  output: objectSchema({ items: arraySchema(design), next_cursor: cursor }),
}, async ({ query }, { request, cursor }) => {
  const continuation = cursor.read();
  const params = new URLSearchParams({ ...(query && { query }), ...(continuation && { continuation }) });
  const { data } = await request("/rest/v1/designs" + (params.size ? "?" + params : ""), { response: results });
  return { items: data.items.map(metadata), next_cursor: data.continuation ? cursor.next(data.continuation) : null };
});

const read = serviceAction("canva.design.read", {
  title: "Read Canva design details", description: "Read the title, timestamps and available page count for a Canva design.",
  title_text: { key: "canva.design.read" }, description_text: { key: "canva.design.read.description" },
  account, effect: "read", input: objectSchema({ design_id: str }), output: design,
}, async ({ design_id }, { request }) => {
  const { data } = await request(`/rest/v1/designs/${encodeURIComponent(design_id)}`, { response: objectSchema({ design }) });
  return metadata(data.design);
});

export default { actions: [search, read] } satisfies ServiceActions;
