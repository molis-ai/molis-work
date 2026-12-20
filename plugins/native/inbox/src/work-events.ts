import { DEFAULT_CONNECTION_SERVICE_CATEGORY } from "@molis-ai/molis-work-contracts/platform/plugin-integrations";
import { defineWorkEventsAction, assertWorkEventWindow, bindActionHandler, type ActionCallContext, type WorkEvent } from "@molis-ai/molis-work-contracts/platform/actions";
import { attentionEntryKey } from "@molis-ai/molis-work-contracts/platform/plugin-attention";
import { format, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { InboxBriefs, InboxContentPorts } from "./content-actions.js";
import { inboxOrigin, inboxStatusLabel } from "./projection.js";
import { FEED_PLUGIN_ID, GOALS_PLUGIN_ID, INBOX_PLUGIN_ID } from "./identity.js";

export const inboxWorkEventsAction = defineWorkEventsAction("inbox.events", ["inbox_entry"], "Inbox events", ["inbox:read", "feed:read"], ["attention-created"]);
export function createInboxHomeEventsHandler(ports: InboxContentPorts, briefsOf: (caller: ActionCallContext, entries: readonly ReturnType<InboxContentPorts["entries"]>[number][]) => Promise<InboxBriefs>) {
  return bindActionHandler(inboxWorkEventsAction, async (window, caller) => {
    assertWorkEventWindow(window);
    const entries = ports.entries().filter(entry => entry.status === "open" || entry.status === "in_progress");
    const { items, sources } = await briefsOf(caller, entries);
    const events = await Promise.all(entries.map(async (entry): Promise<WorkEvent | null> => {
      let related;
      try { related = await ports.readSubject?.(inboxOrigin(entry), caller, entry.owner_plugin_uuid); } catch { /* Retain the entry when its owner is unavailable. */ }
      // What the related object is attached to, by each owner's own title (any plugin's object, a Goal among them).
      const attached = related?.attached_to ?? [];
      let goalLabel = attached.length ? format.list.text(attached.map(subject => subject.id)) : uiText.text("inbox.work-event.attached-home");
      if (attached.length && ports.readSubject) {
        const titles = await Promise.all(attached.map(async subject => {
          try { return (await ports.readSubject!(subject, caller)).title; } catch { return subject.id; }
        }));
        goalLabel = format.list.text(titles);
      }
      const key = attentionEntryKey(entry), current = ports.entry(key);
      if (current.revision !== entry.revision || (current.status !== "open" && current.status !== "in_progress")) return null;
      const sourceFault = entry.owner_plugin_uuid === FEED_PLUGIN_ID && entry.subject_type === "source_fault";
      const feed = entry.owner_plugin_uuid === FEED_PLUGIN_ID && entry.subject_type === "feed_item";
      const goal = entry.owner_plugin_uuid === GOALS_PLUGIN_ID && entry.subject_type === "goal_decision";
      const item = feed ? items.get(entry.subject_id) : undefined, source = sourceFault ? sources.get(entry.subject_id) : undefined;
      const title = source ? uiText.text("inbox.ui.source-source-needs-attention", { source: source.name })
        : related?.title || item?.title || uiText.text("inbox.work-event.untitled");
      const sourceLabel = feed
        ? item?.source_label || uiText.text("inbox.work-event.source")
        : sourceFault
          ? source?.name || uiText.text("inbox.work-event.source")
          : goal
            ? uiText.text("inbox.work-event.source")
            : related?.open?.surface || "Molis Work";
      const target = source ? { kind: "group" as const, surface: FEED_PLUGIN_ID, id: source.source_id, title: source.name, label: uiText.text("inbox.work-event.view-source") }
        : related?.open ? { kind: "item" as const, surface: related.open.surface, id: related.open.id, title: related.title, label: uiText.text("inbox.work-event.open-item") }
        : { kind: "item" as const, surface: INBOX_PLUGIN_ID, id: key, title, label: uiText.text("inbox.work-event.view-item") };
      return { event_kind: "attention-created", event_id: "inbox:" + key, subject: { kind: "inbox_entry", id: key }, occurred_at: entry.created_at, placement: "active",
        category: (sourceFault ? source?.category : item?.category) ?? DEFAULT_CONNECTION_SERVICE_CATEGORY,
        title, summary: sourceFault ? uiText.text("inbox.work-event.source-needs-attention") : goal ? uiText.text("inbox.work-event.waiting-decision") : item?.summary || sourceLabel,
        content: sourceFault && typeof entry.detail?.user_action === "string" ? entry.detail.user_action
          : related?.content || uiText.text("inbox.work-event.original-unavailable"),
        facts: [[uiText.text("inbox.work-event.fact-from"), sourceLabel], [uiText.text("inbox.work-event.fact-state"), inboxStatusLabel(entry.status, uiText.text)],
          [uiText.text("inbox.work-event.fact-attached"), goalLabel]],
        needs_attention: true, open: target };
    }));
    return { source: { surface: INBOX_PLUGIN_ID, title: "Inbox", icon: "inbox" }, events: events.filter((event): event is WorkEvent => event !== null) };
  });
}
