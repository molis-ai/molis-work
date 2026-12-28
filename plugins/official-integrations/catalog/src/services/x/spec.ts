import { cutCharacters } from "@molis-ai/molis-work-plugin-sdk/whole-units";
import { asRecord, bearer, CatalogLiveError, nestedText, text } from "../../http.js";
import { catalogFallback } from "../../fallback-text.js";
import { item, mapList, get, spec, withParam, homeAccount } from "../../catalog-entry.js";

function timeline(json: unknown) {
  const response = asRecord(json), count = asRecord(response?.meta)?.result_count;
  // A timeline with zero posts may omit data entirely.
  if (response?.data === undefined && count === 0) return [];
  if (count !== undefined && (!Array.isArray(response?.data) || response.data.length !== count)) {
    throw new CatalogLiveError("provider", undefined, "Incomplete X timeline");
  }
  return response?.data;
}

export default spec("x", "X", "social", { key: "x.connection.summary" }, { key: "x.connection.inbound" }, {
  token_label: { key: "x.connection.token-label" },
  token_placeholder: "AAAA…",
  auth_help: { key: "x.connection.auth-help" },
  permission_host: "api.x.com",
  account_id: homeAccount("/data/id"),
  identity: {
    request: (ctx) => get("https://api.x.com/2/users/me", bearer(ctx)),
    read: (json, ctx) => {
      const data = asRecord(asRecord(json)?.data) ?? asRecord(json);
      const name = text(data?.username);
      if (text(data?.id)) ctx.extra.user_id = text(data?.id);
      return name ? `@${name.replace(/^@/, "")}` : text(data?.name) || (text(data?.id) ? "X" : "");
    },
  },
  feed: {
    // `note_tweet` carries the whole text of a long post; `text` alone stops at the first 280 characters.
    request: (ctx, { page }) => get(withParam(`https://api.x.com/2/users/${encodeURIComponent(ctx.extra.user_id || "me")}/tweets?max_results=20&tweet.fields=created_at,note_tweet`, "pagination_token", page), bearer(ctx)),
    next: json => nestedText(asRecord(json), ["meta", "next_token"]),
    read: (json, ctx) => mapList(timeline(json), "x", (row) => {
      // The person's own post is kept whole as the body (决定 91); the title is only a short list label beside it.
      const post = text(nestedText(asRecord(row.note_tweet), ["text"]), row.text);
      return item("x", text(row.id), {
        title: cutCharacters(post, 80) || catalogFallback("catalog.fallback.x-post", undefined, ctx.locale),
        ...(post ? { body: post } : {}),
        url: text(row.id) ? `https://x.com/i/web/status/${text(row.id)}` : undefined,
        occurredAt: text(row.created_at),
        kind: "message",
      });
    }),
  },
});
