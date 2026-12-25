import { asList, asRecord, bearer, nestedText, text } from "../../http.js";
import { catalogFallback } from "../../fallback-text.js";
import { item, mapList, get, post, spec } from "../../catalog-entry.js";

export default spec("notion", "Notion", "files", { key: "notion.connection.summary" }, { key: "notion.connection.inbound" }, {
  token_label: { key: "notion.connection.token-label" },
  token_placeholder: { key: "notion.connection.token-placeholder" },
  auth_help: { key: "notion.connection.auth-help" },
  permission_host: "api.notion.com",
  account_id: [["context:workspace_id", "identity:/bot/workspace_id", "identity:/id"]],
  identity: {
    request: (ctx) => get("https://api.notion.com/v1/users/me", bearer(ctx, { "Notion-Version": "2022-06-28" })),
    read: (json) => text(
      nestedText(asRecord(json), ["bot", "owner", "user", "name"]),
      nestedText(asRecord(json), ["name"]),
      asRecord(json)?.id as string,
    ),
  },
  feed: {
    request: (ctx, { page }) => post("https://api.notion.com/v1/search", bearer(ctx, { "Notion-Version": "2022-06-28" }), {
      page_size: 50,
      ...(page ? { start_cursor: page } : {}),
      sort: { direction: "descending", timestamp: "last_edited_time" },
    }),
    next: json => text(asRecord(json)?.next_cursor),
    read: (json, ctx) => mapList(json, "notion", (row) => {
      const properties = asRecord(row.properties);
      const titleProp = properties ? Object.values(properties).map((value) => asRecord(value)).find((value) => value?.type === "title") : null;
      const titleText = asList(titleProp?.title).map(part => {
        const value = asRecord(part)?.plain_text;
        return typeof value === "string" ? value : "";
      }).join("").trim();
      return item({
        externalId: `notion-${text(row.id)}`,
        title: titleText || catalogFallback("catalog.fallback.untitled-page", undefined, ctx.locale),
        url: nestedText(asRecord(row), ["url"]) || undefined,
        occurredAt: text(row.last_edited_time),
      });
    }),
  },
});
