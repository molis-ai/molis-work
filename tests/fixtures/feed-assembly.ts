import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import path from "node:path";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AttentionEntryRecord } from "@molis-ai/molis-work-contracts/modules/attention-resumption";
import type { ContextAccess, ContextEdge, ContextLedgerApi } from "@molis-ai/molis-work-contracts/modules/context-ledger";
import { createContextLedger } from "@molis-ai/molis-work-module-context-ledger";
import { AttentionModule } from "@molis-ai/molis-work-module-attention-resumption";
import { listProjectRoots, partitionOfDatabasePath } from "@molis-ai/molis-work-module-projects";
import { assertActionInput } from "@molis-ai/molis-work-kernel";
import { createPluginArtifactOperations, projectVersionStores } from "@molis-ai/molis-work-module-artifacts";
import { GMAIL_DEFAULT_SCOPE, parseGmailScope } from "@molis-ai/molis-work-integration-catalog";
import { CUSTOM_RSS_DEFINITION_ID, isRssSourceKind, listRegisterableFeeds, normalizeCustomRssFeedUrl, readRssHttpState, withRssHttpFailure, withRssHttpSuccess } from "@molis-ai/molis-work-integration-catalog";
import { YOUTUBE_CHANNEL_DEFINITION_ID, normalizeYouTubeChannelId } from "@molis-ai/molis-work-integration-catalog";
import { bindPluginSyncProject, openPartitionPluginLibrary, partitionPluginScope, pluginSyncDatabaseDeclaration } from "@molis-ai/molis-work-app-local-host";
import { attentionEntries } from "@molis-ai/molis-work-plugin-sdk";
import { LocalSqliteJournal, LocalSqliteStorage, type SqliteDatabase } from "@molis-ai/molis-work-storage";
import {
  FEED_DATABASE, FEED_PLUGIN_ID, FeedOutRuleStore, FeedSourceService, assembleFeedApplication, feedManifest, feedOwnedAttention,
  type FeedApplication, type FeedApplicationPorts, type FeedArtifactProducer, type FeedSourceRecord, type FeedSourceSyncLease,
} from "@molis-ai/molis-work-plugin-feed";
import { fromProjectConnection, type FeedAttentionPort, type FeedLedgerPort } from "@molis-ai/molis-work-plugin-feed/store";
import { createTestSourcePull, type TestSourcePullClient } from "./source-pull.js";

// Isolated Feed test assembly. Product demo initialization runs Feed’s declared Runtime action; product code never imports this fixture.

export interface DemoFeedApplicationOptions {
  artifacts?: FeedArtifactProducer;
  captureJudgment?: FeedApplicationPorts["captureJudgment"];
  homeJudgment?: FeedApplicationPorts["homeJudgment"];
  inboxJudgment?: FeedApplicationPorts["inboxJudgment"];
}
export interface DemoFeedSourceOptions extends DemoFeedApplicationOptions {
  /** One claim per project database for the pull in flight, when the caller wants the claim shared with others. */
  acquireSync?: FeedSourceSyncLease;
}

/**
 * Feed's edges in the project's ledger, stored the way the platform stores a plugin's (`services.contextLedger`): the actor is the plugin and a
 * key is kept as `<plugin_id>:<key>`, so what this assembly writes is what the Runtime Feed reads, and the other way round.
 */
function feedLedger(ledger: ContextLedgerApi): FeedLedgerPort {
  const prefix = `${FEED_PLUGIN_ID}:`;
  const names = { named: (key: string) => prefix + key, bare: (key: string) => key.slice(prefix.length), owns: (key: string) => key.startsWith(prefix) };
  const access = (projectId: string): ContextAccess => ({ actor_id: FEED_PLUGIN_ID, scope: { kind: "personal", id: projectId } });
  const bare = (edge: ContextEdge): ContextEdge => ({ ...edge, key: names.bare(edge.key) });
  const bareOrNull = (edge: ContextEdge | null) => edge === null ? null : bare(edge);
  return {
    get: (projectId, key) => bareOrNull(ledger.query.get(access(projectId), names.named(key))),
    list: (projectId, query) => ledger.query.list(access(projectId), query?.keys === undefined ? query : { ...query, keys: query.keys.map(names.named) }).filter(edge => names.owns(edge.key)).map(bare),
    put: (projectId, input) => bare(ledger.commands.put(access(projectId), { ...input, key: names.named(input.key) })),
    remove: (projectId, key, cause, recordedAt) => bareOrNull(ledger.commands.remove(access(projectId), names.named(key), cause, recordedAt)),
  };
}

const partitionFeedStores = new WeakMap<SqliteDatabase, LocalSqliteStorage>();

function existingPartitionFeedPath(db: SqliteDatabase, projectId?: string): string | null {
  const file = db.name;
  if (!file || file === ":memory:") return null;
  const dir = path.dirname(file);
  const sibling = path.join(dir, "libraries", `${FEED_PLUGIN_ID}.db`);
  if (existsSync(sibling)) return sibling;
  if (projectId) {
    const direct = path.join(dir, "projects", projectId, "libraries", `${FEED_PLUGIN_ID}.db`);
    if (existsSync(direct)) return direct;
  }
  try {
    for (const root of listProjectRoots(db)) {
      const nested = path.join(dir, "projects", root.project_id, "libraries", `${FEED_PLUGIN_ID}.db`);
      if (existsSync(nested)) return nested;
    }
  } catch { /* Standalone test DBs without project_root. */ }
  return null;
}

/**
 * Resolves Feed's own WAL partition library for a project database when it lives under a Home, initializing it if needed, or falls back to
 * ensuring Feed's schema on a standalone / in-memory database.
 */
export function feedDatabaseOf(db: SqliteDatabase, projectId?: string): SqliteDatabase {
  const cached = partitionFeedStores.get(db);
  if (cached && cached.db.open) return cached.db;
  let candidate = existingPartitionFeedPath(db, projectId);
  if (!candidate && db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='feed_items'").get()) {
    return db;
  }
  if (!candidate && db.name && db.name !== ":memory:") {
    const resolved = path.resolve(db.name), dir = path.dirname(resolved);
    const partition = partitionOfDatabasePath(resolved);
    if (partition && existsSync(path.join(partition.homeDirectory, "storage-space.json"))) {
      const scope = partitionPluginScope(partition.homeDirectory, partition.partitionId, FEED_PLUGIN_ID, `${FEED_PLUGIN_ID}-test`);
      const lib = openPartitionPluginLibrary(scope, partition.homeDirectory, pluginSyncDatabaseDeclaration(feedManifest, FEED_DATABASE));
      try { bindPluginSyncProject(lib.writer, feedManifest, partition.partitionId); } finally { lib.close(); }
      candidate = scope.libraryPath();
    } else if (existsSync(path.join(dir, "storage-space.json"))) {
      let pid = projectId;
      if (!pid) {
        try { pid = listProjectRoots(db)[0]?.project_id; } catch { /* ignore */ }
      }
      if (pid) {
        const scope = partitionPluginScope(dir, pid, FEED_PLUGIN_ID, `${FEED_PLUGIN_ID}-test`);
        const lib = openPartitionPluginLibrary(scope, dir, pluginSyncDatabaseDeclaration(feedManifest, FEED_DATABASE));
        try { bindPluginSyncProject(lib.writer, feedManifest, pid); } finally { lib.close(); }
        candidate = scope.libraryPath();
      }
    }
  }
  if (candidate) {
    const opened = new LocalSqliteStorage(candidate);
    partitionFeedStores.set(db, opened);
    const originalClose = db.close.bind(db);
    db.close = () => {
      try { if (opened.db.open) opened.close(); } finally { originalClose(); }
    };
    return opened.db;
  }
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='feed_items'").get()) {
    db.exec(FEED_DATABASE.schema.replace(/CREATE (TABLE|INDEX) (?!IF NOT EXISTS)/g, "CREATE $1 IF NOT EXISTS "));
  }
  return db;
}

function ownedFeedPartitionAttention(
  feedDb: SqliteDatabase,
  onCreated: (entry: { project_id: string; owner_plugin_uuid: string; entry_id: string }) => void,
): FeedAttentionPort {
  const sql = {
    get: (statement: string, parameters: readonly unknown[] = []) => feedDb.prepare(statement).get(...(parameters as never[])),
    all: (statement: string, parameters: readonly unknown[] = []) => feedDb.prepare(statement).all(...(parameters as never[])),
    run: (statement: string, parameters: readonly unknown[] = []) => feedDb.prepare(statement).run(...(parameters as never[])),
  };
  const entries = attentionEntries(sql as never, feedManifest.attention);
  const toRecord = (projectId: string, entry: Omit<AttentionEntryRecord, "project_id" | "owner_plugin_uuid">): AttentionEntryRecord => ({
    ...entry, project_id: projectId, owner_plugin_uuid: FEED_PLUGIN_ID,
  });
  const mapRow = (projectId: string, row: Record<string, unknown>): AttentionEntryRecord => ({
    entry_id: String(row.entry_id), project_id: projectId, owner_plugin_uuid: FEED_PLUGIN_ID,
    subject_type: String(row.subject_type) as AttentionEntryRecord["subject_type"], subject_id: String(row.subject_id),
    status: String(row.status) as AttentionEntryRecord["status"], reason: String(row.reason),
    detail: JSON.parse(String(row.detail_json)) as Record<string, unknown>, revision: Number(row.revision),
    incarnation: String(row.incarnation),
    created_at: String(row.created_at), updated_at: String(row.updated_at),
    completed_at: row.completed_at == null ? null : String(row.completed_at),
  });
  const create = (projectId: string, input: Parameters<typeof entries.create>[0]) => {
    const result = entries.create(input);
    const record = toRecord(projectId, result.entry);
    if (result.created) onCreated({ project_id: projectId, owner_plugin_uuid: FEED_PLUGIN_ID, entry_id: record.entry_id });
    return { entry: record, created: result.created };
  };
  return {
    query: {
      list: projectId =>
        (feedDb.prepare("SELECT * FROM molis_attention_entries ORDER BY updated_at DESC, entry_id").all() as Array<Record<string, unknown>>).map(row => mapRow(projectId, row)),
      get: (projectId, entryId) => {
        const row = feedDb.prepare("SELECT * FROM molis_attention_entries WHERE entry_id = ?").get(entryId) as Record<string, unknown> | undefined;
        if (!row) throw new Error(`attention entry not found: ${entryId}`);
        return mapRow(projectId, row);
      },
      findForSubject: (projectId, subjectType, subjectId) =>
        (feedDb.prepare("SELECT * FROM molis_attention_entries WHERE subject_type = ? AND subject_id = ? ORDER BY updated_at DESC, entry_id").all(subjectType, subjectId) as Array<Record<string, unknown>>).map(row => mapRow(projectId, row)),
    },
    commands: {
      create: input => create(input.project_id, {
        subject_type: input.subject_type, subject_id: input.subject_id, reason: input.reason,
        ...(input.detail === undefined ? {} : { detail: input.detail }),
        ...(input.entry_id === undefined ? {} : { entry_id: input.entry_id }),
        ...(input.at === undefined ? {} : { at: input.at }),
      }),
      ensureFeedItem: (projectId, itemId, reason, detail) =>
        create(projectId, { subject_type: "feed_item", subject_id: itemId, reason, ...(detail === undefined ? {} : { detail }) }),
      setStatus: (projectId, entryId, status, expectedRevision) =>
        toRecord(projectId, entries.setStatus(entryId, status, expectedRevision)),
      deleteSubject: (_projectId, subjectType, subjectId) => entries.deleteSubject(subjectType, subjectId),
    },
  };
}

/** Every Feed operation against one local connection (using Feed's own partition DB when under a Home). */
export function createDemoFeedApplication(db: SqliteDatabase, options: DemoFeedApplicationOptions = {}, projectId?: string): FeedApplication {
  const feedDb = feedDatabaseOf(db, projectId);
  const sql = fromProjectConnection(feedDb);
  const journal = new LocalSqliteJournal(feedDb);
  const projectJournal = feedDb === db ? journal : new LocalSqliteJournal(db);
  let inboxCreated: (entry: { project_id: string; owner_plugin_uuid: string; entry_id: string }) => void = () => {};
  function appendEvent(...args: Parameters<FeedApplicationPorts["appendEvent"]>): void {
    const [eventProjectId, objectType, objectId, type, reason, payload, at] = args;
    journal.appendEvent({ eventId: `event-${randomUUID()}`, projectId: eventProjectId, actorId: LOCAL_PERSON_ACTOR_ID, objectType, objectId, type, reason, payload, at });
  }
  // The library's pair of version stores, opened only when no producer was handed in (the first call that writes).
  const versionStores = () => projectVersionStores({
    db,
    homeOwner: LOCAL_PERSON_ACTOR_ID,
    appendEvent: input => projectJournal.appendEvent({ eventId: input.eventId, projectId: input.projectId, actorId: input.actorId, type: input.type, objectType: input.objectType,
      objectId: input.objectId, reason: input.reason, payload: input.payload, at: input.at }),
    eventCursor: id => projectJournal.eventCursor(id),
  });
  // What the Runtime plugin's `services.artifacts` gives it, without a call to check: the same declared types and the same producer
  // (Feed's Manifest), so a capture this seeds is one the Runtime Feed owns.
  const capture: FeedArtifactProducer["capture"] = (eventProjectId, write) => {
    const stores = versionStores();
    return write(createPluginArtifactOperations({ api: stores.artifacts, process: stores.processItems, manifest: feedManifest, project_id: eventProjectId,
      actor_id: LOCAL_PERSON_ACTOR_ID, authorize: () => {}, assertCallerCurrent: () => {}, assertInput: assertActionInput }).writer(() => {}, () => LOCAL_PERSON_ACTOR_ID));
  };
  return assembleFeedApplication({
    sql, appendEvent,
    attention: subjects => feedDb !== db
      ? ownedFeedPartitionAttention(feedDb, entry => inboxCreated(entry))
      : feedOwnedAttention(new AttentionModule(db, {
        exists: (eventProjectId, subjectType, subjectId) => {
          if (subjectType === "feed_item") return subjects.feedItemExists(subjectId);
          if (subjectType === "source_fault") return subjects.sourceExists(eventProjectId, subjectId);
          return false;
        },
      }, {
        eventSink: event => {
          appendEvent(event.project_id, "inbox_entry", event.entry_id, event.type, event.reason, event.payload, event.at);
          if (event.type === "attention_entry.created") inboxCreated({ project_id: event.project_id, owner_plugin_uuid: FEED_PLUGIN_ID, entry_id: event.entry_id });
        },
      })),
    ledger: feedLedger(createContextLedger(feedDb, { authorize: access => access.scope.kind === "personal" && access.actor_id === FEED_PLUGIN_ID })),
    subscribeInboxCreated: listener => { inboxCreated = listener; },
    outRules: new FeedOutRuleStore(sql),
    artifacts: options.artifacts ?? { capture },
    captureJudgment: options.captureJudgment,
    inboxJudgment: options.inboxJudgment,
    homeJudgment: options.homeJudgment,
  });
}

/** Registers and configures sources over the same connection; a sync of a source is the Runtime plugin's (`feed.sources.sync`). */
export function createDemoFeedSourceService(db: SqliteDatabase, projectId: string,
  sourcePullFactory: (db: SqliteDatabase) => TestSourcePullClient = db => createTestSourcePull({ db }),
  now: () => Date = () => new Date(), options?: DemoFeedSourceOptions): FeedSourceService {
  const feedDb = feedDatabaseOf(db, projectId);
  const journal = new LocalSqliteJournal(feedDb);
  let sourcePull: TestSourcePullClient | undefined;
  const pull = () => sourcePull ??= sourcePullFactory(db);
  return new FeedSourceService({
    feed: createDemoFeedApplication(db, options, projectId), ...(options?.acquireSync ? { acquireSync: options.acquireSync } : {}),
    providers: {
      listCatalog: listRegisterableFeeds,
      customRss: { definitionId: CUSTOM_RSS_DEFINITION_ID, normalizeUrl: normalizeCustomRssFeedUrl },
      youtube: { definitionId: YOUTUBE_CHANNEL_DEFINITION_ID, normalizeChannel: normalizeYouTubeChannelId },
      gmail: { defaultScope: GMAIL_DEFAULT_SCOPE, parseScope: parseGmailScope },
      rss: { isSourceKind: isRssSourceKind, failureCount: cursor => readRssHttpState(cursor).consecutive_failures, withFailure: withRssHttpFailure, withSuccess: withRssHttpSuccess },
    },
    sourcePull: { plan: request => pull().plan(request), pull: (request, options) => pull().pull(request, options), forget: ids => pull().forget(ids) },
    transaction: operation => feedDb.transaction(operation).immediate(),
    appendEvent: (eventProject, sourceId, type, reason, payload = {}) => {
      const value = `${sourceId}\u0000${type}\u0000${Date.now()}\u0000${Math.random()}`;
      journal.appendEvent({ eventId: `event-feed-${createHash("sha256").update(value).digest("hex").slice(0, 32)}`, projectId: eventProject, actorId: "feed-source-service", type,
        objectType: "feed_source", objectId: sourceId, reason, payload, at: new Date().toISOString() });
    },
  }, projectId, now);
}
