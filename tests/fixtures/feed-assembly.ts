import { createHash, randomUUID } from "node:crypto";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { ContextAccess, ContextEdge, ContextLedgerApi } from "@molis-ai/molis-work-contracts/modules/context-ledger";
import { createContextLedger } from "@molis-ai/molis-work-module-context-ledger";
import { AttentionModule } from "@molis-ai/molis-work-module-attention-resumption";
import { assertActionInput } from "@molis-ai/molis-work-kernel";
import { createPluginArtifactOperations, projectVersionStores } from "@molis-ai/molis-work-module-artifacts";
import { GMAIL_DEFAULT_SCOPE, parseGmailScope } from "@molis-ai/molis-work-integration-catalog";
import { CUSTOM_RSS_DEFINITION_ID, isRssSourceKind, listRegisterableFeeds, normalizeCustomRssFeedUrl, readRssHttpState, withRssHttpFailure, withRssHttpSuccess } from "@molis-ai/molis-work-integration-catalog";
import { YOUTUBE_CHANNEL_DEFINITION_ID, normalizeYouTubeChannelId } from "@molis-ai/molis-work-integration-catalog";
import { LocalSqliteJournal, type SqliteDatabase } from "@molis-ai/molis-work-storage";
import {
  FEED_PLUGIN_ID, FeedOutRuleStore, FeedSourceService, assembleFeedApplication, feedManifest, feedOwnedAttention,
  type FeedApplication, type FeedApplicationPorts, type FeedArtifactProducer, type FeedSourceRecord, type FeedSourceSyncLease,
} from "@molis-ai/molis-work-plugin-feed";
import { fromProjectConnection, type FeedLedgerPort } from "@molis-ai/molis-work-plugin-feed/store";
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

/** Every Feed operation against one local connection. */
export function createDemoFeedApplication(db: SqliteDatabase, options: DemoFeedApplicationOptions = {}): FeedApplication {
  const sql = fromProjectConnection(db);
  const journal = new LocalSqliteJournal(db);
  let inboxCreated: (entry: { project_id: string; owner_plugin_uuid: string; entry_id: string }) => void = () => {};
  function appendEvent(...args: Parameters<FeedApplicationPorts["appendEvent"]>): void {
    const [projectId, objectType, objectId, type, reason, payload, at] = args;
    journal.appendEvent({ eventId: `event-${randomUUID()}`, projectId, actorId: LOCAL_PERSON_ACTOR_ID, objectType, objectId, type, reason, payload, at });
  }
  // The library's pair of version stores, opened only when no producer was handed in (the first call that writes).
  const versionStores = () => projectVersionStores({
    db,
    homeOwner: LOCAL_PERSON_ACTOR_ID,
    appendEvent: input => journal.appendEvent({ eventId: input.eventId, projectId: input.projectId, actorId: input.actorId, type: input.type, objectType: input.objectType,
      objectId: input.objectId, reason: input.reason, payload: input.payload, at: input.at }),
    eventCursor: projectId => journal.eventCursor(projectId),
  });
  // What the Runtime plugin's `services.artifacts.join` gives it, without a call to check: the same declared types and the same producer
  // (Feed's Manifest), so a capture this seeds is one the Runtime Feed owns.
  const capture: FeedArtifactProducer["capture"] = (projectId, write) => {
    const stores = versionStores();
    return write(createPluginArtifactOperations({ api: stores.artifacts, process: stores.processItems, manifest: feedManifest, project_id: projectId,
      actor_id: LOCAL_PERSON_ACTOR_ID, authorize: () => {}, assertCallerCurrent: () => {}, assertInput: assertActionInput }).writer(() => {}, () => LOCAL_PERSON_ACTOR_ID));
  };
  return assembleFeedApplication({
    sql, appendEvent,
    attention: subjects => feedOwnedAttention(new AttentionModule(db, {
      exists: (projectId, subjectType, subjectId) => {
        if (subjectType === "feed_item") return subjects.feedItemExists(subjectId);
        if (subjectType === "source_fault") return subjects.sourceExists(projectId, subjectId);
        return false;
      },
    }, {
      eventSink: event => {
        appendEvent(event.project_id, "inbox_entry", event.entry_id, event.type, event.reason, event.payload, event.at);
        if (event.type === "attention_entry.created") inboxCreated({ project_id: event.project_id, owner_plugin_uuid: FEED_PLUGIN_ID, entry_id: event.entry_id });
      },
    })),
    ledger: feedLedger(createContextLedger(db, { authorize: access => access.scope.kind === "personal" && access.actor_id === FEED_PLUGIN_ID })),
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
  const journal = new LocalSqliteJournal(db);
  let sourcePull: TestSourcePullClient | undefined;
  const pull = () => sourcePull ??= sourcePullFactory(db);
  return new FeedSourceService({
    feed: createDemoFeedApplication(db, options), ...(options?.acquireSync ? { acquireSync: options.acquireSync } : {}),
    providers: {
      listCatalog: listRegisterableFeeds,
      customRss: { definitionId: CUSTOM_RSS_DEFINITION_ID, normalizeUrl: normalizeCustomRssFeedUrl },
      youtube: { definitionId: YOUTUBE_CHANNEL_DEFINITION_ID, normalizeChannel: normalizeYouTubeChannelId },
      gmail: { defaultScope: GMAIL_DEFAULT_SCOPE, parseScope: parseGmailScope },
      rss: { isSourceKind: isRssSourceKind, failureCount: cursor => readRssHttpState(cursor).consecutive_failures, withFailure: withRssHttpFailure, withSuccess: withRssHttpSuccess },
    },
    sourcePull: { plan: request => pull().plan(request), pull: (request, options) => pull().pull(request, options), forget: ids => pull().forget(ids) },
    transaction: operation => db.transaction(operation).immediate(),
    appendEvent: (eventProject, sourceId, type, reason, payload = {}) => {
      const value = `${sourceId}\u0000${type}\u0000${Date.now()}\u0000${Math.random()}`;
      journal.appendEvent({ eventId: `event-feed-${createHash("sha256").update(value).digest("hex").slice(0, 32)}`, projectId: eventProject, actorId: "feed-source-service", type,
        objectType: "feed_source", objectId: sourceId, reason, payload, at: new Date().toISOString() });
    },
  }, projectId, now);
}
