import { arraySchema, objectSchema, serviceAction } from "@molis-ai/molis-work-plugin-sdk";
import type { ServiceActions } from "../../service-actions.js";

const str = { type: "string", minLength: 1 } as const;
const count = { type: "integer", minimum: 0 } as const;
const cursor = { type: ["string", "null"] } as const;
const issue = objectSchema({ number: count, title: str, html_url: str, state: str });
const results = objectSchema({ items: arraySchema(issue), total_count: count, incomplete_results: { type: "boolean" } });

const search = serviceAction("github.issue.search", {
  title: "Search issues", description: "Search GitHub issues visible to the selected account.",
  title_text: { key: "github.issue.search" }, description_text: { key: "github.issue.description" },
  account: { service_id: "github", methods: ["oauth", "token"] }, effect: "read",
  input: objectSchema({ query: str, cursor }, ["query"]),
  output: objectSchema({ items: arraySchema(issue), next_cursor: cursor, total: count, incomplete: { type: "boolean" }, omitted: count }),
}, async ({ query }, { request, cursor }) => {
  // GitHub Search returns at most 1,000 hits. Keep pages small enough for issues with long bodies.
  const page = Number(cursor.read() ?? "1");
  const params = new URLSearchParams({ q: query + " is:issue", per_page: "25", page: String(page) });
  const { data, hasNext } = await request(`/search/issues?${params}`, { headers: { accept: "application/vnd.github+json" }, response: results });
  return { items: data.items.map(({ number, title, html_url, state }) => ({ number, title, html_url, state })),
    next_cursor: hasNext && page < 40 ? cursor.next(String(page + 1)) : null,
    total: data.total_count, incomplete: data.incomplete_results, omitted: Math.max(0, data.total_count - 1000) };
});

export default { actions: [search] } satisfies ServiceActions;
