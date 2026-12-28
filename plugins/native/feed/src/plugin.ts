import { feedSyncProjection, liveFeedProjections } from "./sync-projection.js";
import type { Page, PageRequest } from "@molis-ai/molis-work-contracts/platform/refresh";
import { resolveActionSubject } from "@molis-ai/molis-work-plugin-sdk";
import { createFeedInformationPlanHandler } from "./information-plan.js";
import { createFeedPresentationHandlers, feedPublicationHandlers } from "./platform-actions.js";
import { promptBodies } from "./native-markdown.js";
import { releaseHeldHistory, releaseHistoryPages } from "./source-history.js";
import { ActionError, bindActionHandler, type ActionCallContext, type ActionClient, type ActionExecutionContext, type ActionHandlerBinding, type ActionSubject } from "@molis-ai/molis-work-contracts/platform/actions";
import { SOURCE_PULL_EVIDENCE_UNAVAILABLE } from "@molis-ai/molis-work-contracts/platform/plugin-source-pull";
import type { PluginDefinition, PluginRouteRequest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { feedPresentationRecords } from "./store/presentation.js";
import { SourcesModule } from "./store/sources.js";
import { assembleFeedApplication, type FeedApplication } from "./application.js";
import { FeedAttachments } from "./attachments.js";
import { askForAttachments } from "./store/attachments.js";
import { feedItemRecord } from "./application-support.js";
import { feedArtifactPreviewHandler, createFeedContentHandlers } from "./content-actions.js";
import { FEED_CAPTURE_ARTIFACT_TYPE_ID, FEED_CONTENT_LEDGER_BATCH, FEED_PLUGIN_ID, isFeedBodyRef, type FeedContentRelease } from "./constants.js";
import { createFeedJudgments, feedHomeJudgmentTrigger, feedInboxJudgmentTrigger } from "./judgments.js";
import { createFeedInboxHandlers } from "./inbox-actions.js";
import type { LinkedContextInput } from "./page-schema.js";
import { connectorSlotOf, feedSourcePresentationId, type FeedHydrate } from "./helpers.js";
import { createFeedItemHandlers, promoteOffered } from "./item-actions.js";
import { createGoalThroughDirectory, promoteFeedItemToGoal } from "./goal-promotion.js";
import { feedManifest } from "./manifest.js";
import { NewMail } from "./new-mail.js";
import { FeedOutRuleStore } from "./out-rules.js";
import { createFeedQueryHandlers, FEED_STAGE_INBOX_READ, readLinkedFeedContext } from "./query-actions.js";
import { createFeedRuleHandlers } from "./rule-actions.js";
import { createFeedRouteHandlers } from "./route-handlers.js";
import { createFeedRuntimePorts } from "./runtime-ports.js";
import { createFeedWriter } from "./runtime-writes.js";
import { createFeedSourceHandlers, feedSourceActions } from "./source-actions.js";
import { feedSourceCatalog, FeedSourceService } from "./source-service.js";
import { createFeedSourceSyncLease } from "./source-sync-support.js";
import { dueSourceId, FEED_PROJECT_ACTIONS, GOAL_CONTRACT, SELF_COMMITTING, syncFeedDue } from "./runtime-actions.js";
import type { AttentionEntryRecord } from "@molis-ai/molis-work-contracts/modules/attention-resumption";
import { feedUiContribution } from "./ui.js";
import { authorizeRuntimeSource, createRuntimeConnectorSync, releaseRuntimeAccount, runtimeConnectorStatus } from "./runtime-connector.js";
import { SignalsModule } from "./store/index.js";
import { createConnectionWatch, FEED_RECONCILE_ACTOR, keepFeedReconcile } from "./runtime-reconcile.js";

const idOf = (value: { capability_id: string }) => `${value.capability_id}`;
/** The source actions after which an account source holds no account any more. */
const RELEASES_ACCOUNT = [feedSourceActions.disconnect, feedSourceActions.delete];
/** Commands whose writes can change whether or when a Feed source needs an automatic scheduled wakeup. */
const WAKE_SENSITIVE = new Set([
  feedSourceActions.register.capability_id,
  feedSourceActions.update.capability_id,
  feedSourceActions.schedule.capability_id,
  feedSourceActions.enabled.capability_id,
  feedSourceActions.stop.capability_id,
  feedSourceActions.disconnect.capability_id,
]);

/**
 * Feed as a Plugin Runtime plugin, one instance per project (specs/archive/repository-anti-corruption/slices/feed-inbox-runtime-plugins.md §11).
 * The application owns its runtime and demo facts. Its tables are the plugin's own library, its Inbox
 * entries are Attention's (`services.attention`), its links to Goals the Context Ledger's, what its out rules capture is kept
 * as fixed versions after the commit (`services.fixedVersions`), its journal is the project's, and its retained bodies are read through the platform (`services.sourcePull.evidence`). Writes happen only inside `createFeedWriter`'s commit.
 */
export function createFeedPlugin(): PluginDefinition {
  return { manifest: feedManifest,
    syncProjection: feedSyncProjection,
    prompt_bodies: promptBodies, async start(context) {
    // No start-time check of every declared permission: each platform service asks the permission service when it is used (batch 113 P3),
    // so a pull the person has not allowed (or turned off) is refused on its own and the rest of Feed runs.
    const projectId = context.project_id, services = context.services;
    const database = services?.database, attention = services?.attention, contextLedger = services?.contextLedger, fixedVersions = services?.fixedVersions;
    if (!projectId) throw new ActionError("actions.scope_mismatch", "Feed runs only inside a project", { text_key: "common.error.forbidden" });
    if (!database || !attention || !contextLedger || !fixedVersions) throw new ActionError("actions.unredeemed", "Feed requires the partition database, attention, context ledger and fixed versions", { text_key: "common.error.unavailable" });
    // The capture rules' judgments, Home's and the Inbox's: the platform's judgments and action directory.
    const judgments = services?.judgments, directory = services?.actions?.directory;
    if (!judgments || !directory) throw new ActionError("actions.unredeemed", "Feed requires judgments and the action directory", { text_key: "common.error.unavailable" });
    const ports = createFeedRuntimePorts({ projectId, database, attention, contextLedger });
    const evidenceBodies = services?.sourcePull?.evidence, ownerFiles = services?.ownerFiles;
    // A body that is gone, or that cannot be read, is unavailable and never makes the item unreadable; a call that is cancelled or no longer allowed fails.
    const hydrate: FeedHydrate = async item => {
      if (!item.materials.some(material => material.content_ref && isFeedBodyRef(material.content_ref))) return item;
      return { ...item, materials: await Promise.all(item.materials.map(async material => {
        if (!material.content_ref || !isFeedBodyRef(material.content_ref)) return material;
        let content: string | null = null;
        try { if (evidenceBodies) content = await evidenceBodies.read(material.content_ref); }
        catch (error) {
          if (!(error instanceof ActionError && error.code === SOURCE_PULL_EVIDENCE_UNAVAILABLE)) throw error;
        }
        return content === null ? { ...material, content: null, content_available: false } : { ...material, content, content_available: true };
      })) };
    };
    // The triggers read the application they are part of, once it exists: they run only when a call judges, long after this assembly.
    let assembled: FeedApplication | undefined;
    const application = (): FeedApplication => assembled ?? ((): never => { throw new ActionError("actions.execution_failed", "Feed assembly is incomplete", { text_key: "common.error.internal" }); })();
    const executing = (caller: ActionCallContext | undefined): ActionExecutionContext => {
      if (caller && typeof (caller as Partial<ActionExecutionContext>).beforeEffect === "function") return caller as ActionExecutionContext;
      throw new ActionError("actions.execution_failed", "Feed judges only inside a running action", { text_key: "common.error.internal" });
    };
    const judging = createFeedJudgments({ projectId, feed: application, judgments, hydrate, commit: (caller, body) => writer.commit(caller, body) });
    const feed = assembleFeedApplication({ sql: ports.sql, ledger: ports.ledger, attention: ports.attention, deferCapture: ports.deferCapture, appendEvent: ports.appendEvent,
      subscribeInboxCreated: ports.subscribeInboxCreated, outRules: new FeedOutRuleStore(ports.sql),
      projectId,
      captureJudgment: async ({ item_id, rule_id }, caller) => {
        if (!judging.ready(rule_id)) return "waiting";
        await judging.judge(item_id, rule_id, executing(caller));
      },
      homeJudgment: feedHomeJudgmentTrigger({ projectId, directory: () => directory }), inboxJudgment: feedInboxJudgmentTrigger({ projectId, directory: () => directory }),
      commitJudged: (body, caller) => writer.commit(executing(caller), body) });
    assembled = feed;
    const writer = createFeedWriter(database, ports, services.ui, { feed: application, versions: fixedVersions });
    const syncDue = () => syncFeedDue(services?.due, feed, projectId);
    const commitSource = <T>(caller: ActionExecutionContext, operation: () => T) => writer.commit(caller, operation, syncDue);
    const newMail = services.notifications && new NewMail({ projectId, sql: ports.sql, sources: () => feed.sources, notifications: services.notifications });
    const later = (what: string) => (): never => { throw new ActionError("actions.dependency_missing", `Feed lacks the ${what} service`, { text_key: "common.error.unavailable" }); };
    const sourcePull = services?.sourcePull;
    const vocabulary = sourcePull?.vocabulary, noVocabulary = later("source presentation");
    // An account source is read with the account the person bound to it: both services come with the two optional permissions (`connections:use`, `sources:pull_connector`).
    const connections = services?.connections, connector = sourcePull?.connector, signals = new SignalsModule(ports.sql);
    const sourceCategories = async () => new Map((await connector?.catalog() ?? []).map(entry => [entry.service_id, entry.category] as const));
    // The platform's evidence ledger, with this partition and installation stamped by the Host: no body is written before it has been told.
    const evidence = services?.evidence;
    const holdBodies = async (sourceId: string, contentRefs: readonly string[]): Promise<void> => {
      if (!evidence) throw new ActionError("actions.dependency_missing", "Feed needs evidence:collect to hold bodies", { text_key: "common.error.unavailable" });
      const bodies = contentRefs.filter(isFeedBodyRef);
      if (bodies.length > 0) await evidence.hold(sourceId, bodies);
    };
    const evidenceOrRefuse = () => {
      if (!evidence) throw new ActionError("actions.dependency_missing", "Feed needs evidence:collect to release bodies", { text_key: "common.error.unavailable" });
      return evidence;
    };
    const giveBack = (outcome: { bodies_deleted: number; bodies_kept: number }): FeedContentRelease => ({ bodies_deleted: outcome.bodies_deleted, bodies_kept: outcome.bodies_kept, complete: true });
    const lease = createFeedSourceSyncLease();
    const appendEvent = (project: string, sourceId: string, type: string, reason: string, payload: Record<string, unknown> = {}) =>
      ports.appendEvent(project, "feed_source", sourceId, type, reason, payload, new Date().toISOString());
    // Writes of a sync or a deletion happen after they have waited, so each is a commit of this call's own (`commit`); the plain
    // source actions run inside the action's own transaction and need no transaction of their own.
    const sourcesFor = (caller: ActionExecutionContext) => new FeedSourceService({ feed, caller, acquireSync: lease, appendEvent, transaction: operation => operation(),
      commit: operation => commitSource(caller, operation),
      sourcePull,
      reclaimContent: async (source, refs) => {
        const bodies = refs.filter(isFeedBodyRef);
        for (let i = 0; i < bodies.length; i += FEED_CONTENT_LEDGER_BATCH) {
          await evidenceOrRefuse().reclaim(source.source_id, bodies.slice(i, i + FEED_CONTENT_LEDGER_BATCH));
        }
      },
      holdContent: (source, contentRefs) => holdBodies(source.source_id, contentRefs),
      // Runs after the source deletion commit so a failed or revoked commit never deletes live evidence bodies.
      releaseHistory: input => {
        const releasePorts = {
          reclaim: async (unreferenced: string[]) => giveBack(await evidenceOrRefuse().reclaim(input.source_id, unreferenced)),
          release: async (candidates: string[]) => giveBack(await evidenceOrRefuse().release(input.source_id, candidates)),
        };
        return input.holding
          ? releaseHeldHistory(input.holding, releasePorts)
          : releaseHistoryPages(feed, input.source_id, releasePorts);
      } }, projectId);
    const connectorSync = (caller: ActionExecutionContext) => {
      if (!connections || !connector) throw new ActionError("actions.dependency_missing", "Account source services are unavailable to Feed", { text_key: "feed.error.account-source-permission" });
      return createRuntimeConnectorSync({ feed, caller, projectId, wantAttachments: itemId => { askForAttachments(ports.sql, itemId, new Date().toISOString()); attachments.wake(); }, sql: ports.sql, signals: signals.commands, services: { connections, connector }, commit: operation => commitSource(caller, operation),
        acquireSync: lease, appendEvent });
    };
    const attachments = new FeedAttachments({ feed, projectId, sql: ports.sql, files: ownerFiles, connector, materials: services?.materials });
    const sourceHandlers = createFeedSourceHandlers(projectId, { feed: () => feed, sources: sourcesFor, connectorSync, accountSources: connector, afterWake: syncDue,
      tellNewMail: async (sourceId, from, caller) => newMail?.tell(sourceId, from, body => writer.commit(caller, body)) });
    // The Goal is read as the caller before its linked material is, so the material of a Goal the caller cannot read is not given.
    const linkedContext = async (input: LinkedContextInput, caller: ActionExecutionContext) => {
      const actions = services?.actions;
      if (!actions) throw new ActionError("actions.unavailable", "Goal context requires the action service", { text_key: "feed.error.goals-unavailable" });
      await actions.invokeQuery(GOAL_CONTRACT, { goal_id: input.goal_id });
      await caller.beforeEffect();
      return readLinkedFeedContext(feed, projectId, input, hydrate);
    };
    const delegation = services?.actions?.directory;
    const subjects: ActionClient | undefined = delegation && { discover: () => delegation.discover(), discoverOne: (_caller, reference) => delegation.discoverOne(reference), invoke: (_caller, reference, input) => delegation.invoke(reference, input) };
    const readSubject = subjects ? async (subject: ActionSubject, caller: ActionCallContext) => (await resolveActionSubject(subjects, caller, subject)).context : undefined;
    /** Its owner answers for a goal that can still take work, and refuses one that is gone, archived or in the trash. */
    const goalLive = async (caller: ActionCallContext, id: string) => {
      try { await resolveActionSubject(subjects!, caller, { kind: "goal", id }, undefined, undefined, "header"); return true; }
      catch (error) { if (error instanceof ActionError && error.code === "actions.subject_unavailable") return false; throw error; }
    };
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
        entries.push(...page.items.filter(entry => entry.owner_plugin_uuid === FEED_PLUGIN_ID));
        cursor = page.next_cursor;
      } while (cursor !== null);
      return entries;
    };
    const presentationRecords = feedPresentationRecords(ports.sql);
    const bindings: ActionHandlerBinding[] = [
      ...createFeedPresentationHandlers(projectId, presentationRecords, new SourcesModule(ports.sql).query),
      feedArtifactPreviewHandler(versionUuid => fixedVersions.readJson(versionUuid, FEED_CAPTURE_ARTIFACT_TYPE_ID)),
      ...createFeedContentHandlers(feed, projectId, hydrate, readSubject, sourceCategories),
      ...createFeedQueryHandlers(feed, projectId, { hydrate, attachments: item => attachments.views(item), authStatus: connector ? () => runtimeConnectorStatus(connector) : later("connection status"), linkedContext, pulling: sourceId => lease.held(projectId, sourceId),
        stage: { sourceCatalog: connector ? () => feedSourceCatalog(connector) : noVocabulary, recommendations: judging.selection.recommendations,
          sourcePresentations: async (sources, catalog) => Object.fromEntries(await Promise.all(sources.flatMap(source => {
            const id = feedSourcePresentationId(source, catalog);
            return id ? [(async () => [source.source_id, await (vocabulary ?? noVocabulary()).presentation(id, { cursor: source.cursor })] as const)()] : [];
          }))),
          sourceMessages: sourceIds => presentationRecords.sourceRecentTitles(sourceIds, 3),
          inboxEntries: stageInboxEntries,
          promoteAvailable: async () => delegation ? promoteOffered(await delegation.discover()) : false,
        } }),
      ...attachments.handlers((caller, body) => writer.commit(caller, body)),
      createFeedInformationPlanHandler(feed, projectId, { model: services.model, inboxEntries: stageInboxEntries,
        ...(delegation ? { checkTarget: (reference, input) => delegation.check(reference, input) } : {}) }),
      ...createFeedRuleHandlers(feed, projectId, hydrate, judging.selection, (caller, body) => writer.commit(caller, body)),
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
          return Promise.resolve(binding.handle(caller, input)).then(async result => { attachments.tidy(); if (connectorSlotOf(source) !== null) await releaseRuntimeAccount(connections, source); return result; });
        }, binding);
      }),
      ...createFeedItemHandlers(feed, projectId, { inboxActive: itemId => feed.listInboxEntries(projectId)
        .some(entry => entry.subject_type === "feed_item" && entry.subject_id === itemId && (entry.status === "open" || entry.status === "in_progress")),
        // The goal is made through the caller's directory; without it (`actions:delegate` not given) there is nobody to ask, and the promotion stays unavailable.
        ...(delegation ? { promotion: {
          run: (itemId, caller) => promoteFeedItemToGoal({ feed, goalLive: goalId => goalLive(caller, goalId), createGoal: input => createGoalThroughDirectory(delegation, input),
            transaction: operation => writer.commit(caller, operation), beforeEffect: () => caller.beforeEffect() }, projectId, itemId),
          availability: () => services!.actions!.availability(GOAL_CONTRACT),
          offered: async () => promoteOffered(await delegation.discover()) } } : {}) }),
    ];
    const declared = new Set(FEED_PROJECT_ACTIONS.map(idOf)), own = new Set([...SELF_COMMITTING].map(idOf));
    const mine = bindings.filter(binding => declared.has(idOf(binding)));
    const commands = new Set(FEED_PROJECT_ACTIONS.filter(definition => definition.operation === "command").map(idOf));
    /** Any command may have read the last of a batch, or stopped its source. What was done stands, also when taking down does not work. */
    const settling = (binding: ActionHandlerBinding): ActionHandlerBinding => !newMail || !commands.has(idOf(binding)) ? binding : { ...binding, handle: async (caller, input) => {
      const result = await binding.handle(caller, input);
      await newMail.settleFinished(body => writer.commit(caller, body)).catch(() => undefined);
      return result;
    } };
    syncDue();
    // What no call sets right: the evidence ledger names every body the library keeps, and an account source follows its account. An event
    // delivery has no action scope of its own, so it only wakes the kept job, which has.
    const watch = createConnectionWatch();
    keepFeedReconcile(services?.background, { feed, projectId, connections, commit: (control, body) => writer.commitAs(control, FEED_RECONCILE_ACTOR, body),
      hold: evidence ? holdBodies : undefined,
      onSourceStateChanged: syncDue,
      settleNewMail: async control => newMail?.settleFinished(body => writer.commitAs(control, FEED_RECONCILE_ACTOR, body)) }, watch);
    attachments.keep(services?.background, (control, body) => writer.commitAs(control, FEED_RECONCILE_ACTOR, body));
    // The page's requests only adapt HTTP to Feed's own actions, called as the person who made the request (their authority, not Feed's).
    const person = services?.actions;
    const routes = (feedManifest.routes ?? []).map(({ route_id }) => ({ route_id, async handle(request: PluginRouteRequest) {
      if (!person) throw new ActionError("actions.unredeemed", "Feed page requests require the action service", { text_key: "common.error.unavailable" });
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
        onBodiesApplied: () => { watch.bodiesChanged(); attachments.tidy(); },
        onSourcesApplied: () => { syncDue(); watch.changed(); },
      }),
      views: [feedUiContribution],
      routes,
      onDue: async (entry, delivery) => {
        const source_id = entry.source === "plugin" ? dueSourceId(entry.entry_key) : null;
        if (source_id !== null && person) {
          await person.invoke(feedSourceActions.wake, { source_id, due_at: entry.due_at }, { signal: delivery.signal, beforeEffect: async () => delivery.beforeEffect(), assert_authority_current: () => delivery.beforeEffect() });
        }
        return {};
      },
      onEvent: (_event, delivery) => { delivery.beforeEffect(); watch.changed(); }, actions: [
      ...feedPublicationHandlers(projectId, feed, writer, fixedVersions),
      ...writer.writing(FEED_PROJECT_ACTIONS.filter(definition => !own.has(idOf(definition))), mine.filter(binding => !own.has(idOf(binding))),
        capabilityId => { if (WAKE_SENSITIVE.has(capabilityId)) syncDue(); }).map(settling),
      // These handlers use the same writer at each of their own commit points.
      ...mine.filter(binding => own.has(idOf(binding))).map(settling),
    ] };
  } };
}
