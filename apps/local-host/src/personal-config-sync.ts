import { portTypeKey } from "@molis-ai/molis-work-contracts/platform/plugin-wiring";
import { ActionError, defineErrorCodes, LOCAL_PERSON_ACTOR_ID, objectLink } from "@molis-ai/molis-work-contracts/platform/actions";
import { ARTIFACT_SUBJECT_KIND } from "@molis-ai/molis-work-contracts/modules/artifacts";
import { SYSTEM_MATERIALS_SOURCE } from "@molis-ai/molis-work-contracts/platform/project-materials";
import type { StorageSpace } from "@molis-ai/molis-work-contracts/platform/storage";
import type { SyncContentCodec, SyncEvent, SyncReplicaAdapter } from "@molis-ai/molis-work-contracts/platform/sync-transport";
import { ACCEPTANCE_JOURNAL, acceptanceReplica } from "@molis-ai/molis-work-module-acceptance";
import {
  ARTIFACT_TABLES, ARTIFACTS_PLUGIN_ID, ARTIFACTS_PROVIDER_ID, createArtifactReplication, createArtifactSyncContent, createProcessItemReplication,
  mergeFixedVersionExtras, splitFixedVersionBundle,
  type FixedVersionExtras, type LibraryBodyStore, type PortableProcessItem,
} from "@molis-ai/molis-work-module-artifacts";
import { assertPortableDispositions, attentionChanged, attentionContentReplicationDefinition, ATTENTION_SYNC_JOURNAL } from "@molis-ai/molis-work-service-attention";
import { FUNCTIONS_HOME_TABLES, judgmentConfigReplica } from "@molis-ai/molis-work-module-judgment-rules";
import { PROJECT_GUIDANCE_JOURNAL, projectGuidanceReplica } from "@molis-ai/molis-work-module-projects";
import { createProjectContentReplicaFactory, syncNamespace, validateProjectContentReplication, type SyncRegistration, type SyncSelection } from "@molis-ai/molis-work-module-sync-replication";
import { createSyncConflictState, createSyncJsonContent, splitFields } from "@molis-ai/molis-work-plugin-sdk";
import { appearanceSyncRevision } from "@molis-ai/molis-work-service-appearance";
import { blueprintConfigReplica, BLUEPRINTS_HOME_TABLES } from "@molis-ai/molis-work-service-blueprints";
import { PROJECT_APPROVALS_JOURNAL, projectApprovalReplica } from "@molis-ai/molis-work-service-permissions";
import { PROMPT_HOME_TABLES, promptEditsReplica } from "@molis-ai/molis-work-service-prompts";
import { createHomeLayouts, HOME_LAYOUT_JOURNAL, HOME_PIECES_JOURNAL, homeLayoutOwner, homePiecesOwner, SURFACE_CONFIG_JOURNAL, surfaceConfigOwner } from "@molis-ai/molis-work-service-surfaces";
import { databaseStamp, ensureStorageSpace, homeSqlitePath, openAssetBlobStore, openHomeBlockDatabase, readDatabaseSpace, readStorageSpace } from "@molis-ai/molis-work-storage";
import {
  assertPortableConfig, createSqliteReplica, forwardConflictPages, namespacedReplicaDatabase,
  personalConfigReplica, queueReplicaChange, readReplicaExtras, stableScopeConflictPages, writeReplicaExtras,
  type ReplicaDatabase, type SqliteReplica,
} from "@molis-ai/molis-work-sync-journal";
import { homePieceSyncContent, isHomePieceContent, releaseHomePictures } from "./surface-home-pictures.js";
import { homePrompts } from "./agent-definitions/instructions.js";
import { cachedSyncCatalog, projectSyncCatalog, projectSyncMap, teamProjectSyncMap } from "./catalog-lookup.js";
import { charactersOwner } from "./character-runs.js";
import { HOST_SURFACE_REGISTRATIONS } from "./host-surfaces.js";
import { liveObservation } from "./observation-live.js";
import { ATTENTION_OVERVIEW_SOURCE, partitionObjectsSynced, personSettingsChanged } from "./partition-platform-services.js";
import { partitionChanged } from "./partition-plugin-host.js";
import { homeLayoutChanged } from "./plugin-page-authority.js";
import { PERSON_SETTINGS_HOME_TABLES, personSettingsConfigReplica, type PersonSettingsInstallation } from "./person-settings/index.js";
import { PERSONAL_SPACE_PROJECT_ID, personalDocumentOptions } from "./personal-space.js";
import type { SyncCatalogReader } from "./personal-sync.js";
import { tellingReplica } from "./synced-subjects.js";
import { assistantIdentityChanged } from "./assistant/assistant-identity.js";
import { ASSISTANT_HOME_TABLES, assistantIdentityReplica } from "@molis-ai/molis-work-service-assistant";
import { PLATFORM_SYNC_COLLECTIONS, projectApprovalSyncSelection, type PlatformSyncCollection } from "./platform-sync-catalog.js";
import { LocalProjectDatabase } from "./project-database-schema.js";
import { openProjectVersionStores } from "./project-version-stores.js";
import { PUBLISHING_JOURNAL, publishingReplica } from "@molis-ai/molis-work-service-placement";
import { syncOwnerConnection } from "./sync-owner-connections.js";
import { pagedPartitionedReplica } from "./sync-owner-connections.js";
import { versionedSyncRegistration } from "./sync-owner-connections.js";
import { appearanceForHome } from "./product-home.js";
import type { LocalWebCatalogRunner } from "./web-project-settings.js";

type Policy = () => { revision: number; selections: readonly SyncSelection[] };
const ATTENTION_KIND = "project_attention";
const attentionDefinition = attentionContentReplicationDefinition(assertPortableConfig);
const attentionReplica = createProjectContentReplicaFactory([attentionDefinition], ATTENTION_SYNC_JOURNAL, ATTENTION_KIND);
const projectLink = (project: string) => "/projects/" + encodeURIComponent(project) + "/";

/** Rules and immutable decision history have their own opt-in user selection, independent of the Goals installation. */
export function createProjectApprovalSyncRegistration(home: string, spaceId: string, check: () => void, withCatalog: LocalWebCatalogRunner,
  readCatalog: SyncCatalogReader | undefined, selected: Policy): SyncRegistration {
  return projectPlatformSyncRegistration({
    owner: "project-approvals", journal: PROJECT_APPROVALS_JOURNAL, replica: projectApprovalReplica,
    locate: project => "/settings/authorizations?view=project-rules&project=" + encodeURIComponent(project),
  }, home, spaceId, check, withCatalog, readCatalog, selected);
}

/** A project's guidance (contract-design §9) has its own opt-in selection, whichever plugins the project enables. */
export function createProjectGuidanceSyncRegistration(home: string, spaceId: string, check: () => void, withCatalog: LocalWebCatalogRunner,
  readCatalog: SyncCatalogReader | undefined, selected: Policy, teamSpaceId?: string): SyncRegistration {
  check();
  const homeSpace = readStorageSpace(home);
  const team = homeSpace?.kind === "team" ? homeSpace : undefined;
  if ((team && team.spaceId !== spaceId) || (teamSpaceId !== undefined && team?.spaceId !== teamSpaceId))
    throw new ActionError("actions.forbidden", "Project guidance team space mismatch", { text_key: "common.error.forbidden" });
  return projectPlatformSyncRegistration({
    owner: "project-guidance", journal: PROJECT_GUIDANCE_JOURNAL, replica: projectGuidanceReplica,
    locate: project => "/projects/" + encodeURIComponent(project) + "/settings/guidance",
  }, home, spaceId, check, withCatalog, readCatalog, selected, team);
}

/**
 * A project's requirements and acceptance (contract-design §10.5): one key per subject, its own opt-in selection, and the approvals
 * collection selected with it, since a decision made through the trusted-decision entry counts only once its record has come too.
 */
export function createAcceptanceSyncRegistration(home: string, spaceId: string, check: () => void, withCatalog: LocalWebCatalogRunner,
  readCatalog: SyncCatalogReader | undefined, selected: Policy): SyncRegistration {
  return projectPlatformSyncRegistration({
    owner: "acceptance", journal: ACCEPTANCE_JOURNAL, replica: acceptanceReplica, keyLength: 5, dependencies: [projectApprovalSyncSelection],
    locate: project => "/projects/" + encodeURIComponent(project),
  }, home, spaceId, check, withCatalog, readCatalog, selected);
}

/** Publishing (batch 111-1): the personal space's targets and each project's references. `arrived`: a partition whose records changed. */
export function createPublishingSyncRegistration(home: string, spaceId: string, check: () => void, withCatalog: LocalWebCatalogRunner,
  readCatalog: SyncCatalogReader | undefined, selected: Policy, arrived: (partitionId: string) => void): SyncRegistration {
  return projectPlatformSyncRegistration({
    owner: "publishing", journal: PUBLISHING_JOURNAL, replica: publishingReplica, keyLength: 4, onMutated: arrived,
    locate: project => "/projects/" + encodeURIComponent(project),
  }, home, spaceId, check, withCatalog, readCatalog, selected);
}

/**
 * One platform collection kept in each project's library under the person's selection of it: one key per project
 * (`[project, journal, project]`), or, with `keyLength`, one per object of a project (`[project, journal, …]`).
 */
export function projectPlatformSyncRegistration(owner: {
  readonly owner: PlatformSyncCollection["owner"]; readonly journal: string; locate(projectId: string): string;
  readonly keyLength?: number; readonly dependencies?: readonly SyncSelection[];
  readonly onMutated?: (projectId: string) => void;
  /** After a change arrived, while the project's library is still at hand. */
  readonly settled?: (db: LocalProjectDatabase["db"], projectId: string) => void;
  /** How a value travels when it is more than its JSON: with files beside it. */
  readonly content?: (context: { spaceId: string; authorize(): void }) => SyncContentCodec;
  replica(db: ReplicaDatabase, projectId: string, spaceId: string, authorize: () => void, title: string): SqliteReplica;
}, home: string, spaceId: string, check: () => void, withCatalog: LocalWebCatalogRunner, readCatalog: SyncCatalogReader | undefined,
  selected: Policy, team?: StorageSpace): SyncRegistration {
  const denied = () => new ActionError("actions.forbidden", `Project or sync authority changed for ${owner.owner}`, { text_key: "workbench.personal.error.sync-access-changed" });
  const { selection, title } = PLATFORM_SYNC_COLLECTIONS.find(row => row.owner === owner.owner)!;
  const namespace = syncNamespace(selection);
  const validateJournal = stableScopeConflictPages();
  const borrow = syncOwnerConnection<LocalProjectDatabase>();
  const catalog = () => {
    check();
    if (!readCatalog) throw denied();
    return readCatalog(team ? teamProjectSyncMap : projectSyncMap);
  };
  const keyProject = (key: string) => {
    let found: unknown;
    try { found = JSON.parse(key); } catch { throw denied(); }
    if (!Array.isArray(found) || typeof found[0] !== "string" || found[1] !== owner.journal
      || (team && found[0] === PERSONAL_SPACE_PROJECT_ID)) throw denied();
    if (owner.keyLength === undefined ? found.length !== 3 || found[0] !== found[2] : found.length !== owner.keyLength || !found.slice(2).every(part => typeof part === "string" && part)) throw denied();
    return found[0];
  };
  const requireSelected = () => {
    check();
    const current = selected();
    if (!current.selections.some(row => syncNamespace(row) === namespace)) throw denied();
  };
  const project = (id: string, passive = false) => {
    const row = catalog().get(id);
    if (!row || (!passive && row.recycled)) {
      if (team && !passive) throw new ActionError("actions.service_unavailable", "Catalog has not received an available project revision", { text_key: "workbench.personal.error.project-pending" });
      throw denied();
    }
    return row;
  };
  return {
    selection, title, ...(owner.dependencies ? { dependencies: owner.dependencies } : {}),
    ...(team ? {} : { content: owner.content?.({ spaceId, authorize: requireSelected }) ?? createSyncJsonContent({ spaceId, authorize: requireSelected }) }),
    locate: key => owner.locate(keyProject(key)),
    async refresh() { check(); await withCatalog({ homeDirectory: home }, () => undefined); check(); },
    withReplica(run) {
      check();
      return run(pagedPartitionedReplica({
        home, namespace, authorize: check, partition: keyProject, projectPartition: id => id,
        projectPartitions: () => [...catalog().keys()], projectAbsent: id => !catalog().has(id),
        partitionTitle: id => project(id).display_name,
        partitions: () => [...catalog()].filter(([, row]) => !row.recycled).map(([id]) => id),
        withPartition(id, operation, passive) {
          const before = project(id, passive);
          const authorize = () => {
            check();
            if (!passive) requireSelected();
            if (project(id, passive).database_path !== before.database_path) throw denied();
          };
          authorize();
          const { db: store, release } = borrow(before.database_path, () => new LocalProjectDatabase(before.database_path, { existingOnly: true }), before.database_path);
          let mutated = false;
          let result: ReturnType<typeof operation>;
          try {
            const bound = readDatabaseSpace(store.db);
            if (bound?.spaceId !== spaceId || (team && (bound.kind !== team.kind || bound.teamId !== team.teamId || bound.issuer !== team.issuer
              || bound.applicationId !== team.applicationId || bound.ownerUserId !== team.ownerUserId))) throw denied();
            const base = owner.replica(store.replicationDatabase, id, spaceId, authorize, before.display_name);
            validateJournal(id, base);
            const tracked: SqliteReplica = owner.onMutated ? forwardConflictPages(base, {
              ...base,
              receive(event, options) { base.receive(event, options); mutated = true; },
              resolve(key, choice, expectedRevision, expectedState) { base.resolve(key, choice, expectedRevision, expectedState); mutated = true; },
              ...(base.restoreRecovery ? {
                restoreRecovery(recoveryId, choice, expectedRevision) { base.restoreRecovery!(recoveryId, choice, expectedRevision); mutated = true; },
              } : {}),
            }) : base;
            result = operation(tracked);
            if (mutated) owner.settled?.(store.db, id);
          } finally { release(); }
          if (mutated) owner.onMutated?.(id);
          return result;
        },
      }));
    },
    async prepare(event) {
      requireSelected();
      project(keyProject(event.key));
      requireSelected();
    },
  };
}

export function personalConfigRegistrations(context: {
  home: string; spaceId: string; actor: string; authorize(): void;
  catalog: LocalWebCatalogRunner; readCatalog?: SyncCatalogReader; selected: Policy;
  /** The Home's installations and their declared person settings; without it no setting is portable here, so none is sent or applied. */
  personSettings?: PersonSettingsInstallation; personSettingsRevision?(): string;
}): SyncRegistration[] {
  const { home, spaceId, actor, catalog, readCatalog, selected } = context;
  const check = () => {
    context.authorize();
    const space = readStorageSpace(home);
    if (space?.kind !== "personal" || space.spaceId !== spaceId || space.ownerUserId !== actor) throw new ActionError("actions.forbidden", "Configuration sync space mismatch", { text_key: "common.error.forbidden" });
  };
  // A picture the arrangement that arrived no longer shows goes here too; the person may not change their home on this device again.
  const releasePictures = (db: LocalProjectDatabase["db"], projectId: string) =>
    releaseHomePictures(home, { actor_id: actor, project_id: projectId }, () => createHomeLayouts(db, { actor_id: actor }).pieces());
  type HomeDatabase = ReturnType<typeof openHomeBlockDatabase>;
  const borrow = syncOwnerConnection<HomeDatabase>();
  const own = <T>(key: string, open: () => HomeDatabase, run: (db: HomeDatabase) => T): T => {
    check();
    const { db, release } = borrow(key, open);
    try { return run(db); } finally { release(); }
  };
  function homeConfig(owner: "appearance" | "prompt-overrides" | "blueprints" | "judgment-rules" | "person-settings" | "assistant-identity",
    open: <T>(authorize: () => void, run: (replica: SyncReplicaAdapter) => T) => T): SyncRegistration {
    const { selection, title } = PLATFORM_SYNC_COLLECTIONS.find(row => row.owner === owner)!;
    const namespace = syncNamespace(selection);
    const validateJournal = stableScopeConflictPages();
    const authority = () => {
      check();
      const policy = selected();
      if (!policy.selections.some(row => syncNamespace(row) === namespace))
        throw new ActionError("actions.forbidden", "Personal configuration sync authorization changed", { text_key: "workbench.sync-error.registration-changed" });
    };
    const settingsRevision = () => {
      check();
      if (owner === "appearance") return appearanceSyncRevision(home);
      const grants = owner === "person-settings" ? context.personSettingsRevision?.()
        : owner === "prompt-overrides" ? homePrompts(home).generation : "";
      return grants == null ? null : JSON.stringify([grants, databaseStamp(homeSqlitePath(home, "home"))]);
    };
    return versionedSyncRegistration({
      selection, title, content: createSyncJsonContent({ spaceId, authorize: authority }),
      async refresh() { check(); },
      async prepare() { authority(); },
      withReplica(run) {
        const authorize = () => authority();
        authorize();
        return open(authorize, replica => {
          if (owner === "blueprints" || owner === "judgment-rules") validateJournal(namespace, replica);
          return run(replica);
        });
      },
    }, settingsRevision, authority);
  }
  return [
    homeConfig("appearance", (authorize, run) => run(appearanceForHome(home).replica(spaceId, actor, authorize))),
    homeConfig("prompt-overrides", (authorize, run) => own("prompt-overrides",
      () => openHomeBlockDatabase(home, PROMPT_HOME_TABLES),
      db => run(promptEditsReplica(db, actor, spaceId, authorize, homePrompts(home))))),
    homeConfig("blueprints", (authorize, run) => own("blueprints",
      () => openHomeBlockDatabase(home, BLUEPRINTS_HOME_TABLES),
      db => run(blueprintConfigReplica(db, actor, spaceId, authorize)))),
    homeConfig("judgment-rules", (authorize, run) => own("judgment-rules",
      () => openHomeBlockDatabase(home, FUNCTIONS_HOME_TABLES),
      db => run(judgmentConfigReplica(db, spaceId, authorize)))),
    // Only a preference a plugin installed here declares portable goes out or comes in (S-person-settings-private).
    homeConfig("person-settings", (authorize, run) => own("person-settings",
      () => openHomeBlockDatabase(home, PERSON_SETTINGS_HOME_TABLES),
      db => run(personSettingsObserved(home, personSettingsConfigReplica(db, spaceId, authorize, context.personSettings ?? (() => null), undefined, install => personSettingsChanged(home, install)))))),
    homeConfig("assistant-identity", (authorize, run) => own("assistant-identity",
      () => openHomeBlockDatabase(home, ASSISTANT_HOME_TABLES),
      db => run(assistantIdentityReplica(db, spaceId, authorize, () => assistantIdentityChanged(home))))),
    projectPlatformSyncRegistration({
      owner: "surfaces", journal: SURFACE_CONFIG_JOURNAL, locate: projectLink,
      replica: (db, id, scope, authorize) => personalConfigReplica(db, SURFACE_CONFIG_JOURNAL, { spaceId: scope, authorize }, surfaceConfigOwner(db, id, actor)),
    }, home, spaceId, check, catalog, readCatalog, selected),
    // The person's home layout: only the person's own row, only to the person's own devices (batch 113 home cut 1).
    projectPlatformSyncRegistration({
      owner: "home-layouts", journal: HOME_LAYOUT_JOURNAL, locate: projectLink,
      onMutated: projectId => homeLayoutChanged(home, projectId), settled: releasePictures,
      replica: (db, id, scope, authorize) => personalConfigReplica(db, HOME_LAYOUT_JOURNAL, { spaceId: scope, authorize }, homeLayoutOwner(db, id, actor)),
    }, home, spaceId, check, catalog, readCatalog, selected),
    projectPlatformSyncRegistration({
      owner: "home-pieces", journal: HOME_PIECES_JOURNAL, keyLength: 3, locate: projectLink,
      onMutated: projectId => homeLayoutChanged(home, projectId), settled: releasePictures,
      content: transport => homePieceSyncContent(home, actor, transport),
      replica: (db, id, scope, authorize) => personalConfigReplica(db, HOME_PIECES_JOURNAL, { spaceId: scope, authorize }, homePiecesOwner(db, id, actor, {
        accepts: isHomePieceContent, again: key => queueReplicaChange(namespacedReplicaDatabase(db, HOME_PIECES_JOURNAL), key) })),
    }, home, spaceId, check, catalog, readCatalog, selected),
    projectPlatformSyncRegistration({
      owner: "attention", journal: ATTENTION_KIND, locate: projectLink,
      onMutated: projectId => {
        partitionChanged(home, projectId, ATTENTION_OVERVIEW_SOURCE);
        attentionChanged(projectId);
      },
      replica: (db, projectId, scope, authorize, title) => {
        const replica = attentionReplica(db, {
          spaceId: scope, projectId, authorize, conflictState: createSyncConflictState,
          get title() { assertPortableConfig(title, 512); return title; },
        });
        const authorizeKey = (key: string, value?: unknown) => {
          authorize();
          if (key !== JSON.stringify([projectId, ATTENTION_KIND, projectId])) throw new ActionError("actions.forbidden", "Attention item project mismatch", { text_key: "common.error.forbidden" });
          if (value === undefined || value === null) return;
          assertPortableDispositions(value, assertPortableConfig);
          validateProjectContentReplication(value, [attentionDefinition], { spaceId: scope, projectId, authorize });
        };
        return forwardConflictPages(replica, {
          ...replica, authorizeKey,
          receive(event: SyncEvent, options) { authorizeKey(event.key, event.value); replica.receive(event, options); },
        });
      },
    }, home, spaceId, check, catalog, readCatalog, selected),
  ];
}

/**
 * The person-settings channel in the work records (batch 108): one record per change received from another device and per upload the server
 * confirmed, with how it ended. Never the setting's key or value: those are the person's, and the synced row is their own history.
 */
export function personSettingsObserved(home: string, replica: SyncReplicaAdapter): SyncReplicaAdapter {
  const record = (stage: "receive" | "acknowledge", outcome: "succeeded" | "failed") => liveObservation(home)?.sink("home")
    .bind({ kind: "background", entry: "background", actor_id: LOCAL_PERSON_ACTOR_ID, project_id: null })
    .record({ fact: "home.person_settings_sync", outcome, stage, occurred_at: new Date().toISOString() });
  return new Proxy(replica, {
    get(target, property) {
      const value = Reflect.get(target, property, target) as unknown;
      if (typeof value !== "function") return value;
      if (property !== "receive" && property !== "acknowledge") return value.bind(target);
      return (...args: unknown[]) => {
        try { const result = value.apply(target, args); record(property, "succeeded"); return result; }
        catch (error) { record(property, "failed"); throw error; }
      };
    },
  });
}

const versionErrors = defineErrorCodes("host", { version_sync_scope: "forbidden", version_sync_invalid: "invalid", version_sync_unavailable: "unavailable" });
const fixedVersionBindings = () => PLATFORM_SYNC_COLLECTIONS.filter(row => row.owner === "artifacts");
type FixedVersionBinding = ReturnType<typeof fixedVersionBindings>[number];
function libraryBinding(): FixedVersionBinding {
  const matches = fixedVersionBindings().filter(row => row.store === "library");
  if (matches.length !== 1) throw versionErrors.version_sync_invalid("Expected one fixed version sync owner", { key: "common.error.invalid" });
  return matches[0]!;
}
export const artifactSyncSelection = libraryBinding().selection;

const SYSTEM_TYPES = new Set(SYSTEM_MATERIALS_SOURCE.process_items.map(type => portTypeKey(type.artifact_type_id, type.schema_version)));

/** Nothing may claim the platform materials source for only part of a line, or for a type it does not write. */
function assertSystemMaterialsProducer(item: PortableProcessItem): void {
  const system = (producer: string) => producer === SYSTEM_MATERIALS_SOURCE.plugin_id;
  const claimed = system(item.identity.producer_plugin_id);
  if (item.versions.some(version => system(version.producer_plugin_id) !== claimed
    || (claimed && !SYSTEM_TYPES.has(portTypeKey(version.artifact_type_id, version.schema_version))))) {
    throw versionErrors.version_sync_invalid("Process item claimed a platform source", { key: "workbench.personal.error.original-kept" });
  }
}

interface StoredArtifactExtras {
  readonly envelope?: Record<string, unknown>;
  readonly project?: Record<string, unknown>;
  readonly artifact?: FixedVersionExtras;
}

const nonEmptyRecord = (record: Record<string, unknown>) => Object.keys(record).length > 0 ? record : undefined;

function decodeFixedVersionKey(key: string, kind: "artifact" | "process_item"): [string, string, string] {
  const value: unknown = JSON.parse(key);
  if (!Array.isArray(value) || value.length !== 3 || value[1] !== kind || !value.every(part => typeof part === "string" && part.length > 0 && part.length <= 200)) {
    throw versionErrors.version_sync_invalid("Invalid fixed version sync key", { key: "common.error.invalid" });
  }
  return value as [string, string, string];
}

function parseFixedVersionEnvelope(key: string, value: unknown, id: string, spaceId: string, library: boolean, check: () => void, requireTrimmedTitle = false) {
  const [projectId, , artifactId] = decodeFixedVersionKey(key, library ? "artifact" : "process_item");
  if (projectId !== id) throw versionErrors.version_sync_invalid("Fixed version project mismatch", { key: "common.error.invalid" });
  const invalid = () => { throw versionErrors.version_sync_invalid("Invalid fixed version content or project", { key: "common.error.invalid" }); };
  const { fields: top, rest: envelopeRest } = splitFields(value, ["project", "artifact"], invalid);
  if (!("project" in top) || !("artifact" in top)) invalid();
  const { fields: proj, rest: projectRest } = splitFields(top.project, ["id", "title"], invalid);
  if (proj.id !== id || typeof proj.title !== "string" || (requireTrimmedTitle && !proj.title.trim())) {
    throw versionErrors.version_sync_invalid(requireTrimmedTitle ? "Invalid fixed version project reference" : "Invalid fixed version content or project", { key: "common.error.invalid" });
  }
  const context = { spaceId, projectId: id, authorize: check };
  const { bundle, extras: artifactExtras } = splitFixedVersionBundle(top.artifact, context, library);
  if (bundle.identity.artifact_id !== artifactId) throw versionErrors.version_sync_invalid("Fixed version identity mismatch", { key: "common.error.invalid" });
  if (!library) assertSystemMaterialsProducer(bundle as PortableProcessItem);
  const eRest = nonEmptyRecord(envelopeRest), pRest = nonEmptyRecord(projectRest);
  const storedExtras: StoredArtifactExtras | undefined = eRest || pRest || artifactExtras
    ? { ...(eRest ? { envelope: eRest } : {}), ...(pRest ? { project: pRest } : {}), ...(artifactExtras ? { artifact: artifactExtras } : {}) }
    : undefined;
  return { project: { id, title: proj.title as string }, bundle, storedExtras };
}

function combineFixedVersionEnvelope(project: { id: string; title: string }, bundle: ReturnType<typeof splitFixedVersionBundle>["bundle"], extras: StoredArtifactExtras | undefined) {
  return { ...(extras?.envelope ?? {}), project: { ...(extras?.project ?? {}), ...project }, artifact: mergeFixedVersionExtras(bundle, extras?.artifact) };
}

/** Both fixed stores come from the same plugin catalog, with different journals and explicit opt-in collections. */
export function createPersonalFixedVersionBindings(home: string, spaceId: string, userId: string, check: () => void, withCatalog: LocalWebCatalogRunner, readCatalog?: SyncCatalogReader) {
  const bindings = fixedVersionBindings().map(binding => ({
    store: binding.store,
    ...createVersionRegistration(home, spaceId, userId, check, withCatalog, binding, readCatalog),
  }));
  const artifacts = bindings.find(binding => binding.store === "library");
  if (!artifacts) throw versionErrors.version_sync_invalid("Artifact sync owner not registered", { key: "common.error.invalid" });
  return { artifacts, registrations: bindings.map(binding => binding.registration) };
}

/** Existing library entrypoint retained for trusted consumers; process items never pass through this library store. */
export function createPersonalArtifactRegistration(home: string, spaceId: string, userId: string, check: () => void, withCatalog: LocalWebCatalogRunner) {
  return createVersionRegistration(home, spaceId, userId, check, withCatalog, libraryBinding());
}

function createVersionRegistration(home: string, spaceId: string, userId: string, check: () => void, withCatalog: LocalWebCatalogRunner, declared: FixedVersionBinding, readCatalog?: SyncCatalogReader) {
  check();
  const space = ensureStorageSpace(home), library = declared.store === "library";
  if (space.kind !== "personal" || space.spaceId !== spaceId || space.ownerUserId !== userId) throw versionErrors.version_sync_scope("Fixed version sync space mismatch", { key: "common.error.forbidden" });
  const kind = library ? "artifact" : "process_item", journal = library ? "artifacts" : "process_items";
  const namespace = syncNamespace(declared.selection);
  const readProjects = cachedSyncCatalog(catalog => new Map(projectSyncCatalog(catalog).map(project => [
    project.project_id, { title: project.display_name, path: project.database_path, enabled: !project.recycled },
  ])));
  let refreshed = new Map<string, { title: string; path: string; enabled: boolean }>();
  const projects = () => readCatalog ? readCatalog(readProjects) : refreshed;
  const decode = (key: string) => decodeFixedVersionKey(key, kind);
  const borrow = syncOwnerConnection<LocalProjectDatabase>();
  const withProject = <T>(id: string, run: (store: LocalProjectDatabase, project: NonNullable<ReturnType<typeof refreshed.get>>) => T, requireLibrary = true): T => {
    check();
    const project = projects().get(id);
    if (!project || (requireLibrary && !project.enabled)) throw versionErrors.version_sync_unavailable("Project or artifact plugin unavailable", { key: "workbench.personal.error.project-unavailable" });
    const { db: store, release } = borrow(project.path, () => new LocalProjectDatabase(project.path), project.path);
    try {
      if (readDatabaseSpace(store.db)?.spaceId !== spaceId) throw versionErrors.version_sync_scope("Fixed version database space mismatch", { key: "common.error.forbidden" });
      check(); return run(store, project);
    } finally { release(); }
  };
  const replicaOf = (store: LocalProjectDatabase, project: NonNullable<ReturnType<typeof refreshed.get>>, id: string) => {
    const context = { spaceId, projectId: id, authorize: check };
    const events = { appendEvent: (event: Parameters<typeof store.appendEvent>[0]) => store.appendEvent(event), eventCursor: (projectId: string) => store.eventCursor(projectId) };
    const owner = library ? createArtifactReplication(store.db, context, events) : createProcessItemReplication(store.db, context, events);
    const replicaDb = namespacedReplicaDatabase(store.replicationDatabase, journal);
    const replica = createSqliteReplica(replicaDb, {
      authorize: check, conflictState: createSyncConflictState, wholeJournalConflictPages: true,
      read(key) {
        const [projectId, , artifactId] = decode(key);
        if (projectId !== id) throw versionErrors.version_sync_invalid("Fixed version project mismatch", { key: "common.error.invalid" });
        const artifact = owner.read(artifactId);
        if (!artifact) return null;
        return combineFixedVersionEnvelope({ id, title: project.title }, artifact, readReplicaExtras(replicaDb, key) as StoredArtifactExtras | undefined);
      },
      readReceived(key, value) {
        const parsed = parseFixedVersionEnvelope(key, value, id, spaceId, library, check);
        return combineFixedVersionEnvelope(parsed.project, parsed.bundle, parsed.storedExtras);
      },
      apply(key, value) {
        const parsed = parseFixedVersionEnvelope(key, value, id, spaceId, library, check);
        owner.apply(parsed.bundle);
        writeReplicaExtras(replicaDb, key, parsed.storedExtras as Record<string, unknown> | undefined);
      },
      replace(key, value) {
        const parsed = parseFixedVersionEnvelope(key, value, id, spaceId, library, check);
        owner.replace(parsed.bundle);
        writeReplicaExtras(replicaDb, key, parsed.storedExtras as Record<string, unknown> | undefined);
      },
    });
    return library ? tellingReplica(replica, replicaDb, { subjects: [{ kind: ARTIFACT_SUBJECT_KIND, table: ARTIFACT_TABLES.versions, id: "version_uuid", record: ["artifact_id"] }] }, changes => partitionObjectsSynced(home, id, ARTIFACTS_PROVIDER_ID, changes)) : replica;
  };
  // Only the catalog collection creates a partition (110-2 ①): content, or a body, for one that is not here yet waits for it.
  const awaitPartition = async (id: string) => {
    check();
    const present = await withCatalog({ homeDirectory: home }, async catalog => { check(); return catalog.listPartitions().some(project => project.project_id === id); });
    check();
    if (!present) throw versionErrors.version_sync_unavailable("Waiting for project catalog sync", { key: "workbench.personal.error.project-pending" });
  };
  // The bodies the 成果库 keeps itself (111-3b), and the originals over the inline size they name, arrive with their line and are kept before
  // it, in its project, under the same fence as the row.
  const assets = openAssetBlobStore(home);
  const bodies: LibraryBodyStore = {
    record: uuid => assets.record(uuid),
    stream: uuid => assets.stream(uuid),
    put: (input, write) => assets.put(input, { beforeEffect: async () => { await write.beforeEffect(); await awaitPartition(input.partition_id); } }),
    release: uuids => { assets.release(ARTIFACTS_PLUGIN_ID, uuids); },
  };
  const registration: SyncRegistration = {
    locate: key => objectLink(decode(key)[0]!, { surface: "artifacts", id: decode(key)[2]! }),
    selection: declared.selection, restoreTier: "version-store", dependencies: [], title: declared.title,
    content: library ? createArtifactSyncContent(spaceId, { authorize: check, bodies }) : createSyncJsonContent({ spaceId, authorize: check }),
    async refresh() { check(); refreshed = await withCatalog({ homeDirectory: home }, readProjects); check(); },
    withReplica(run) {
      return run(pagedPartitionedReplica({
        home, namespace, authorize: check, singlePartitionBinaryOrder: true,
        partitionTitle: id => projects().get(id)!.title,
        partitions: () => [...projects()].filter(([, project]) => project.enabled).map(([id]) => id),
        partition: key => decode(key)[0], projectPartition: id => id, projectPartitions: () => [...projects().keys()], projectAbsent: id => !projects().has(id),
        withPartition(id, operation, passive) { return withProject(id, (store, project) => operation(replicaOf(store, project, id)), !passive); },
      }));
    },
    // Validates the complete content, then waits: content for a partition that is not here yet is a temporary owner refusal the engine keeps
    // and retries after the catalog lands.
    async prepare(event) {
      check(); const [id] = decode(event.key);
      parseFixedVersionEnvelope(event.key, event.value, id, spaceId, library, check, true);
      await awaitPartition(id);
    },
  };
  return {
    registration,
    hasReference(projectId: string, reference: { owner: string; collectionId?: string; assetId: string; version?: number }): boolean {
      check();
      if (reference.owner !== "artifacts" || !projects().get(projectId)?.enabled) return false;
      return withProject(projectId, store => reference.version !== undefined && !!openProjectVersionStores(store).artifacts.query.getLineVersion(projectId, reference.assetId, reference.version), true);
    },
  };
}

/** Static Home parts own only their fixed documents. All installed plugin libraries come from runtime discovery. */
export function personalDocumentRegistrations(home: string, spaceId: string, userId: string, check: () => void): SyncRegistration[] {
  const space = ensureStorageSpace(home);
  if (space.kind !== "personal" || space.spaceId !== spaceId || space.ownerUserId !== userId) throw new Error("SYNC_PERSONAL_SPACE_REQUIRED");
  return HOST_SURFACE_REGISTRATIONS.flatMap(({ manifest, syncDocuments }) => (manifest.sync?.collections ?? []).flatMap(collection => {
    if (!syncDocuments || !Object.hasOwn(syncDocuments, collection.id)) return [];
    const document = syncDocuments[collection.id]!, path = collection.owner_document, declaration = manifest.owner_files;
    if (!path || !declaration?.entries.some(file => file.kind === "file" && file.name === path)) throw new Error("SYNC_DOCUMENT_OWNER_MISMATCH");
    let opened: NonNullable<ReturnType<typeof personalDocumentOptions>> | undefined;
    const context = () => {
      check();
      if (opened) return opened;
      const value = personalDocumentOptions(home, manifest.plugin_uuid, path, check, { declaration, read: check, write: check });
      if (!value || value.spaceId !== spaceId) throw new Error("SYNC_PERSONAL_SPACE_REQUIRED");
      return opened = value;
    };
    let replica: ReturnType<typeof document.open> | undefined;
    const identity = (id: string) => ({ plugin_uuid: manifest.plugin_uuid, collection_id: id });
    return [versionedSyncRegistration({
      selection: identity(collection.id), dependencies: collection.requires.map(identity), title: collection.title,
      content: document.content?.({ spaceId, authorize: check }),
      async refresh() { check(); }, async prepare() { check(); },
      withReplica(run) {
        const owner = context();
        replica ??= document.open(owner.root, owner);
        check();
        return run(replica);
      },
    }, () => context().storage.revision(), () => context().authorize())];
  }));
}

/** Characters is a platform service after main's migration; its personal draft store keeps the existing consent identity. */
export function createPersonalCharacterRegistration(home: string, spaceId: string, userId: string, check: () => void): SyncRegistration {
  const space = ensureStorageSpace(home);
  if (space.kind !== "personal" || space.spaceId !== spaceId || space.ownerUserId !== userId) throw new Error("SYNC_PERSONAL_SPACE_REQUIRED");
  const declaration = PLATFORM_SYNC_COLLECTIONS.find(row => row.owner === "characters")!;
  const borrow = syncOwnerConnection<ReturnType<typeof charactersOwner.replication>>();
  return versionedSyncRegistration({
    selection: declaration.selection, dependencies: [], title: declaration.title,
    content: createSyncJsonContent({ spaceId, authorize: check }), locate: () => "/settings/characters/",
    async refresh() { check(); }, async prepare() { check(); },
    withReplica(run) {
      check();
      const { db: opened, release } = borrow(home, () => charactersOwner.replication(home, userId));
      try {
        return run(opened.replica({
          spaceId, authorize: check, conflictState: createSyncConflictState, canUploadProject: () => false,
          project() { throw new Error("Character drafts have no project"); }, hasArtifact: () => false,
        }));
      } finally { release(); }
    },
  }, () => { check(); return JSON.stringify(databaseStamp(homeSqlitePath(home, "home"))); }, check);
}
