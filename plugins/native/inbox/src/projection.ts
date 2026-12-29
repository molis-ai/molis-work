import type { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { InboxStageData } from "./actions.js";
import { FEED_PLUGIN_ID, GOALS_PLUGIN_ID } from "./identity.js";
import type {
  AttentionEntryRecord,
  AttentionReason,
  AttentionStatus,
  AttentionSubjectType,
} from "@molis-ai/molis-work-contracts/modules/attention-resumption";
import { attentionEntryKey } from "@molis-ai/molis-work-contracts/platform/plugin-attention";
import type { JudgmentRecord } from "@molis-ai/molis-work-contracts/modules/functions";
import type { ActionSubject } from "@molis-ai/molis-work-contracts/platform/actions";

export const inboxOrigin = (entry: Pick<AttentionEntryRecord, "subject_type" | "subject_id"> & { object_kind?: string }): ActionSubject => ({
  kind: entry.object_kind ?? (entry.subject_type === "goal_decision" ? "goal" : entry.subject_type === "source_fault" ? "source" : entry.subject_type), id: entry.subject_id,
});

export type InboxUiFilter = "active" | "history";

export type InboxOpenTarget =
  | { readonly kind: "feed"; readonly item_id: string }
  | { readonly kind: "source"; readonly source_id: string }
  | { readonly kind: "original"; readonly surface: string; readonly id: string }
  | { readonly kind: "goal"; readonly href: string };

export interface InboxSubjectRef {
  readonly available: boolean;
  readonly title: string;
  readonly source_label: string;
  readonly summary?: string;
  readonly open: InboxOpenTarget | null;
}

/** A judgment as Inbox gives it: one of content that has changed since the model read it is kept and says so. */
export type InboxJudgment = JudgmentRecord & { readonly based_on_earlier_version?: true };

export interface InboxUiEntry extends InboxSubjectRef {
  readonly next_judgment?: InboxJudgment | null;
  /** Inbox's key for the entry (`attentionEntryKey`): what the page, its routes and links name it by. */
  readonly entry_key: string;
  readonly entry_id: string;
  readonly revision: number;
  readonly object_kind?: string;
  readonly subject_type: AttentionSubjectType;
  readonly subject_id: string;
  readonly reason: AttentionReason;
  readonly status: AttentionStatus;
  readonly kind_label: string;
  readonly reason_label: string;
  readonly relation_label: string;
  readonly next_action: string;
  readonly status_label: string;
  readonly updated_at: string;
  readonly attention_rank: number;
  readonly suggested_behavior_ids: readonly string[];
}

/** The views over the list (product-experience-polish §3.2): what is still to handle, what was handled, what was ignored, and all of it. */
export const INBOX_VIEWS = ["open", "done", "dismissed", "all"] as const;
export type InboxView = typeof INBOX_VIEWS[number];
/** A view's name is the status it shows, in the words the rows use for it. */
export const INBOX_VIEW_KEYS: Readonly<Record<InboxView, string>> = {
  open: "inbox.projection.open", done: "inbox.projection.completed", dismissed: "inbox.projection.ignored", all: "inbox.ui.view-all",
};

export function inInboxView(status: string | undefined, view: InboxView) {
  return view === "all" || (view === "open" ? isActiveInboxStatus(status) : status === view);
}

export function isActiveInboxStatus(status: string | undefined): boolean {
  return status === "open" || status === "in_progress";
}

export function isInboxFeedItem(entry: { readonly owner_plugin_uuid?: string; readonly subject_type: string }): boolean {
  return entry.owner_plugin_uuid === FEED_PLUGIN_ID && entry.subject_type === "feed_item";
}

export function isInboxSourceFault(entry: { readonly owner_plugin_uuid?: string; readonly subject_type: string }): boolean {
  return entry.owner_plugin_uuid === FEED_PLUGIN_ID && entry.subject_type === "source_fault";
}

export function sortWaitingEntries<T extends { readonly updated_at: string; readonly entry_id: string }>(entries: readonly T[]): T[] {
  return [...entries].sort((a, b) => b.updated_at.localeCompare(a.updated_at) || a.entry_id.localeCompare(b.entry_id));
}

export function inboxEntryTitle(entry: Pick<AttentionEntryRecord, "owner_plugin_uuid" | "subject_type">, title: string | null | undefined, text: typeof uiText.text): string {
  if (entry.owner_plugin_uuid === FEED_PLUGIN_ID) {
    if (entry.subject_type === "feed_item") return title || text("inbox.ui.original-feed-item-unavailable");
    if (entry.subject_type === "source_fault") return title != null ? text("inbox.ui.source-source-needs-attention", { source: title }) : text("inbox.ui.original-source-unavailable");
  }
  if (entry.owner_plugin_uuid === GOALS_PLUGIN_ID && entry.subject_type === "goal_decision") return title || text("inbox.ui.original-goal-unavailable");
  return title || text("inbox.ui.original-object-unavailable");
}

export function inboxReasonLabel(
  reason: AttentionReason,
  text: (value: string, values?: Record<string, string | number>) => string,
): string {
  const known: Readonly<Record<string, string>> = {
    manual: text("inbox.projection.added-manually"),
    source_rule: text("inbox.projection.matched-source-rule"),
    goal_decision: text("inbox.projection.molis-work-waiting-decision"),
    source_fault: text("inbox.projection.source-needs-manual-recovery"),
    artifact_out_failed: text("inbox.projection.artifact-capture-failed"),
  };
  // A reason is its owner's own word (`attention.subjects[].reasons`); one this list does not know still needs the person.
  return Object.hasOwn(known, reason) ? known[reason]! : text("inbox.projection.needs-you");
}

export function inboxStatusLabel(
  status: AttentionStatus,
  text: (value: string, values?: Record<string, string | number>) => string,
): string {
  return ({
    open: text("inbox.projection.open"),
    in_progress: text("inbox.projection.working"),
    done: text("inbox.projection.completed"),
    dismissed: text("inbox.projection.ignored"),
  } as const)[status];
}

export function inboxKindLabel(
  subjectType: AttentionSubjectType,
  reason: AttentionReason,
  text: (value: string, values?: Record<string, string | number>) => string,
): string {
  if (subjectType === "source_fault") return text("inbox.projection.inbox-source-issue");
  if (subjectType === "goal_decision") return text("inbox.projection.inbox-goal-decision");
  if (reason === "artifact_out_failed") return text("inbox.projection.inbox-artifact-capture-failed");
  if (reason === "manual") return text("inbox.projection.inbox-added-manually");
  return reason === "source_rule" ? text("inbox.projection.inbox-source-rule") : text("inbox.search.item-title");
}

/** A workflow hands content over as a manual entry; say so instead of claiming the person added it. */
export function fromWorkflow(entry: Pick<AttentionEntryRecord, "reason" | "detail">): boolean {
  return entry.reason === "manual" && entry.detail.added_by === "workflow";
}

export function inboxEntryReason(
  entry: AttentionEntryRecord,
  text: (value: string, values?: Record<string, string | number>) => string,
): string {
  return entry.reason === "source_rule" && typeof entry.detail.rule_name === "string"
    ? text(entry.detail.needs_review ? "inbox.projection.rule-rule-needs-human-review" : "inbox.projection.added-rule-rule", { rule: entry.detail.rule_name })
    : fromWorkflow(entry)
      ? text("inbox.projection.handed-over-workflow")
      : inboxReasonLabel(entry.reason, text);
}

export function inboxEntrySource(entry: Pick<AttentionEntryRecord, "owner_plugin_uuid" | "subject_type">, label: string | null | undefined, text: typeof uiText.text): string {
  if (isInboxFeedItem(entry) || isInboxSourceFault(entry)) return label || text("inbox.ui.other-source");
  return entry.owner_plugin_uuid === GOALS_PLUGIN_ID && entry.subject_type === "goal_decision" ? "Molis Work" : label || "Molis Work";
}

/** Both searches use the reading row's words. Leave summaries and hidden fields out. */
export function inboxSearchText(title?: string, reason?: string, source?: string): string {
  return [title, reason, source].join("\n").toLocaleLowerCase();
}

export type InboxEntryProjectionRecord = AttentionEntryRecord & {
  next_judgment?: InboxJudgment | null;
  suggested_behavior_ids?: readonly string[];
};

export function inboxAttentionRank(entry: Pick<AttentionEntryRecord, "status" | "subject_type" | "reason">): number {
  if (!isActiveInboxStatus(entry.status)) return 1;
  return entry.subject_type === "source_fault" || entry.subject_type === "goal_decision" || entry.reason === "artifact_out_failed" ? 3 : 2;
}

export function buildInboxUiEntries(
  records: readonly InboxEntryProjectionRecord[],
  resolve: (entry: AttentionEntryRecord) => InboxSubjectRef,
  text: (value: string, values?: Record<string, string | number>) => string,
): InboxUiEntry[] {
  return [...records]
    .map((entry) => {
      const subject = resolve(entry);
      return {
        entry_key: attentionEntryKey(entry),
        entry_id: entry.entry_id,
        revision: entry.revision,
        object_kind: inboxOrigin(entry).kind,
        subject_type: entry.subject_type,
        subject_id: entry.subject_id,
        reason: entry.reason,
        status: entry.status,
        kind_label: fromWorkflow(entry) ? text("inbox.projection.inbox-workflow") : inboxKindLabel(entry.subject_type, entry.reason, text),
        title: subject.title,
        source_label: subject.source_label,
        summary: subject.summary,
        available: subject.available,
        open: subject.open,
        reason_label: inboxEntryReason(entry, text),
        relation_label: subject.source_label,
        next_action: nextAction(entry, subject.open, text),
        status_label: inboxStatusLabel(entry.status, text),
        updated_at: entry.updated_at,
        attention_rank: inboxAttentionRank(entry),
        suggested_behavior_ids: [...(entry.suggested_behavior_ids ?? [])],
        next_judgment: entry.next_judgment,
      };
    })
    .sort(compareInboxRows);
}

export function compareInboxRows(left: Pick<InboxUiEntry, "attention_rank" | "updated_at" | "entry_key">, right: Pick<InboxUiEntry, "attention_rank" | "updated_at" | "entry_key">): number {
  return right.attention_rank - left.attention_rank || right.updated_at.localeCompare(left.updated_at) || left.entry_key.localeCompare(right.entry_key);
}

function nextAction(
  entry: AttentionEntryRecord,
  open: InboxOpenTarget | null,
  text: (value: string, values?: Record<string, string | number>) => string,
): string {
  if (!isActiveInboxStatus(entry.status)) return text("inbox.projection.can-reopen-original-object-remains");
  if (!open) return text("inbox.projection.unavailable-item");
  if (open.kind === "original") return text("inbox.projection.handle-item");
  if (open.kind === "source") {
    return typeof entry.detail.user_action === "string" && entry.detail.user_action.trim()
      ? entry.detail.user_action
      : text("inbox.projection.check-source-configuration-authorization-pull-scope-then-sync");
  }
  if (open.kind === "goal") {
    return text("inbox.projection.finish-decision-goals-inbox-does-not-embed-form");
  }
  if (entry.reason === "artifact_out_failed") {
    return text("inbox.projection.artifact-capture-failed-original-message-stays-feed-retry");
  }
  return text("inbox.projection.open-handle-original-message-complete-ignore-attention-reference");
}

export function inboxStageEntries(data: InboxStageData, routePrefix: string, text: typeof uiText.text): InboxUiEntry[] {
  const { entries, subjects, judgments } = data;
  const byEntry = new Map(judgments.map(record => [record.subject.id, record]));
  const names = new Map(subjects.map(subject => [subject.entry_key, subject]));
  return buildInboxUiEntries(entries.map(entry => {
      const current = byEntry.get(entry.entry_key) ?? null;
      return { ...entry, next_judgment: current, suggested_behavior_ids: current?.outcome === "ok" ? current.suggested_behavior_ids : [] };
    }), entry => {
      const subject = names.get(attentionEntryKey(entry)), available = subject?.title != null;
      const title = inboxEntryTitle(entry, subject?.title, text);
      const source_label = inboxEntrySource(entry, subject?.source_label, text);
      if (isInboxFeedItem(entry)) return { available, title, summary: subject?.summary,
        source_label, open: available ? { kind: "feed", item_id: entry.subject_id } : null };
      if (isInboxSourceFault(entry)) return { available, title,
        source_label, open: available ? { kind: "source", source_id: entry.subject_id } : null };
      if (entry.owner_plugin_uuid !== GOALS_PLUGIN_ID || entry.subject_type !== "goal_decision") {
        return { available, title, source_label,
          open: available && subject?.open ? { kind: "original", surface: subject.open.surface, id: subject.open.id } : null };
      }
      return { available, title, source_label,
        open: available ? { kind: "goal", href: `${routePrefix}/goals/${encodeURIComponent(entry.subject_id)}` } : null };
    }, text);
}
