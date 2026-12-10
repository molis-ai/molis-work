import { defineWorkEventsAction, assertWorkEventWindow, type WorkEventWindow, type ActionCallContext, type WorkEvent } from "@molis-ai/molis-work-contracts/platform/actions";
import { attentionEntryKey } from "@molis-ai/molis-work-contracts/platform/plugin-attention";
import type { InboxBriefs, InboxContentPorts } from "./content-actions.js";

export const inboxWorkEventsAction = defineWorkEventsAction("inbox.events", ["inbox_entry"], "Inbox 事件", ["inbox:read", "feed:read"], ["attention-created"]);
export function createInboxHomeEventsHandler(ports: InboxContentPorts, briefsOf: (caller: ActionCallContext, entries: readonly ReturnType<InboxContentPorts["entries"]>[number][]) => Promise<InboxBriefs>) {
  return { ...inboxWorkEventsAction, handle: async (caller: ActionCallContext, value: unknown) => {
    assertWorkEventWindow(value as WorkEventWindow);
    const entries = ports.entries().filter(entry => entry.status === "open" || entry.status === "in_progress");
    const { items, sources } = await briefsOf(caller, entries);
    const events = await Promise.all(entries.map(async (entry): Promise<WorkEvent | null> => {
      const relatedKind = entry.subject_type === "feed_item" ? "feed_item" : entry.subject_type === "goal_decision" ? "goal" : "source";
      let related;
      try { related = await ports.readSubject?.({ kind: relatedKind, id: entry.subject_id }, caller); } catch { /* Keep the attention reference, without unavailable content. */ }
      // What the related object is attached to, by each owner's own title (any plugin's object, a Goal among them).
      const attached = related?.attached_to ?? [];
      let goalLabel = attached.length ? attached.map(subject => subject.id).join("、") : "首页";
      if (attached.length && ports.readSubject) {
        const titles = await Promise.all(attached.map(async subject => {
          try { return (await ports.readSubject!(subject, caller)).title; } catch { return subject.id; }
        }));
        goalLabel = titles.join("、");
      }
      const key = attentionEntryKey(entry), current = ports.entry(key);
      if (current.revision !== entry.revision || (current.status !== "open" && current.status !== "in_progress")) return null;
      const item = items.get(entry.subject_id), source = sources.get(entry.subject_id);
      const sourceFault = entry.subject_type === "source_fault";
      const title = sourceFault && source ? `来源「${source.name}」需要处理` : related?.title || (entry.subject_type === "feed_item" ? item?.title : null) || "待处理事项";
      const sourceLabel = entry.subject_type === "feed_item" ? item?.source_label || "Feed" : sourceFault ? source?.name || "来源" : "Goals";
      const target = sourceFault && source ? { kind: "group" as const, surface: "feed", id: source.source_id, title: source.name, label: "查看来源" }
        : related ? { kind: "item" as const, surface: entry.subject_type === "goal_decision" ? "goals" : "feed", id: entry.subject_id, title: related.title, label: "打开事项" }
        : { kind: "item" as const, surface: "inbox", id: key, title, label: "查看事项" };
      return { event_kind: "attention-created", event_id: "inbox:" + key, subject: { kind: "inbox_entry", id: key }, occurred_at: entry.created_at, placement: "active",
        category: sourceFault || ["github", "gmail", "youtube_channel"].includes(item?.source_kind || "") ? "organization" : "personal",
        title, summary: sourceFault ? "来源需要处理" : entry.subject_type === "goal_decision" ? "等待决定" : item?.summary || sourceLabel,
        content: sourceFault && typeof entry.detail?.user_action === "string" ? entry.detail.user_action
          : related?.content || "原事项暂不可读取。注意力记录仍保留，请到原事项检查。",
        facts: [["来自", sourceLabel], ["状态", entry.status === "in_progress" ? "处理中" : "待处理"], ["挂在", goalLabel]],
        needs_attention: true, open: target };
    }));
    return { source: { surface: "inbox", title: "Inbox", icon: "inbox" }, events: events.filter((event): event is WorkEvent => event !== null) };
  } };
}
