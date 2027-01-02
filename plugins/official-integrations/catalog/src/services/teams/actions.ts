import { arraySchema, nullableSchema, objectSchema, serviceAction, type InferActionInput, type ServiceCall } from "@molis-ai/molis-work-plugin-sdk";
import { graphNext, graphQuery } from "../microsoft-graph.js";
import type { ServiceActions } from "../../service-actions.js";
import { cursor, definite_failures, idReceiptSchema as receipt, segment, str } from "../action-helpers.js";

const account = { service_id: "teams", methods: ["oauth", "token"] } as const;
const channel = objectSchema({ id: str, displayName: str });
const chat = objectSchema({ id: str, chatType: str, webUrl: str, topic: nullableSchema({ type: "string" }) }, ["id", "chatType", "webUrl"]);
const message = objectSchema({ id: str, createdDateTime: str, body: objectSchema({ contentType: str, content: { type: "string" } }) });

// Graph numbers messages within a channel or chat, so each says which one it is from.
const chatMessage = objectSchema({ ...message.properties, chatId: str }), channelMessage = objectSchema({ ...message.properties, channelId: str });

async function list<S extends typeof channel | typeof chat | typeof message>(path: string, item: S, call: ServiceCall) {
  const params = graphQuery(call, {});
  const response = objectSchema({ value: arraySchema(item), "@odata.nextLink": str }, ["value"]);
  const { data } = await call.request(params.size ? path + "?" + params : path, { response });
  return { items: data.value, next_cursor: graphNext(call, data["@odata.nextLink"]) };
}

const channels = serviceAction("teams.channel.list", {
  title: "List Teams channels", description: "List the channels visible in a Microsoft Teams team.",
  title_text: { key: "teams.channel.list" }, description_text: { key: "teams.channel.list.description" },
  account: { ...account, scopes: ["Channel.ReadBasic.All"] }, effect: "read", result_items: { list: "items", id: "id", title: "displayName" },
  input: objectSchema({ team_id: segment, cursor }, ["team_id"]), output: objectSchema({ items: arraySchema(channel), next_cursor: cursor }),
}, async ({ team_id }, call) => {
  const page = await list(`/v1.0/teams/${encodeURIComponent(team_id)}/channels`, channel, call);
  return { ...page, items: page.items.map(({ id, displayName }) => ({ id, displayName })) };
});

const chats = serviceAction("teams.chat.list", {
  title: "List Teams chats", description: "List the Teams chats of the selected account.",
  title_text: { key: "teams.chat.list" }, description_text: { key: "teams.chat.list.description" },
  account: { ...account, scopes: ["Chat.Read"] }, effect: "read", result_items: { list: "items", id: "id", title: "topic" },
  input: objectSchema({ cursor }, []), output: objectSchema({ items: arraySchema(chat), next_cursor: cursor }),
}, async (_, call) => {
  const page = await list("/v1.0/me/chats", chat, call);
  return { ...page, items: page.items.map(({ id, chatType, webUrl, topic }) => ({ id, chatType, webUrl, ...(topic !== undefined && { topic }) })) };
});

function messageFields({ id, createdDateTime, body }: InferActionInput<typeof message>) {
  return { id, createdDateTime, body: { content: body.content, contentType: body.contentType } };
}

const channelMessages = serviceAction("teams.channel.messages", {
  title: "Read Teams channel messages", description: "Read top-level messages in a Teams channel.",
  title_text: { key: "teams.channel.messages" }, description_text: { key: "teams.channel.messages.description" },
  account: { ...account, scopes: ["ChannelMessage.Read.All"] }, effect: "read", result_items: { list: "items", id: ["channelId", "id"] },
  input: objectSchema({ team_id: segment, channel_id: segment, cursor }, ["team_id", "channel_id"]), output: objectSchema({ items: arraySchema(channelMessage), next_cursor: cursor }),
}, async ({ team_id, channel_id }, call) => {
  const page = await list(`/v1.0/teams/${encodeURIComponent(team_id)}/channels/${encodeURIComponent(channel_id)}/messages`, message, call);
  return { ...page, items: page.items.map(item => ({ ...messageFields(item), channelId: channel_id })) };
});

const chatMessages = serviceAction("teams.chat.messages", {
  title: "Read Teams chat messages", description: "Read messages in a Teams chat.",
  title_text: { key: "teams.chat.messages" }, description_text: { key: "teams.chat.messages.description" },
  account: { ...account, scopes: ["Chat.Read"] }, effect: "read", result_items: { list: "items", id: ["chatId", "id"] },
  input: objectSchema({ chat_id: segment, cursor }, ["chat_id"]), output: objectSchema({ items: arraySchema(chatMessage), next_cursor: cursor }),
}, async ({ chat_id }, call) => {
  const page = await list(`/v1.0/chats/${encodeURIComponent(chat_id)}/messages`, message, call);
  return { ...page, items: page.items.map(item => ({ ...messageFields(item), chatId: chat_id })) };
});

const writer = { ...account, methods: ["oauth", "token"] } as const;
const body = { ...objectSchema({ content: str }), additionalProperties: false } as const;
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
  input: objectSchema({ chat_id: segment, body }), output: receipt,
}, ({ body }, call) => send(sendChat.path, body, call));

const channelPost = serviceAction("teams.channel.send", {
  title: "Post to a Teams channel", description: "Start a conversation in a Teams channel with a text message.",
  title_text: { key: "teams.channel.send" }, description_text: { key: "teams.channel.send.help" },
  account: { ...writer, scopes: ["ChannelMessage.Send"], send: sendChannel }, effect: "external_send",
  input: objectSchema({ team_id: segment, channel_id: segment, body }), output: receipt,
}, ({ body }, call) => send(sendChannel.path, body, call));

const reply = serviceAction("teams.channel.reply", {
  title: "Reply in a Teams channel", description: "Send a text reply to a specific Teams channel post.",
  title_text: { key: "teams.channel.reply" }, description_text: { key: "teams.channel.reply.help" },
  account: { ...writer, scopes: ["ChannelMessage.Send"], send: replyChannel }, effect: "external_send",
  input: objectSchema({ team_id: segment, channel_id: segment, message_id: segment, body }), output: receipt,
}, ({ body }, call) => send(replyChannel.path, body, call));

export default { actions: [channels, chats, channelMessages, chatMessages, chatPost, channelPost, reply],
  additional_scopes: ["ChannelMessage.Read.All", "ChatMessage.Send", "ChannelMessage.Send"], scope_upgrade: "incremental" } satisfies ServiceActions;
