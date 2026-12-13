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

export default { actions: [channels, chats, channelMessages, chatMessages],
  additional_scopes: ["ChannelMessage.Read.All"], scope_upgrade: "incremental" } satisfies ServiceActions;
