import type {
  AttentionEntryRecord, AttentionStatus, AttentionSubjectType, CreateAttentionEntryInput,
} from "@molis-ai/molis-work-contracts/modules/attention-resumption";
import type { FeedAttentionReason } from "../../contract/feed.js";
import type { ContextEdge, ContextEdgeInput, ContextEdgeQuery } from "@molis-ai/molis-work-contracts/modules/context-ledger";

/**
 * The Inbox entries Feed writes and reads about its own subjects (`feed_item`, `source_fault`). Every one of them is Feed's own: the
 * port names no owner, and whatever serves it (the host's Attention Module in a fixture, `services.attention` in the platform) reads and
 * writes only Feed's entries.
 */
export interface FeedAttentionPort {
  readonly query: {
    list(projectId: string): AttentionEntryRecord[];
    get(projectId: string, entryId: string): AttentionEntryRecord;
    findForSubject(projectId: string, subjectType: AttentionSubjectType, subjectId: string): AttentionEntryRecord[];
    /**
     * The subject's entries as the person sees them: what they did in the Inbox (done, in progress) laid over Feed's own rows, the
     * platform's merged read. It reads what is committed, so it is read before the current write touches those entries.
     */
    seenForSubject(projectId: string, subjectType: AttentionSubjectType, subjectId: string): AttentionEntryRecord[];
  };
  readonly commands: {
    create(input: Omit<CreateAttentionEntryInput, "owner_plugin_uuid">): { entry: AttentionEntryRecord; created: boolean };
    setStatus(projectId: string, entryId: string, status: AttentionStatus): AttentionEntryRecord;
    deleteSubject(projectId: string, subjectType: AttentionSubjectType, subjectId: string): number;
    /** An entry about one of Feed's own items, for one of the reasons Feed declares for items it puts in the Inbox itself. */
    ensureFeedItem(projectId: string, itemId: string, reason: FeedAttentionReason, detail?: Record<string, unknown>): { entry: AttentionEntryRecord; created: boolean };
  };
}

/**
 * One Inbox entry that ignoring an item closed (`feed_items.ignored_attention_json`): which entry, why it was there, the status it had and its
 * detail, so undoing the ignoring opens that entry again as it was (or, where it is gone, one for the same reason and detail).
 */
export interface FeedIgnoredAttention {
  entry_id: string;
  reason: AttentionEntryRecord["reason"];
  status: "open" | "in_progress";
  detail: Record<string, unknown>;
}

/** The project journal's record of an item change; the journal keeps its own event names. */
export interface FeedJournalEvent {
  project_id: string;
  item_id: string;
  type: string;
  reason: string;
  payload: Record<string, unknown>;
  at: string;
}

/**
 * Feed's edges in the project's Context Ledger (`feed.goal`: an item and the Goal made from it). The ledger the host builds takes an actor and a
 * scope with every call and the platform's takes both from the call it runs in, so the port names only the project.
 */
export interface FeedLedgerPort {
  get(projectId: string, key: string): ContextEdge | null;
  list(projectId: string, query?: ContextEdgeQuery): ContextEdge[];
  put(projectId: string, input: ContextEdgeInput): ContextEdge;
  remove(projectId: string, key: string, cause: string, recordedAt?: string): ContextEdge | null;
}

export interface FeedModuleOptions {
  ledger: FeedLedgerPort;
  now?: () => Date;
  eventSink?: (event: FeedJournalEvent) => void;
}
