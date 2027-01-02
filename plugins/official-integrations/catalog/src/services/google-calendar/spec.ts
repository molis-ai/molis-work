import { asRecord, bearer, nestedText, text } from "../../http.js";
import { catalogFallback } from "../../fallback-text.js";
import { item, mapList, get, readPages, spec } from "../../catalog-entry.js";
import { calendarThings } from "./changes.js";

const DAY_MS = 86_400_000;
// Only the fields an item is made of: a full page of whole events would pass the 1 MiB a source request may answer with.
const EVENTS = "https://www.googleapis.com/calendar/v3/calendars/primary/events?singleEvents=true&orderBy=startTime&maxResults=250&fields=nextPageToken,items(id,summary,htmlLink,updated,start,organizer/email)";

export default spec("google-calendar", "Google Calendar", "mail", { key: "google-calendar.connection.summary" }, { key: "google-calendar.connection.inbound" }, {
  token_label: { key: "google-calendar.connection.token-label" },
  token_placeholder: "ya29.…",
  auth_help: { key: "google-calendar.connection.auth-help" },
  permission_host: "googleapis.com",
  account_id: [["identity:/sub", "identity:/id"]],
  identity: {
    request: (ctx) => get("https://www.googleapis.com/calendar/v3/calendars/primary", bearer(ctx)),
    read: (json) => text(asRecord(json)?.id, asRecord(json)?.summary),
  },
  feed: {
    // A calendar source watches what is coming up and what changes about it: events that have not been over for more than a day and
    // start within 30 days. Older ones are history, and without an end a recurring event expands without limit. Google orders by change
    // time oldest first only, so every page of this window is read and the Feed keeps what is new or changed.
    collect: (ctx, http) => {
      const now = Date.now();
      const window = `${EVENTS}&timeMin=${new Date(now - DAY_MS).toISOString()}&timeMax=${new Date(now + 30 * DAY_MS).toISOString()}`;
      return readPages(http, page => get(page ? `${window}&pageToken=${encodeURIComponent(page)}` : window, bearer(ctx)), json => ({
        items: mapList(json, "google-calendar", (row) => item({
          externalId: `gcal-${text(row.id)}`,
          title: text(row.summary) || catalogFallback("catalog.fallback.untitled-event", undefined, ctx.locale),
          summary: text(nestedText(asRecord(row.start), ["dateTime"]), nestedText(asRecord(row.start), ["date"])),
          url: text(row.htmlLink) || undefined,
          occurredAt: text(row.updated, nestedText(asRecord(row.start), ["dateTime"])),
          author: text(nestedText(asRecord(row.organizer), ["email"])),
          kind: "update",
        })),
        next: text(asRecord(json)?.nextPageToken),
      }));
    },
  },
  things: calendarThings,
});
