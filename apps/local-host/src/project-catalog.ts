import { promises as fs, realpathSync, statSync } from "node:fs";
import path from "node:path";
import type { ContextLedgerApi } from "@molis-ai/molis-work-contracts/modules/context-ledger";
import type { BindRuntimeWorkContextInput as PrivateBindRuntimeWorkContextInput, CreateAndBindRuntimeContextInput as PrivateCreateAndBindRuntimeContextInput, MolisWorkProjectBindingScope as PrivateMolisWorkProjectBindingScope, MolisWorkProjectConnection as PrivateMolisWorkProjectConnection, MolisWorkProjectSuggestion as PrivateMolisWorkProjectSuggestion, MolisWorkRuntimeContextResolution as PrivateMolisWorkRuntimeContextResolution, MolisWorkRuntimeContextSuggestionRejectionResult as PrivateMolisWorkRuntimeContextSuggestionRejectionResult, MolisWorkRuntimeContextUnbindResult as PrivateMolisWorkRuntimeContextUnbindResult, NormalizedRuntimeWorkContext as PrivateNormalizedRuntimeWorkContext, NormalizedRuntimeWorkspaceContext as PrivateNormalizedRuntimeWorkspaceContext, RejectRuntimeContextSuggestionInput as PrivateRejectRuntimeContextSuggestionInput, RuntimeContextBindingEventRecord, RuntimeContextBindingPage, RuntimeContextBindingRecord, RuntimeWorkContext as PrivateRuntimeWorkContext, RuntimeWorkspaceContext as PrivateRuntimeWorkspaceContext, UnbindRuntimeWorkContextInput as PrivateUnbindRuntimeWorkContextInput } from "@molis-ai/molis-work-contracts/modules/private-work-context";
import { directoryReadOnly, projectDirectoryErrors, type ProjectPluginInput, type AddWorkspaceProjectInput, type ChangeDirectoriesInput, type DeleteProjectInput, type ProjectDeletionRecord, type ProjectDeletionResult, type ProjectDirectories, type ProjectPluginId, type ProjectPluginMembership, type ProjectRecord, type ProjectSelection, type ProjectWorkspaceDirectoryRecord, type ProjectWorkspaceMembership, type ProjectWorkspaceRef, type VersionedPartitionPluginMembership, type VersionedProjectPluginMembership } from "@molis-ai/molis-work-contracts/modules/projects";
import { ActionError, LOCAL_PERSON_ACTOR_ID, errorCode } from "@molis-ai/molis-work-contracts/platform/actions";
import { isDirectHuman, type PermissionCaller } from "@molis-ai/molis-work-contracts/platform/permissions";
import { isPrefixedUuid } from "@molis-ai/molis-work-contracts/platform/uuid";
import { exists, homeSlot, homeTable } from "@molis-ai/molis-work-host-base";
import { createContextLedger } from "@molis-ai/molis-work-module-context-ledger";
import { assertPartitionEnablementReady, createRuntimeContextModule, createRuntimeProjectBindingValidation, normalizeProjectWorkspace, ProjectsModule } from "@molis-ai/molis-work-module-projects";
import { advanceReadCheckGeneration } from "@molis-ai/molis-work-plugin-runtime";
import { LocalSqliteStorage, assertStorageOwner, bindDatabaseSpace, ensureStorageSpace, releaseHeldHomeSqlite, retainStorageOwner, type SqliteDatabase, type StorageOwner } from "@molis-ai/molis-work-storage";
import { withoutReplicaEcho } from "@molis-ai/molis-work-sync-journal";
import { agentRuntimeDirectory } from "./agent-runtime-paths.js";
import { invalidateExecutorOffers } from "./executor-offers.js";
import { catalogErrors, createCatalogCommit, type CatalogCommit, type CreateMolisWorkProjectInput } from "./catalog-lookup.js";
import { assertCurrentCatalog, assertOwnedCatalog, initializeCatalog, preflightProjectCatalog, projectCatalogJournal, projectPluginRequirements } from "./catalog-schema.js";
import { createModelSecretPort, ModelProviderStore, modelProvidersChanged } from "@molis-ai/molis-work-service-models";
import { copyHomes } from "./copy-homes.js";
import { storedDirectoryAccess } from "./directory-access.js";
import { homeProjectPlugins, installedProjectPlugins, pluginChanged } from "./effective-plugin-manifests.js";
import { acquireHomeOwner } from "./home-storage-lifetime.js";
import { ManagedProjectDeletion } from "./managed-project-deletion.js";
import { ManagedProjectFiles } from "./managed-project-deletion.js";
import { preflightMemoryHome, prepareMemoryHome } from "./memory/memory-plugin-scene.js";
import { PERSONAL_SPACE_PROJECT_ID, PERSONAL_SPACE_TITLE } from "./personal-space.js";
import { TerminalPanels } from "./terminal-launch.js";
import { installationDataRoot, resolveConfiguredHome } from "./product-home.js";
import { projectDeletedHooksFor } from "./project-deletion-service.js";
import { notifySessionsDirectoriesChanged } from "./sessions-actions.js";
import { AsyncLocalStorage } from "node:async_hooks";
import { evictReplicaKey, replicaHeadKeys } from "@molis-ai/molis-work-sync-journal";
import { retireProjectUploads } from "./team-stale-uploads.js";
import { catalogAuthorities } from "./team-project-scope.js";
import { authorizeProjectCreation } from "./team-spaces.js";

export type { CreateMolisWorkProjectInput };
export type MolisWorkProjectRecord = ProjectRecord;

export interface MolisWorkProjectCatalogOptions {
  /** Defaults to ~/.molis-work. */
  homeDirectory?: string;
  /** A trusted same-Home parent; only an actual live opaque capability can be retained. */
  storageOwner?: StorageOwner;
}

/**
 * An identity supplied by the Runtime host for the work entry the user is
 * currently using. `stable_work_context_id` is deliberately opaque: Molis Work
 * never derives it from a repository, directory, or conversation. Reusing an
 * ID resumes the same host Session/work entry; a fresh Session must receive a
 * fresh ID from its host.
 */
export type RuntimeWorkContext = PrivateRuntimeWorkContext;
export type NormalizedRuntimeWorkContext = PrivateNormalizedRuntimeWorkContext;
export type RuntimeWorkspaceContext = PrivateRuntimeWorkspaceContext;
export type NormalizedRuntimeWorkspaceContext = PrivateNormalizedRuntimeWorkspaceContext;
export type MolisWorkProjectBindingScope = PrivateMolisWorkProjectBindingScope;
export type MolisWorkWorkspaceMembership = ProjectWorkspaceMembership;
export type MolisWorkWorkspaceDirectoryRecord = ProjectWorkspaceDirectoryRecord;
export type { AddWorkspaceProjectInput, ChangeDirectoriesInput };
export type MolisWorkProjectSelection = ProjectSelection;
export type MolisWorkProjectSuggestion = PrivateMolisWorkProjectSuggestion;
export type MolisWorkRuntimeContextBinding = RuntimeContextBindingRecord;
export type MolisWorkRuntimeContextBindingEvent = RuntimeContextBindingEventRecord;
export type MolisWorkProjectConnection = PrivateMolisWorkProjectConnection;
export type MolisWorkRuntimeContextResolution = PrivateMolisWorkRuntimeContextResolution;
export type BindRuntimeWorkContextInput = PrivateBindRuntimeWorkContextInput;
export type UnbindRuntimeWorkContextInput = PrivateUnbindRuntimeWorkContextInput;
export type MolisWorkRuntimeContextUnbindResult = PrivateMolisWorkRuntimeContextUnbindResult;
export type RejectRuntimeContextSuggestionInput = PrivateRejectRuntimeContextSuggestionInput;
export type MolisWorkRuntimeContextSuggestionRejectionResult = PrivateMolisWorkRuntimeContextSuggestionRejectionResult;
export type DeleteMolisWorkProjectInput = DeleteProjectInput;
export type MolisWorkProjectDeletionRecord = ProjectDeletionRecord;
export type MolisWorkProjectDeletionResult = ProjectDeletionResult;

/**
 * Creates a new Molis Work project and binds it to the host-declared work
 * entry in one recoverable operation. Call this only after the user has
 * explicitly asked for a new project in the current Runtime conversation.
 */
export type CreateAndBindRuntimeContextInput = PrivateCreateAndBindRuntimeContextInput;

/** Provisions managed partitions; account ownership and remote paths never come from a sync payload. */
export class PersonalProjectProvisioner {
  constructor(private readonly home: string, private readonly files: ManagedProjectFiles, private readonly projects: ProjectsModule) {}

  async ensurePersonalSpace(actorId = LOCAL_PERSON_ACTOR_ID, beforeEffect: () => void = () => {}): Promise<ProjectRecord> {
    beforeEffect();
    const existing = this.projects.query.listPartitions().find(row => row.project_id === PERSONAL_SPACE_PROJECT_ID);
    if (existing) return existing;
    try {
      const record = await this.files.provisionCreatedProject({ displayName: PERSONAL_SPACE_TITLE, actorId, projectId: PERSONAL_SPACE_PROJECT_ID, reserved: true }, record => {
        beforeEffect();
        this.projects.lifecycle.register(record, "project.created", actorId);
        return record;
      });
      beforeEffect();
      return record;
    } catch (error) {
      beforeEffect();
      const made = this.projects.query.listPartitions().find(row => row.project_id === PERSONAL_SPACE_PROJECT_ID);
      if (made) return made;
      throw error;
    }
  }

  /** Prepare missing original files while the existing tombstone continues hiding the project. No lifecycle state change. */
  async prepareSyncedProjectRestore(input: CreateMolisWorkProjectInput, beforeEffect: () => void, teamSpaceId?: string): Promise<ProjectRecord> {
    beforeEffect();
    if (!this.acceptsReplica(teamSpaceId) || !input.project_id || !this.projects.recycle.isRecycled(input.project_id)
      || this.projects.query.listProjectDeletions().some(row => row.project_id === input.project_id)) throw new Error("Project ineligible for staged sync restore");
    try { this.projects.recycle.inspect(input.project_id); throw new Error("Project originals already exist"); }
    catch (error) { if (errorCode(error) !== "catalog.recycle_missing") throw error; }
    const record = await this.files.createProject(input, true, beforeEffect);
    beforeEffect();
    return record;
  }

  async ensureSyncedProject(input: CreateMolisWorkProjectInput, beforeEffect: () => void, teamSpaceId?: string): Promise<ProjectRecord> {
    beforeEffect();
    if (!this.acceptsReplica(teamSpaceId)) throw new Error("SPACE_OWNERSHIP_MISMATCH");
    if (this.projects.recycle.isRecycled(input.project_id ?? "") || this.projects.query.listProjectDeletions().some(row => row.project_id === input.project_id)) throw new Error("Sync cannot automatically restore a deleted project");
    // Sync never makes or takes the personal space (S-personal-partition-reserved): Home initialization already made it.
    if (typeof input.project_id === "string" && input.project_id.trim() === PERSONAL_SPACE_PROJECT_ID) throw catalogErrors.personal_space("Sync cannot provision the reserved personal space", { key: "common.error.invalid" });
    return this.files.createProject(input, true, beforeEffect);
  }

  /**
   * The copy of a project goes by the project's own id, for what the plugins keep names it (S-studio-sandbox-contained). Only a Home made for a
   * copy takes one so. Sync has its own door above, which stays as it is.
   */
  async ensureCopiedProject(input: CreateMolisWorkProjectInput): Promise<ProjectRecord> {
    if (!copyHomes.get(this.home)) throw new ActionError("actions.forbidden", "Only a Home made for a copy takes another Home's project", { text_key: "common.error.forbidden" });
    return this.files.createProject(input, true);
  }

  private acceptsReplica(teamSpaceId: string | undefined): boolean {
    const space = ensureStorageSpace(this.home);
    return teamSpaceId === undefined ? space.kind === "personal" : space.kind === "team" && space.spaceId === teamSpaceId;
  }

  /**
   * Atomically provision a copied personal project in hidden (recycled) state and synchronize its exact
   * plugin membership and switches in one catalog transaction so partial copies are never visible (S-122) and retries
   * reconcile missing or excess plugins idempotently.
   */
  async stageHiddenProject(
    input: CreateMolisWorkProjectInput & { plugins: readonly string[]; switched_off?: readonly string[] },
    beforeEffect: () => void,
  ): Promise<ProjectRecord> {
    beforeEffect();
    if (ensureStorageSpace(this.home).kind !== "personal") {
      throw new Error("SYNC_PERSONAL_SPACE_REQUIRED");
    }
    const projectId = input.project_id?.trim();
    if (!projectId || !(isPrefixedUuid(projectId, "project-") || isPrefixedUuid(projectId, "project-onboarding-"))) {
      throw catalogErrors.project_storage_invalid("Invalid staged project identifier", { key: "common.error.invalid" });
    }
    if (this.projects.query.listProjectDeletions().some(row => row.project_id === projectId)) {
      throw new Error("Deleted project cannot be staged again");
    }
    return this.files.provisionCreatedProject(
      { displayName: input.display_name, actorId: input.actor_id, projectId },
      record => this.projects.lifecycle.transaction(() => {
        beforeEffect();
        const visible = this.projects.query.listPartitions().find(item => item.project_id === record.project_id);
        if (visible) return visible;
        if (!this.projects.recycle.isRecycled(record.project_id)) {
          this.projects.lifecycle.register(record, "project.copy_staged", input.actor_id);
          this.projects.recycle.stageHidden(record.project_id);
        }
        this.projects.lifecycle.syncStagedPlugins(record.project_id, input.plugins, input.actor_id, input.switched_off ?? []);
        return record;
      }),
      beforeEffect,
    );
  }
}

/** The complete memory preference gate precedes the catalog's first filesystem or SQLite write. */
async function prepareCatalogStorage(options: MolisWorkProjectCatalogOptions) {
  const homeDirectory = resolveConfiguredHome(options.homeDirectory);
  prepareMemoryHome(homeDirectory, options.storageOwner);
  const projectsDirectory = path.join(homeDirectory, "projects");
  await fs.mkdir(projectsDirectory, { recursive: true });
  const databasePath = path.join(projectsDirectory, "catalog.db");
  const existed = await exists(databasePath);
  if (existed) {
    preflightProjectCatalog(databasePath);
    const inspection = new LocalSqliteStorage(databasePath, { readonly: true });
    try {
      assertOwnedCatalog(inspection, databasePath);
      assertCurrentCatalog(inspection, databasePath);
    } finally { inspection.close(); }
  }
  const storage = new LocalSqliteStorage(databasePath);
  return { homeDirectory, databasePath, existed, storage };
}

/** Opens and verifies the catalog database and context ledger before constructing the catalog owner. */
async function openCatalogDatabase(options: MolisWorkProjectCatalogOptions): Promise<{
  storage: LocalSqliteStorage;
  homeDirectory: string;
  ledger: ContextLedgerApi;
}> {
  const { homeDirectory, databasePath, existed, storage } = await prepareCatalogStorage(options);
  const db = storage.db;
  const openLedger = () => createContextLedger(db, {
    authorize: (access) => access.scope.kind === "personal" && access.scope.id === "private-work-context",
  });
  try {
    if (existed) {
      assertOwnedCatalog(storage, databasePath);
      assertCurrentCatalog(storage, databasePath);
      return { storage, homeDirectory, ledger: openLedger() };
    }
    return db.transaction(() => {
      // The async existence check can predate another connection's initialization.
      // Re-read under the write transaction, and never initialize over an unknown nonempty database.
      const initialized = existed || Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' LIMIT 1").get());
      if (initialized) {
        assertOwnedCatalog(storage, databasePath);
        assertCurrentCatalog(storage, databasePath);
      } else {
        bindDatabaseSpace(db, ensureStorageSpace(homeDirectory));
        initializeCatalog(storage);
      }
      return { storage, homeDirectory, ledger: openLedger() };
    }).immediate();
  } catch (error) {
    storage.close();
    throw error;
  }
}

/** Local catalog resource lifetime and explicit composition of Project, Session and platform owners. */
export class MolisWorkProjectCatalog {
  private readonly template = new AsyncLocalStorage<() => readonly string[]>();
  readonly homeDirectory: string;
  readonly projectsDirectory: string;
  readonly databasePath: string;
  private readonly projectFiles: ManagedProjectFiles;
  readonly projectDeletion: ManagedProjectDeletion;
  readonly recycle: ProjectsModule["recycle"];
  readonly setPartitionPlugins: ProjectsModule["commands"]["setPartitionPlugins"];
  private readonly projects: ProjectsModule;
  private readonly runtimeContexts: ReturnType<typeof createRuntimeContextModule>;
  /** The terminals plugins start through `services.terminal`. */
  readonly terminalPanels: TerminalPanels;
  readonly models: ModelProviderStore;
  readonly commit: CatalogCommit;
  private readonly personalProjects: PersonalProjectProvisioner;
  readonly projectPluginRemovals: (projectId: string) => readonly ProjectPluginId[];
  readonly ensureSyncedProject: PersonalProjectProvisioner["ensureSyncedProject"];
  readonly ensureCopiedProject: PersonalProjectProvisioner["ensureCopiedProject"];
  readonly stageHiddenProject: PersonalProjectProvisioner["stageHiddenProject"];
  readonly prepareSyncedProjectRestore: PersonalProjectProvisioner["prepareSyncedProjectRestore"];
  readonly projectPluginRequirements: (projectId: string) => ReturnType<typeof projectPluginRequirements>;
  readonly listPartitions: () => MolisWorkProjectRecord[];
  readonly existingPartitionIds: (ids: readonly string[]) => ReadonlySet<string>;
  readonly assertPartitionEnablementReady: (partitionId: string) => void;
  readonly projectPluginMembershipWithRevision: (projectId: string) => VersionedProjectPluginMembership;
  readonly partitionPluginMembership: (partitionId: string) => VersionedPartitionPluginMembership;
  readonly disabledPartitionPlugins: (partitionId: string) => ProjectPluginId[];
  readonly enabledPartitionPlugins: (partitionId: string) => ProjectPluginId[];
  readonly noteSyncedPluginMembership: () => void;
  readonly resolveRuntimeContext: (context: RuntimeWorkContext) => MolisWorkRuntimeContextResolution;
  readonly rejectRuntimeContextSuggestion: (input: RejectRuntimeContextSuggestionInput) => MolisWorkRuntimeContextSuggestionRejectionResult;
  readonly listRuntimeContextBindingEvents: (context?: RuntimeWorkContext, page?: RuntimeContextBindingPage) => MolisWorkRuntimeContextBindingEvent[];
  readonly listRuntimeContextBindings: (page?: RuntimeContextBindingPage) => MolisWorkRuntimeContextBinding[];
  readonly personInputDirectories: ProjectsModule["workspaces"]["personInputDirectories"];
  readonly defaultDirectory: (projectId: string) => ProjectWorkspaceRef;
  readonly defaultOutputDirectoryId: (projectId: string) => string;
  readonly defaultOutputDirectory: (projectId: string) => { readonly workspace_id: string; readonly canonical_path: string };
  readonly listWorkspaceMemberships: () => MolisWorkWorkspaceMembership[];
  readonly listWorkspaceDirectory: (projectId?: string) => MolisWorkWorkspaceDirectoryRecord[];
  readonly listProjectDeletions: () => MolisWorkProjectDeletionRecord[];
  readonly findProjectDeletion: (actorId: string, idempotencyKey: string) => ReturnType<ProjectsModule["lifecycle"]["findDeletion"]>;
  readonly storedProjectPluginMembership: ProjectsModule["query"]["storedProjectPluginMembership"];
  private readonly instanceId = ++nextCatalogInstance;
  private readonly stampQueries: {
    readonly changes: ReturnType<SqliteDatabase["prepare"]>;
    readonly data: ReturnType<SqliteDatabase["prepare"]>;
    readonly schema: ReturnType<SqliteDatabase["prepare"]>;
  };
  private lastSchemaStamp: string | undefined;
  private releaseOwner?: () => void;
  private checkOwner?: () => void;

  private constructor(
    private readonly storage: LocalSqliteStorage,
    homeDirectory: string,
    ledger: ContextLedgerApi,
  ) {
    const db = storage.db;
    this.stampQueries = {
      changes: db.prepare("SELECT total_changes() AS n"),
      data: db.prepare("PRAGMA data_version"),
      schema: db.prepare("PRAGMA schema_version"),
    };
    this.commit = createCatalogCommit(db, () => this.assertCurrentSchema());
    bindDatabaseSpace(db, ensureStorageSpace(homeDirectory));
    this.models = new ModelProviderStore({ db, secrets: createModelSecretPort(homeDirectory), onChanged: () => modelProvidersChanged(homeDirectory) });
    this.homeDirectory = homeDirectory;
    this.projectsDirectory = path.join(homeDirectory, "projects");
    this.databasePath = path.join(this.projectsDirectory, "catalog.db");
    // `outputs` is derived from the trusted Home each time the catalog opens, never stored: a copied Home reads its own (S-102).
    const space = ensureStorageSpace(homeDirectory), realHome = realpathSync.native(homeDirectory), outputsDirectory = path.join(realHome, "outputs");
    const registry = homeProjectPlugins(homeDirectory);
    this.projects = new ProjectsModule({
      spaceId: space.spaceId, spaceKind: space.kind,
      db, projects_directory: this.projectsDirectory, outputs_directory: outputsDirectory,
      // An account Home is `<root>/spaces/<space_id>`: a folder named for another device's directory stays out of the whole root (SSC-27).
      root_home_directory: space.kind === "local" ? realHome : installationDataRoot(realHome),
      // Scope the approved template to this creation. Replica provisioning never gets local defaults.
      plugins: space.kind === "team" ? { ...registry, initial: () => [...(this.template.getStore()?.() ?? [])] } : registry,
      directory_access: storedDirectoryAccess(homeDirectory),
    });
    this.runtimeContexts = createRuntimeContextModule({ db, ledger, projects: this.projects, validation: contextBindingValidation });
    this.projectFiles = new ManagedProjectFiles(this.projects, this.projectsDirectory, contextBindingValidation, this.commit);
    this.personalProjects = new PersonalProjectProvisioner(homeDirectory, this.projectFiles, this.projects);
    this.recycle = this.projects.recycle;
    this.projectPluginRemovals = this.projects.query.projectPluginRemovals;
    this.setPartitionPlugins = (partitionId, actorId, input) => bumpAnd(this, () => this.projects.commands.setPartitionPlugins(partitionId, actorId, input));
    this.ensureSyncedProject = this.personalProjects.ensureSyncedProject.bind(this.personalProjects);
    this.ensureCopiedProject = this.personalProjects.ensureCopiedProject.bind(this.personalProjects);
    this.stageHiddenProject = this.personalProjects.stageHiddenProject.bind(this.personalProjects);
    this.prepareSyncedProjectRestore = this.personalProjects.prepareSyncedProjectRestore.bind(this.personalProjects);
    this.projectPluginRequirements = id => {
      this.projects.query.getProject(id);
      const installed = new Set(installedProjectPlugins(homeDirectory).map(plugin => plugin.plugin_id));
      return projectPluginRequirements(db, id, pluginId => installed.has(pluginId));
    };
    this.listPartitions = () => this.projects.query.listPartitions();
    this.existingPartitionIds = ids => this.projects.query.existingPartitionIds(ids);
    this.assertPartitionEnablementReady = partitionId => assertPartitionEnablementReady(this.storage.db, partitionId);
    this.projectPluginMembershipWithRevision = projectId => this.projects.query.projectPluginMembershipWithRevision(projectId);
    this.partitionPluginMembership = partitionId => this.projects.query.partitionPluginMembership(partitionId);
    this.disabledPartitionPlugins = partitionId => this.projects.query.disabledPartitionPlugins(partitionId);
    this.enabledPartitionPlugins = partitionId => this.projects.query.enabledPartitionPlugins(partitionId);
    this.noteSyncedPluginMembership = () => { bumpAnd(this, () => undefined); };
    this.resolveRuntimeContext = context => this.runtimeContexts.commands.resolveRuntimeContext(context);
    this.rejectRuntimeContextSuggestion = input => this.runtimeContexts.commands.rejectRuntimeContextSuggestion(input);
    this.listRuntimeContextBindingEvents = (context, page) => this.runtimeContexts.records.listRuntimeContextBindingEvents(context, page);
    this.listRuntimeContextBindings = page => this.runtimeContexts.records.listRuntimeContextBindings(page);
    this.personInputDirectories = projectId => this.projects.workspaces.personInputDirectories(projectId);
    this.defaultDirectory = projectId => this.projects.query.defaultDirectory(projectId);
    this.defaultOutputDirectoryId = projectId => this.projects.query.defaultOutputDirectoryId(projectId);
    this.defaultOutputDirectory = projectId => this.projects.query.defaultOutputDirectory(projectId);
    this.listWorkspaceMemberships = () => this.projects.query.listWorkspaceMemberships();
    this.listWorkspaceDirectory = projectId => this.projects.query.listWorkspaceDirectory(projectId);
    this.listProjectDeletions = () => this.projects.query.listProjectDeletions();
    this.findProjectDeletion = (actorId, idempotencyKey) => this.projects.lifecycle.findDeletion(actorId.trim(), idempotencyKey.trim());
    this.storedProjectPluginMembership = projectId => this.projects.query.storedProjectPluginMembership(projectId);
    this.projectDeletion = new ManagedProjectDeletion(this.projects, this.projectsDirectory, {
      removeBindings: (projectId, actorId, at) => this.runtimeContexts.removeProjectFacts(projectId, actorId, at),
      removePanels: projectId => this.terminalPanels.deleteForProject(projectId),
      suppressSyncEcho: run => withoutReplicaEcho(projectCatalogJournal(db), run),
    }, contextBindingValidation, this.commit, projectDeletedHooksFor(homeDirectory), outputsDirectory);
    // A terminal record binds a runtime's work context and journals into the project.
    this.terminalPanels = new TerminalPanels(db, {
      bind: terminalContextBinder(this.runtimeContexts, homeDirectory),
      appendProjectEvent: (projectId: string, type: string, actorId: string, payload: Record<string, unknown>) => this.projects.lifecycle.appendEvent(projectId, type, actorId, payload),
    });
  }

  static async open(options: MolisWorkProjectCatalogOptions): Promise<MolisWorkProjectCatalog> {
    const home = resolveConfiguredHome(options.homeDirectory), root = agentRuntimeDirectory(home);
    // Given an owner, that owner's taker has already upgraded this Home.
    const owned = options.storageOwner === undefined ? acquireHomeOwner(home, preflightMemoryHome) : undefined;
    const owner = options.storageOwner ?? owned!;
    let retained: ReturnType<typeof retainStorageOwner> | undefined;
    let opened: MolisWorkProjectCatalog | undefined;
    try {
      retained = retainStorageOwner(root, owner);
      const { storage, homeDirectory, ledger } = await openCatalogDatabase({ ...options, homeDirectory: home, storageOwner: owner });
      opened = new MolisWorkProjectCatalog(storage, homeDirectory, ledger);
    } catch (error) { retained?.release(); owned?.release(); throw error; }
    const holding = retained;
    opened.releaseOwner = () => {
      holding.release();
      if (owned) {
        releaseHeldHomeSqlite(home);
        owned.release();
      }
    };
    opened.checkOwner = () => { assertStorageOwner(root, owner); };
    // The personal space is part of every Home from its first open (specs/unified-partition-plugins §4.1), not made on first use.
    try { await opened.ensurePersonalPartition(); }
    catch (error) { opened.close(); throw error; }
    return opened;
  }

  close(): void {
    this.lastSchemaStamp = undefined;
    this.storage.close();
    this.releaseOwner?.(); this.releaseOwner = undefined;
  }

  /**
   * Live stamp of this catalog connection's current file identity, own writes, external writes, and schema changes.
   * Returns `null` when closed, missing on disk, or inside an active transaction so callers fall back to live reads.
   */
  catalogDataStamp(): string | null {
    const db = this.storage.db;
    if (!db.open || db.inTransaction) return null;
    const stat = statSync(this.databasePath, { throwIfNoEntry: false });
    if (!stat) return null;
    const changes = Number((this.stampQueries.changes.get() as { n: number }).n);
    const data = Number(Object.values(this.stampQueries.data.get() as Record<string, unknown>)[0]);
    const schema = Number(Object.values(this.stampQueries.schema.get() as Record<string, unknown>)[0]);
    return `${this.instanceId}:${stat.dev}:${stat.ino}:${changes}:${data}:${schema}`;
  }

  /** A retained connection must not outlive the owner/schema it was opened for. */
  assertCurrentSchema(): void {
    this.checkOwner?.();
    const stamp = this.catalogDataStamp();
    if (stamp !== null && stamp === this.lastSchemaStamp) return;
    assertOwnedCatalog(this.storage, this.databasePath);
    assertCurrentCatalog(this.storage, this.databasePath);
    if (stamp !== null && this.catalogDataStamp() === stamp) this.lastSchemaStamp = stamp;
  }

  /** The person's projects, without the personal space. */
  listProjects(): MolisWorkProjectRecord[] { return this.projects.query.listProjects(); }
  getProject(projectId: string): MolisWorkProjectRecord { return this.projects.query.getProject(projectId); }
  projectPluginMembership(projectId: string): ProjectPluginMembership { return this.projects.query.projectPluginMembership(projectId); }
  listProjectPlugins(projectId: string): ProjectPluginId[] { return this.projects.query.listProjectPlugins(projectId); }
  /** The project's folders and their access, a folder's state looked at now (`projects.directories.get@1`). */
  projectDirectories(projectId: string): ProjectDirectories { return this.projects.query.projectDirectories(projectId); }

  /** Records or clears the person's 「停用」 of one member here. */
  setPartitionPluginDisabled(partitionId: string, pluginId: ProjectPluginId, actorId: string, disabled: boolean): boolean {
    const changed = this.projects.commands.setPartitionPluginDisabled(partitionId, pluginId, actorId, disabled);
    if (changed) { bumpProjectPluginEpoch(this); pluginChanged(this.homeDirectory); }
    return changed;
  }

  addProjectPlugin(input: ProjectPluginInput): ProjectPluginId[] { return bumpAnd(this, () => this.projects.commands.addProjectPlugin(input)); }
  removeProjectPlugin(input: ProjectPluginInput): ProjectPluginMembership { return bumpAnd(this, () => this.projects.commands.removeProjectPlugin(input)); }
  bindRuntimeContext(input: BindRuntimeWorkContextInput, authorizeProject?: (projectId: string) => void): MolisWorkRuntimeContextResolution {
    return notifyAfter(this.homeDirectory, this.runtimeContexts.commands.bindRuntimeContext(input, authorizeProject));
  }
  unbindRuntimeContext(input: UnbindRuntimeWorkContextInput): MolisWorkRuntimeContextUnbindResult { return notifyAfter(this.homeDirectory, this.runtimeContexts.commands.unbindRuntimeContext(input)); }
  async createProjectAndBindRuntimeContext(input: CreateAndBindRuntimeContextInput, beforeEffect: () => void = () => undefined): Promise<MolisWorkRuntimeContextResolution> {
    return notifyAfterAsync(this.homeDirectory, this.runtimeContexts.createProjectAndBindRuntimeContext(input, {
      registerProject: (record, eventType, actorId) => { beforeEffect(); this.projects.lifecycle.register(record, eventType, actorId); },
      provisionCreatedProject: async (created, commit) => {
        const guard = await authorizeProjectCreation(this.homeDirectory, beforeEffect);
        return this.template.run(guard.plugins, () => this.projectFiles.provisionCreatedProject(created, commit, guard.check, guard.beforeAcquire));
      },
    }));
  }

  /**
   * Before a folder of the project is touched on disk. Only this project's folders: an id from elsewhere is refused before anything
   * looks at the disk. `write` (a write, a terminal, a Character or an Agent run in it) needs the folder read-write in this project — one the
   * person set read-only is only read (batch 113 D-10, S-directory-read-only) — and makes a default location that is not there yet (§3, SSC-24).
   */
  prepareWorkspaceDirectory(projectId: string, workspaceId: string, mode: "read" | "write"): { path: string; exists: boolean } {
    const folder = this.projects.query.projectDirectories(projectId).directories.find(item => item.workspace_id === workspaceId);
    if (!folder) throw projectDirectoryErrors.directory_revoked("Directory no longer belongs to this project", { key: "workbench.project.error.directory-revoked" });
    if (mode === "write" && folder.access !== "read_write") throw directoryReadOnly(workspaceId);
    return this.projects.lifecycle.prepareWorkspaceDirectory(workspaceId, mode);
  }

  addWorkspaceProject(input: AddWorkspaceProjectInput): MolisWorkWorkspaceDirectoryRecord { return notifyAfter(this.homeDirectory, this.projects.commands.addWorkspaceProject(input)); }
  /** One change of `projects.directories.*`, from the revision the person read. */
  changeDirectories(input: ChangeDirectoriesInput): ProjectDirectories { return notifyAfter(this.homeDirectory, this.projects.commands.changeDirectories(input)); }
  async createProject(input: CreateMolisWorkProjectInput, beforeEffect?: () => void, author?: PermissionCaller): Promise<MolisWorkProjectRecord> {
    const guard = await authorizeProjectCreation(this.homeDirectory, beforeEffect);
    const project = await notifyAfterAsync(this.homeDirectory, this.template.run(guard.plugins, () => this.projectFiles.createProject(input, false, guard.check, author, guard.beforeAcquire)));
    if (author && isDirectHuman(author) && author.principal.kind === "human" && author.principal.entry === "workbench") {
      catalogAuthorities.get(this.homeDirectory)?.created?.(project.project_id);
    }
    return project;
  }
  /** The personal space, which every Home has from the catalog's first open: the same record each time. */
  async ensurePersonalSpace(actorId = LOCAL_PERSON_ACTOR_ID): Promise<MolisWorkProjectRecord> {
    const existing = this.projects.query.listPartitions().find(row => row.project_id === PERSONAL_SPACE_PROJECT_ID);
    return existing ?? notifyAfterAsync(this.homeDirectory, this.personalProjects.ensurePersonalSpace(actorId));
  }
  /** Home initialization: makes the personal partition once, idempotently; a Home that has it changes nothing. */
  private async ensurePersonalPartition(): Promise<void> { await this.ensurePersonalSpace(LOCAL_PERSON_ACTOR_ID); }
  /** A new, local-only project has no remote head. It cannot be evicted by a catalog listing. */
  teamGrantChanged(project: string, epoch: string): boolean {
    const old = this.storage.db.prepare("SELECT epoch FROM team_project_epochs WHERE project=?").get(project) as { epoch: string } | undefined;
    return !!old && old.epoch !== epoch;
  }

  rememberTeamGrant(project: string, epoch: string) {
    this.storage.db.prepare("INSERT INTO team_project_epochs(project,epoch) VALUES(?,?) ON CONFLICT(project) DO UPDATE SET epoch=excluded.epoch WHERE epoch<>excluded.epoch").run(project,epoch);
  }

  retireTeamUploads(projectId: string, path: string, check: () => void) {
    retireProjectUploads(this.homeDirectory, projectId, path, projectCatalogJournal(this.storage.db), check);
  }

  remoteTeamProjects(): string[] {
    if (ensureStorageSpace(this.homeDirectory).kind !== "team") return [];
    const journal = projectCatalogJournal(this.storage.db);
    const observed = this.storage.db.prepare("SELECT 1 FROM team_project_epochs WHERE project=?");
    return replicaHeadKeys(journal).filter(row => row.key !== PERSONAL_SPACE_PROJECT_ID &&
      (row.revision > 0 || observed.get(row.key))).map(row => row.key);
  }

  async evictTeamProject(projectId: string, actorId: string, idempotencyKey: string, check: () => void) {
    check();
    if (!this.remoteTeamProjects().includes(projectId)) throw new Error("SPACE_OWNERSHIP_MISMATCH");
    const journal = projectCatalogJournal(this.storage.db);
    return this.projectDeletion.deleteProject({
      project_id: projectId, actor_id: actorId, delete_confirmed: true, output_files: "keep", idempotency_key: idempotencyKey,
    }, {
      beforeCommit: check, allowRecycled: this.recycle.isRecycled(projectId),
      // Within the same catalog transaction, never emit a deletion of the company's copy.
      evictReplica() {
        evictReplicaKey(journal, projectId);
      },
    });
  }

  async deleteProject(input: DeleteMolisWorkProjectInput, options?: { allowRecycled?: boolean; beforeCommit?: () => void }): Promise<MolisWorkProjectDeletionResult> {
    if (typeof input.project_id === "string" && input.project_id.trim() === PERSONAL_SPACE_PROJECT_ID) throw catalogErrors.personal_space("Personal space cannot be deleted", { key: "workbench.project.error.personal-delete" });
    return notifyAfterAsync(this.homeDirectory, this.projectDeletion.deleteProject(input, options));
  }
  renameProject(projectId: string, displayName: string, actorId: string, expectedDisplayName?: string, author?: PermissionCaller): MolisWorkProjectRecord {
    if (typeof projectId === "string" && projectId.trim() === PERSONAL_SPACE_PROJECT_ID) throw catalogErrors.personal_space("Personal space cannot be renamed", { key: "workbench.project.error.personal-rename" });
    return notifyAfter(this.homeDirectory, this.projects.commands.renameProject(projectId, displayName, actorId, expectedDisplayName, author));
  }
}

const notifyAfter = <T>(home: string, value: T): T => (notifySessionsDirectoriesChanged(home), invalidateExecutorOffers(home), value);
const notifyAfterAsync = async <T>(home: string, pending: Promise<T>): Promise<T> => notifyAfter(home, await pending);

const contextBindingValidation = createRuntimeProjectBindingValidation({
  normalizeProjectWorkspace,
});
const { normalizeRuntimeWorkspaceContext } = contextBindingValidation;

/** A terminal's runtime work context belongs to its project for this session; called inside the catalog's transaction. */
function terminalContextBinder(runtimeContexts: ReturnType<typeof createRuntimeContextModule>, homeDirectory: string) {
  return (input: { runtime_id: string; stable_work_context_id: string; project_id: string; actor_id: string; cwd?: string }): void => {
    const workspace = input.cwd ? normalizeRuntimeWorkspaceContext({ canonical_path: input.cwd, realpath_verified: false }) : undefined;
    runtimeContexts.commands.bindRuntimeContextInTransaction({
      normalized: { runtime_id: input.runtime_id, stable_work_context_id: input.stable_work_context_id, ...(workspace ? { workspace } : {}) },
      projectId: input.project_id, actorId: input.actor_id,
    });
    notifySessionsDirectoriesChanged(homeDirectory);
  };
}

/** Monotonic id per opened catalog instance so a reopened catalog never reuses a prior connection's stamp. */
let nextCatalogInstance = 0;

/** Display membership version per Home for the N44 short cache; a successful membership write bumps it for every catalog of that Home. */
// It never goes back while a cache stamped with an earlier one may still be read, so it outlives a Host (user decision 2026-12-21).
const membershipEpochs = homeSlot("membership-epoch", () => ({ value: 0 }), { lifetime: "process" });
export const projectPluginEpoch = (catalog: MolisWorkProjectCatalog): number => homeTable(catalog.homeDirectory, membershipEpochs).value;
function bumpProjectPluginEpoch(catalog: MolisWorkProjectCatalog): void {
  homeTable(catalog.homeDirectory, membershipEpochs).value += 1;
}
function bumpAnd<T>(catalog: MolisWorkProjectCatalog, run: () => T): T {
  const result = run();
  bumpProjectPluginEpoch(catalog);
  pluginChanged(catalog.homeDirectory);
  advanceReadCheckGeneration();
  return result;
}
