import { fixtureIntegrations, type FixtureProvider } from "./integration-plugins.js";
import type { TestSourcePullClient } from "./source-pull.js";
import { createDemoFeedApplication, createDemoFeedSourceService, feedDatabaseOf, type DemoFeedApplicationOptions } from "./feed-assembly.js";
import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import { feedErrors } from "@molis-ai/molis-work-plugin-feed/contract";
import { pluginErrors } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { ConnectorConnectionRecord } from "@molis-ai/molis-work-contracts/services/connector-host";
import { homeIntegrationRegistry } from "@molis-ai/molis-work-app-local-host/testing";
import { pluginBindingScope, sourceAccountClientFor } from "@molis-ai/molis-work-service-connectors/testing";
import { withConnectorConnections } from "@molis-ai/molis-work-service-connectors";
import { driverConnector } from "./connector-control.js";
import { openPartitionLibraryDatabase } from "./plugin-home-stores.js";
import { LocalSqliteJournal, type SqliteDatabase } from "@molis-ai/molis-work-storage";
import {
  FEED_PLUGIN_ID, FeedConnectorSync, pullDueSource, createFeedSourceSyncLease, connectorSlotOf, integrationKeyOf, providerItemOf,
  type FeedApplication, type FeedSourceRecord, type FeedDuePullDispatch, type FeedDuePullOutcome, type FeedSourceSyncAuthority, type FeedSourceService, type FeedSourceSyncLease,
} from "@molis-ai/molis-work-plugin-feed";
import { rssIntegrationManifest } from "@molis-ai/molis-work-integration-catalog";
import { askForAttachments, ListenerHost, SignalsModule } from "@molis-ai/molis-work-plugin-feed/store";
import { fromProjectConnection } from "./feed-sql.js";

// A Feed library arranged without the Plugin Runtime: the tests that need rows in a project library before (or beside) the Host starts the
// plugin build them with these, over the same tables the Runtime Feed reads. The application and the source service are the demo seed's
// (`createDemoFeedApplication`, `createDemoFeedSourceService`); this adds the claim, the scheduler and the connector sync the tests drive
// directly. Syncing a repository source and deleting a source's local history are the Runtime plugin's, exercised through its actions.

export type LocalFeedApplicationOptions = DemoFeedApplicationOptions;
export const createLocalFeedApplication = createDemoFeedApplication;
export { feedDatabaseOf };

// One process, one claim per project database, whichever connection asks (in-memory databases have distinct identities).
const leasesByFile = new Map<string, FeedSourceSyncLease>();
const leasesByMemory = new WeakMap<SqliteDatabase, FeedSourceSyncLease>();
export function feedSourceSyncLease(db: SqliteDatabase): FeedSourceSyncLease {
  const file = db.name && db.name !== ":memory:" ? realpathSync(db.name) : undefined;
  const lease = (file ? leasesByFile.get(file) : leasesByMemory.get(db)) ?? createFeedSourceSyncLease();
  if (file) leasesByFile.set(file, lease); else leasesByMemory.set(db, lease);
  return lease;
}

export function createLocalFeedSourceService(db: SqliteDatabase, projectId: string,
  sourcePullFactory?: (db: SqliteDatabase) => TestSourcePullClient, now?: () => Date, feedOptions?: LocalFeedApplicationOptions): FeedSourceService {
  return createDemoFeedSourceService(db, projectId, sourcePullFactory, now, { ...feedOptions, acquireSync: feedSourceSyncLease(db) });
}

/** One source's pull at the time it is due, over `dispatch`, as Feed runs it when the platform wakes it. */
export function pullLocalDueSource(db: SqliteDatabase, projectId: string, sourceId: string, dispatch: FeedDuePullDispatch, now: () => Date = () => new Date(),
  feedOptions?: LocalFeedApplicationOptions, authority: FeedSourceSyncAuthority = {}): Promise<FeedDuePullOutcome> {
  return pullDueSource(createLocalFeedSourceService(db, projectId, undefined, now, feedOptions), dispatch, sourceId, now().toISOString(), authority, now());
}

// This fixture runs without a Plugin Runtime installation, but uses the same record key and connector owner's store as one.
function accountTarget(source: FeedSourceRecord) {
  const serviceId = connectorSlotOf(source);
  if (serviceId === null) throw pluginErrors.integration_unavailable(`Source ${source.source_id} has no account integration`, { key: "common.error.unavailable" });
  const scopeId = pluginBindingScope({ install_id: "feed-library-fixture", project_id: source.project_id, record_key: source.source_id });
  return { scopeId, pluginId: FEED_PLUGIN_ID, slotId: serviceId, serviceId };
}

export function bindLocalFeedSourceAccount(homeDirectory: string, source: FeedSourceRecord, connectionId: string | null): void {
  const target = accountTarget(source);
  withConnectorConnections(homeDirectory, store => {
    if (connectionId === null) store.unbind(target.scopeId, target.pluginId, target.slotId);
    else store.bind({ ...target, connectionId });
  });
}

/** Account preparation for tests that supply their own provider. */
export function seedLocalFeedSourceAccount(homeDirectory: string, source: FeedSourceRecord): void {
  const target = accountTarget(source);
  withConnectorConnections(homeDirectory, store => {
    const account = store.createToken({ serviceId: target.serviceId, displayName: source.name, token: "fixture-source-account" });
    store.bind({ ...target, connectionId: account.connection_id });
  });
}

export function createLocalFeedConnectorSync(db: SqliteDatabase, projectId: string, homeDirectory: string, providerFactory?: FixtureProvider,
  feed: FeedApplication = createLocalFeedApplication(db, undefined, projectId)): FeedConnectorSync {
  const feedDb = feedDatabaseOf(db, projectId);
  const registry = providerFactory ? fixtureIntegrations(providerFactory) : homeIntegrationRegistry(homeDirectory);
  const journal = new LocalSqliteJournal(feedDb);
  const readAccount = ({ scopeId, pluginId, slotId, serviceId }: ReturnType<typeof accountTarget>) => withConnectorConnections(homeDirectory, store => {
    const account = store.binding(scopeId, pluginId, slotId);
    return account?.service_id === serviceId && store.state(account) === "connected" ? account : null;
  });
  const missingAccount = () => feedErrors.connector_failed("Source account is disconnected", { key: "feed.error.account-disconnected" });
  return new FeedConnectorSync({
    feed, acquireSync: feedSourceSyncLease(db), wantAttachments: itemId => askForAttachments(fromProjectConnection(feedDb), itemId, new Date().toISOString()),
    connectionAuthority(source) {
      const target = accountTarget(source);
      let original: ConnectorConnectionRecord | undefined;
      return () => {
        const current = readAccount(target);
        if (!original) {
          if (!current) throw missingAccount();
          original = current;
          return;
        }
        if (!current || current.connection_id !== original.connection_id || current.updated_at !== original.updated_at || current.credential_ref !== original.credential_ref) {
          throw feedErrors.source_connection_changed("Source account binding changed during pull", { key: "feed.error.source-connection-changed" });
        }
      };
    },
    async createListener(source, afterAccepted) {
      const target = accountTarget(source);
      const account = readAccount(target);
      if (!account) throw missingAccount();
      const config = source.sync_kind === "gmail" && typeof source.config.scope === "string" ? { scope: source.config.scope } : {};
      const resolvedRegistry = await registry;
      const integrationId = integrationKeyOf(source)!;
      const integration = await resolvedRegistry.bind(integrationId, "source", {
        source_id: source.source_id, connection_id: account.connection_id, credential_ref: account.credential_ref, config,
      });
      const connector = driverConnector(
        integration.connector_driver,
        providerFactory ? undefined : control => sourceAccountClientFor(homeDirectory, resolvedRegistry, integrationId, account.connection_id, control),
      );
      const connectionId = `source:${source.source_id}`;
      const sql = fromProjectConnection(feedDb);
      const signals = new SignalsModule(sql);
      const listener = new ListenerHost(sql, connector, signals.commands, {
        afterSignalAccepted(event, receipt) { return afterAccepted(providerItemOf(event.payload), receipt.signal, event.occurred_at); },
      });
      return {
        run: (operationId, mode, execution) => listener.run({ ...execution, project_id: projectId, source_id: source.source_id, connection_id: connectionId,
          operation_id: operationId, adapter: integration.signal_adapter, intent: { sync_mode: mode } }),
        checkpoint: () => listener.checkpoint(projectId, source.source_id),
        account: cursor => integration.account?.(cursor, source.account_label) ?? null,
      };
    },
    transaction: operation => feedDb.transaction(operation).immediate(),
    appendEvent(eventProject, sourceId, type, reason, payload) {
      const value = `${sourceId}\u0000${type}\u0000${Date.now()}\u0000${Math.random()}`;
      journal.appendEvent({ eventId: `event-connector-${createHash("sha256").update(value).digest("hex").slice(0, 32)}`, projectId: eventProject, actorId: "feed-connector-service", type,
        objectType: "feed_source", objectId: sourceId, reason, payload, at: new Date().toISOString() });
    },
  }, projectId);
}

const rss = rssIntegrationManifest.integrations.find(entry => entry.integration_id === "custom-rss")!;
export const listTestFeedSourceCatalog = () => rss.setup.presets.map(item => ({
  id: item.id, name: item.label, feed_url: item.values.feed_url, limitations: item.limitations ?? [],
}));

/** Feed's run records as stored. What a page reads says a run without a pull is interrupted; a refused pull must not have written that. */
export function storedFeedRuns(home: string, partition: string): unknown[] {
  const db = openPartitionLibraryDatabase(home, partition, FEED_PLUGIN_ID);
  try { return db.prepare("SELECT * FROM feed_source_runs ORDER BY run_id").all(); } finally { db.close(); }
}
/**
 * Runs as a page reads them once no pull is left: one without its own end reads as interrupted. A Feed that has started again since may have
 * settled it by then, which its error code and time show, so those two are left out.
 */
export const endedFeedRuns = <Run extends { phase: string }>(runs: readonly Run[]) =>
  runs.map(run => run.phase === "terminal" ? run : { ...run, phase: "interrupted", error_code: null, updated_at: null });
