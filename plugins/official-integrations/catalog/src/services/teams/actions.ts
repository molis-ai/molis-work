import { arraySchema, objectSchema, serviceAction, type ServiceCall } from "@molis-ai/molis-work-plugin-sdk";
import type { ServiceActions } from "../../service-actions.js";

const str = { type: "string", minLength: 1 } as const;
const cursor = { type: ["string", "null"] } as const;
const account = { service_id: "teams", methods: ["oauth"] } as const;
const channel = objectSchema({ id: str, displayName: str });
const chat = objectSchema({ id: str, chatType: str, webUrl: str });
const message = objectSchema({ id: str, createdDateTime: str, body: objectSchema({ contentType: str, content: { type: "string" } }) });

// Keep only Graph's opaque continuation token. The action owns the path on every page.
async function list<S extends typeof channel | typeof chat | typeof message>(path: string, item: S, { cursor, request, refuse }: ServiceCall) {
  const position = cursor.read();
  const query = position ? "?$skiptoken=" + encodeURIComponent(position) : "";
  const response = objectSchema({ value: arraySchema(item), "@odata.nextLink": str }, ["value"]);
  const { data } = await request(path + query, { response });
  const link = data["@odata.nextLink"];
  const next = link && new URLSearchParams(link.split("?")[1]).get("$skiptoken");
  if (link && !next) return refuse("upstream");
  return { items: data.value, next_cursor: next ? cursor.next(next) : null };
}

const channels = serviceAction("teams.channel.list", {
  title: "List Teams channels", description: "List the channels visible in a Microsoft Teams team.",
  title_text: { key: "teams.channel.list" }, description_text: { key: "teams.channel.list.description" },
  account: { ...account, scopes: ["Channel.ReadBasic.All"] }, effect: "read",
  input: objectSchema({ team_id: str, cursor }, ["team_id"]), output: objectSchema({ items: arraySchema(channel), next_cursor: cursor }),
}, ({ team_id }, call) => list(`/v1.0/teams/${encodeURIComponent(team_id)}/channels`, channel, call));

const chats = serviceAction("teams.chat.list", {
  title: "List Teams chats", description: "List the Teams chats of the selected account.",
  title_text: { key: "teams.chat.list" }, description_text: { key: "teams.chat.list.description" },
  account: { ...account, scopes: ["Chat.Read"] }, effect: "read",
  input: objectSchema({ cursor }, []), output: objectSchema({ items: arraySchema(chat), next_cursor: cursor }),
}, (_, call) => list("/v1.0/me/chats", chat, call));

const messages = objectSchema({ items: arraySchema(message), next_cursor: cursor });
const channelMessages = serviceAction("teams.channel.messages", {
  title: "Read Teams channel messages", description: "Read top-level messages in a Teams channel.",
  title_text: { key: "teams.channel.messages" }, description_text: { key: "teams.channel.messages.description" },
  account: { ...account, scopes: ["ChannelMessage.Read.All"] }, effect: "read",
  input: objectSchema({ team_id: str, channel_id: str, cursor }, ["team_id", "channel_id"]), output: messages,
}, ({ team_id, channel_id }, call) =>
  list(`/v1.0/teams/${encodeURIComponent(team_id)}/channels/${encodeURIComponent(channel_id)}/messages`, message, call));

const chatMessages = serviceAction("teams.chat.messages", {
  title: "Read Teams chat messages", description: "Read messages in a Teams chat.",
  title_text: { key: "teams.chat.messages" }, description_text: { key: "teams.chat.messages.description" },
  account: { ...account, scopes: ["Chat.Read"] }, effect: "read",
  input: objectSchema({ chat_id: str, cursor }, ["chat_id"]), output: messages,
}, ({ chat_id }, call) => list(`/v1.0/chats/${encodeURIComponent(chat_id)}/messages`, message, call));

const writer = { ...account, methods: ["oauth", "token"] } as const;
const body = { ...objectSchema({ content: str }), additionalProperties: false } as const;
const receipt = objectSchema({ id: str });
const definite_failures = { 400: "invalid", 401: "reauth_required", 403: "forbidden", 404: "not_found", 429: "rate_limited" } as const;
const sendChat = { method: "POST", path: "/v1.0/chats/{chat_id}/messages", definite_failures } as const;
const sendChannel = { method: "POST", path: "/v1.0/teams/{team_id}/channels/{channel_id}/messages", definite_failures } as const;
const replyChannel = { ...sendChannel, path: sendChannel.path + "/{message_id}/replies" };

async function send(path: string, body: unknown, { request }: ServiceCall) {
  const { data } = await request(path, { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ body }), response: receipt });
  return { id: data.id };
}

const chatPost = serviceAction("teams.chat.send", {
  title: "Send a Teams chat message", description: "Send a text message to an existing Teams chat.",
  title_text: { key: "teams.chat.send" }, description_text: { key: "teams.chat.send.help" },
  account: { ...writer, scopes: ["ChatMessage.Send"], send: sendChat }, effect: "external_send",
  input: objectSchema({ chat_id: str, body }), output: receipt,
}, ({ body }, call) => send(sendChat.path, body, call));

const channelPost = serviceAction("teams.channel.send", {
  title: "Post to a Teams channel", description: "Start a conversation in a Teams channel with a text message.",
  title_text: { key: "teams.channel.send" }, description_text: { key: "teams.channel.send.help" },
  account: { ...writer, scopes: ["ChannelMessage.Send"], send: sendChannel }, effect: "external_send",
  input: objectSchema({ team_id: str, channel_id: str, body }), output: receipt,
}, ({ body }, call) => send(sendChannel.path, body, call));

const reply = serviceAction("teams.channel.reply", {
  title: "Reply in a Teams channel", description: "Send a text reply to a specific Teams channel post.",
  title_text: { key: "teams.channel.reply" }, description_text: { key: "teams.channel.reply.help" },
  account: { ...writer, scopes: ["ChannelMessage.Send"], send: replyChannel }, effect: "external_send",
  input: objectSchema({ team_id: str, channel_id: str, message_id: str, body }), output: receipt,
}, ({ body }, call) => send(replyChannel.path, body, call));

export default { actions: [channels, chats, channelMessages, chatMessages, chatPost, channelPost, reply],
  additional_scopes: ["ChannelMessage.Read.All", "ChatMessage.Send", "ChannelMessage.Send"], scope_upgrade: "incremental" } satisfies ServiceActions;
