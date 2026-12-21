import { keptVersionsChanged } from "./plugin-refresh.js";
import { pluginPagesFor } from "./plugin-page-authority.js";
import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { ledgerDatabase } from "./context-ledger-database.js";
import { ActionError, bindActionHandler, LOCAL_PERSON_ACTOR_ID, type ActionCallContext, type ActionClient, type ActionHandlerBinding, type ActionRegistryPort } from "@molis-ai/molis-work-contracts/platform/actions";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import {
  PLACEMENT_PROVIDER_ID, placementActions, placementAttachActions, publishingActions, type PlacedObject, type PlacementSpaceView,
} from "@molis-ai/molis-work-contracts/services/placement";
import { CarrySettling, type PublishingService, PlacementService, PLACEMENT_LEDGER_ACCESS, placementRelationsFor, type PlacementPorts } from "@molis-ai/molis-work-service-placement";
import { CONTEXT_LEDGER_HOME_TABLES, createContextLedger } from "@molis-ai/molis-work-module-context-ledger";
import { openHomeBlockDatabase, registerHomeTables } from "@molis-ai/molis-work-storage";
import { isPersonalSpace, PERSONAL_SPACE_PROJECT_ID } from "./personal-space.js";
import { liveObservation } from "./observation-live.js";
import { placementCallPorts } from "./placement-call.js";
import { surfacePlacementCallPorts } from "./placement-surface-call.js";


/** The one catalog record a partition needs to be opened. */
export interface PlacementProjectRecord { project_id: string; display_name: string; database_path: string }

interface PlacementHostPorts {
  homeDirectory: string;
  registry: ActionRegistryPort;
  /** Every project in this Home's catalog, the personal space included once it exists; null before the catalog is configured. */
  projects(): Promise<readonly PlacementProjectRecord[] | null>;
  /** Open (when needed) the runtime of one project and return its reference. */
  open(record: PlacementProjectRecord): Promise<LocalHostProjectReference>;
  projectClient(reference: LocalHostProjectReference): ActionClient;
  /** The local person's own context over one scope, as the Web uses it. */
  ownerContext(reference: LocalHostProjectReference | undefined): Promise<ActionCallContext>;
  permissions: PublishingHostPorts["permissions"];
}

export interface PlacementHost {
  readonly service: PlacementService;
  readonly publishing: PublishingService;
  /** Carries out, in the background, the publishings and withdrawals recorded in the personal space that this device has not done yet. */
  settlePublishing(): void;
  relationsFor(projectId: string, candidates: readonly PlacedObject[]): ReturnType<typeof placementRelationsFor>;
  close(): Promise<void>;
}

/**
 * Host wiring for the placement service (specs/archive/work-placement §7.2): its relations live in this Home's own database,
 * every object is read back from its owner in its own partition with the local person's authority, and the service
 * reaches plugins only through the shared directory. Nothing about any plugin is known here.
 */
import { PLACEMENT_BASELINE, PLACEMENT_HOME_TABLES } from "./home-table-schemas.js";
import { carryKeptVersions } from "./kept-version-carry.js";
import { raisePublishedNotices } from "./assistant/assistant-publishing-notices.js";
import { hostLog } from "@molis-ai/molis-work-host-base";
import { effectivePluginManifests } from "./effective-plugin-manifests.js";
import { publisherOf } from "./fixed-local-refs.js";
import { createPublishing, publishingHandlers, type PublishingHostPorts } from "./publishing-host.js";
import { hasPersonalLibrary, onPublishingArrived } from "./publishing-record.js";

export { PLACEMENT_BASELINE, PLACEMENT_HOME_TABLES };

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
  // A move the Host stopped in the middle of (between its put and its remove) is settled once the Host answers placement calls again, as
  // the local person, in the background, one pass at a time; one left unsettled is tried again when a new carry is recorded or after
  // `CARRY_RETRY_MS`, not on every call (a pass opens both partitions). `move` settles its own object before it starts.
  const carrying = new CarrySettling({
    pendingCarryRecords: () => (closed || !db.isOpen ? [] : service.pendingCarryRecords()),
    settleCarries: () => (closed || !db.isOpen ? Promise.resolve(0) : service.settleCarries()),
  }, { isClosed: () => closed || !db.isOpen, settled: pass => {
    // The pass in the work records (batch 108): the carries themselves are the ledger's own history, so only the counts and how it ended.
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
  // The same for a publishing cut short here, or one another of the person's devices recorded: one pass at a time, again after a while.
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
    service,
    publishing,
    settlePublishing,
    relationsFor: (projectId, candidates) => {
      assertOpen();
      return placementRelationsFor(ledger, projectId, candidates);
    },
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
