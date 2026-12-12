import { feedSyncProjection, liveFeedProjections } from "./sync-projection.js";
import type { Page, PageRequest } from "@molis-ai/molis-work-contracts/platform/refresh";
import { overviewRows, resolveActionSubject } from "@molis-ai/molis-work-plugin-sdk";
import { createFeedInformationPlanHandler } from "./information-plan.js";
import { addressedDefinition, isHttpFeedSourceKind } from "./source-request.js";
import { promptBodies } from "./native-markdown.js";
import { createFeedRunsHandlers, feedRunsActions, writeFeedRunRows } from "./missed-pulls.js";
import { releaseHistoryPages } from "./history-pages.js";
import { ActionError, bindActionHandler, type ActionClient, type ActionExecutionContext, type ActionHandlerBinding } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginDefinition, PluginRouteRequest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { createFeedPresentationHandlers } from "./presentation.js";
import { feedPresentationRecords } from "./store/presentation.js";
import { SourcesModule } from "./store/sources.js";
import { assembleFeedApplication } from "./application-assembly.js";
import { feedItemRecord } from "./application-projection.js";
import { createFeedContentHandlers } from "./content-actions.js";
import { actionClientOf, createRuntimeItemStaging, createRuntimeJudgmentTriggers, createRuntimeSceneRuntime } from "./runtime-judgments.js";
import { createFeedInboxHandlers } from "./inbox-actions.js";
import type { LinkedContextInput } from "./action-schema.js";
import type { FeedApplication } from "./application.js";
import type { FeedHydrate } from "./item-hydration.js";
import { createFeedItemHandlers, promoteOffered } from "./item-actions.js";
import { feedGoalsThroughDirectory, promoteFeedItemToGoal } from "./goal-promotion.js";
import { feedManifest } from "./manifest.js";
import { feedPublicationHandlers } from "./publication.js";
import { FeedOutRuleStore } from "./out-rules.js";
import { createFeedQueryHandlers, FEED_STAGE_INBOX_READ } from "./query-actions.js";
import { createFeedRuleHandlers } from "./rule-actions.js";
import { createFeedRouteHandlers } from "./route-handlers.js";
import { createFeedRuntimePorts } from "./runtime-ports.js";
import { createFeedWriter } from "./runtime-writes.js";
import { createFeedSourceHandlers, feedSourceActions } from "./source-actions.js";
import { FeedSourceService } from "./source-service.js";
import { createFeedSourceSyncLease } from "./source-sync-lease.js";
import { isFeedBodyRef, type FeedContentRelease } from "./content-ledger.js";
import { FEED_PROJECT_ACTIONS, GOAL_CONTRACT, SELF_COMMITTING, WAKE } from "./runtime-actions.js";
import { FEED_WAKE_OBJECT, syncFeedDue, wakeTimeForInput } from "./runtime-wake.js";
import { syncResearchLibrary } from "./research-library-sync.js";
import { releaseHeldHistory } from "./source-history.js";
import type { FeedSourceProviders } from "./source-ports.js";
import { createFeedNotificationHandlers } from "./notification-actions.js";
import { readLinkedFeedContext } from "./linked-context.js";
import { feedSourceCatalog } from "./source-catalog.js";
import { feedSourcePresentationId } from "./source-presentation.js";
import type { AttentionEntryRecord } from "@molis-ai/molis-work-contracts/modules/attention-resumption";
import { feedUiContribution } from "./ui.js";
import { authorizeRuntimeSource, createRuntimeConnectorSync, releaseRuntimeAccount, runtimeConnectorStatus } from "./runtime-connector.js";
import { connectorSlotOf } from "./integration-key.js";
import { SignalsModule } from "./store/index.js";
import { createConnectionWatch, FEED_RECONCILE_ACTOR, keepFeedReconcile } from "./runtime-reconcile.js";

const GMAIL_DEFAULT_SCOPE = "in:inbox is:unread";
const GMAIL_SCOPE_PRESETS: ReadonlySet<string> = new Set([
  "in:inbox is:unread",
  "in:inbox",
  "is:starred",
  "is:important",
]);
function parseFeedGmailScope(value: string): string | null {
  const normalized = value.trim().replace(/\s+/gu, " ").toLowerCase();
  return GMAIL_SCOPE_PRESETS.has(normalized) ? normalized : null;
}

const idOf = (value: { capability_id: string }) => `${value.capability_id}`;
/** The source actions after which an account source holds no account any more. */
const RELEASES_ACCOUNT = [feedSourceActions.disconnect, feedSourceActions.delete];
/** Commands whose writes can change whether or when a Feed source needs an automatic scheduled wakeup. */
const WAKE_SENSITIVE = new Set([
  feedSourceActions.register.capability_id,
  feedSourceActions.update.capability_id,
  feedSourceActions.schedule.capability_id,
  feedSourceActions.enabled.capability_id,
  feedSourceActions.disconnect.capability_id,
  feedRunsActions.decide.capability_id,
]);

/**
 * Feed as a Plugin Runtime plugin, one instance per project (specs/archive/repository-anti-corruption/slices/feed-inbox-runtime-plugins.md §11).
 * The application owns its runtime and demo facts. Its tables are the plugin's own library, its Inbox
 * entries are Attention's (`services.attention`), its links to Goals the Context Ledger's, what its out rules capture the 成果库's
 * (`services.artifacts.join`, in the same commit), its journal the project's, and its retained
 * bodies are read through the platform (`services.sourcePull.evidence`). Writes happen only inside `createFeedWriter`'s commit.
 */
export function createFeedPlugin(): PluginDefinition {
  return { manifest: feedManifest,
    syncProjection: feedSyncProjection,
    prompt_bodies: promptBodies, async start(context) {
    // No start-time check of every declared permission: each platform service asks the permission service when it is used (batch 113 P3),
    // so a pull the person has not allowed (or turned off) is refused on its own and the rest of Feed runs.
    const projectId = context.project_id, services = context.services;
    const database = services?.database, attention = services?.attention, contextLedger = services?.contextLedger, artifacts = services?.artifacts;
    if (!projectId) throw new ActionError("actions.scope_mismatch", "Feed 只属于一个项目");
    if (!database || !attention || !contextLedger || !artifacts) throw new ActionError("actions.unredeemed", "Feed 需要分区库、注意力、Context Ledger 与成果库服务");
    // The capture scene's judgments, Home's and the Inbox's: the platform's scene client, judgment ledger and action directory.
    const scenes = services?.scenes, judgments = services?.judgments, directory = services?.actions?.directory;
    if (!scenes || !judgments || !directory) throw new ActionError("actions.unredeemed", "Feed 需要场景、判断账与动作目录服务");
    const judgmentServices = { scenes, judgments, directory };
    const ports = createFeedRuntimePorts({ projectId, database, attention, contextLedger, artifacts });
    const evidenceBodies = services?.sourcePull?.evidence;
    // A body that is gone, or that cannot be read, is unavailable and never makes the item unreadable; a call that is cancelled or no longer allowed fails.
    // Only the Home's evidence store is asked, and only for its own bodies: a research package's material (`research:<id>`) is its library's,
    // whose text the sync already gave the item and the material's preview, so it stays as synced (FI-C-04).
    const hydrate: FeedHydrate = async item => {
      if (!item.materials.some(material => material.content_ref && isFeedBodyRef(material.content_ref))) return item;
      return { ...item, materials: await Promise.all(item.materials.map(async material => {
        if (!material.content_ref || !isFeedBodyRef(material.content_ref)) return material;
        const content = evidenceBodies ? await evidenceBodies.read(material.content_ref) : null;
        return content === null ? { ...material, content: null, content_available: false } : { ...material, content, content_available: true };
      })) };
    };
    // The triggers read the application they are part of, once it exists: they run only when a call judges, long after this assembly.
    let assembled: FeedApplication | undefined;
    const application = (): FeedApplication => assembled ?? ((): never => { throw new ActionError("actions.execution_failed", "Feed 还没有装配完"); })();
    const staging = createRuntimeItemStaging(application, projectId);
    const feed = assembleFeedApplication({ sql: ports.sql, ledger: ports.ledger, attention: ports.attention, deferCapture: ports.deferCapture, appendEvent: ports.appendEvent,
      subscribeInboxCreated: ports.subscribeInboxCreated, outRules: new FeedOutRuleStore(ports.sql),
      ...createRuntimeJudgmentTriggers({ projectId, services: judgmentServices, feed: application, hydrate, staging }) });
    assembled = feed;
    // Rebuild Feed's own `overview_rows` inside the same WAL commit that changes its scheduled pulls.
    ports.summarizeWith(transaction => writeFeedRunRows(overviewRows(transaction), feed, projectId, Date.now()));
    const writer = createFeedWriter(database, ports, services.ui, application);
    const syncDue = () => syncFeedDue(services?.due, feed, projectId);
    const commitSource = <T>(caller: ActionExecutionContext, operation: () => T) => writer.commit(caller, operation, syncDue);
    const sceneRuntime = createRuntimeSceneRuntime({ projectId, services: judgmentServices, feed, hydrate, staging, commit: (caller, body) => writer.commit(caller, body) });
    const later = (what: string) => (): never => { throw new ActionError("actions.dependency_missing", `${what}还没有接到平台服务`); };
    // The source vocabulary (catalog, normalizers, the HTTP cursor) is the platform's (`services.sourcePull.vocabulary`); without the permission, describing a source fails.
    const vocabulary = services?.sourcePull?.vocabulary, noVocabulary = later("来源词汇");
    const gmailProvider = { defaultScope: GMAIL_DEFAULT_SCOPE, parseScope: parseFeedGmailScope };
    const providers: FeedSourceProviders = vocabulary ? {
      listCatalog: () => vocabulary.catalog().map(entry => ({ sourceId: entry.source_id, enabled: entry.enabled, feedUrl: entry.feed_url, name: entry.name })),
      // Feed's custom address and channel kinds are the integration's addressed definitions (M10), asked for when a source is described.
      customRss: { get definitionId() { return addressedDefinition(vocabulary, "feed_url"); }, normalizeUrl: value => vocabulary.normalizeAddress(addressedDefinition(vocabulary, "feed_url"), value) },
      youtube: { get definitionId() { return addressedDefinition(vocabulary, "channel_id"); }, normalizeChannel: value => vocabulary.normalizeAddress(addressedDefinition(vocabulary, "channel_id"), value) },
      gmail: gmailProvider,
      rss: { isSourceKind: isHttpFeedSourceKind, failureCount: vocabulary.feedFailureCount, withFailure: vocabulary.feedCursorAfterFailure, withSuccess: vocabulary.feedCursorAfterSuccess },
    } : {
      listCatalog: noVocabulary, customRss: { definitionId: "", normalizeUrl: noVocabulary },
      youtube: { definitionId: "", normalizeChannel: noVocabulary }, gmail: gmailProvider,
      rss: { isSourceKind: isHttpFeedSourceKind, failureCount: noVocabulary, withFailure: noVocabulary, withSuccess: noVocabulary },
    };
    const sourcePull = services?.sourcePull, forget = sourcePull?.forget;
    // An account source is read with the account the person bound to it: both services come with the two optional permissions (`connections:use`, `sources:pull_connector`).
    const connections = services?.connections, connector = sourcePull?.connector, signals = new SignalsModule(ports.sql);
    const sourceCategories = async () => new Map((await connector?.catalog() ?? []).map(entry => [entry.service_id, entry.category] as const));
    // The platform's evidence ledger, with this partition and installation stamped by the Host: no body is written before it has been told.
    const evidence = services?.evidence;
    const holdBodies = async (sourceId: string, contentRefs: readonly string[]): Promise<void> => {
      if (!evidence) throw new ActionError("actions.dependency_missing", "Feed 需要 evidence:collect 才能登记正文");
      // Only the evidence store's own bodies are held: a research package's material (`research:<id>`) is its library's.
      const bodies = contentRefs.filter(isFeedBodyRef);
      if (bodies.length > 0) await evidence.hold(sourceId, bodies);
    };
    const evidenceOrRefuse = () => {
      if (!evidence) throw new ActionError("actions.dependency_missing", "Feed 需要 evidence:collect 才能释放正文");
      return evidence;
    };
    const giveBack = (outcome: { bodies_deleted: number; bodies_kept: number }): FeedContentRelease => ({ bodies_deleted: outcome.bodies_deleted, bodies_kept: outcome.bodies_kept, complete: true });
    const lease = createFeedSourceSyncLease();
    const appendEvent = (project: string, sourceId: string, type: string, reason: string, payload: Record<string, unknown> = {}) =>
      ports.appendEvent(project, "feed_source", sourceId, type, reason, payload, new Date().toISOString());
    // Writes of a sync or a deletion happen after they have waited, so each is a commit of this call's own (`commit`); the plain
    // source actions run inside the action's own transaction and need no transaction of their own.
    const sourcesFor = (caller: ActionExecutionContext) => new FeedSourceService({ feed, providers, acquireSync: lease, appendEvent, transaction: operation => operation(),
      commit: operation => commitSource(caller, operation),
      syncRepository: (source, input) => {
        const repository = sourcePull?.repository;
        if (!repository) throw new ActionError("actions.dependency_missing", "Feed 没有读取研究库的权限");
        return syncResearchLibrary({ feed, read: (request, options) => repository.read(request, options), commit: operation => commitSource(caller, operation) }, source, input);
      },
      sourcePull,
      holdContent: (source, contentRefs) => holdBodies(source.source_id, contentRefs),
      // Runs after the source deletion commit so a failed or revoked commit never deletes live evidence bodies.
      releaseHistory: input => {
        const releasePorts = {
          reclaim: async (unreferenced: string[]) => giveBack(await evidenceOrRefuse().reclaim(input.source_id, unreferenced)),
          release: async (candidates: string[]) => giveBack(await evidenceOrRefuse().release(input.source_id, candidates)),
          forget: forget ? (operationIds: string[]) => forget(operationIds) : null,
        };
        return input.holding
          ? releaseHeldHistory(input.holding, releasePorts)
          : releaseHistoryPages(feed, input.source_id, releasePorts);
      } }, projectId);
    const connectorSync = (caller: ActionExecutionContext) => {
      if (!connections || !connector) throw new ActionError("actions.dependency_missing", "Feed 没有使用账号来源的权限");
      return createRuntimeConnectorSync({ feed, projectId, sql: ports.sql, signals: signals.commands, services: { connections, connector }, commit: operation => commitSource(caller, operation),
        acquireSync: lease, appendEvent });
    };
    const sourceHandlers = createFeedSourceHandlers(projectId, { feed: () => feed, sources: sourcesFor, connectorSync, accountSources: connector, wake: WAKE,
      wakeAt: input => wakeTimeForInput(input), afterWake: async () => { syncDue(); } });
    // The Goal is read as the caller before its linked material is, so the material of a Goal the caller cannot read is not given.
    const linkedContext = async (input: LinkedContextInput, caller: ActionExecutionContext) => {
      const actions = services?.actions;
      if (!actions) throw new ActionError("actions.connection_required", "尚未接通 Goal 服务");
      await actions.invokeQuery(GOAL_CONTRACT, { goal_id: input.goal_id });
      await caller.beforeEffect();
      return readLinkedFeedContext(feed, projectId, input, hydrate);
    };
    const delegation = services?.actions?.directory;
    const subjects: ActionClient | undefined = delegation && actionClientOf(delegation);
    // Inbox's open entries, through its public read; without Inbox (removed or turned off) there are none to show or plan for.
    const stageInboxEntries = async (): Promise<readonly AttentionEntryRecord[]> => {
      const actions = services.actions!;
      const availability = actions.availability(FEED_STAGE_INBOX_READ);
      if (!availability.available && ["actions.dependency_missing", "actions.plugin_disabled"].includes(availability.code ?? "")) return [];
      // Inbox pages its list; the stage and the information plan show every open entry, so read to the last page.
      const entries: AttentionEntryRecord[] = [];
      let cursor: string | null = null;
      do {
        const page: Page<AttentionEntryRecord> = await actions.invokeQuery<PageRequest, Page<AttentionEntryRecord>>(FEED_STAGE_INBOX_READ, { cursor });
        entries.push(...page.items);
        cursor = page.next_cursor;
      } while (cursor !== null);
      return entries;
    };
    const presentationRecords = feedPresentationRecords(ports.sql);
    const bindings: ActionHandlerBinding[] = [
      ...createFeedPresentationHandlers(projectId, presentationRecords, new SourcesModule(ports.sql).query),
      ...createFeedContentHandlers(feed, projectId, hydrate, subjects ? async (subject, caller) => (await resolveActionSubject(subjects, caller, subject)).context : undefined, sourceCategories),
      ...createFeedRunsHandlers(projectId, { feed: () => feed }), ...createFeedQueryHandlers(feed, projectId, { hydrate, authStatus: connector ? () => runtimeConnectorStatus(connector) : later("连接状态"), linkedContext,
        stage: { sourceCatalog: vocabulary ? () => feedSourceCatalog(vocabulary) : noVocabulary, recommendations: sceneRuntime.selection.recommendations,
          sourcePresentations: async sources => Object.fromEntries(await Promise.all(sources.flatMap(source => {
            const id = feedSourcePresentationId(source);
            return id ? [(async () => [source.source_id, await (vocabulary ?? noVocabulary()).presentation(id, { cursor: source.cursor })] as const)()] : [];
          }))),
          sourceMessages: sourceIds => presentationRecords.sourceRecentTitles(sourceIds, 3),
          inboxEntries: stageInboxEntries,
          promoteAvailable: async () => delegation ? promoteOffered(await delegation.discover()) : false,
        } }),
      createFeedInformationPlanHandler(feed, projectId, { model: services.model, inboxEntries: stageInboxEntries,
        ...(delegation ? { checkTarget: (reference, input) => delegation.check(reference, input) } : {}) }),
      ...createFeedRuleHandlers(feed, projectId, hydrate, sceneRuntime.selection, (caller, body) => writer.commit(caller, body)),
      // The platform's notifications are written in one commit, as the platform's notification service; a judgment that fails afterwards keeps the item and comes back as the receipt's code.
      ...createFeedNotificationHandlers(projectId, { feed: () => feed }),
      ...createFeedInboxHandlers(feed, projectId, {
        hydrate,
        authorize: authorizeRuntimeSource(connections),
        briefs: async ({ item_ids, source_ids }) => {
          const categories = await sourceCategories();
          const items = presentationRecords.briefItems(item_ids, categories);
          const sources = presentationRecords.briefSources(source_ids, categories);
          return {
            items: item_ids.flatMap(id => { const row = items.get(id); return row ? [row] : []; }),
            sources: source_ids.flatMap(id => { const row = sources.get(id); return row ? [row] : []; }),
          };
        },
        readContentItem: itemId => feedItemRecord(presentationRecords.contentItem(projectId, itemId)),
      }),
      // Disconnecting or deleting an account source also takes the person's binding off it (after the commit, as the platform's own binding
      // is not Feed's): a deleted source keeps no account bound to it.
      ...sourceHandlers.map(binding => {
        const definition = RELEASES_ACCOUNT.find(action => action.capability_id === binding.capability_id);
        if (!definition || !connections) return binding;
        return bindActionHandler(definition, (input, caller) => {
          const source = feed.sources.get(projectId, input.source_id);
          return Promise.resolve(binding.handle(caller, input)).then(async result => { if (connectorSlotOf(source) !== null) await releaseRuntimeAccount(connections, source); return result; });
        }, binding);
      }),
      ...createFeedItemHandlers(feed, projectId, { inboxActive: itemId => feed.listInboxEntries(projectId)
        .some(entry => entry.subject_type === "feed_item" && entry.subject_id === itemId && (entry.status === "open" || entry.status === "in_progress")),
        // Goals is asked through the caller's directory; without it (`actions:delegate` not given) there is no Goal service to ask, and the promotion stays unavailable.
        promote: delegation ? (input, caller) => promoteFeedItemToGoal({ feed, goals: feedGoalsThroughDirectory(delegation), hydrateItem: hydrate,
          transaction: operation => writer.commit(caller, operation), beforeEffect: () => caller.beforeEffect(),
          // The fact Goals reads from the delegated call (S-43, BL-803): the Runtime saw this promotion entered as the person's own call.
          by_person: caller.direct_person_entry === true }, input) : undefined,
        promoteAvailable: delegation ? async () => promoteOffered(await delegation.discover()) : undefined }),
    ];
    const declared = new Set(FEED_PROJECT_ACTIONS.map(idOf)), own = new Set([...SELF_COMMITTING, WAKE].map(idOf));
    const mine = bindings.filter(binding => declared.has(idOf(binding)));
    syncDue();
    // What no call sets right: the evidence ledger names every body the library keeps, and an account source follows its account. An event
    // delivery has no action scope of its own, so it only wakes the kept job, which has.
    const watch = createConnectionWatch();
    keepFeedReconcile(services?.background, { feed, projectId, connections, commit: (control, body) => writer.commitAs(control, FEED_RECONCILE_ACTOR, body),
      hold: evidence ? holdBodies : undefined,
      onSourceStateChanged: syncDue }, watch);
    // The page's requests only adapt HTTP to Feed's own actions, called as the person who made the request (their authority, not Feed's).
    const person = services?.actions;
    const routes = (feedManifest.routes ?? []).map(({ route_id }) => ({ route_id, async handle(request: PluginRouteRequest) {
      if (!person) throw new ActionError("actions.unredeemed", "Feed 需要动作服务才能答页面的请求");
      // The source catalog is not answered here: the vocabulary is read only inside Feed's own action or job (S-97); the page has the shell's.
      const handlers = createFeedRouteHandlers({ actions: { invoke: (definition, input) => person.invoke(definition, input, request.execution) } });
      return handlers[route_id]!({ params: request.params, request: { method: request.method, pathname: request.pathname,
        query: new URLSearchParams(request.query), body: request.body && typeof request.body === "object" && !Array.isArray(request.body) ? request.body as Record<string, unknown> : {} } });
    } }));
    return {
      syncProjections: liveFeedProjections({
        ...(services?.background && evidence
          ? { holdSyncedBodies: (groups) => watch.enqueueHold(groups) }
          : {}),
        onBodiesApplied: () => watch.bodiesChanged(),
        onSourcesApplied: syncDue,
      }),
      views: [feedUiContribution],
      action_scenes: [sceneRuntime.handler],
      routes,
      onDue: async (entry, delivery) => {
        if (entry.source === "plugin" && entry.entry_key === FEED_WAKE_OBJECT && person) {
          await person.invoke(WAKE, {
            job_id: `due:${FEED_WAKE_OBJECT}`, plugin_id: feedManifest.plugin_uuid, capability_id: WAKE.capability_id,
            object_ref: FEED_WAKE_OBJECT, due_at: entry.due_at,
          }, { signal: delivery.signal, beforeEffect: async () => delivery.beforeEffect(), assert_authority_current: () => delivery.beforeEffect() });
        }
        return {};
      },
      onEvent: (_event, delivery) => { delivery.beforeEffect(); watch.changed(); }, actions: [
      ...feedPublicationHandlers(projectId, feed, writer, services.fixedVersions!),
      ...writer.writing(FEED_PROJECT_ACTIONS.filter(definition => !own.has(idOf(definition))), mine.filter(binding => !own.has(idOf(binding))),
        capabilityId => { if (WAKE_SENSITIVE.has(capabilityId)) syncDue(); }),
      // These handlers use the same writer at each of their own commit points.
      ...mine.filter(binding => own.has(idOf(binding))),
    ] };
  } };
}
