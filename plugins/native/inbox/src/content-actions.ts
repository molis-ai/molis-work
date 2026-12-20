import { defineDirectoryListAction } from "@molis-ai/molis-work-contracts/platform/workbench-directory";
import { INBOX_PLUGIN_ID } from "./identity.js";
import type { ConnectionServiceCategory } from "@molis-ai/molis-work-contracts/platform/plugin-integrations";
import { bindSearchEntriesHandler, workflowStartPage, subjectContextPage } from "@molis-ai/molis-work-plugin-sdk";
import { bindActionHandler, defineSubjectContextAction, defineSearchEntriesAction, searchRevisionOf, searchText, type SearchEntry, type ActionSubject, type ActionSubjectContext, ActionError, bindWorkflowContentHandlers, defineWorkflowContentActions, type ActionCallContext,
  type ActionExecutionContext, type WorkflowPayload, type WorkflowReceiveInput, type WorkflowItemRef } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AttentionEntryRecord } from "@molis-ai/molis-work-contracts/modules/attention-resumption";
import { attentionEntryKey } from "@molis-ai/molis-work-contracts/platform/plugin-attention";
import { createInboxHomeEventsHandler } from "./work-events.js";
import { inboxOrigin, isActiveInboxStatus } from "./projection.js";
import { t as uiText, tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { FEED_PLUGIN_ID } from "./identity.js";
import { invalidateAfterCommit } from "./actions.js";

const workflowActions = defineWorkflowContentActions({ id: "inbox", title: "Inbox", icon: "inbox", subject_kind: "inbox_entry",
  read_permissions: ["inbox:read", "feed:read"], write_permissions: ["inbox:write", "feed:write", "feed:read"], receive_scheduling: "concurrent" });
export const inboxContentActions = { ...workflowActions, receive: invalidateAfterCommit(workflowActions.receive) };

export const inboxDirectoryListAction = defineDirectoryListAction("inbox.directory.list", ["inbox:read"]);
export const inboxSubjectAction = defineSubjectContextAction("inbox.subject.read", "inbox_entry", "Inbox item", ["inbox:read"]);
/** System search: open entries by title, reason and source. The related material's body stays with its owner (Feed keeps it encrypted). */
const searchEntries = defineSearchEntriesAction("inbox.search.entries", [{ kind: "inbox_entry", title: "Inbox item", surface: INBOX_PLUGIN_ID, glyph: "inbox" }], "Inbox items", ["inbox:read"]);
/** The search source's refresh policy sits on the source action itself: re-list when the person comes back to the page. */
export const inboxSearchEntriesAction = { ...searchEntries, action: { ...searchEntries.action, search_source: { ...searchEntries.action.search_source!, refresh: { revalidate_on_visible: true } } } };
const REASON_KEYS: Readonly<Record<string, string>> = {
  manual: "inbox.presentation.manual",
  source_rule: "inbox.presentation.source_rule",
  goal_decision: "inbox.presentation.goal_decision",
  source_fault: "inbox.presentation.source_fault",
  artifact_out_failed: "inbox.presentation.artifact_out_failed",
};

type ContentEntry = Omit<AttentionEntryRecord, "project_id">;

/** What Feed shows an item an entry points at (`feed.briefs.read`): its name and where it came from, never its text. */
export interface InboxItemBrief { item_id: string; title: string; source_label: string | null; source_kind: string | null; category: ConnectionServiceCategory; summary: string; disposition: string }
export interface InboxSourceBrief { source_id: string; name: string; category: ConnectionServiceCategory }
export interface InboxBriefs { items: ReadonlyMap<string, InboxItemBrief>; sources: ReadonlyMap<string, InboxSourceBrief> }

/** The items and sources the open entries point at, asked of Feed once for all of them. */
export async function briefsOf(ports: InboxContentPorts, caller: ActionCallContext, entries: readonly ContentEntry[]): Promise<InboxBriefs> {
  const item_ids = [...new Set(entries.filter(entry => entry.owner_plugin_uuid === FEED_PLUGIN_ID && entry.subject_type === "feed_item").map(entry => entry.subject_id))];
  const source_ids = [...new Set(entries.filter(entry => entry.owner_plugin_uuid === FEED_PLUGIN_ID && entry.subject_type === "source_fault").map(entry => entry.subject_id))];
  return ports.briefs(caller, { item_ids, source_ids });
}
const openEntries = (ports: InboxContentPorts) => ports.entries().filter(entry => isActiveInboxStatus(entry.status));

export interface InboxContentPorts {
  entries(): readonly ContentEntry[];
  entry(id: string): ContentEntry;
  /** Feed's names for the items and sources asked about; one that Feed no longer has is left out. */
  briefs(caller: ActionCallContext, ids: { item_ids: readonly string[]; source_ids: readonly string[] }): Promise<InboxBriefs>;
  readSubject?(subject: ActionSubject, caller: ActionCallContext, owner?: string): Promise<ActionSubjectContext>;
  readFeed(id: string, caller: ActionCallContext): Promise<WorkflowPayload>;
  receiveFeed(input: WorkflowReceiveInput, caller: ActionCallContext): Promise<WorkflowItemRef>;
  /** The item's entry, open and judged: Feed adds it, or reopens the one that was done or dismissed (`feed.items.admit`); who added it is Feed's reading of the caller. */
  admit(itemId: string, caller: ActionExecutionContext): Promise<{ owner_plugin_uuid: string; entry_id: string }>;
}
export const sameInboxEntry = (current: ContentEntry, previous: ContentEntry) => current.revision === previous.revision
  && current.owner_plugin_uuid === previous.owner_plugin_uuid && current.subject_type === previous.subject_type
  && current.subject_id === previous.subject_id && current.status === previous.status;

export function createInboxContentHandlers(ports: InboxContentPorts) {
  return [createInboxHomeEventsHandler(ports, (caller, entries) => briefsOf(ports, caller, entries)), ...bindWorkflowContentHandlers(inboxContentActions, {
    list: async (request, caller) => {
      const entries = openEntries(ports), { items, sources } = await briefsOf(ports, caller, entries);
      return workflowStartPage(entries.flatMap(entry => {
        if (entry.owner_plugin_uuid !== FEED_PLUGIN_ID) return [];
        if (entry.subject_type === "feed_item") {
          const item = items.get(entry.subject_id);
          return item ? [{ item_id: attentionEntryKey(entry), title: item.title, caption: item.source_label || (tryUiText("inbox.ui.other-source") ?? "Other source"), at: entry.updated_at }] : [];
        }
        if (entry.subject_type === "source_fault") {
          const source = sources.get(entry.subject_id);
          return source ? [{ item_id: attentionEntryKey(entry), title: uiText.text("inbox.ui.source-source-needs-attention", { source: source.name }), caption: uiText.text("inbox.projection.source-needs-manual-recovery"), at: entry.updated_at }] : [];
        }
        return [];
      }), request, 100, caller);
    },
    read: async ({ item_id }, caller) => {
      const entry = ports.entry(item_id);
      if (entry.owner_plugin_uuid === FEED_PLUGIN_ID && entry.subject_type === "feed_item") return ports.readFeed(entry.subject_id, caller);
      if (entry.owner_plugin_uuid === FEED_PLUGIN_ID && entry.subject_type === "source_fault") {
        const source = (await briefsOf(ports, caller, [entry])).sources.get(entry.subject_id);
        if (!source) throw new ActionError("actions.missing", "Inbox entry source not found", { text_key: "inbox.ui.original-source-unavailable" });
        const detail = typeof entry.detail?.message === "string" ? entry.detail.message : "";
        return { title: uiText.text("inbox.ui.source-source-needs-attention", { source: source.name }), body: detail || uiText.text("inbox.ui.source-recovery", { source: source.name }), source: source.name };
      }
      throw new ActionError("actions.input_invalid", "Inbox entry has no body to hand off", { text_key: "inbox.error.no-handoff-content" });
    },
    receive: async (input, caller) => {
      // A Feed item handed on is taken as itself; other content becomes a Feed item first, so an entry always stands for one.
      const itemId = input.source_ref?.kind === "feed_item" ? input.source_ref.id : (await ports.receiveFeed(input, caller)).subject.id;
      const entry = await ports.admit(itemId, caller);
      return { subject: { kind: "inbox_entry", id: attentionEntryKey(entry) }, title: input.title };
    },
  }), bindSearchEntriesHandler(inboxSearchEntriesAction, async caller => {
    const entries = openEntries(ports), { items, sources } = await briefsOf(ports, caller, entries);
    return entries.map((entry): SearchEntry => {
      const item = entry.owner_plugin_uuid === FEED_PLUGIN_ID && entry.subject_type === "feed_item" ? items.get(entry.subject_id) : undefined;
      const source = entry.owner_plugin_uuid === FEED_PLUGIN_ID && entry.subject_type === "source_fault" ? sources.get(entry.subject_id) : undefined;
      const title = item?.title ?? (source ? uiText.text("inbox.ui.source-source-needs-attention", { source: source.name }) : typeof entry.detail?.title === "string" ? entry.detail.title : (tryUiText("inbox.search.item-title") ?? "Inbox item"));
      const reasonLabel = REASON_KEYS[entry.reason] ? (tryUiText(REASON_KEYS[entry.reason]!) ?? entry.reason) : entry.reason;
      const summary = searchText([reasonLabel, item?.source_label, item?.summary, typeof entry.detail?.message === "string" ? entry.detail.message : ""].filter(Boolean).join(" · "), 600);
      const key = attentionEntryKey(entry);
      return { subject: { kind: "inbox_entry", id: key }, revision: searchRevisionOf([String(entry.revision), entry.status, title, summary]), title, summary,
        updated_at: entry.updated_at, content: "summary", open: { surface: INBOX_PLUGIN_ID, id: key } };
    });
  }), bindActionHandler(inboxSubjectAction, async (input, caller) => {
    const entry = ports.entry(input.subject_id);
    if (entry.status !== "open" && entry.status !== "in_progress") throw new ActionError("actions.subject_unavailable", "Inbox entry was already handled", { text_key: "inbox.error.entry-handled" });
    if (!ports.readSubject) throw new ActionError("actions.service_unavailable", "Inbox subject reader is unavailable", { text_key: "common.error.unavailable" });
    const related = await ports.readSubject(inboxOrigin(entry), caller, entry.owner_plugin_uuid);
    const key = attentionEntryKey(entry), current = ports.entry(key);
    if (!sameInboxEntry(current, entry)) throw new ActionError("actions.subject_changed", "Inbox entry changed during the subject read", { text_key: "inbox.error.entry-changed" });
    return subjectContextPage({ subject: { kind: "inbox_entry", id: key }, revision: `${entry.revision}:${related.revision}`,
      title: related.title, content: related.content, truncated: related.truncated, open: { surface: INBOX_PLUGIN_ID, id: key }, ...(related.attached_to ? { attached_to: related.attached_to } : {}) }, input, caller);
  })];
}
