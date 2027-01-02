import { arraySchema, type InferActionInput, objectSchema, serviceAction, type ServiceCall, serviceSubject } from "@molis-ai/molis-work-plugin-sdk";
import type { ServiceActions } from "../../service-actions.js";
import { cursor, str, stringSchema } from "../action-helpers.js";
import { BEFORE_THESE, called, inLine, latestThatFit, parts, quoted } from "../thing-text.js";
import { isSaid, placeOf, SLACK_CHANNEL, SLACK_MESSAGE, SLACK_THREAD } from "./things.js";

const sent = objectSchema({ channel: str, ts: str });
const status = { ok: { type: "boolean" }, error: str } as const;
const response = objectSchema({ ...status, ...sent.properties }, ["ok"]);
const failures = new Map<string, Parameters<ServiceCall["refuse"]>[0]>([
  ["missing_scope", "scope_required"], ["channel_not_found", "not_found"], ["invalid_auth", "reauth_required"],
  ["token_revoked", "reauth_required"], ["token_expired", "reauth_required"], ["not_in_channel", "forbidden"], ["not_allowed_token_type", "forbidden"], ["ratelimited", "rate_limited"],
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

const PAGE = 200, PEOPLE = 30, PAGES = 10;
const named = objectSchema({ name: stringSchema, title: stringSchema }, []), attached = objectSchema({ fallback: stringSchema, text: stringSchema, title: stringSchema, pretext: stringSchema, author_name: stringSchema }, []);
const line = objectSchema({ ts: str, text: stringSchema, user: str, username: stringSchema, bot_id: str, subtype: str, thread_ts: str, reply_count: { type: "integer" }, files: arraySchema(named), attachments: arraySchema(attached) }, ["ts"]);
type Line = InferActionInput<typeof line>;
const lines = objectSchema({ ...status, messages: arraySchema(line), response_metadata: metadata, has_more: { type: "boolean" } }, ["ok"]);
/** One answer of Slack, or why there is none. */
async function asked(method: "history" | "replies", query: Readonly<Record<string, string>>, { request, refuse }: Pick<ServiceCall, "request" | "refuse">) {
  const { data } = await request(`/api/conversations.${method}?${new URLSearchParams(query)}`, { response: lines });
  return data.ok ? { rows: data.messages ?? [], next: data.has_more ? data.response_metadata?.next_cursor ?? "" : "" } : refuse(data.error === "thread_not_found" ? "not_found" : failures.get(data.error ?? "") ?? "upstream");
}
/** What it says, set in, and what came with it, said less far in: nobody can write that somebody else said something. */
const saidIn = ({ text = "", files = [], attachments = [] }: Line): string => [text.trim() && quoted(text), ...attachments.flatMap(one => {
  // Somebody else's message that is shared, a link's preview, or what an app says: not the sender's own words.
  const words = [one.pretext, one.title, one.text].filter(Boolean).join("\n") || one.fallback || "";
  return words.trim() ? [`  [attached${one.author_name ? `, by ${called(one.author_name)}` : ""}:]\n${quoted(quoted(words))}`] : [];
}), ...files.map(one => `  [file: ${inLine(one.title || one.name || "no name")}]`)].filter(Boolean).join("\n");
/** The messages as a model reads them, oldest first, as many of the latest as fit, and the latest of all that the account did not write: what it says itself is no news to who waits. */
async function told(all: readonly Line[], me: string | undefined, { request }: Pick<ServiceCall, "request">) {
  const names = new Map<string, string>();
  for (const user of [...new Set([...all].reverse().flatMap(({ user }) => user ?? []))].slice(0, PEOPLE)) {
    const { data } = await request(`/api/users.info?user=${encodeURIComponent(user)}`, { response: objectSchema({ user: objectSchema({ name: str, real_name: stringSchema }, []) }, []) });
    names.set(user, data.user?.real_name || data.user?.name || "");
  }
  const who = ({ user, username, bot_id }: Line) => user ? `${called(names.get(user))} (<@${user}>${user === me ? ", this account" : ""}${bot_id ? ", an app" : ""})` : `an app that calls itself ${called(username)}${bot_id ? ` (${bot_id})` : ""}`;
  const lines = all.map(one => { const words = saidIn(one); return `- ${new Date(Number(one.ts) * 1_000).toISOString()} ${who(one)}${one.reply_count ? ` (${one.reply_count} replies in its thread, ${one.ts})` : ""}: ${words ? `\n${words}` : "(no words)"}`; }), { shown, earlier } = latestThatFit(lines), somebody = all.filter(one => !isOf(me)(one)).at(-1), at = somebody ? all.indexOf(somebody) : earlier;
  return { shown, earlier, latest: somebody?.ts ?? "none", before: at < earlier ? `${BEFORE_THESE}\n${lines[at]!}` : null };
}
/** Who the account is there, which is the bot where a bot signed in. */
const ownId = async ({ request }: Pick<ServiceCall, "request">): Promise<string | undefined> => (await request("/api/auth.test", { response: objectSchema({ user_id: str }, []) })).data.user_id;
const isOf = (me: string | undefined) => ({ user }: Line): boolean => !!me && user === me;
const NOT_HERE = "Earlier ones are not here.";

const readNames = ["users:read"];
const inChannel = serviceSubject("slack.channel.context", SLACK_CHANNEL, {
  title: "Slack · Read a channel as text", description: "Read the latest messages of one Slack channel or private group: who wrote each, when and what. Replies in a thread are not among them, only how many there are: wait for slack_thread where the answer may come in a thread. Its subject id is <account>:<channel ID>, with the connection id of the Slack account; a bot has to be in the channel, and takes the person's own messages for somebody's.",
  title_text: { key: "slack.channel.context" }, description_text: { key: "slack.channel.context.help" }, account: { ...account, scopes: [...historyScopes, ...readNames] },
}, async (name, call) => {
  const { channel } = placeOf(SLACK_CHANNEL, name) ?? call.refuse("not_found"), me = await ownId(call), rows: Line[] = [];
  let position = "";
  // What somebody else said last may be behind a lot that the account wrote, or that says who came and went.
  for (let page = 0; page < PAGES && rows.every(isOf(me)); page += 1) {
    const one = await asked("history", { channel, limit: String(PAGE), ...(position ? { cursor: position } : {}) }, call);
    rows.push(...one.rows.filter(isSaid));
    if (!(position = one.next)) break;
  }
  const { shown, earlier, latest, before } = await told(rows.reverse(), me, call);
  return { title: channel, revision: latest, content: parts(`The latest messages in the Slack channel ${channel}:`, position || earlier ? NOT_HERE : null, before, shown || "Nobody has written anything yet.") };
});
const inThread = serviceSubject("slack.thread.context", SLACK_THREAD, {
  title: "Slack · Read a thread as text", description: "Read one Slack thread: the message it began with and its latest replies. Its subject id is <account>:<channel ID>/<ts of the message it began with>, with the connection id of the Slack account; a bot has to be in the channel.",
  title_text: { key: "slack.thread.context" }, description_text: { key: "slack.thread.context.help" }, account: { ...account, scopes: [...historyScopes, ...readNames] },
}, async (name, call) => {
  const { channel, ts } = placeOf(SLACK_THREAD, name) ?? call.refuse("not_found"), rows: Line[] = [];
  for (let position = "", page = 0; page < PAGES; page += 1) {
    const one = await asked("replies", { channel, ts, limit: String(PAGE), ...(position ? { cursor: position } : {}) }, call);
    rows.push(...one.rows);
    if (!(position = one.next)) break;
  }
  // Named by one of its replies it is the same thread.
  const root = rows.find(row => row.ts === ts)?.thread_ts ?? ts, first = rows.find(row => row.ts === root), replies = rows.filter(row => row.ts !== root && isSaid(row)), deleted = !first || first.subtype === "tombstone", began = first && !deleted ? [first] : [];
  if (!rows.length) return call.refuse("not_found");
  const { shown, earlier, latest, before } = await told([...began, ...replies], await ownId(call), call);
  return { title: inLine(first ? saidIn(first) : "").slice(0, 80) || ts, revision: latest, content: parts(`A Slack thread in ${channel} with ${replies.length} replies.`, began.length ? earlier ? `It began with:\n${saidIn(first!)}` : "The first message is the one it began with." : "The message it began with was deleted.", earlier ? NOT_HERE : null, before, shown) };
});
const toThePerson = serviceSubject("slack.message.context", SLACK_MESSAGE, {
  title: "Slack · Read a message as text", description: "Read one Slack message that was written to the person, directly or by mentioning them: who wrote it, when and what, and what its thread began with. Wait for this kind without an id for anything that is written to the person. Its subject id is <account>:<channel ID>/<ts>, with the connection id of a Slack account with a user token.",
  title_text: { key: "slack.message.context" }, description_text: { key: "slack.message.context.help" }, account: { service_id: "slack", methods: ["token"], scopes: [...searchScopes, ...historyScopes, ...directScopes, ...readNames] },
}, async (name, call) => {
  const { channel, ts } = placeOf(SLACK_MESSAGE, name) ?? call.refuse("not_found"), at = async (of: string) => (await asked("replies", { channel, ts: of, oldest: of, latest: of, inclusive: "true", limit: "2" }, call)).rows.find(row => row.ts === of);
  // By itself: it may be deep in a long thread.
  const one = await at(ts) ?? call.refuse("not_found"), began = one.thread_ts && one.thread_ts !== ts ? await at(one.thread_ts) : undefined, { shown } = await told([...(began ? [began] : []), one], await ownId(call), call);
  return { title: inLine(saidIn(one)).slice(0, 80) || ts, revision: ts, content: parts(channel.startsWith("D") ? "A direct message on Slack:" : `A message in the Slack conversation ${channel}${began ? `, in the thread ${one.thread_ts}, which began with the first of these` : ""}:`, shown) };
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
