import { arraySchema, objectSchema, serviceAction } from "@molis-ai/molis-work-plugin-sdk";
import type { ServiceActions } from "../../service-actions.js";

const str = { type: "string", minLength: 1 } as const;
const cursor = { type: ["string", "null"] } as const;
const account = { service_id: "confluence", methods: ["oauth"] } as const;
const summary = objectSchema({ id: str, title: str, type: str });
const results = objectSchema({ results: arraySchema(summary), _links: objectSchema({ next: str }, []) });

const search = serviceAction("confluence.content.search", {
  title: "Search Confluence content", description: "Search Confluence content with a CQL query.",
  title_text: { key: "confluence.content.search" }, description_text: { key: "confluence.content.search.description" },
  account: { ...account, scopes: ["search:confluence"] }, effect: "read",
  input: objectSchema({ cql: str, cursor }, ["cql"]), output: objectSchema({ items: arraySchema(summary), next_cursor: cursor }),
}, async ({ cql }, { request, cursor, refuse }) => {
  const params = new URLSearchParams({ cql });
  const position = cursor.read();
  if (position) params.set("cursor", position);
  const { data } = await request(`/wiki/rest/api/content/search?${params}`, { response: results });
  const link = data._links.next;
  const next = link && new URLSearchParams(link.split("?")[1]).get("cursor");
  if (link && !next) return refuse("upstream");
  return { items: data.results.map(({ id, title, type }) => ({ id, title, type })), next_cursor: next ? cursor.next(next) : null };
});

const page = objectSchema({ id: str, title: str, spaceId: str, version: objectSchema({ number: { type: "integer" } }), body: objectSchema({ storage: objectSchema({ value: { type: "string" } }) }) });
const read = serviceAction("confluence.page.read", {
  title: "Read a Confluence page", description: "Read a Confluence page in storage format.",
  title_text: { key: "confluence.page.read" }, description_text: { key: "confluence.page.read.description" },
  account: { ...account, scopes: ["read:page:confluence"] }, effect: "read",
  input: objectSchema({ page_id: str }), output: objectSchema({ id: str, title: str, spaceId: str, version: { type: "integer" }, content: { type: "string" } }),
}, async ({ page_id }, { request }) => {
  const { data } = await request(`/wiki/api/v2/pages/${encodeURIComponent(page_id)}?body-format=storage`, { response: page });
  return { id: data.id, title: data.title, spaceId: data.spaceId, version: data.version.number, content: data.body.storage.value };
});

const writer = { ...account, methods: ["oauth", "token"] } as const;
const body = { ...objectSchema({ representation: { type: "string", const: "storage" }, value: str }), additionalProperties: false } as const;
const receipt = objectSchema({ id: str });
const headers = { "content-type": "application/json" };
const definite_failures = { 400: "invalid", 401: "reauth_required", 403: "forbidden", 404: "not_found", 429: "rate_limited" } as const;
const pages = { definite_failures, method: "POST", path: "/wiki/api/v2/pages" } as const;
const create = serviceAction("confluence.page.create", {
  title: "Create a Confluence page", description: "Publish a Confluence page in the selected space, optionally under a parent page.",
  title_text: { key: "confluence.page.create" }, description_text: { key: "confluence.page.create.description" },
  account: { ...writer, scopes: ["write:page:confluence"], send: pages }, effect: "external_send",
  input: objectSchema({ spaceId: str, parentId: str, title: str, body }, ["spaceId", "title", "body"]), output: receipt,
}, async (input, { request }) => {
  const { data } = await request(pages.path, { method: pages.method, headers, body: JSON.stringify(input), response: receipt });
  return { id: data.id };
});

const edit = { method: "PUT", path: "/wiki/api/v2/pages/{page_id}", definite_failures } as const;
const update = serviceAction("confluence.page.update", {
  title: "Update a Confluence page", description: "Set page_id and id to the same page ID. Supply the next version number, title and full body in storage format.",
  title_text: { key: "confluence.page.update" }, description_text: { key: "confluence.page.update.help" },
  account: { ...writer, scopes: ["write:page:confluence"], send: edit }, effect: "external_send",
  input: objectSchema({ page_id: str, id: str, status: { type: "string", const: "current" }, title: str, body,
    version: { ...objectSchema({ number: { type: "integer", minimum: 1 } }), additionalProperties: false } }), output: receipt,
}, async ({ page_id, ...input }, { request, refuse }) => {
  // Confluence requires the page ID both in the URL and in the reviewed body.
  if (input.id !== page_id) return refuse("invalid");
  const { data } = await request(edit.path, { method: edit.method, headers, body: JSON.stringify(input), response: receipt });
  if (data.id !== page_id) return refuse();
  return { id: data.id };
});

const comments = { definite_failures, method: "POST", path: "/wiki/api/v2/footer-comments" } as const;
const comment = serviceAction("confluence.page.comment", {
  title: "Comment on a Confluence page", description: "Post a comment below the selected Confluence page.",
  title_text: { key: "confluence.page.comment" }, description_text: { key: "confluence.page.comment.description" },
  account: { ...writer, scopes: ["write:comment:confluence"], send: comments }, effect: "external_send",
  input: objectSchema({ pageId: str, body }), output: receipt,
}, async (input, { request }) => {
  const { data } = await request(comments.path, { method: comments.method, headers, body: JSON.stringify(input), response: receipt });
  return { id: data.id };
});

export default { actions: [search, read, create, update, comment], scope_upgrade: "reconnect",
  additional_scopes: ["read:page:confluence", "write:page:confluence", "write:comment:confluence"] } satisfies ServiceActions;
