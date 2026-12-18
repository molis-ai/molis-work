import { asRecord, text } from "../../http.js";
import { catalogFallback } from "../../fallback-text.js";
import { item, mapList, get, graphHeaders, spec } from "../../catalog-entry.js";

export default spec("teams", "Microsoft Teams", "chat", { key: "teams.connection.summary" }, { key: "teams.connection.inbound" }, {
  token_label: { key: "teams.connection.token-label" },
  token_placeholder: "EwB…",
  auth_help: { key: "teams.connection.auth-help" },
  permission_host: "graph.microsoft.com",
  identity: {
    request: (ctx) => get("https://graph.microsoft.com/v1.0/me", graphHeaders(ctx)),
    read: (json) => text(asRecord(json)?.userPrincipalName, asRecord(json)?.displayName),
  },
  feed: {
    request: (ctx) => get("https://graph.microsoft.com/v1.0/me/chats?$top=20", graphHeaders(ctx)),
    read: (json, ctx) => mapList(json, "teams", (row) => item({
      externalId: `teams-${text(row.id)}`,
      title: text(row.topic, row.chatType) || catalogFallback("catalog.fallback.teams-chat", undefined, ctx.locale),
      url: text(row.webUrl) || undefined,
      occurredAt: text(row.lastUpdatedDateTime),
      kind: "message",
    })),
  },
});
