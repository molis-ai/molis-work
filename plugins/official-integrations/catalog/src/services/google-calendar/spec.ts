import { asRecord, bearer, nestedText, text } from "../../http.js";
import { catalogFallback } from "../../fallback-text.js";
import { item, mapList, get, spec } from "../../catalog-entry.js";

export default spec("google-calendar", "Google Calendar", "mail", { key: "google-calendar.connection.summary" }, { key: "google-calendar.connection.inbound" }, {
  token_label: { key: "google-calendar.connection.token-label" },
  token_placeholder: "ya29.…",
  auth_help: { key: "google-calendar.connection.auth-help" },
  permission_host: "googleapis.com",
  identity: {
    request: (ctx) => get("https://www.googleapis.com/calendar/v3/calendars/primary", bearer(ctx)),
    read: (json) => text(asRecord(json)?.id, asRecord(json)?.summary),
  },
  feed: {
    request: (ctx) => get("https://www.googleapis.com/calendar/v3/calendars/primary/events?maxResults=20&singleEvents=true&orderBy=updated", bearer(ctx)),
    read: (json, ctx) => mapList(json, "google-calendar", (row) => item({
      externalId: `gcal-${text(row.id)}`,
      title: text(row.summary) || catalogFallback("catalog.fallback.untitled-event", undefined, ctx.locale),
      summary: text(nestedText(asRecord(row.start), ["dateTime"]), nestedText(asRecord(row.start), ["date"])),
      url: text(row.htmlLink) || undefined,
      occurredAt: text(row.updated, nestedText(asRecord(row.start), ["dateTime"])),
      author: text(nestedText(asRecord(row.organizer), ["email"])),
      kind: "update",
    })),
  },
});
