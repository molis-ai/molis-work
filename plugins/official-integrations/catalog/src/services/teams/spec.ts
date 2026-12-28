import { asRecord, bearer, nestedText, text } from "../../http.js";
import { catalogFallback } from "../../fallback-text.js";
import { graphPage } from "../microsoft-graph.js";
import { item, mapList, get, spec, homeAccount } from "../../catalog-entry.js";

export default spec("teams", "Microsoft Teams", "chat", { key: "teams.connection.summary" }, { key: "teams.connection.inbound" }, {
  token_label: { key: "teams.connection.token-label" },
  token_placeholder: "EwB…",
  auth_help: { key: "teams.connection.auth-help" },
  permission_host: "graph.microsoft.com",
  account_id: homeAccount("/id"),
  identity: {
    request: (ctx) => get("https://graph.microsoft.com/v1.0/me", bearer(ctx)),
    read: (json) => text(asRecord(json)?.userPrincipalName, asRecord(json)?.displayName),
  },
  feed: {
    // The last message orders the chats. `lastUpdatedDateTime` only says when one was renamed or its members changed.
    request: (ctx, { page }) => get("https://graph.microsoft.com/v1.0/me/chats?$top=50&$expand=lastMessagePreview&$orderby=lastMessagePreview/createdDateTime%20desc"
      + (page && `&${page}`), bearer(ctx)),
    next: graphPage,
    read: (json, ctx) => mapList(asRecord(json)?.value, "teams", (row) => item("teams", text(row.id), {
      title: text(row.topic) || catalogFallback(row.chatType === "oneOnOne" ? "catalog.fallback.teams-direct"
        : row.chatType === "group" ? "catalog.fallback.teams-group"
        : row.chatType === "meeting" ? "catalog.fallback.teams-meeting" : "catalog.fallback.teams-chat", undefined, ctx.locale),
      url: text(row.webUrl) || undefined,
      occurredAt: text(nestedText(asRecord(row.lastMessagePreview), ["createdDateTime"]), row.lastUpdatedDateTime),
      kind: "message",
    })),
  },
});
