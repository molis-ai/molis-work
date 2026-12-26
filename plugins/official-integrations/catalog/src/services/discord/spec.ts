import { asRecord, text, USER_AGENT } from "../../http.js";
import { catalogFallback } from "../../fallback-text.js";
import { item, mapList, get, spec, homeAccount } from "../../catalog-entry.js";
import type { CatalogAuthContext } from "../../http.js";

function discordHeaders(ctx: CatalogAuthContext): Record<string, string> {
  const token = ctx.accessToken.startsWith("Bot ") ? ctx.accessToken : `Bot ${ctx.accessToken}`;
  return { Authorization: token, "User-Agent": USER_AGENT };
}

export default spec("discord", "Discord", "chat", { key: "discord.connection.summary" }, { key: "discord.connection.inbound" }, {
  token_label: { key: "discord.connection.token-label" },
  token_placeholder: "MTIz…",
  auth_help: { key: "discord.connection.auth-help" },
  permission_host: "discord.com",
  account_id: homeAccount("/id"),
  identity: {
    request: (ctx) => get("https://discord.com/api/v10/users/@me", discordHeaders(ctx)),
    read: (json) => text(asRecord(json)?.username, asRecord(json)?.global_name),
  },
  feed: {
    collect: async (ctx, http) => mapList((await http.json(get("https://discord.com/api/v10/users/@me/guilds", discordHeaders(ctx)))).json, "discord", (row) => item({
      externalId: `discord-${text(row.id)}`,
      title: text(row.name) || catalogFallback("catalog.fallback.discord-server", undefined, ctx.locale),
      kind: "message",
    })),
  },
});
