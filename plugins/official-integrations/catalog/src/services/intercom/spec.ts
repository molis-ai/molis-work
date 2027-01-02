import { asRecord, bearer, nestedText, text } from "../../http.js";
import { catalogFallback } from "../../fallback-text.js";
import { item, mapList, pageToken, get, spec, unixTime, post, closed, readPost } from "../../catalog-entry.js";

const SEARCH = "https://api.intercom.io/conversations/search";

/** A conversation comes with its message and its people, so twenty of them are read at a time. */
const PAGE = 20;

export default spec("intercom", "Intercom", "crm", { key: "intercom.connection.summary" }, { key: "intercom.connection.inbound" }, {
  token_label: { key: "intercom.connection.token-label" },
  token_placeholder: "dG9r…",
  auth_help: { key: "intercom.connection.auth-help" },
  permission_host: "api.intercom.io",
  account_id: [["identity:/app/id_code"], ["identity:/id"]],
  read_posts: [readPost(SEARCH, {}, {
    query: closed({ field: { type: "string", const: "updated_at" }, operator: { type: "string", const: ">" }, value: { type: "integer" } }),
    pagination: closed({ per_page: { type: "integer", const: PAGE }, starting_after: { type: "string" } }, ["starting_after"]),
  })],
  identity: {
    request: (ctx) => get("https://api.intercom.io/me", bearer(ctx, { Accept: "application/json", "Intercom-Version": "2.13" })),
    read: (json) => text(asRecord(json)?.email, asRecord(json)?.name),
  },
  feed: {
    // Neither the list nor the search says in which order it answers, so each pull asks for what changed since the last one and reads all of it.
    // The search compares whole seconds.
    start: now => new Date(Math.floor(now.getTime() / 1000) * 1000 - 86_400_000).toISOString(),
    request: (ctx, { page, since }) => post(SEARCH, bearer(ctx, { Accept: "application/json", "Intercom-Version": "2.13" }), {
      query: { field: "updated_at", operator: ">", value: Math.floor(Date.parse(since ?? "") / 1000) - 1 },
      pagination: { per_page: PAGE, ...(page ? { starting_after: page } : {}) },
    }),
    next: json => {
      const next = asRecord(asRecord(json)?.pages)?.next;
      return pageToken(next != null, text(asRecord(next)?.starting_after));
    },
    read: (json, ctx) => mapList(asRecord(json)?.conversations, "intercom", (row) => item("intercom", text(row.id), {
      title: text(nestedText(asRecord(row.source), ["subject"]), nestedText(asRecord(row.source), ["body"])) || catalogFallback("catalog.fallback.intercom-conversation", undefined, ctx.locale),
      occurredAt: unixTime(row.updated_at, 1000),
      kind: "message",
    })),
  },
});
