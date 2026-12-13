import { arraySchema, objectSchema, serviceAction } from "@molis-ai/molis-work-plugin-sdk";
import type { ServiceActions } from "../../service-actions.js";

const id = { type: "string", minLength: 1 } as const;
const page = objectSchema({ id, markdown: { type: "string" }, truncated: { type: "boolean" }, unknown_block_ids: arraySchema(id) });

const read = serviceAction("notion.page.read", {
  title: "Read a Notion page", description: "Read Notion page content as Markdown. Use returned block IDs to read omitted sections.",
  title_text: { key: "notion.page.read" }, description_text: { key: "notion.page.read.description" },
  // Notion grants Read content on the integration and shares individual pages, without OAuth scopes.
  account: { service_id: "notion", methods: ["oauth", "token"] }, effect: "read",
  input: objectSchema({ page_id: id }), output: page,
}, async ({ page_id }, { request }) => {
  const { data } = await request(`/v1/pages/${encodeURIComponent(page_id)}/markdown`, {
    headers: { "notion-version": "2026-12-01" }, response: page,
  });
  const { id, markdown, truncated, unknown_block_ids } = data;
  return { id, markdown, truncated, unknown_block_ids };
});

export default { actions: [read] } satisfies ServiceActions;
