import { arraySchema, objectSchema, serviceAction, type ServiceCall, serviceSubject } from "@molis-ai/molis-work-plugin-sdk";
import type { ServiceActions } from "../../service-actions.js";
import { cursor, str, stringSchema } from "../action-helpers.js";
import { inLine, parts, quoted } from "../thing-text.js";
import { isSaid, placeOf, SLACK_CHANNEL, SLACK_MESSAGE, SLACK_THREAD } from "./things.js";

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
const directScopes = ["im:history", "mpim:history"];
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

const LATEST = 20, PEOPLE = 12, PAGES = 10;
const line = objectSchema({ ts: str, text: stringSchema, user: str, username: str, subtype: str, thread_ts: str, reply_count: { type: "integer" } }, ["ts"]);
type Line = { ts: string; text?: string; user?: string; username?: string; subtype?: string; thread_ts?: string; reply_count?: number };
const lines = objectSchema({ ...status, messages: arraySchema(line), response_metadata: metadata, has_more: { type: "boolean" } }, ["ok"]);
/** One answer of Slack, or why there is none. */
async function asked(path: string, { request, refuse }: Pick<ServiceCall, "request" | "refuse">) {
  const { data } = await request(path, { response: lines });
  return data.ok ? data : refuse(data.error === "thread_not_found" ? "not_found" : failures.get(data.error ?? "") ?? "upstream");
}
/** The messages as a model reads them, oldest first, and the latest of them that the account did not write: what it says itself is no news to who waits. */
async function told(all: readonly Line[], { request }: Pick<ServiceCall, "request">) {
  const { data: { user_id: me } } = await request("/api/auth.test", { response: objectSchema({ user_id: str }, []) }), names = new Map<string, string>();
  for (const user of [...new Set(all.flatMap(({ user }) => user ?? []))].slice(-PEOPLE)) {
    // Without the right to read names, the id Slack goes by is all there is.
    const { data } = await request(`/api/users.info?user=${encodeURIComponent(user)}`, { response: objectSchema({ user: objectSchema({ name: str, real_name: stringSchema }, []) }, []) });
    const name = data.user?.real_name || data.user?.name;
    if (name) names.set(user, inLine(name));
  }
  const who = ({ user, username }: Line) => user ? `${names.get(user) ?? "somebody"} (<@${user}>${user === me ? ", this account" : ""})` : inLine(username || "an app");
  return { text: all.map(one => `- ${new Date(Number(one.ts) * 1_000).toISOString()} ${who(one)}: ${one.text?.trim() ? `\n${quoted(one.text)}` : "(no words)"}`).join("\n"), latest: all.filter(({ user }) => !me || user !== me).at(-1)?.ts ?? "none" };
}
const earlier = (count: number) => count > 0 ? `${count} earlier ones are not here.` : null;
async function threadOf(channel: string, ts: string, call: Pick<ServiceCall, "request" | "refuse">): Promise<Line[]> {
  const rows: Line[] = [];
  for (let position = "", page = 0; page < PAGES; page += 1) {
    const { messages = [], response_metadata } = await asked(`/api/conversations.replies?${new URLSearchParams({ channel, ts, limit: "200", ...(position ? { cursor: position } : {}) })}`, call);
    rows.push(...messages);
    position = response_metadata?.next_cursor ?? "";
    if (!position) break;
  }
  return rows.filter(isSaid);
}

const inChannel = serviceSubject("slack.channel.context", SLACK_CHANNEL, {
  title: "Slack · Read a channel as text", description: "Read the latest messages of one Slack channel or private group: who wrote each, when and what. Its subject id is <account>:<channel ID>, with the connection id of the Slack account.",
  title_text: { key: "slack.channel.context" }, description_text: { key: "slack.channel.context.help" }, account: { ...account, scopes: historyScopes },
}, async (name, call) => {
  const place = placeOf(SLACK_CHANNEL, name) ?? call.refuse("not_found"), { messages = [], has_more } = await asked(`/api/conversations.history?${new URLSearchParams({ channel: place.channel, limit: "50" })}`, call);
  const said = messages.filter(isSaid), { text, latest } = await told(said.slice(0, LATEST).reverse(), call);
  return { title: place.channel, revision: latest, content: parts(`The latest messages in the Slack channel ${place.channel}:`, has_more || said.length > LATEST ? "Earlier ones are not here." : null, text || "Nobody has written anything yet.") };
});
const inThread = serviceSubject("slack.thread.context", SLACK_THREAD, {
  title: "Slack · Read a thread as text", description: "Read one Slack thread: the message it began with and its latest replies. Its subject id is <account>:<channel ID>/<ts of the message it began with>, with the connection id of the Slack account.",
  title_text: { key: "slack.thread.context" }, description_text: { key: "slack.thread.context.help" }, account: { ...account, scopes: historyScopes },
}, async (name, call) => {
  const { channel, ts } = placeOf(SLACK_THREAD, name) ?? call.refuse("not_found"), [first, ...replies] = await threadOf(channel, ts, call);
  if (!first) return call.refuse("not_found");
  const shown = replies.slice(-LATEST), { text, latest } = await told([first, ...shown], call);
  return { title: inLine(first.text ?? "").slice(0, 80) || ts, revision: shown.length ? latest : first.ts, content: parts(`A Slack thread in ${channel}. It begins with the first message; ${replies.length} replies.`, earlier(replies.length - shown.length), text) };
});
const toThePerson = serviceSubject("slack.message.context", SLACK_MESSAGE, {
  title: "Slack · Read a message as text", description: "Read one Slack message that was written to the person, directly or by mentioning them: who wrote it, when and what, and what its thread began with. Its subject id is <account>:<channel ID>/<ts>, with the connection id of a Slack account with a user token.",
  title_text: { key: "slack.message.context" }, description_text: { key: "slack.message.context.help" }, account: { service_id: "slack", methods: ["token"], scopes: [...searchScopes, ...historyScopes, ...directScopes] },
}, async (name, call) => {
  const { channel, ts } = placeOf(SLACK_MESSAGE, name) ?? call.refuse("not_found"), { messages = [] } = await asked(`/api/conversations.replies?${new URLSearchParams({ channel, ts, limit: "200" })}`, call);
  const one = messages.find(message => message.ts === ts) ?? call.refuse("not_found"), began = one.thread_ts && one.thread_ts !== ts ? messages.find(message => message.ts === one.thread_ts) : undefined, { text } = await told([...(began ? [began] : []), one], call);
  return { title: inLine(one.text ?? "").slice(0, 80) || ts, revision: ts, content: parts(channel.startsWith("D") ? "A direct message on Slack:" : `A message in the Slack conversation ${channel}${began ? ", in a thread that began with the first of these" : ""}:`, text) };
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

export default { actions: [search, channels, history, inChannel, inThread, toThePerson, message],
  additional_scopes: [...scopes, ...historyScopes, ...directScopes, ...searchScopes], scope_upgrade: "incremental" } satisfies ServiceActions;
