import type { FeedJudgmentPorts } from "./waiting-judgments.js";
import type { FeedSql } from "./store/sql.js";
import { ActionError, type ActionErrorKind, isActionErrorKind, platformErrorKind } from "@molis-ai/molis-work-contracts/platform/actions";
import type { IntegrationProviderFailure, PluginInvalidateTarget } from "@molis-ai/molis-work-contracts/platform/plugin";
import { attentionErrors, type AttentionApi } from "@molis-ai/molis-work-contracts/modules/attention-resumption";
import type { ActionSubject } from "@molis-ai/molis-work-contracts/platform/actions";
import { isDeepStrictEqual } from "node:util";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { InvalidateTopic } from "@molis-ai/molis-work-contracts/platform/refresh";
import { FEED_PLUGIN_ID, HAND_IN_SOURCES, isHandInSource } from "./constants.js";
import { feedErrors, type FeedItemRecord as ModuleFeedItemRecord } from "./contract/feed.js";
import type { ListenerCheckpoint, ListenerRunRecord } from "./contract/signals.js";
import { pullSchedule } from "./source-plan.js";
import { sourceDeletedAt, type SourceRecord, type SourcesApi } from "./contract/sources.js";
import type { SignalCommands } from "./contract/signals.js";
import type { FeedApi } from "./contract/feed.js";
import type { FeedOutRuleStore } from "./out-rules.js";
import type { FeedItemRecord, FeedOutRuleRecord, FeedSourceRunRecord, InboxEntryRecord, SourceHistoryDecision } from "./projection.js";
import type { FeedSourceHistory } from "./source-history.js";
import type { FeedAttentionPort } from "./store/items-model.js";

/** `became`: that the object is gone, or that only something kept beside it moved on; left out, it changed (`PluginInvalidateTarget.objects`). */
export type FeedChange = (kind: string, id: string, topics: readonly InvalidateTopic[], became?: PluginInvalidateTarget["objects"]) => void;

/** Owned by one transaction, including when several pulls are waiting concurrently. */
export function createFeedChanges() {
  const subjects = new Map<string, ActionSubject>(), states = new Map<string, PluginInvalidateTarget["objects"]>();
  const topics = new Map<InvalidateTopic, Set<string>>();
  const add: FeedChange = (kind, id, list, became) => {
    const key = JSON.stringify([kind, id]);
    // Of what one commit did to an object the most counts: gone, else changed, else only what is kept beside it.
    if (!states.has(key) || became === "gone" || became === undefined && states.get(key) === "same") states.set(key, became);
    subjects.set(key, { kind, id });
    for (const topic of list) {
      let keys = topics.get(topic);
      if (!keys) topics.set(topic, keys = new Set());
      keys.add(key);
    }
  };
  return {
    add,
    targets(): PluginInvalidateTarget[] {
      const groups = new Map<string, { topics: InvalidateTopic[]; subjects: ActionSubject[]; objects?: PluginInvalidateTarget["objects"] }>();
      for (const [topic, all] of topics) for (const objects of [undefined, "same", "gone"] as const) {
        const sorted = [...all].filter(id => states.get(id) === objects).sort(), key = JSON.stringify([objects, sorted]);
        if (!sorted.length) continue;
        const group = groups.get(key);
        if (group) group.topics.push(topic);
        else groups.set(key, { topics: [topic], subjects: sorted.map(id => subjects.get(id)!), ...(objects ? { objects } : {}) });
      }
      return [...groups.values()];
    },
  };
}
export type FeedChanges = ReturnType<typeof createFeedChanges>;

const scheduledNextPull = (source?: SourceRecord): string | null => source ? pullSchedule(source)?.next_pull_at ?? null : null;

/** What a saved source became for whoever waits for it: when it was last fetched, how that went and when it is next are no change of it. New items are, and say so themselves. */
export function sourceBecame(previous: SourceRecord | undefined, source: SourceRecord): PluginInvalidateTarget["objects"] {
  if (sourceDeletedAt(source)) return previous && sourceDeletedAt(previous) ? "same" : "gone";
  const set = (row: SourceRecord) => ({ name: row.name, description: row.description, enabled: row.enabled, config: row.config, connection: row.connection_ref, account: row.account_label,
    pull: row.schedule.mode === "interval" ? [row.schedule.enabled, row.schedule.interval_minutes] : null });
  return previous && isDeepStrictEqual(set(previous), set(source)) ? "same" : undefined;
}

export function sourceTopics(previous: SourceRecord | undefined, source: SourceRecord): InvalidateTopic[] {
  const topics: InvalidateTopic[] = ["self"];
  const visible = !sourceDeletedAt(source), wasVisible = !!previous && !sourceDeletedAt(previous);
  const changedLabel = previous?.name !== source.name, changedStatus = previous?.status !== source.status;
  if (!isHandInSource(source.source_id) && (wasVisible !== visible || visible && (changedLabel || changedStatus ||
    previous?.updated_at !== source.updated_at || previous?.description !== source.description))) topics.push("search");
  const due = scheduledNextPull(source), wasDue = scheduledNextPull(previous);
  if (due !== wasDue || (due && changedLabel)) topics.push("overview");
  const fault = (row?: SourceRecord) => row && !sourceDeletedAt(row) && (row.status === "disconnected" || row.status === "error"
    || row.last_error_code === "feed.auth_required" || (row.last_outcome === "failed" && !!row.last_error_code));
  if (fault(previous) || fault(source)) topics.push("mainline");
  if (wasVisible !== visible || changedLabel || changedStatus || fault(previous) || fault(source)) topics.push("home");
  return topics;
}

export interface FeedApplicationPorts extends FeedJudgmentPorts {
  readonly projectId: string;
  /** Where the judgments still to come are kept. */
  readonly sql: FeedSql;
  readonly changed?: FeedChange;
  readonly historyReads: {
    refs(sourceId: string, after: string, keptOnly?: boolean): string[];
    interrupted(sourceId: string): string[];
    clearInterrupted(sourceId: string): void;
    projectRefs(afterSourceId: string, afterRef: string): ReadonlyArray<{ readonly source_id: string; readonly ref: string }>;
  };
  readonly sources: SourcesApi;
  readonly signals: Pick<SignalCommands, "deleteBySource">;
  readonly attention: FeedAttentionPort;
  readonly feed: FeedApi;
  readonly outRules?: FeedOutRuleStore;
  readonly deferCapture: (item: FeedItemRecord, matched: readonly FeedOutRuleRecord[]) => void;
  readonly history?: FeedSourceHistory;
  subscribeInboxCreated(listener: (entry: { project_id: string; owner_plugin_uuid: string; entry_id: string }) => void): void;
  readonly listener: {
    listRuns(projectId: string, page?: { source_id?: string; after_id?: string; cursor?: string | null; limit: number; summaries?: boolean }): ListenerRunRecord[];
    getRunByOperationId(projectId: string, operationId: string): ListenerRunRecord | null;
    saveRun(run: ListenerRunRecord): ListenerRunRecord;
    recoverInterruptedRuns(before: string): number;
    /** How many messages of each source are set aside. */
    countSetAside(): Record<string, number>;
    checkpoint(projectId: string, sourceId: string, at: string): ListenerCheckpoint;
    writeCursor(projectId: string, sourceId: string, cursor: unknown, at: string): void;
    deleteSourceState(sourceId: string): void;
  };
  transaction<T>(operation: () => T): T;
  appendEvent(projectId: string, objectType: string, objectId: string, type: string,
    reason: string, payload: Record<string, unknown>, at: string): void;
}

/** What a place for things handed in is called, in the reader's language; undefined for a source someone follows. */
export function handInName(sourceId: string | null | undefined): string | undefined {
  const { workflow, other } = HAND_IN_SOURCES;
  return sourceId === workflow.id ? tryUiText(workflow.nameKey) ?? workflow.name : sourceId === other.id ? tryUiText(other.nameKey) ?? other.name : undefined;
}

/** A Feed item as the plugin shows it: the module record without its signal fields, typed as a Feed item. */
export function feedItemRecord(item: ModuleFeedItemRecord): FeedItemRecord {
  return {
    project_id: item.project_id,
    item_id: item.item_id,
    source_id: item.source_id,
    item_type: "feed",
    kind: item.kind,
    title: item.title,
    summary: item.summary,
    body: item.body,
    source_kind: item.source_kind,
    source_label: handInName(item.source_id) ?? item.source_label,
    provider: item.provider,
    external_id: item.external_id,
    url: item.url,
    origin_status: item.origin_status,
    priority: item.priority,
    tags: [...item.tags],
    author: item.author,
    disposition: item.disposition,
    linked_goal_id: item.linked_goal_id,
    read_at: item.read_at,
    revision: item.revision,
    source_created_at: item.source_created_at,
    source_updated_at: item.source_updated_at,
    imported_at: item.imported_at,
    updated_at: item.updated_at,
    body_omitted: item.body_omitted,
    attachments: item.attachments,
    materials: item.materials,
  };
}

/** A source run with the connector's receipt under the name the Feed UI reads. */
export function sourceRunRecord(run: ListenerRunRecord): FeedSourceRunRecord {
  return {
    project_id: run.project_id,
    run_id: run.run_id,
    operation_id: run.operation_id,
    source_id: run.source_id,
    phase: run.phase,
    outcome: run.outcome,
    empty: run.empty,
    error_code: run.error_code,
    receipt: run.connector_receipt,
    created_count: run.created_count,
    deduped_count: run.deduped_count,
    recovery_count: run.recovery_count,
    started_at: run.started_at,
    completed_at: run.completed_at,
    updated_at: run.updated_at,
  };
}

/** An Attention module refusal reaches callers as a declared Feed failure. */
export function callAttention<T>(operation: () => T): T {
  try {
    return operation();
  } catch (error) {
    if (error instanceof ActionError && error.code.startsWith("attention.") && Object.hasOwn(attentionErrors, error.code.slice("attention.".length))) {
      throw error.code === "attention.entry_not_found" ? feedErrors.entry_not_found("Inbox entry not found", { key: "feed.error.entry-not-found" })
        : error.code === "attention.revision_conflict" ? feedErrors.revision_conflict("Attention entry revision changed", { key: "common.error.conflict" })
          : feedErrors.invalid_transition(`Attention rejected the update (${error.code})`, { key: "common.error.invalid" });
    }
    throw error;
  }
}

export function assertSourceHistoryDecision(value: unknown): asserts value is SourceHistoryDecision {
  if (value !== "retain_history" && value !== "delete_local_history") {
    throw feedErrors.contract_source_history_decision_required("Missing source history decision at deletion", { key: "common.error.internal" });
  }
}

export type FeedPublicErrorCategory =
  | "auth"
  | "configuration"
  | "network"
  | "provider"
  | "rate_limit"
  | "stale_cursor"
  | "conflict"
  | "not_found"
  | "invalid_state"
  | "interrupted"
  | "unknown";

export interface FeedPublicError {
  code: string;
  category: FeedPublicErrorCategory;
  retryable: boolean;
  user_action: "reconnect" | "fix_configuration" | "retry" | "refresh" | "resume" | "contact_support";
}

const PERSON_STEP: Readonly<Record<FeedPublicErrorCategory, Pick<FeedPublicError, "retryable" | "user_action">>> = {
  auth: { retryable: false, user_action: "reconnect" },
  configuration: { retryable: false, user_action: "fix_configuration" },
  network: { retryable: true, user_action: "retry" },
  provider: { retryable: true, user_action: "retry" },
  rate_limit: { retryable: true, user_action: "retry" },
  stale_cursor: { retryable: false, user_action: "refresh" },
  conflict: { retryable: false, user_action: "refresh" },
  not_found: { retryable: false, user_action: "refresh" },
  invalid_state: { retryable: false, user_action: "resume" },
  interrupted: { retryable: true, user_action: "retry" },
  unknown: { retryable: false, user_action: "contact_support" },
};
/** What a provider said of a failed pull. A run and a source keep it as `connector.<failure>`, without the error it came in. */
const PROVIDER_FAILURES: Readonly<Record<IntegrationProviderFailure, FeedPublicErrorCategory>> = {
  needs_auth: "auth", configuration: "configuration", network: "network", provider: "provider", rate_limited: "rate_limit", stale_history: "stale_cursor",
};
/** Feed's own refusals that ask something else of the person than their kind does. */
const SOURCE_REFUSALS: Readonly<Record<string, FeedPublicErrorCategory>> = {
  "feed.connector_needs_auth": "auth", "feed.source_connection_changed": "auth", "feed.source_changed": "conflict", "feed.source_idempotency_conflict": "conflict",
  "feed.source_paused": "invalid_state", "feed.source_sync_interrupted": "interrupted", "feed.connector_failed": "provider",
};
/** Every other failure, by the kind its owner declared; the words in a code are the owner's and say nothing here. */
const KINDS: Readonly<Record<ActionErrorKind, FeedPublicErrorCategory>> = {
  invalid: "configuration", too_large: "configuration", forbidden: "auth", not_found: "not_found", conflict: "conflict", rate_limited: "rate_limit",
  cancelled: "interrupted", timeout: "network", unavailable: "network", upstream: "provider", internal: "unknown",
};
const PROVIDER_PREFIX = "connector.";

function categoryOf(code: string, kind: ActionErrorKind | undefined): FeedPublicErrorCategory {
  const failure = code.startsWith(PROVIDER_PREFIX) ? code.slice(PROVIDER_PREFIX.length) : "";
  if (Object.hasOwn(PROVIDER_FAILURES, failure)) return PROVIDER_FAILURES[failure as IntegrationProviderFailure];
  if (Object.hasOwn(SOURCE_REFUSALS, code)) return SOURCE_REFUSALS[code]!;
  return kind ? KINDS[kind] : "unknown";
}

export function toFeedPublicError(error: unknown): FeedPublicError {
  const value = error && typeof error === "object" ? error as { code?: unknown; kind?: unknown; details?: unknown } : {};
  const reported = value.details && typeof value.details === "object" ? (value.details as { error_code?: unknown }).error_code : undefined;
  const code = typeof reported === "string" && reported ? reported : typeof value.code === "string" && value.code ? value.code : "feed.unknown";
  // The kind is the thrown error's own: a code it only reports is another failure's.
  const category = categoryOf(code, code === value.code && isActionErrorKind(value.kind) ? value.kind : platformErrorKind(code));
  return { code, category, ...PERSON_STEP[category] };
}

/** Feed's port over the host's Attention Module (used by fixtures where no platform serves Feed). */
export function feedOwnedAttention(attention: AttentionApi): FeedAttentionPort {
  const own = (projectId: string) => attention.query.list(projectId).filter(entry => entry.owner_plugin_uuid === FEED_PLUGIN_ID);
  return {
    query: {
      list: own,
      get: (projectId, entryId) => attention.query.get(projectId, entryId),
      findForSubject: (projectId, subjectType, subjectId) => attention.query.findForSubject(projectId, subjectType, subjectId, FEED_PLUGIN_ID),
      seenForSubject: (projectId, subjectType, subjectId) => attention.query.findForSubject(projectId, subjectType, subjectId, FEED_PLUGIN_ID),
    },
    commands: {
      create: input => attention.commands.create({ ...input, owner_plugin_uuid: FEED_PLUGIN_ID }),
      ensureFeedItem: (projectId, itemId, reason, detail) => attention.commands.create({
        project_id: projectId, owner_plugin_uuid: FEED_PLUGIN_ID, subject_type: "feed_item", subject_id: itemId, reason, detail,
      }),
      setStatus: (projectId, entryId, status) => attention.commands.setStatus(projectId, entryId, status),
      deleteSubject: (projectId, subjectType, subjectId) => attention.commands.deleteSubject(projectId, subjectType, subjectId, FEED_PLUGIN_ID),
    },
  };
}

/** An ignored item comes back through restore, never by being admitted, reopened or reported on in the Inbox. */
export const isIgnored = (item: Pick<FeedItemRecord, "disposition">): boolean => item.disposition === "archived";

/** The item's entry, open: a new one, or the one already there reopened when it was done or dismissed. */
export function admitToInbox(
  feed: {
    ensureInboxEntryForFeedItem(projectId: string, itemId: string, reason: "manual" | "source_rule", detail?: Record<string, unknown>): { entry: InboxEntryRecord; created: boolean };
    setInboxEntryStatus(projectId: string, entryId: string, status: InboxEntryRecord["status"]): InboxEntryRecord;
  },
  projectId: string,
  itemId: string,
  audience: import("@molis-ai/molis-work-contracts/platform/actions").ActionAudience,
): { entry: InboxEntryRecord; created: boolean } {
  const stored = feed.ensureInboxEntryForFeedItem(projectId, itemId, "manual", { added_by: audience === "user" ? "web_user" : audience });
  if (stored.entry.status !== "done" && stored.entry.status !== "dismissed") return stored;
  return { entry: feed.setInboxEntryStatus(projectId, stored.entry.entry_id, "open"), created: stored.created };
}
