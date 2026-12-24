import { arraySchema, objectSchema, serviceAction, type ServiceCall } from "@molis-ai/molis-work-plugin-sdk";
import type { ServiceActions } from "../../service-actions.js";
import { cursor, str } from "../action-helpers.js";

const sent = objectSchema({ channel: str, ts: str });
const status = { ok: { type: "boolean" }, error: str } as const;
const response = objectSchema({ ...status, ...sent.properties }, ["ok"]);
const failures = new Map<string, Parameters<ServiceCall["refuse"]>[0]>([
  ["missing_scope", "scope_required"], ["channel_not_found", "not_found"], ["invalid_auth", "reauth_required"],
  ["token_revoked", "reauth_required"], ["token_expired", "reauth_required"], ["not_in_channel", "forbidden"], ["ratelimited", "rate_limited"],
]);
const account = { service_id: "slack", methods: ["oauth", "token"] } as const;
const channel = objectSchema({ id: str, name: str });
const post = objectSchema({ ts: str, text: { type: "string" }, user: str }, ["ts", "text"]);
const match = objectSchema({ ...post.properties, channel: objectSchema({ id: str }), permalink: str }, ["ts", "text", "channel", "permalink"]);
const said = objectSchema({ ...post.properties, channel: match.properties.channel }, ["ts", "text", "channel"]);
// Slack numbers messages by their time within a channel. A permalink is no use here: it changes with the first reply.
const byTime = { list: "items", id: ["channel.id", "ts"] } as const;
const metadata = objectSchema({ next_cursor: { type: "string" } }, []);
const channelReadScopes = ["channels:read", "groups:read"];
const historyScopes = ["channels:history", "groups:history"];
const searchScopes = ["search:read"];

const search = serviceAction("slack.message.search", {
  title: "Search Slack messages", description: "Search Slack messages using a user token with search access.",
  title_text: { key: "slack.message.search" }, description_text: { key: "slack.message.search.description" },
  account: { service_id: "slack", methods: ["token"], scopes: searchScopes }, effect: "read", finds: true, result_items: { ...byTime, title: "text" },
  input: objectSchema({ query: str, cursor }, ["query"]),
  output: objectSchema({ items: arraySchema(match), next_cursor: cursor, more: { type: "boolean" }, omitted: { type: "integer" } }),
}, async ({ query }, { request, cursor, refuse }) => {
  // Slack search supports 100 results per page and up to 100 pages.
  const page = Number(cursor.read() ?? "1");
  const params = new URLSearchParams({ query, count: "100", page: String(page) });
  const paging = objectSchema({ pages: { type: "integer" }, total: { type: "integer" } });
  const messages = objectSchema({ matches: arraySchema(match), paging });
  const { data } = await request(`/api/search.messages?${params}`, { response: objectSchema({ ...status, messages }, ["ok"]) });
  if (!data.ok || !data.messages) return refuse(failures.get(data.error ?? "") ?? "upstream");
  const { matches, paging: { pages, total } } = data.messages;
  const goes = page < pages && page < 100, omitted = Math.max(0, total - 10_000);
  return { items: matches.map(({ ts, text, user, channel, permalink }) => ({ ts, text, ...(user && { user }), channel: { id: channel.id }, permalink })),
    next_cursor: goes ? cursor.next(String(page + 1)) : null, more: goes || omitted > 0, omitted };
});

const channels = serviceAction("slack.channel.list", {
  title: "List Slack channels", description: "List visible public and private Slack channels.",
  title_text: { key: "slack.channel.list" }, description_text: { key: "slack.channel.list.description" },
  account: { ...account, scopes: channelReadScopes }, effect: "read", result_items: { list: "items", id: "id", title: "name" },
  input: objectSchema({ cursor }, []), output: objectSchema({ items: arraySchema(channel), next_cursor: cursor }),
}, async (_, { request, cursor, refuse }) => {
  const params = new URLSearchParams({ types: "public_channel,private_channel" });
  const position = cursor.read();
  if (position) params.set("cursor", position);
  const response = objectSchema({ ...status, channels: arraySchema(channel), response_metadata: metadata }, ["ok"]);
  const { data } = await request(`/api/conversations.list?${params}`, { response });
  if (!data.ok || !data.channels) return refuse(failures.get(data.error ?? "") ?? "upstream");
  const next = data.response_metadata?.next_cursor;
  return { items: data.channels.map(({ id, name }) => ({ id, name })), next_cursor: next ? cursor.next(next) : null };
});

const history = serviceAction("slack.channel.messages", {
  title: "Read Slack channel messages", description: "Read the message history of a Slack channel.",
  title_text: { key: "slack.channel.messages" }, description_text: { key: "slack.channel.messages.description" },
  account: { ...account, scopes: historyScopes }, effect: "read", result_items: { ...byTime, title: "text" },
  input: objectSchema({ channel: str, cursor }, ["channel"]), output: objectSchema({ items: arraySchema(said), next_cursor: cursor }),
}, async ({ channel }, { request, cursor, refuse }) => {
  const params = new URLSearchParams({ channel });
  const position = cursor.read();
  if (position) params.set("cursor", position);
  const response = objectSchema({ ...status, messages: arraySchema(post), response_metadata: metadata, has_more: { type: "boolean" } }, ["ok"]);
  const { data } = await request(`/api/conversations.history?${params}`, { response });
  if (!data.ok || !data.messages) return refuse(failures.get(data.error ?? "") ?? "upstream");
  const next = data.response_metadata?.next_cursor;
  if (data.has_more && !next) return refuse("upstream");
  return { items: data.messages.map(({ ts, text, user }) => ({ ts, text, ...(user && { user }), channel: { id: channel } })), next_cursor: next ? cursor.next(next) : null };
});

const send = { method: "POST", path: "/api/chat.postMessage", definite_failures: {
  msg_too_long: "invalid", channel_not_found: "not_found", not_in_channel: "forbidden", missing_scope: "scope_required",
  invalid_auth: "reauth_required", token_revoked: "reauth_required", token_expired: "reauth_required", ratelimited: "rate_limited", 429: "rate_limited",
} } as const;
const scopes = ["chat:write"];
const message = serviceAction("slack.message.send", {
  title: "Send a message", description: "Post a message or reply in a Slack conversation.",
  title_text: { key: "slack.message.send" }, description_text: { key: "slack.message.description" },
  account: { ...account, scopes, send }, effect: "external_send",
  // Slack truncates messages above 40,000 characters.
  input: objectSchema({ channel: str, text: { ...str, maxLength: 40_000 }, thread_ts: str }, ["channel", "text"]), output: sent,
}, async (input, { request, refuse }) => {
  const { data } = await request(send.path, { method: send.method, headers: { "content-type": "application/json" }, body: JSON.stringify(input), response });
  if (!data.ok) return refuse(data.error);
  if (!data.channel || !data.ts) return refuse();
  return { channel: data.channel, ts: data.ts };
});

export default { actions: [search, channels, history, message],
  additional_scopes: [...scopes, ...historyScopes, ...searchScopes], scope_upgrade: "incremental" } satisfies ServiceActions;
