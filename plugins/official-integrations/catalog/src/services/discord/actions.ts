import { arraySchema, objectSchema, serviceAction } from "@molis-ai/molis-work-plugin-sdk";
import type { ServiceActions } from "../../service-actions.js";

const str = { type: "string", minLength: 1 } as const;
const cursor = { type: ["string", "null"] } as const;
// Discord checks the bot's guild and channel permissions, not the user's identify and guilds scopes.
const account = { service_id: "discord", methods: ["token"] } as const;
const channel = objectSchema({ id: str, name: str, type: { type: "integer" } });
const message = objectSchema({ id: str, author: objectSchema({ username: str }), content: { type: "string" }, timestamp: str });
const channels = serviceAction("discord.channel.list", {
  title: "List Discord channels", description: "List the channels in a Discord server using a bot account.",
  title_text: { key: "discord.channel.list" }, description_text: { key: "discord.channel.list.description" },
  account, effect: "read", input: objectSchema({ guild_id: str }), output: objectSchema({ items: arraySchema(channel) }),
}, async ({ guild_id }, { request }) => {
  const { data } = await request(`/api/v10/guilds/${encodeURIComponent(guild_id)}/channels`, { response: arraySchema(channel) });
  return { items: data.map(({ id, name, type }) => ({ id, name, type })) };
});

const history = serviceAction("discord.channel.messages", {
  title: "Read Discord channel messages", description: "Read Discord channel history. The bot needs message history permission and the Message Content intent for text.",
  title_text: { key: "discord.channel.messages" }, description_text: { key: "discord.channel.messages.description" },
  account, effect: "read", input: objectSchema({ channel_id: str, cursor }, ["channel_id"]),
  output: objectSchema({ items: arraySchema(message), next_cursor: cursor }),
}, async ({ channel_id }, { request, cursor }) => {
  const before = cursor.read();
  const limit = 100; // Discord's maximum page size. Messages arrive newest first.
  const params = new URLSearchParams({ limit: String(limit), ...(before ? { before } : {}) });
  const { data } = await request(`/api/v10/channels/${encodeURIComponent(channel_id)}/messages?${params}`, { response: arraySchema(message) });
  return { items: data.map(({ id, author, content, timestamp }) => ({ id, author: { username: author.username }, content, timestamp })),
    next_cursor: data.length === limit ? cursor.next(data.at(-1)!.id) : null };
});

export default { actions: [channels, history] } satisfies ServiceActions;
