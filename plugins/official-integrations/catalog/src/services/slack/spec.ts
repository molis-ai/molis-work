import { catalogFallback } from "../../fallback-text.js";
import { asRecord, bearer, nestedText, text } from "../../http.js";
import { item, mapList, get, spec, withParam } from "../../catalog-entry.js";
import { slackThings } from "./things.js";

export default spec("slack", "Slack", "chat", { key: "slack.connection.summary" }, { key: "slack.connection.inbound" }, {
  token_label: { key: "slack.connection.token-label" },
  token_placeholder: "xoxb-…",
  auth_help: { key: "slack.connection.auth-help" },
  permission_host: "slack.com",
  account_id: [["identity:/team_id"], ["identity:/user_id"]],
  identity: {
    request: (ctx) => get("https://slack.com/api/auth.test", bearer(ctx)),
    read: (json) => text(asRecord(json)?.user, asRecord(json)?.team),
  },
  feed: {
    list: {
      request: (ctx, page) => get(withParam("https://slack.com/api/conversations.list?limit=200&exclude_archived=true", "cursor", page), bearer(ctx)),
      read: (json, ctx) => mapList(asRecord(json)?.channels, "slack", (row) => item({
        externalId: `slack-${text(row.id)}`,
        title: `#${text(row.name) || catalogFallback("catalog.fallback.slack-channel", undefined, ctx.locale)}`,
        summary: text(row.topic ? nestedText(asRecord(row.topic), ["value"]) : row.purpose ? nestedText(asRecord(row.purpose), ["value"]) : ""),
        kind: "message",
      })),
      next: json => nestedText(asRecord(json), ["response_metadata", "next_cursor"]),
    },
  },
  things: slackThings,
});
