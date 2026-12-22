import { builtinPluginUuid } from "./builtin-plugin-uuids.js";
import { rssIntegrationManifest } from "@molis-ai/molis-work-integration-catalog";
import { createLocalFeedApplication } from "./feed-library.js";
import { feedDatabaseOf } from "./feed-assembly.js";
import {
  buildMolisWorkWebView as composeWebView, cachedMolisWorkWebView as readCachedWebView, type LocalProjectDatabase, type MolisWorkWebViewCache,
  type WebViewOptions,
} from "@molis-ai/molis-work-app-local-host";
import { withConnectorConnections } from "@molis-ai/molis-work-service-connectors";
import { createOwnScheduleJobs, createScheduleActionPorts, SCHEDULE_DATABASE } from "@molis-ai/molis-work-plugin-schedule";
import { FEED_PLUGIN_ID } from "@molis-ai/molis-work-plugin-feed";
import { buildGoalsDocumentCollection, GOALS_PLUGIN_ID } from "@molis-ai/molis-work-plugin-goals";
import { GoalProjectApplication, boardSnapshot } from "./goal-application.js";

/** Whether this Home has a GitHub or Gmail connection that is not disconnected, read from metadata. */
const feedConnectorAuthStatus = (home: string | undefined) => !home ? { github: { bound: false }, gmail: { bound: false } }
  : withConnectorConnections(home, store => { const bound = (service: string) => store.list(service).some(row => row.enabled && !row.disconnected_at); return { github: { bound: bound("github") }, gmail: { bound: bound("gmail") } }; });

/** Owner-level projection fixture. Actual HTTP authorization is tested through the real Host. */
export function readTestGoalCollection(store: LocalProjectDatabase, app: GoalProjectApplication, projectId: string) {
  return buildGoalsDocumentCollection({ snapshot: id => boardSnapshot(store, id), events: id => app.ownedEvents(id),
    goals: app.goalQueries, inputs: app.goalInputs, eventWork: app.goalEvents }, projectId);
}

/** What the Inbox plugin lists (`inbox.list`) of Feed's and Goals' own partition libraries. */
function ownedInboxEntries(store: LocalProjectDatabase, projectId: string, app?: GoalProjectApplication) {
  const readOwned = (db: LocalProjectDatabase["db"], ownerUuid: string) => {
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'molis_attention_entries'").get()) return [];
    return (db.prepare("SELECT * FROM molis_attention_entries ORDER BY updated_at DESC, entry_id").all() as Array<Record<string, unknown>>)
      .map(({ detail_json, ...row }) => ({ ...row, project_id: projectId, owner_plugin_uuid: ownerUuid, detail: JSON.parse(String(detail_json)) as Record<string, unknown> }));
  };
  const feedDb = feedDatabaseOf(store.db, projectId);
  const feedEntries = readOwned(feedDb, FEED_PLUGIN_ID);
  const goalEntries = app && app.goalsStore.db !== feedDb ? readOwned(app.goalsStore.db, GOALS_PLUGIN_ID) : [];
  return [...feedEntries, ...goalEntries];
}

export function buildMolisWorkWebView(store: LocalProjectDatabase, app: GoalProjectApplication,
  options: Omit<WebViewOptions, "databasePath"> & { databasePath?: string }) {
  const snapshot = createLocalFeedApplication(store.db, undefined, options.projectId).snapshot(options.projectId);
  if (!store.db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'schedule_jobs'").get()) {
    store.db.exec(SCHEDULE_DATABASE.schema.replace(/CREATE (TABLE|INDEX) (?!IF NOT EXISTS)/g, "CREATE $1 IF NOT EXISTS "));
  }
  const schedule = createScheduleActionPorts({ db: store.db, schedule: createOwnScheduleJobs(store.db) });
  const goals = readTestGoalCollection(store, app, options.projectId);
  const feed = { ...snapshot, attention_entries: ownedInboxEntries(store, options.projectId, app) as never, feed_items: snapshot.feed_items.map(item => ({ ...item, body: null, materials: item.materials.map(material => ({ ...material, content: undefined })) })) };
  const feed_source_catalog = rssIntegrationManifest.integrations.filter(entry => entry.kind === "source").map(({ integration_id, title, setup, ...rest }) => ({
    id: integration_id, name: title.key, ...("presentation" in rest ? { presentation: rest.presentation } : {}), setup: { target: setup.target, fields: setup.fields.map(field => ({ ...field, label: field.label.key })),
      presets: "presets" in setup ? setup.presets.map(item => ({ id: item.id, label: item.label, values: item.values })) : [] },
  }));
  const feed_connector_auth = feedConnectorAuthStatus(options.homeDirectory);
  return {
    ...composeWebView({ databasePath: ":memory:", ...options }, {
      stage_data: {
        [builtinPluginUuid("goals")]: { selection: "current", collection: goals, selected: null, presentation_states: [] },
        [builtinPluginUuid("schedule")]: { jobs: schedule.listJobs(), tasks: schedule.listTasks(), operations: [] },
      },
    }),
    ...goals,
    feed,
    feed_source_catalog,
    feed_connector_auth,
  };
}
export function cachedMolisWorkWebView(cache: MolisWorkWebViewCache, _store: LocalProjectDatabase, _app: GoalProjectApplication, options: WebViewOptions) {
  return readCachedWebView(cache, options);
}
