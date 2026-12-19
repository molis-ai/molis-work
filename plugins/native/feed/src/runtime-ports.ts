import { randomUUID } from "node:crypto";
import type { FeedChange } from "./refresh.js";
import type { ContextEdge, ContextEdgeQuery, ObjectRef } from "@molis-ai/molis-work-contracts/modules/context-ledger";
import { attentionErrors, type AttentionEntryRecord, type AttentionSubjectType } from "@molis-ai/molis-work-contracts/modules/attention-resumption";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import {
  ATTENTION_ENTRIES_TABLE,
  type PluginArtifactClient, type PluginArtifactWriter, type PluginAttentionClient, type PluginAttentionEntryInput,
  type PluginContextLedgerClient, type PluginContextLedgerWriter, type PluginDatabase, type PluginDatabaseTransaction,
} from "@molis-ai/molis-work-contracts/platform/plugin";
import { assertAttentionEntryInput, attentionEntries } from "@molis-ai/molis-work-plugin-sdk";
import type { FeedAssemblyPorts } from "./application-assembly.js";
import { FEED_PLUGIN_ID } from "./identity.js";
import { feedManifest } from "./manifest.js";
import type { FeedItemRecord, FeedOutRuleRecord } from "./projection.js";
import { fromPluginReader, fromPluginTransaction, type FeedAttentionPort, type FeedLedgerPort, type FeedSql } from "./store/index.js";

/** One item and its matched capture rules queued during a WAL commit for post-commit artifact registration (`113-4`). */
export interface PendingFeedCapture {
  readonly item: FeedItemRecord;
  readonly matched: readonly FeedOutRuleRecord[];
}

/** What the platform gives a Feed installation for one partition: its own WAL library, merged Attention, Context Ledger and 成果库. */
export interface FeedRuntimeServices {
  readonly projectId: string;
  readonly database: PluginDatabase;
  readonly attention: PluginAttentionClient;
  readonly contextLedger: PluginContextLedgerClient;
  readonly artifacts: PluginArtifactClient;
}

/** The ports `assembleFeedApplication` takes, over the platform's services, and the one way to write through them. */
export interface FeedRuntimePorts extends Pick<FeedAssemblyPorts, "sql" | "attention" | "ledger" | "deferCapture" | "appendEvent" | "subscribeInboxCreated"> {
  /**
   * Runs `body` with every port bound to the plugin's current write transaction, so rows, Attention entries (`molis_attention_entries`),
   * ledger edges (`context_edges`), overview rows (`overview_rows`), and journal events commit together in Feed's own WAL DB.
   * Artifact capture rules matched during `body` are returned in `pendingCaptures` to be pinned after commit (`113-4`).
   */
  within<T>(transaction: PluginDatabaseTransaction, actorId: string, body: () => T, changed?: FeedChange, captures?: PendingFeedCapture[]): T;
  /**
   * Rebuild Feed's `overview_rows` at the end of a transaction that changed its projection. Set after the application is assembled.
   */
  summarizeWith(summarize: (transaction: PluginDatabaseTransaction) => void): void;
  /** Adapts the public `PluginArtifactClient` (`head` + `readOwn` + `publish`) for post-commit artifact capture (`113-4`). */
  artifactWriter(): PluginArtifactWriter;
}

interface Bound {
  readonly transaction: PluginDatabaseTransaction;
  readonly sql: FeedSql;
  readonly actorId: string;
  readonly changed: FeedChange;
  readonly captures: PendingFeedCapture[];
  /** Transaction-local contextLedger writes so reads inside the same WAL transaction see uncommitted edges (113-4). */
  readonly ledgerOverlay: Map<string, ContextEdge | null>;
}

function refMatches(edgeRef: ObjectRef, filter: ObjectRef): boolean {
  if (edgeRef.module !== filter.module || edgeRef.id !== filter.id) return false;
  if (filter.object_type !== undefined && edgeRef.object_type !== filter.object_type) return false;
  if (filter.plugin_id !== undefined && edgeRef.plugin_id !== filter.plugin_id) return false;
  return true;
}

function edgeMatchesQuery(edge: ContextEdge, query?: ContextEdgeQuery): boolean {
  if (!query?.include_removed && edge.state !== "active") return false;
  if (query?.keys !== undefined && !query.keys.includes(edge.key)) return false;
  if (query?.type !== undefined && edge.type !== query.type) return false;
  if (query?.source !== undefined && !refMatches(edge.source, query.source)) return false;
  if (query?.target !== undefined && !refMatches(edge.target, query.target)) return false;
  return true;
}

const notBound = (): never => { throw new ActionError("actions.execution_failed", "Feed wrote outside a write transaction", { text_key: "common.error.internal" }); };

function mapOwnedAttentionRow(projectId: string, row: Record<string, unknown>): AttentionEntryRecord {
  return {
    entry_id: String(row.entry_id),
    project_id: projectId,
    owner_plugin_uuid: FEED_PLUGIN_ID,
    subject_type: String(row.subject_type) as AttentionEntryRecord["subject_type"],
    subject_id: String(row.subject_id),
    status: String(row.status) as AttentionEntryRecord["status"],
    reason: String(row.reason) as AttentionEntryRecord["reason"],
    detail: JSON.parse(String(row.detail_json)) as Record<string, unknown>,
    revision: Number(row.revision),
    incarnation: String(row.incarnation),
    created_at: String(row.created_at),
    updated_at: String(row.updated_at),
    completed_at: row.completed_at == null ? null : String(row.completed_at),
  };
}

/**
 * Feed's ports over `services.database` (own WAL partition library), `services.attention`, `services.contextLedger` and `services.artifacts`.
 */
export function createFeedRuntimePorts(services: FeedRuntimeServices): FeedRuntimePorts {
  const reader = fromPluginReader(services.database);
  let bound: Bound | null = null;
  let inboxCreated: (entry: { project_id: string; owner_plugin_uuid: string; entry_id: string }) => void = () => {};
  let summarize: ((transaction: PluginDatabaseTransaction) => void) | undefined;
  const current = (): FeedSql => bound?.sql ?? reader;
  const writing = (): Bound => bound ?? notBound();
  const inProject = (projectId: string): void => {
    if (projectId !== services.projectId) throw new ActionError("actions.forbidden", "Feed call belongs to another project", { text_key: "common.error.forbidden" });
  };
  const subject = (type: AttentionSubjectType, id: string) => ({ owner_plugin_uuid: FEED_PLUGIN_ID, subject_type: type, subject_id: id });
  const toRecord = (entry: Omit<AttentionEntryRecord, "project_id" | "owner_plugin_uuid">): AttentionEntryRecord => ({
    ...entry, project_id: services.projectId, owner_plugin_uuid: FEED_PLUGIN_ID,
  });
  const ownWriter = () => attentionEntries(writing().transaction, feedManifest.attention);
  /** Feed's own entries, read from the active WAL tx when writing or through `services.attention` (merged with dispositions) when reading. */
  const ownEntries = (): AttentionEntryRecord[] => {
    if (bound) {
      return (bound.transaction.all(`SELECT * FROM ${ATTENTION_ENTRIES_TABLE} ORDER BY updated_at DESC, entry_id`) as Array<Record<string, unknown>>)
        .map(row => mapOwnedAttentionRow(services.projectId, row));
    }
    const entries: AttentionEntryRecord[] = [];
    let cursor: string | undefined;
    do {
      const page = services.attention.list(cursor === undefined ? undefined : { cursor });
      entries.push(...page.items.filter(entry => entry.owner_plugin_uuid === FEED_PLUGIN_ID));
      cursor = page.next_cursor ?? undefined;
    } while (cursor !== undefined);
    return entries;
  };
  const getOwnEntry = (entryId: string): AttentionEntryRecord => {
    if (bound) {
      const row = bound.transaction.get(`SELECT * FROM ${ATTENTION_ENTRIES_TABLE} WHERE entry_id = ?`, [entryId]) as Record<string, unknown> | null | undefined;
      if (!row) throw attentionErrors.entry_not_found("Inbox entry not found", { key: "feed.error.entry-not-found" });
      return mapOwnedAttentionRow(services.projectId, row);
    }
    return services.attention.get({ owner_plugin_uuid: FEED_PLUGIN_ID, entry_id: entryId });
  };
  const findOwnSubject = (type: AttentionSubjectType, id: string): AttentionEntryRecord[] => {
    if (bound) {
      return (bound.transaction.all(`SELECT * FROM ${ATTENTION_ENTRIES_TABLE} WHERE subject_type = ? AND subject_id = ? ORDER BY updated_at DESC, entry_id`, [type, id]) as Array<Record<string, unknown>>)
        .map(row => mapOwnedAttentionRow(services.projectId, row));
    }
    return services.attention.findForSubject(subject(type, id));
  };
  const writeLedger = <T>(write: (writer: PluginContextLedgerWriter) => T): T => services.contextLedger.join(writing().transaction, write);
  const created = <T extends { entry: { entry_id: string }; created: boolean }>(result: T): T => {
    if (result.created) inboxCreated({ project_id: services.projectId, owner_plugin_uuid: FEED_PLUGIN_ID, entry_id: result.entry.entry_id });
    return result;
  };
  const attentionChanged = (type: AttentionSubjectType, id: string) => writing().changed(type === "source_fault" ? "source" : "feed_item", id, ["self", "mainline"]);
  const createEntry = (input: PluginAttentionEntryInput) => {
    const raw = ownWriter().create(input);
    const result = created({ entry: toRecord(raw.entry), created: raw.created });
    if (result.created) attentionChanged(input.subject_type, input.subject_id);
    return result;
  };

  const sql: FeedSql = {
    changed: (kind, id, topics) => writing().changed(kind, id, topics),
    get: (statement, ...params) => current().get(statement, ...params),
    all: (statement, ...params) => current().all(statement, ...params),
    run: (statement, ...params) => current().run(statement, ...params),
    transaction: operation => current().transaction(operation),
  };
  const attention: FeedAttentionPort = {
    query: {
      list: projectId => (inProject(projectId), ownEntries()),
      get: (projectId, entryId) => (inProject(projectId), getOwnEntry(entryId)),
      findForSubject: (projectId, type, id) => (inProject(projectId), findOwnSubject(type, id)),
      seenForSubject: (projectId, type, id) => (inProject(projectId), services.attention.findForSubject(subject(type, id))),
    },
    commands: {
      create: input => {
        // Feed names the project, never an owner: the row lives in Feed's own partition library, and an input naming an owner is refused (ATTN-OWNER-02).
        const { project_id: projectId, ...entry } = input;
        inProject(projectId);
        assertAttentionEntryInput(entry);
        return createEntry({ subject_type: input.subject_type, subject_id: input.subject_id, reason: input.reason,
          ...input.detail === undefined ? {} : { detail: input.detail }, ...input.entry_id === undefined ? {} : { entry_id: input.entry_id },
          ...input.at === undefined ? {} : { at: input.at } });
      },
      ensureFeedItem: (projectId, itemId, reason, detail) => (inProject(projectId),
        createEntry({ subject_type: "feed_item", subject_id: itemId, reason, ...detail === undefined ? {} : { detail } })),
      setStatus: (projectId, entryId, status) => {
        inProject(projectId);
        const previous = getOwnEntry(entryId);
        const entry = toRecord(ownWriter().setStatus(entryId, status));
        if (previous.revision !== entry.revision) writing().changed(entry.subject_type === "source_fault" ? "source" : "feed_item", entry.subject_id, ["self"]);
        return entry;
      },
      deleteSubject: (projectId, type, id) => {
        inProject(projectId);
        const count = ownWriter().deleteSubject(type, id);
        if (count) attentionChanged(type, id);
        return count;
      },
    },
  };
  const ledger: FeedLedgerPort = {
    get: (projectId, key) => {
      inProject(projectId);
      const base = services.contextLedger.get(key);
      if (bound?.ledgerOverlay.has(key)) {
        const staged = bound.ledgerOverlay.get(key);
        return staged?.state === "active" ? staged : null;
      }
      return base;
    },
    list: (projectId, query) => {
      inProject(projectId);
      const base = services.contextLedger.list(query);
      if (!bound || bound.ledgerOverlay.size === 0) return base;
      const merged = new Map(base.map(edge => [edge.key, edge]));
      for (const [key, staged] of bound.ledgerOverlay) {
        if (staged && edgeMatchesQuery(staged, query)) merged.set(key, staged);
        else merged.delete(key);
      }
      return [...merged.values()];
    },
    put: (projectId, input) => {
      inProject(projectId);
      const edge = writeLedger(writer => writer.put(input));
      writing().ledgerOverlay.set(edge.key, edge);
      return edge;
    },
    remove: (projectId, key, cause, recordedAt) => {
      inProject(projectId);
      const removed = writeLedger(writer => writer.remove(key, cause, recordedAt));
      writing().ledgerOverlay.set(key, removed);
      return removed;
    },
  };
  return {
    sql, ledger,
    deferCapture: (item, matched) => { writing().captures.push({ item, matched }); },
    attention: () => attention,
    appendEvent: (projectId, objectType, objectId, type, reason, payload, at) => {
      inProject(projectId);
      const { transaction, actorId } = writing();
      if (!transaction.journal) throw new ActionError("actions.unredeemed", "Feed transaction lacks a project journal", { text_key: "common.error.unavailable" });
      transaction.journal.appendEvent({ eventId: `event-${randomUUID()}`, actorId, type, objectType, objectId, reason, payload, at });
    },
    subscribeInboxCreated: listener => { inboxCreated = listener; },
    within: (transaction, actorId, body, collect, captures = []) => {
      if (bound) throw new ActionError("actions.execution_failed", "Feed's ports are already bound to a transaction", { text_key: "common.error.internal" });
      let overviewChanged = false;
      bound = { transaction, sql: fromPluginTransaction(transaction), actorId, captures, ledgerOverlay: new Map(), changed(kind, id, topics) {
        overviewChanged ||= topics.includes("overview");
        collect?.(kind, id, topics);
      } };
      try {
        const result = body();
        if (overviewChanged) summarize?.(transaction);
        return result;
      } finally { bound = null; }
    },
    summarizeWith: value => { summarize = value; },
    artifactWriter: () => ({
      head(artifactId) {
        const head = services.artifacts.head(artifactId);
        if (!head) return null;
        const own = services.artifacts.readOwn({ artifact_id: artifactId, version: head.version });
        const origin_revision = own?.origin.kind === "pinned" ? own.origin.revision : null;
        return { ...head, origin_revision };
      },
      publish: input => services.artifacts.publish(input),
    }),
  };
}
