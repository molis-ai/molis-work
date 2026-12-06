import { randomUUID } from "node:crypto";
import type { FeedChange } from "./refresh.js";
import type { AttentionEntryRecord, AttentionSubjectType } from "@molis-ai/molis-work-contracts/modules/attention-resumption";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type {
  PluginArtifactClient, PluginAttentionClient, PluginAttentionEntriesWriter, PluginAttentionEntryInput, PluginContextLedgerClient, PluginContextLedgerWriter,
  PluginProjectDatabase, PluginProjectDatabaseTransaction,
} from "@molis-ai/molis-work-contracts/platform/plugin";
import type { FeedAssemblyPorts } from "./application-assembly.js";
import type { FeedArtifactProducer } from "./out-rules.js";
import { assertAttentionEntryInput } from "@molis-ai/molis-work-plugin-sdk";
import { FEED_PLUGIN_ID } from "./identity.js";
import { fromPluginReader, fromPluginTransaction, type FeedAttentionPort, type FeedLedgerPort, type FeedSql } from "./store/index.js";

/** What the platform gives a Feed installation for one project: its tables, the project's Inbox entries, its Context Ledger and its 成果库. */
export interface FeedRuntimeServices {
  readonly projectId: string;
  readonly database: PluginProjectDatabase;
  readonly attention: PluginAttentionClient;
  readonly contextLedger: PluginContextLedgerClient;
  readonly artifacts: PluginArtifactClient;
}

/** The ports `assembleFeedApplication` takes, over the platform's services, and the one way to write through them. */
export interface FeedRuntimePorts extends Pick<FeedAssemblyPorts, "sql" | "attention" | "ledger" | "artifacts" | "appendEvent" | "subscribeInboxCreated"> {
  /**
   * Runs `body` with every port bound to the plugin's current write transaction, so a row, its Inbox entry, its ledger edge, the 成果
   * it captures and its journal event are one commit or none. `actorId` is the original caller's: the journal records no one else. Outside it the ports
   * read through the read-only client and refuse every write. Synchronous, like the transaction it joins; the ports are unbound
   * when it ends, so nothing kept from `body` can write later.
   */
  within<T>(transaction: PluginProjectDatabaseTransaction, actorId: string, body: () => T, changed?: FeedChange): T;
  /**
   * Rebuild Feed's overview at the end of a transaction that changed its projection. Set after the application is assembled.
   */
  summarizeWith(summarize: (transaction: PluginProjectDatabaseTransaction) => void): void;
}

interface Bound { readonly transaction: PluginProjectDatabaseTransaction; readonly sql: FeedSql; readonly actorId: string; readonly changed: FeedChange }

const notBound = (): never => { throw new ActionError("actions.execution_failed", "Feed wrote outside a write transaction"); };

/**
 * Feed's ports over `services.project_database`, `services.attention`, `services.contextLedger` and `services.artifacts`. One set serves a Feed installation for
 * its life: the application built over it keeps its queues between calls, and each call binds the set to its own transaction.
 */
export function createFeedRuntimePorts(services: FeedRuntimeServices): FeedRuntimePorts {
  const reader = fromPluginReader(services.database);
  let bound: Bound | null = null;
  let inboxCreated: (entry: { project_id: string; owner_plugin_uuid: string; entry_id: string }) => void = () => {};
  let summarize: ((transaction: PluginProjectDatabaseTransaction) => void) | undefined;
  const current = (): FeedSql => bound?.sql ?? reader;
  const writing = (): Bound => bound ?? notBound();
  const inProject = (projectId: string): void => {
    if (projectId !== services.projectId) throw new ActionError("actions.forbidden", "调用不属于这个项目");
  };
  const subject = (type: AttentionSubjectType, id: string) => ({ owner_plugin_uuid: FEED_PLUGIN_ID, subject_type: type, subject_id: id });
  /**
   * Feed's tables are in the shared project library, so its entries are written into the platform's table inside its own transaction
   * (`services.attention.join`, deleted with that form by the Goals-move PR of batch 113 item 20).
   */
  const writeAttention = <T>(write: (writer: PluginAttentionEntriesWriter<AttentionEntryRecord>) => T): T => {
    const { join } = services.attention;
    if (!join) throw new ActionError("actions.execution_failed", "Feed's entries have no shared library to be written in");
    return join(writing().transaction, write);
  };
  /** Feed's own entries, read a page at a time; another owner's are that owner's. */
  const ownEntries = (): AttentionEntryRecord[] => {
    const entries: AttentionEntryRecord[] = [];
    let cursor: string | undefined;
    do {
      const page = services.attention.list(cursor === undefined ? undefined : { cursor });
      entries.push(...page.items.filter(entry => entry.owner_plugin_uuid === FEED_PLUGIN_ID));
      cursor = page.next_cursor ?? undefined;
    } while (cursor !== undefined);
    return entries;
  };
  const writeLedger = <T>(write: (writer: PluginContextLedgerWriter) => T): T => services.contextLedger.join(writing().transaction, write);
  const created = <T extends { entry: { entry_id: string }; created: boolean }>(result: T): T => {
    if (result.created) inboxCreated({ project_id: services.projectId, owner_plugin_uuid: FEED_PLUGIN_ID, entry_id: result.entry.entry_id });
    return result;
  };
  const attentionChanged = (type: AttentionSubjectType, id: string) => writing().changed(type === "source_fault" ? "source" : "feed_item", id, ["self", "mainline"]);
  const createEntry = (input: PluginAttentionEntryInput) => {
    const result = created(writeAttention(writer => writer.create(input)));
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
      get: (projectId, entryId) => (inProject(projectId), services.attention.get({ owner_plugin_uuid: FEED_PLUGIN_ID, entry_id: entryId })),
      findForSubject: (projectId, type, id) => (inProject(projectId), services.attention.findForSubject(subject(type, id))),
    },
    commands: {
      create: input => {
        // Feed names the project, never an owner: the platform writes the entry as Feed's, and an input naming an owner is refused (ATTN-OWNER-02).
        const { project_id: projectId, ...entry } = input;
        inProject(projectId);
        assertAttentionEntryInput(entry);
        return createEntry({ subject_type: input.subject_type, subject_id: input.subject_id, reason: input.reason,
          ...input.detail === undefined ? {} : { detail: input.detail }, ...input.entry_id === undefined ? {} : { entry_id: input.entry_id },
          ...input.at === undefined ? {} : { at: input.at } });
      },
      ensureFeedItem: (projectId, itemId, reason, detail) => (inProject(projectId),
        createEntry({ subject_type: "feed_item", subject_id: itemId, reason, ...detail === undefined ? {} : { detail } })),
      setStatus: (projectId, entryId, status, expectedRevision) => {
        inProject(projectId);
        const previous = attention.query.get(projectId, entryId);
        const entry = writeAttention(writer => writer.setStatus(entryId, status, expectedRevision));
        if (previous.revision !== entry.revision) writing().changed(entry.subject_type === "source_fault" ? "source" : "feed_item", entry.subject_id, ["self"]);
        return entry;
      },
      deleteSubject: (projectId, type, id) => {
        inProject(projectId);
        const count = writeAttention(writer => writer.deleteSubject(type, id));
        if (count) attentionChanged(type, id);
        return count;
      },
    },
  };
  // A capture is pinned in the commit of the item it captures (`services.artifacts.join`); a platform without `join` gives Feed nowhere to pin it.
  const { artifacts: library } = services;
  const artifacts: FeedArtifactProducer | undefined = library.join === undefined ? undefined
    : { capture: (projectId, write) => (inProject(projectId), library.join!(writing().transaction, write)) };
  const ledger: FeedLedgerPort = {
    get: (projectId, key) => (inProject(projectId), services.contextLedger.get(key)),
    list: (projectId, query) => (inProject(projectId), services.contextLedger.list(query)),
    put: (projectId, input) => (inProject(projectId), writeLedger(writer => writer.put(input))),
    remove: (projectId, key, cause, recordedAt) => (inProject(projectId), writeLedger(writer => writer.remove(key, cause, recordedAt))),
  };
  return {
    sql, ledger, artifacts,
    attention: () => attention,
    appendEvent: (projectId, objectType, objectId, type, reason, payload, at) => {
      inProject(projectId);
      const { transaction, actorId } = writing();
      transaction.journal.appendEvent({ eventId: `event-${randomUUID()}`, actorId, type, objectType, objectId, reason, payload, at });
    },
    subscribeInboxCreated: listener => { inboxCreated = listener; },
    within: (transaction, actorId, body, collect) => {
      if (bound) throw new ActionError("actions.execution_failed", "Feed's ports are already bound to a transaction");
      let overviewChanged = false;
      bound = { transaction, sql: fromPluginTransaction(transaction), actorId, changed(kind, id, topics) {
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
  };
}
