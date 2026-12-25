import { asList, asRecord, nestedText, text, USER_AGENT, type CatalogAuthContext } from "../../http.js";
import { catalogFallback } from "../../fallback-text.js";
import { item, mapList, post, nestedTextList, spec, closed, readPost } from "../../catalog-entry.js";

/** monday answers boards by page number and says nothing after the last one. */
const BOARDS = 100;

const API = "https://api.monday.com/v2";
const ME = { query: "{ me { id name email account { id } } }" };
const LIST = { query: `query Boards($page: Int!) { boards(limit: ${BOARDS}, page: $page) { id name url updated_at } }` };

const boards = (json: unknown) => nestedTextList(asRecord(json), ["data", "boards"]);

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
    list: {
      request: (ctx, page) => post(API, mondayHeaders(ctx), { ...LIST, variables: { page: Number(page || "1") } }),
      read: (json, ctx) => mapList(boards(json), "monday", (row) => item({
        externalId: `monday-${text(row.id)}`,
        title: text(row.name) || catalogFallback("catalog.fallback.monday-board", undefined, ctx.locale),
        url: text(row.url) || undefined,
        occurredAt: text(row.updated_at),
      })),
      next: (json, page) => asList(boards(json)).length < BOARDS ? "" : String(Number(page || "1") + 1),
    },
  },
});
