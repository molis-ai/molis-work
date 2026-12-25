import type { IntegrationProviderItem } from "@molis-ai/molis-work-contracts/platform/plugin";
import { asRecord, nestedText, text, USER_AGENT, type CatalogAuthContext } from "../../http.js";
import { catalogFallback } from "../../fallback-text.js";
import { item, mapList, post, nestedTextList, spec, closed, readPost } from "../../catalog-entry.js";

/** monday answers boards by page number and says nothing after the last one. */
const BOARDS = 100;

const API = "https://api.monday.com/v2";
const ME = { query: "{ me { id name email account { id } } }" };
const LIST = { query: `query Boards($page: Int!) { boards(limit: ${BOARDS}, page: $page) { id name url updated_at } }` };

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
  account_id: [["identity:/data/me/account/id"], ["identity:/data/me/id"]],
  read_posts: [readPost(API, ME), readPost(API, LIST, { variables: closed({ page: { type: "integer" } }) })],
  identity: {
    request: (ctx) => post(API, mondayHeaders(ctx), ME),
    read: (json) => text(nestedText(asRecord(json), ["data", "me", "name"]), nestedText(asRecord(json), ["data", "me", "email"])),
  },
  feed: {
    collect: async (ctx, http) => {
      const items: IntegrationProviderItem[] = [];
      for (let page = 1; ; page += 1) {
        const { json } = await http.json(post(API, mondayHeaders(ctx), { ...LIST, variables: { page } }));
        const boards = mapList(nestedTextList(asRecord(json), ["data", "boards"]), "monday", (row) => item({
          externalId: `monday-${text(row.id)}`,
          title: text(row.name) || catalogFallback("catalog.fallback.monday-board", undefined, ctx.locale),
          url: text(row.url) || undefined,
          occurredAt: text(row.updated_at),
        }));
        items.push(...boards);
        if (boards.length < BOARDS) return items;
      }
    },
  },
});
