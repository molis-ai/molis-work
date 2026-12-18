import { asRecord, nestedText, text } from "../../http.js";
import { catalogFallback } from "../../fallback-text.js";
import { item, mapList, get, graphHeaders, spec } from "../../catalog-entry.js";

export default spec("outlook", "Outlook", "mail", { key: "outlook.connection.summary" }, { key: "outlook.connection.inbound" }, {
  token_label: { key: "outlook.connection.token-label" },
  token_placeholder: "EwB…",
  auth_help: { key: "outlook.connection.auth-help" },
  permission_host: "graph.microsoft.com",
  identity: {
    request: (ctx) => get("https://graph.microsoft.com/v1.0/me", graphHeaders(ctx)),
    read: (json) => text(asRecord(json)?.userPrincipalName, asRecord(json)?.mail, asRecord(json)?.displayName),
  },
  feed: {
    request: (ctx) => get("https://graph.microsoft.com/v1.0/me/messages?$top=20&$select=id,subject,from,receivedDateTime,webLink,bodyPreview", graphHeaders(ctx)),
    read: (json, ctx) => mapList(json, "outlook", (row) => item({
      externalId: `outlook-${text(row.id)}`,
      title: text(row.subject) || catalogFallback("catalog.fallback.no-subject", undefined, ctx.locale),
      summary: text(row.bodyPreview),
      url: text(row.webLink) || undefined,
      occurredAt: text(row.receivedDateTime),
      author: nestedText(asRecord(row.from), ["emailAddress", "address"]),
      kind: "message",
    })),
  },
});
