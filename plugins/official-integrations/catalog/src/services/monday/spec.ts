import { asRecord, nestedText, text, USER_AGENT } from "../../http.js";
import { catalogFallback } from "../../fallback-text.js";
import { item, mapList, post, nestedTextList, spec } from "../../catalog-entry.js";
import type { CatalogAuthContext } from "../../types.js";

function mondayHeaders(ctx: CatalogAuthContext): Record<string, string> {
  const token = ctx.accessToken.replace(/^Bearer\s+/iu, "");
  return {
    Authorization: token,
    Accept: "application/json",
    "Content-Type": "application/json",
    "API-Version": "2024-10",
    "User-Agent": USER_AGENT,
  };
}

export default spec("monday", "monday.com", "work", { key: "monday.connection.summary" }, { key: "monday.connection.inbound" }, {
  token_label: { key: "monday.connection.token-label" },
  token_placeholder: "eyJ…",
  auth_help: { key: "monday.connection.auth-help" },
  permission_host: "api.monday.com",
  identity: {
    request: (ctx) => post("https://api.monday.com/v2", mondayHeaders(ctx), { query: "{ me { id name email account { id } } }" }),
    read: (json) => text(nestedText(asRecord(json), ["data", "me", "name"]), nestedText(asRecord(json), ["data", "me", "email"])),
  },
  feed: {
    request: (ctx) => post("https://api.monday.com/v2", mondayHeaders(ctx), { query: "{ boards(limit: 20) { id name url updated_at } }" }),
    read: (json, ctx) => mapList(nestedTextList(asRecord(json), ["data", "boards"]), "monday", (row) => item({
      externalId: `monday-${text(row.id)}`,
      title: text(row.name) || catalogFallback("catalog.fallback.monday-board", undefined, ctx.locale),
      url: text(row.url) || undefined,
      occurredAt: text(row.updated_at),
    })),
  },
});
