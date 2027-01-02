import { asRecord, bearer, nestedText, text } from "../../http.js";
import { catalogFallback } from "../../fallback-text.js";
import { graphPage } from "../microsoft-graph.js";
import { OUTLOOK_CONVERSATION } from "./conversation.js";
import { item, mapList, get, spec, homeAccount } from "../../catalog-entry.js";

export default spec("outlook", "Outlook", "mail", { key: "outlook.connection.summary" }, { key: "outlook.connection.inbound" }, {
  token_label: { key: "outlook.connection.token-label" },
  token_placeholder: "EwB…",
  auth_help: { key: "outlook.connection.auth-help" },
  permission_host: "graph.microsoft.com",
  account_id: homeAccount("/id"),
  identity: {
    request: (ctx) => get("https://graph.microsoft.com/v1.0/me", bearer(ctx)),
    read: (json) => text(asRecord(json)?.userPrincipalName, asRecord(json)?.mail, asRecord(json)?.displayName),
  },
  feed: {
    // The inbox alone: the whole mailbox also holds drafts, sent mail and what was deleted.
    request: (ctx, { page }) => get("https://graph.microsoft.com/v1.0/me/mailFolders/inbox/messages?$top=50&$orderby=receivedDateTime%20desc"
      + "&$select=id,conversationId,subject,from,receivedDateTime,webLink,bodyPreview" + (page && `&${page}`), bearer(ctx)),
    next: graphPage,
    read: (json, ctx) => mapList(json, "outlook", (row) => item({
      externalId: `outlook-${text(row.id)}`,
      title: text(row.subject) || catalogFallback("catalog.fallback.no-subject", undefined, ctx.locale),
      summary: text(row.bodyPreview),
      url: text(row.webLink) || undefined,
      occurredAt: text(row.receivedDateTime),
      author: nestedText(asRecord(row.from), ["emailAddress", "address"]),
      kind: "message",
      ...(text(row.conversationId) ? { message: { kind: OUTLOOK_CONVERSATION, id: text(row.conversationId), revision: text(row.id) } } : {}),
    })),
  },
  messages: [{ kind: OUTLOOK_CONVERSATION, icon: "mail" }],
});
