import { AsyncLocalStorage } from "node:async_hooks";
import { existsSync, lstatSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import {
  ActionError, LOCAL_PERSON_ACTOR_ID, PERSONAL_SPACE_PROJECT_ID, READ_ONLY_EFFECTS, WORKFLOW_CONTENT_SCHEMAS,
  actionViewFor, bindActionHandler, narrowAllowedEffects, requireSynchronous,
  type ActionCallContext, type ActionClient, type ActionExecutionContext, type ActionHandlerBinding,
  type ActionRegistryPort, type ActionSubjectContext, type ActionView, type BoundActionClient, type WorkflowItemRef,
} from "@molis-ai/molis-work-contracts/platform/actions";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import type { MaterialRef } from "@molis-ai/molis-work-contracts/platform/project-materials";
import {
  PLACEMENT_PROVIDER_ID, placementActions, placementAttachActions, publishingActions,
  type PlacedObject, type PlacementConvertRequest, type PlacementCreateRequest, type PlacementSpaceView,
} from "@molis-ai/molis-work-contracts/services/placement";
import { compileActionSchema } from "@molis-ai/molis-work-kernel";
import { CONTEXT_LEDGER_HOME_TABLES, createContextLedger } from "@molis-ai/molis-work-module-context-ledger";
import { isRecord } from "@molis-ai/molis-work-plugin-sdk";
import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import {
  CarrySettling, PLACEMENT_LEDGER_ACCESS, PlacementService, placementRelationsFor,
  publishedVersionUuids as readPublishedVersionUuids,
  type PlacementPorts, type PublishingService,
} from "@molis-ai/molis-work-service-placement";
import {
  FIXED_VERSIONS_TABLE, fixedVersionRows, openAssetBlobStore, openHomeBlockDatabase, openHomeSqliteFile, registerHomeTables,
  type FixedVersionsDatabase,
} from "@molis-ai/molis-work-storage";
import { raisePublishedNotices } from "./assistant/assistant-connection-notices.js";
import { ledgerDatabase } from "./context-onboarding-store.js";
import { sameReference } from "./contextual/contextual-service.js";
import { effectivePluginManifests } from "./effective-plugin-manifests.js";
import { PLACEMENT_BASELINE, PLACEMENT_HOME_TABLES } from "./home-plugin-store.js";
import { hostLog } from "./host-log.js";
import { liveObservation } from "./observation-live.js";
import { assertOwnPartitionFile, partitionPluginScope } from "./partition-plugin-scope.js";
import { isPersonalSpace } from "./personal-space.js";
import { pluginRouteControl } from "./plugin-actions-client.js";
import { pluginPageRequest, pluginPagesFor } from "./plugin-page-authority.js";
import { keptVersionsChanged } from "./plugin-route-operations.js";
import { createPublishing, publishingHandlers, type PublishingHostPorts } from "./publishing-host.js";
import { hasPersonalLibrary, onPublishingArrived, publisherOf, withPartitionLibrary } from "./publishing-record.js";
import { homeChanged, homeReference as ref, observeSurfaceCommand, type SurfaceReceiver } from "./surface-home-display.js";
import { localizeActionErrorResponse } from "./ui-error-words.js";
import { readLocalWebBody as readBody, requestAbortSignal, sendLocalWebJson as sendJson, writeLocalJson } from "./web-http.js";

export { PLACEMENT_BASELINE, PLACEMENT_HOME_TABLES };

// ---- Placement call lifetime & authority ports ----

export function placementCallPorts(ports: PlacementPorts, origin: ActionExecutionContext, alive: () => boolean): PlacementPorts {
  const assertAlive = () => { if (!alive()) throw new ActionError("actions.expired", "Placement service closed", { text_key: "common.error.conflict" }); };
  const assertCurrent = () => {
    assertAlive();
    origin.signal?.throwIfAborted();
    requireSynchronous(origin.assert_authority_current?.(), "Final authority check must be synchronous");
  };
  return { ...ports,
    beforeEffect: async () => { await origin.beforeEffect(); assertCurrent(); },
    ledger: { ...ports.ledger, commands: new Proxy(ports.ledger.commands, { get(target, key) {
      const value: unknown = Reflect.get(target, key);
      return typeof value === "function" ? (...args: unknown[]) => { assertCurrent(); return Reflect.apply(value, target, args); } : value;
    } }) },
    titles: { get: (kind, id) => ports.titles.get(kind, id), set: (kind, id, title) => { assertCurrent(); ports.titles.set(kind, id, title); } },
    scope: async projectId => {
      const { client, caller } = await ports.scope(projectId);
      assertCurrent();
      return { client, caller: { ...caller,
        signal: caller.signal && origin.signal ? AbortSignal.any([caller.signal, origin.signal]) : origin.signal ?? caller.signal,
        validate_authority: async reference => { await origin.beforeEffect(); await caller.validate_authority?.(reference); },
        assert_authority_current: (reference, permissions) => {
          assertCurrent();
          requireSynchronous(caller.assert_authority_current?.(reference, permissions), "Final authority check must be synchronous");
        },
      } };
    },
    revert: async projectId => {
      assertAlive();
      const { client, caller } = await ports.scope(projectId);
      return { client, caller: { ...caller,
        validate_authority: async reference => { await caller.validate_authority?.(reference); },
        assert_authority_current: (reference, permissions) => {
          assertAlive();
          requireSynchronous(caller.assert_authority_current?.(reference, permissions), "Final authority check must be synchronous");
        },
      } };
    },
  };
}

// ---- Surface-bound placement call projection ----

type Effect = "describe" | "link" | "convert";
export type SurfacePlacementCall = {
  effect: Effect; source: PlacedObject; reader: ActionView; receiver?: SurfaceReceiver;
  client: ActionClient; actor: string; project: string; revision?: string;
  beforeWrite?(): void;
  checkedRevision?: string; committed?: true; consumed?: true;
};

const selection = new AsyncLocalStorage<SurfacePlacementCall>();
const sameItem = (a: { kind: string; id: string }, b: { kind: string; id: string }) => a.kind === b.kind && a.id === b.id;
const receiverResult = compileActionSchema(WORKFLOW_CONTENT_SCHEMAS.receive.output);

export async function withSurfacePlacementCall<Result>(bound: SurfacePlacementCall, run: () => Promise<Result>): Promise<Result> {
  try {
    const result = await selection.run(bound, run);
    if (!bound.consumed) throw homeChanged();
    return result;
  } catch (cause) {
    if (!bound.committed || cause instanceof ActionError && cause.code === "actions.outcome_unknown") throw cause;
    throw new ActionError("actions.outcome_unknown", "Placement accepted without a verifiable result", { cause, text_key: "common.error.outcome-unknown" });
  }
}

export function surfacePlacementCallPorts(ports: PlacementPorts, origin: ActionExecutionContext, alive: () => boolean): PlacementPorts {
  const bound = selection.getStore();
  if (!bound || bound.consumed || origin.actor_id !== bound.actor || origin.project_id !== bound.project || origin.audience !== "user"
    || !origin.current_action || !sameReference(origin.current_action, { ...placementActions[bound.effect], provider_id: PLACEMENT_PROVIDER_ID }))
    return placementCallPorts(ports, origin, alive);
  bound.consumed = true;
  const { source, reader, receiver, client } = bound;
  let created: PlacedObject | undefined;
  const sourceRead = async (caller: ActionExecutionContext) => {
    const read = await client.invoke({ ...caller, query_only: true, allowed_effects: narrowAllowedEffects(caller.allowed_effects, READ_ONLY_EFFECTS) }, ref(reader), { subject_id: source.id }) as ActionSubjectContext;
    if (!sameItem(read.subject, source) || bound.revision !== undefined && read.revision !== bound.revision) throw homeChanged();
    bound.checkedRevision = read.revision;
    return read;
  };
  const safe = placementCallPorts({ ...ports, surfaceSource: source, async scope(project) {
    const forSource = project === source.project_id, forReceiver = receiver && project === bound.project;
    if (!forSource && !forReceiver) throw homeChanged();
    const views = () => [...new Set([...(forSource ? [reader] : []), ...(forReceiver ? [receiver.action, receiver.reader] : [])])];
    return { caller: origin, client: {
      discover: views,
      discoverOne: (_caller, reference) => actionViewFor(views(), reference),
      async invoke(caller, reference, input) {
        if (forSource && sameReference(reference, ref(reader)) && isRecord(input) && input.subject_id === source.id)
          return sourceRead({ ...origin, ...caller });
        if (forReceiver && sameReference(reference, ref(receiver.action))) {
          const target = ref(receiver.action);
          const observed = observeSurfaceCommand({ ...caller, async validate_authority(t) {
            await caller.validate_authority?.(t);
            await sourceRead(origin);
            bound.beforeWrite?.();
          }, assert_authority_current(t, permissions) {
            caller.assert_authority_current?.(t, permissions);
            if (!bound.committed) bound.beforeWrite?.();
          } }, target);
          let result: unknown;
          try { result = await client.invoke(observed.caller, target, input); }
          catch (error) { if (observed.mayHaveWritten(error)) bound.committed = true; throw error; }
          bound.committed = true;
          const subject = isRecord(result) && isRecord(result.subject) ? result.subject : undefined;
          if (receiverResult(result) !== true || !subject || subject.kind !== receiver.kind
            || typeof subject.id !== "string" || !subject.id.trim()) throw homeChanged();
          const item: WorkflowItemRef = { subject: { kind: receiver.kind, id: subject.id }, title: String((result as { title: unknown }).title) };
          created = { kind: receiver.kind, id: item.subject.id, project_id: bound.project };
          return item;
        }
        if (forReceiver && created && sameReference(reference, ref(receiver.reader)) && isRecord(input) && input.subject_id === created.id) {
          const result = await client.invoke({ ...caller, query_only: true, allowed_effects: narrowAllowedEffects(caller.allowed_effects, READ_ONLY_EFFECTS) }, ref(receiver.reader), input) as ActionSubjectContext;
          if (!sameItem(result.subject, created)) throw homeChanged();
          return result;
        }
        throw homeChanged();
      },
    } };
  } }, origin, alive);
  return { ...safe, async beforeEffect() {
    await safe.beforeEffect?.();
    if (bound.effect === "link") { await sourceRead(origin); bound.beforeWrite?.(); }
  } };
}

// ---- Kept-version carry on cross-partition move ----

export function carryKeptVersions(home: string, object: { readonly kind: string; readonly id: string }, ownerPluginId: string, from: string, to: string): boolean {
  if (from === to) return false;
  const source = libraryFile(home, from, ownerPluginId);
  if (!source) return false;
  const sourceDb = openHomeSqliteFile(source, { waitForLock: true });
  try {
    if (!hasFixedVersionsTable(sourceDb)) return false;
    const versions = fixedVersionRows(sourceDb as unknown as FixedVersionsDatabase).list(object.kind, object.id);
    if (!versions.length) return false;
    const published = from === PERSONAL_SPACE_PROJECT_ID ? publishedVersionUuids(home, versions.map(version => version.version_uuid)) : new Set<string>();
    const carry = versions.filter(version => !published.has(version.version_uuid));
    if (!carry.length) return false;
    const target = libraryFile(home, to, ownerPluginId);
    if (!target) throw new ActionError("placement.target_unavailable", "Target project has no library for this plugin", { text_key: "workbench.kept-version.error.target-unavailable" });
    const targetDb = openHomeSqliteFile(target, { waitForLock: true });
    try {
      if (!hasFixedVersionsTable(targetDb)) throw new ActionError("placement.target_unavailable", "Target library does not support fixed versions", { text_key: "workbench.kept-version.error.target-unavailable" });
      const rows = fixedVersionRows(targetDb as unknown as FixedVersionsDatabase);
      targetDb.exec("BEGIN IMMEDIATE");
      try {
        for (const version of carry) if (!rows.get(version.version_uuid)) rows.insert({ ...version, local_refs_json: null });
        rows.renumber(object.kind, object.id);
        targetDb.exec("COMMIT");
      } catch (error) { targetDb.exec("ROLLBACK"); throw error; }
    } finally { targetDb.close(); }
    openAssetBlobStore(home).relocate(ownerPluginId, carry.map(version => version.version_uuid), to);
    sourceDb.exec("BEGIN IMMEDIATE");
    try {
      const remove = sourceDb.prepare(`DELETE FROM ${FIXED_VERSIONS_TABLE} WHERE version_uuid = ?`);
      for (const version of carry) remove.run(version.version_uuid);
      sourceDb.exec("COMMIT");
    } catch (error) { sourceDb.exec("ROLLBACK"); throw error; }
    return true;
  } finally { sourceDb.close(); }
}

function libraryFile(home: string, partitionId: string, pluginId: string): string | null {
  const scope = partitionPluginScope(home, partitionId, pluginId, pluginId);
  const file = assertOwnPartitionFile(home, partitionId, scope.assertOwnPath(scope.libraryPath()));
  if (!existsSync(file)) return null;
  const stat = lstatSync(file);
  if (stat.isSymbolicLink() || !stat.isFile()) throw new ActionError("actions.forbidden", "Plugin library is not a regular file", { text_key: "common.error.forbidden" });
  return file;
}

function hasFixedVersionsTable(db: ReturnType<typeof openHomeSqliteFile>): boolean {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(FIXED_VERSIONS_TABLE));
}

function publishedVersionUuids(home: string, versionUuids: readonly string[]): Set<string> {
  if (!versionUuids.length || !hasPersonalLibrary(home)) return new Set();
  return withPartitionLibrary(home, PERSONAL_SPACE_PROJECT_ID, false, db => readPublishedVersionUuids(db, versionUuids));
}

// ---- Placement host wiring ----

export interface PlacementProjectRecord { project_id: string; display_name: string; database_path: string }

interface PlacementHostPorts {
  homeDirectory: string;
  registry: ActionRegistryPort;
  projects(): Promise<readonly PlacementProjectRecord[] | null>;
  open(record: PlacementProjectRecord): Promise<LocalHostProjectReference>;
  projectClient(reference: LocalHostProjectReference): ActionClient;
  ownerContext(reference: LocalHostProjectReference | undefined): Promise<ActionCallContext>;
  permissions: PublishingHostPorts["permissions"];
}

export interface PlacementHost {
  readonly service: PlacementService;
  readonly publishing: PublishingService;
  settlePublishing(): void;
  relationsFor(projectId: string, candidates: readonly PlacedObject[]): ReturnType<typeof placementRelationsFor>;
  close(): Promise<void>;
}

export function createPlacementHost(ports: PlacementHostPorts): PlacementHost {
  registerHomeTables(CONTEXT_LEDGER_HOME_TABLES);
  const db = openHomeBlockDatabase(ports.homeDirectory, PLACEMENT_HOME_TABLES);
  const ledger = createContextLedger(ledgerDatabase(db), {
    authorize: access => access.actor_id === PLACEMENT_LEDGER_ACCESS.actor_id && access.scope.kind === "personal" && access.scope.id === PLACEMENT_LEDGER_ACCESS.scope.id,
  });
  let closed = false;
  let closing: Promise<void> | undefined;
  const assertOpen = () => {
    if (closed || !db.isOpen) throw new ActionError("actions.expired", "Placement service closed", { text_key: "common.error.conflict" });
  };
  const record = async (projectId: string): Promise<PlacementProjectRecord> => {
    assertOpen();
    const found = (await ports.projects())?.find(project => project.project_id === projectId);
    assertOpen();
    if (!found) throw new ActionError("placement.project_missing", "Placement project not found", { text_key: "workbench.placement-actions.project-not-found" });
    return found;
  };
  const servicePorts: PlacementPorts = {
    ledger,
    spaces: async () => {
      assertOpen();
      const projects = await ports.projects() ?? [];
      assertOpen();
      const spaces: PlacementSpaceView[] = [{ project_id: PERSONAL_SPACE_PROJECT_ID, title: uiText.text("workbench.placement-actions.personal-space"), kind: "personal" }];
      for (const project of projects) if (!isPersonalSpace(project)) spaces.push({ project_id: project.project_id, title: project.display_name, kind: "project" });
      return spaces;
    },
    scope: async projectId => {
      assertOpen();
      const reference = await ports.open(await record(projectId));
      assertOpen();
      const caller = await ports.ownerContext(reference);
      assertOpen();
      return { client: ports.projectClient(reference), caller };
    },
    titles: {
      get: (kind, id) => {
        assertOpen();
        return (db.prepare("SELECT title FROM placement_titles WHERE kind = ? AND id = ?").get(kind, id) as { title: string } | undefined)?.title ?? null;
      },
      set: (kind, id, title) => {
        assertOpen();
        db.prepare("INSERT INTO placement_titles (kind, id, title, seen_at) VALUES (?, ?, ?, ?) ON CONFLICT(kind, id) DO UPDATE SET title = excluded.title, seen_at = excluded.seen_at")
          .run(kind, id, title, new Date().toISOString());
      },
    },
    text: (zh, vars) => uiText.text(zh, vars),
    publishes: kind => publisherOf(effectivePluginManifests(undefined, ports.homeDirectory), kind) !== null,
    carryKeptVersions: async (object, ownerPluginId, from, to) => {
      assertOpen();
      if (!carryKeptVersions(ports.homeDirectory, object, ownerPluginId, from, to)) return;
      for (const partitionId of [from, to]) keptVersionsChanged(pluginPagesFor(ports.homeDirectory), partitionId);
    },
  };
  const service = new PlacementService(servicePorts);
  const carrying = new CarrySettling({
    pendingCarryRecords: () => (closed || !db.isOpen ? [] : service.pendingCarryRecords()),
    settleCarries: () => (closed || !db.isOpen ? Promise.resolve(0) : service.settleCarries()),
  }, { isClosed: () => closed || !db.isOpen, settled: pass => {
    liveObservation(ports.homeDirectory)?.sink("home").bind({ kind: "background", entry: "background", actor_id: LOCAL_PERSON_ACTOR_ID, project_id: null })
      .record({ fact: "home.placement_carry_settle", outcome: pass.failed ? "failed" : pass.left < pass.pending ? "succeeded" : "no_action",
        stage: "settle", occurred_at: pass.started_at, detail: { pending: pass.pending, left: pass.left } });
  } });
  const publishingIn = (call: Pick<PlacementPorts, "scope" | "ledger">) => createPublishing({ homeDirectory: ports.homeDirectory, permissions: ports.permissions, scope: call.scope, ledger: call.ledger,
    projects: async () => (await servicePorts.spaces()).filter(space => space.kind === "project"),
    published: (caller, publication, projects) => {
      liveObservation(ports.homeDirectory)?.sink("home").bind({ kind: "background", entry: "background", actor_id: caller.audit_actor_id ?? caller.actor_id, project_id: null })
        .record({ fact: "home.placement_published", outcome: "succeeded", stage: "publish", occurred_at: publication.published_at,
          detail: { version_uuid: publication.version.asset_uuid, projects: projects.length, unfinished: projects.filter(project => !project.finished).length } });
      void servicePorts.spaces().then(spaces => raisePublishedNotices(ports.homeDirectory, { version_uuid: publication.version.asset_uuid, title: publication.version.snapshot.title },
        projects.map(({ partition_id, finished }) => ({ project_id: partition_id, finished, title: spaces.find(space => space.project_id === partition_id)?.title ?? partition_id })))).catch((error: unknown) => hostLog.warn("placement", "published_notice_failed", error));
    } });
  const publishing = publishingIn(servicePorts);
  const canPublish = () => !closed && hasPersonalLibrary(ports.homeDirectory);
  const settling = new CarrySettling({ pendingCarryRecords: () => (canPublish() ? publishing.unsettled() : []), settleCarries: async () => (canPublish() ? publishing.settle() : 0) },
    { isClosed: () => closed, retry: true, settled: pass => { if (pass.failed || pass.left) hostLog.warn("placement", "publishing_unsettled", null, { pending: pass.pending, left: pass.left }); } });
  const settlePublishing = () => { if (!closed) settling.kick(); };
  const stopArrivals = onPublishingArrived(ports.homeDirectory, partitionIds => {
    for (const partitionId of partitionIds) keptVersionsChanged(pluginPagesFor(ports.homeDirectory), partitionId);
    settlePublishing();
  });
  const settleCarries = () => { if (!closed) carrying.kick(); };
  const forCall = (caller: Parameters<ActionHandlerBinding["handle"]>[0]) => {
    settleCarries();
    return new PlacementService(surfacePlacementCallPorts(servicePorts, caller, () => !closed));
  };
  const handlers: ActionHandlerBinding[] = [
    bindActionHandler(placementActions.describe, (input, caller) => forCall(caller).describe(input.object)),
    bindActionHandler(placementActions.spaces, async (_input, caller) => ({ spaces: await forCall(caller).spaces() })),
    bindActionHandler(placementActions.related, async (input, caller) => ({ items: await forCall(caller).related(input.project_id) })),
    bindActionHandler(placementActions.locate, (input, caller) => forCall(caller).locate(input.object)),
    bindActionHandler(placementActions.link, (input, caller) => forCall(caller).link(input.object, input.project_id)),
    bindActionHandler(placementActions.unlink, (input, caller) => forCall(caller).unlink(input.key)),
    bindActionHandler(placementActions.move, (input, caller) => forCall(caller).move(input.object, input.to_project_id)),
    bindActionHandler(placementActions.copy, (input, caller) => forCall(caller).copy(input.object, input.to_project_id, input.request_id)),
    bindActionHandler(placementActions.convert, (input, caller) => forCall(caller).convert(input)),
    bindActionHandler(placementAttachActions.targets, async (input, caller) => ({ kinds: await forCall(caller).attachTargets(input.project_id, input.object, input) })),
    bindActionHandler(placementAttachActions.attach, (input, caller) => forCall(caller).attach(input.object, input.project_id, input.target, input.read_revision,
      { ...(input.mode ? { mode: input.mode } : {}), ...(input.material_ref ? { material_ref: input.material_ref } : {}) })),
    bindActionHandler(placementAttachActions.create, (input, caller) => forCall(caller).create(input)),
    ...publishingHandlers(caller => { assertOpen(); return publishingIn(placementCallPorts(servicePorts, caller, () => !closed)); }, settlePublishing),
  ];
  const dispose = ports.registry.registerProvider({ provider: { provider_id: PLACEMENT_PROVIDER_ID, title: "放置", title_text: { owner: "workbench", key: "workbench.provider.placement" }, kind: "system" },
    definitions: [...Object.values(placementActions), ...Object.values(placementAttachActions), ...Object.values(publishingActions)], handlers });
  return {
    service, publishing, settlePublishing,
    relationsFor: (projectId, candidates) => { assertOpen(); return placementRelationsFor(ledger, projectId, candidates); },
    close: () => {
      closed = true;
      carrying.close();
      settling.close();
      stopArrivals();
      dispose();
      return closing ??= (async () => {
        await Promise.all([carrying.idle(), settling.idle()]).catch(() => undefined);
        if (db.isOpen) db.close();
      })();
    },
  };
}

// ---- Placement HTTP routes ----

async function listConvertTargets(client: BoundActionClient) {
  const views = await client.discover();
  const targets: Array<{ kind: "station" | "attach"; id: string; title: string; icon?: string }> = [];
  const seenStations = new Set<string>();
  for (const view of views) {
    const station = view.action.workflow_content;
    if (station?.role === "receive" && view.availability.available && !seenStations.has(station.id)) {
      seenStations.add(station.id);
      targets.push({ kind: "station", id: station.id, title: station.title, icon: station.icon });
    }
  }
  const byRelation = new Map<string, { providerId: string; listTarget?: { kind: string; noun: string }; hasCreate: boolean; ambiguous: boolean }>();
  for (const view of views) {
    const rel = view.action.placement_relation;
    if (!rel || !view.availability.available) continue;
    let entry = byRelation.get(rel.relation);
    if (!entry) { entry = { providerId: view.provider.provider_id, hasCreate: false, ambiguous: false }; byRelation.set(rel.relation, entry); }
    else if (entry.providerId !== view.provider.provider_id) { entry.ambiguous = true; continue; }
    if (rel.role === "list" && rel.target) entry.listTarget = { kind: rel.target.kind, noun: rel.target.noun };
    if (rel.role === "create") entry.hasCreate = true;
  }
  const attachCounts = new Map<string, number>();
  for (const entry of byRelation.values()) {
    if (!entry.ambiguous && entry.hasCreate && entry.listTarget) {
      attachCounts.set(entry.listTarget.kind, (attachCounts.get(entry.listTarget.kind) ?? 0) + 1);
    }
  }
  for (const entry of byRelation.values()) {
    if (!entry.ambiguous && entry.hasCreate && entry.listTarget && attachCounts.get(entry.listTarget.kind) === 1) {
      targets.push({ kind: "attach", id: entry.listTarget.kind, title: entry.listTarget.noun });
    }
  }
  return { targets };
}

export async function handlePlacementHttp(request: IncomingMessage, response: ServerResponse, url: URL, actions: () => BoundActionClient): Promise<boolean> {
  const match = url.pathname.match(/^\/api\/placement\/(describe|spaces|related|attach-targets|convert-targets|link|unlink|move|copy|convert|attach|create)$/u);
  if (!match) return false;
  const route = match[1]!;
  const read = route === "spaces" || route === "related";
  if (request.method !== (read ? "GET" : "POST")) { sendJson(response, 405, { error: "Method not allowed" }); return true; }
  const disconnected = requestAbortSignal(request, response);
  try {
    const client = actions();
    if (route === "spaces") sendJson(response, 200, await client.invoke(placementActions.spaces, {}));
    else if (route === "related") sendJson(response, 200, await client.invoke(placementActions.related, { project_id: url.searchParams.get("project_id") ?? "" }));
    else if (route === "convert-targets") sendJson(response, 200, await listConvertTargets(client));
    else {
      const body = await readBody(request) as Record<string, unknown>;
      const page = pluginPageRequest(request);
      const control = page ? pluginRouteControl(page.signal, page.assertCurrent) : undefined;
      const result = route === "describe" ? await client.invoke(placementActions.describe, { object: page ? page.ownedObject(body.object as PlacedObject) : body.object as PlacedObject }, control)
        : route === "link" ? await client.invoke(placementActions.link, { object: body.object as PlacedObject, project_id: String(body.project_id ?? "") })
        : route === "unlink" ? await client.invoke(placementActions.unlink, { key: String(body.key ?? "") })
        : route === "attach-targets" ? await client.invoke(placementAttachActions.targets, { project_id: String(body.project_id ?? ""), object: body.object as PlacedObject,
          ...(typeof body.target_kind === "string" ? { target_kind: body.target_kind } : {}), ...(typeof body.cursor === "string" ? { cursor: body.cursor } : {}),
          ...(typeof body.page_size === "number" ? { page_size: body.page_size } : {}) }, pluginRouteControl(page ? AbortSignal.any([disconnected.signal, page.signal]) : disconnected.signal, () => page?.assertCurrent()))
        : route === "move" ? await client.invoke(placementActions.move, { object: body.object as PlacedObject, to_project_id: String(body.to_project_id ?? "") })
        : route === "copy" ? await client.invoke(placementActions.copy, { object: body.object as PlacedObject, to_project_id: String(body.to_project_id ?? ""), request_id: String(body.request_id ?? "") })
        : route === "attach" ? await client.invoke(placementAttachActions.attach, { object: body.object as PlacedObject, project_id: String(body.project_id ?? ""),
          target: body.target as { kind: string; id: string }, ...(typeof body.read_revision === "string" && body.read_revision ? { read_revision: body.read_revision } : {}),
          ...(body.mode === "live" || body.mode === "fixed" ? { mode: body.mode } : {}),
          ...(body.material_ref && typeof body.material_ref === "object" ? { material_ref: body.material_ref as MaterialRef } : {}) })
        : route === "create" ? await client.invoke(placementAttachActions.create, body as unknown as PlacementCreateRequest)
        : await client.invoke(placementActions.convert, { ...body as unknown as PlacementConvertRequest, ...(page ? { source: page.ownedObject(body.source as PlacedObject) } : {}) }, control);
      page?.assertCurrent(); sendJson(response, 200, result);
    }
  } catch (error) {
    const failure = localizeActionErrorResponse(error);
    writeLocalJson(response, failure.status, failure.body);
  } finally { disconnected.dispose(); }
  return true;
}
