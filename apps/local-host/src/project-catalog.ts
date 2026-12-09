import { capability, isDirectHuman, type PermissionCaller } from "@molis-ai/molis-work-contracts/platform/permissions";
import { recordTeamProjectTitle } from "./team-recovery-drafts.js";
import { createHostPermissions } from "./permission-host.js";
import { homePermissionServiceNow } from "./home-side.js";
import type { RuntimeContextBindingPage } from "@molis-ai/molis-work-contracts/modules/private-work-context";
import { createCatalogCommit, type CatalogCommit } from "./catalog-commit.js";
import { preflightMemoryHome, prepareMemoryHome } from "./memory/memory-initialization.js";
import { createModelSecretPort } from "./configured-models.js";
import { ModelProviderStore } from "./model-provider-store.js";
import { assertStorageOwner, assertNoPendingHomeRestore, releaseHeldHomeSqlite, retainStorageOwner, type StorageOwner, ensureStorageSpace, bindDatabaseSpace } from "@molis-ai/molis-work-storage";
import { acquireUpgradedHomeOwner } from "./home-storage-lifetime.js";
import { agentRuntimeDirectory } from "./agent-runtime-paths.js";
import { ManagedProjectFiles } from "./managed-project-files.js";
import { PERSONAL_SPACE_PROJECT_ID } from "./personal-space.js";
import { BUILTIN_PLUGIN_REGISTRY, builtinPluginByManifestId } from "./plugin-registry.js";
import { readPluginRuntimeRecords } from "@molis-ai/molis-work-plugin-runtime";
import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { withReadOnlyHomePluginStore } from "./home-plugin-store.js";
import { isInstalledPackage } from "./installed-plugin-common.js";
import { PluginPackageStore } from "./plugin-package-store.js";
import { PersonalProjectProvisioner } from './personal-project-provisioner.js';
import {preflightProjectCatalog,projectPluginRequirements} from './project-catalog-replication.js';
import { ManagedProjectDeletion } from "./managed-project-deletion.js";
import { advanceReadCheckGeneration } from "@molis-ai/molis-work-plugin-runtime";
import { projectDeletedHooksFor } from "./project-deleted-hooks.js";
import { notifySessionsDirectoriesChanged } from "./sessions-live.js";
import { DemoProjectLifecycle } from "./demo-project-lifecycle.js";
import { exists } from "./file-reads.js";
import { type CreateMolisWorkProjectInput } from "./project-catalog-contract.js";
import { type ManageMolisWorkDemoProjectInput } from "./project-catalog-contract.js";
import { type MolisWorkDemoProjectResult } from "./project-catalog-contract.js";
export type { CreateMolisWorkProjectInput } from "./project-catalog-contract.js";
export type { ManageMolisWorkDemoProjectInput } from "./project-catalog-contract.js";
export type { MolisWorkDemoProjectResult } from "./project-catalog-contract.js";
import { assertCurrentCatalog, assertOwnedCatalog, initializeCatalog } from "./catalog-schema.js";
import { PluginTerminalPanels } from "./plugin-terminal-panels.js";
import { catalogErrors } from "./project-catalog-contract.js";
export { catalogSchemaCompatibilityError } from "./project-catalog-contract.js";
import { promises as fs, realpathSync, statSync } from "node:fs";
import path from "node:path";
import { resolveConfiguredHome } from "./product-home.js";
import { LocalSqliteStorage, type SqliteDatabase } from "@molis-ai/molis-work-storage";
import { createContextLedger } from "@molis-ai/molis-work-module-context-ledger";
import type { ContextLedgerApi } from "@molis-ai/molis-work-contracts/modules/context-ledger";
import type {
  AddProjectPluginInput,
  ProjectPluginId,
  ProjectPluginMembership,
  ProjectPluginRegistry,
  RemoveProjectPluginInput,
  VersionedPartitionPluginMembership, VersionedProjectPluginMembership,
  AddWorkspaceProjectInput,
  ChangeDirectoriesInput,
  DeleteProjectInput,
  ProjectDeletionRecord,
  ProjectDeletionResult,
  ProjectRecord,
  ProjectSelection,
  ProjectWorkspaceDirectoryRecord,
  ProjectDirectories,
  ProjectWorkspaceMembership,
  ProjectWorkspaceRef,
} from "@molis-ai/molis-work-contracts/modules/projects";
import { directoryInputOnly, projectDirectoryErrors } from "@molis-ai/molis-work-contracts/modules/projects";
import {
  normalizeProjectWorkspace,
  ProjectsModule,
} from "@molis-ai/molis-work-module-projects";
import type {
  RuntimeContextBindingEventRecord,
  RuntimeContextBindingRecord,
} from "@molis-ai/molis-work-contracts/modules/private-work-context";
import {
  createRuntimeContextModule, createRuntimeProjectBindingValidation,
} from "@molis-ai/molis-work-module-private-work-context";
import { DEMO_PROJECT_ID, seedDemoGoals } from "./demo-seed.js";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";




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
export type RuntimeWorkContext = import("@molis-ai/molis-work-contracts/modules/private-work-context").RuntimeWorkContext;

export type NormalizedRuntimeWorkContext = import("@molis-ai/molis-work-contracts/modules/private-work-context").NormalizedRuntimeWorkContext;

export type RuntimeWorkspaceContext = import("@molis-ai/molis-work-contracts/modules/private-work-context").RuntimeWorkspaceContext;

export type NormalizedRuntimeWorkspaceContext = import("@molis-ai/molis-work-contracts/modules/private-work-context").NormalizedRuntimeWorkspaceContext;

export type MolisWorkProjectBindingScope = import("@molis-ai/molis-work-contracts/modules/private-work-context").MolisWorkProjectBindingScope;

export type MolisWorkWorkspaceMembership = ProjectWorkspaceMembership;
export type MolisWorkWorkspaceDirectoryRecord = ProjectWorkspaceDirectoryRecord;
export type { AddWorkspaceProjectInput, ChangeDirectoriesInput };
export type MolisWorkProjectSelection = ProjectSelection;

/**
 * A non-authoritative, host-owned clue that can rank existing projects for a
 * fresh Session. It is never an identity and is never accepted from a Runtime
 * MCP tool argument.
 */
export type RuntimeProjectSuggestionClueKind = import("@molis-ai/molis-work-contracts/modules/private-work-context").RuntimeProjectSuggestionClueKind;

export type RuntimeProjectSuggestionClue = import("@molis-ai/molis-work-contracts/modules/private-work-context").RuntimeProjectSuggestionClue;

export type MolisWorkProjectSuggestion = import("@molis-ai/molis-work-contracts/modules/private-work-context").MolisWorkProjectSuggestion;

export type MolisWorkRuntimeContextBinding = RuntimeContextBindingRecord;

export type MolisWorkRuntimeContextBindingEvent = RuntimeContextBindingEventRecord;

export type MolisWorkProjectConnection = import("@molis-ai/molis-work-contracts/modules/private-work-context").MolisWorkProjectConnection;

export type MolisWorkRuntimeContextResolution = import("@molis-ai/molis-work-contracts/modules/private-work-context").MolisWorkRuntimeContextResolution;

export type BindRuntimeWorkContextInput = import("@molis-ai/molis-work-contracts/modules/private-work-context").BindRuntimeWorkContextInput;

export type UnbindRuntimeWorkContextInput = import("@molis-ai/molis-work-contracts/modules/private-work-context").UnbindRuntimeWorkContextInput;

export type MolisWorkRuntimeContextUnbindResult = import("@molis-ai/molis-work-contracts/modules/private-work-context").MolisWorkRuntimeContextUnbindResult;

export type RejectRuntimeContextSuggestionInput = import("@molis-ai/molis-work-contracts/modules/private-work-context").RejectRuntimeContextSuggestionInput;

export type MolisWorkRuntimeContextSuggestionRejectionResult = import("@molis-ai/molis-work-contracts/modules/private-work-context").MolisWorkRuntimeContextSuggestionRejectionResult;

export type DeleteMolisWorkProjectInput = DeleteProjectInput;
export type MolisWorkProjectDeletionRecord = ProjectDeletionRecord;
export type MolisWorkProjectDeletionResult = ProjectDeletionResult;

/**
 * Creates a new Molis Work project and binds it to the host-declared work
 * entry in one recoverable operation. Call this only after the user has
 * explicitly asked for a new project in the current Runtime conversation.
 */
export type CreateAndBindRuntimeContextInput = import("@molis-ai/molis-work-contracts/modules/private-work-context").CreateAndBindRuntimeContextInput;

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

/**
 * The registry a Home's partitions validate against. Which Plugins a partition may enable comes from what this build ships, not from a list
 * compiled into Projects; there is nothing a partition has on without enabling it (batch 109).
 */
/**
 * What a partition may enable (`partition_plugins`): the build's plugins, and the signed packages the Home's one install table holds (batch
 * 109-3), each by its Manifest id. A signed package enables with it what its verified Manifest marks `enable_with` (V9), the build's under
 * their catalog key and another installed package under its own id; what is not there is left out, as for a built-in.
 */
function homeProjectPlugins(homeDirectory: string): ProjectPluginRegistry {
  const installed = (pluginId: string): PluginManifest | undefined => {
    if (BUILTIN_PLUGIN_REGISTRY.has(pluginId) || builtinPluginByManifestId(pluginId)) return undefined;
    return withReadOnlyHomePluginStore(homeDirectory, db => {
      const record = readPluginRuntimeRecords(db).find(item => item.plugin_id === pluginId && item.state !== "uninstalled" && isInstalledPackage(item));
      return record ? new PluginPackageStore(homeDirectory).installedManifest(record) : undefined;
    }) ?? undefined;
  };
  const enabledWith = (pluginId: string, only: "all" | "required") => (installed(pluginId)?.dependencies ?? []).flatMap(dependency => {
    if (!dependency.enable_with || dependency.plugin_uuid === pluginId || (only === "required" && dependency.optional)) return [];
    const builtin = builtinPluginByManifestId(dependency.plugin_uuid);
    if (builtin) return [builtin.project_plugin_id];
    return installed(dependency.plugin_uuid) ? [dependency.plugin_uuid] : [];
  });
  return {
    has: pluginId => BUILTIN_PLUGIN_REGISTRY.has(pluginId) || installed(pluginId) !== undefined,
    initial: projectId => BUILTIN_PLUGIN_REGISTRY.initial?.(projectId) ?? [],
    companions: pluginId => BUILTIN_PLUGIN_REGISTRY.has(pluginId) ? BUILTIN_PLUGIN_REGISTRY.companions(pluginId) : enabledWith(pluginId, "all"),
    // An optional companion may be removed alone (V10); only what a member cannot work without takes it along.
    requires: pluginId => BUILTIN_PLUGIN_REGISTRY.has(pluginId) ? (BUILTIN_PLUGIN_REGISTRY.requires?.(pluginId) ?? []) : enabledWith(pluginId, "required"),
  };
}

/** Local catalog resource lifetime and explicit composition of Project, Session and platform owners. */
export class MolisWorkProjectCatalog {
  readonly homeDirectory: string;
  readonly projectsDirectory: string;
  readonly databasePath: string;
  private readonly projectFiles: ManagedProjectFiles;
  private readonly teamReplica: boolean;
  readonly projectDeletion: ManagedProjectDeletion;
  readonly recycle: ProjectsModule['recycle'];
  readonly setProjectPlugin: ProjectsModule["commands"]["setProjectPlugin"];
  readonly setPartitionPlugins: ProjectsModule["commands"]["setPartitionPlugins"];
  private readonly demoProjects: DemoProjectLifecycle;
  private readonly projects: ProjectsModule;
  private readonly runtimeContexts: ReturnType<typeof createRuntimeContextModule>;
  /** The terminals plugins start through `services.terminal`. */
  readonly terminalPanels: PluginTerminalPanels;
  readonly models: ModelProviderStore;

  readonly commit: CatalogCommit;
  private readonly personalProjects: PersonalProjectProvisioner;
  readonly wasProjectPluginRemoved:(projectId:string,pluginId:string)=>boolean;
  readonly ensureSyncedProject: PersonalProjectProvisioner['ensureSyncedProject'];
  readonly stageHiddenProject: PersonalProjectProvisioner['stageHiddenProject'];
  readonly prepareSyncedProjectRestore: PersonalProjectProvisioner['prepareSyncedProjectRestore'];
  readonly projectPluginRequirements:(projectId:string)=>ReturnType<typeof projectPluginRequirements>;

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
    this.models = new ModelProviderStore({ db, secrets: createModelSecretPort(homeDirectory) });
    this.homeDirectory = homeDirectory;
    this.projectsDirectory = path.join(homeDirectory, "projects");
    this.databasePath = path.join(this.projectsDirectory, "catalog.db");
    // `outputs` is derived from the trusted Home each time the catalog opens, never stored: a copied Home reads its own (S-102).
    const space = ensureStorageSpace(homeDirectory), realHome = realpathSync.native(homeDirectory), outputsDirectory = path.join(realHome, "outputs");
    this.teamReplica = space.kind === "team";
    const registry = homeProjectPlugins(homeDirectory);
    this.projects = new ProjectsModule({
      spaceId: space.spaceId,
      db, projects_directory: this.projectsDirectory,
      outputs_directory: outputsDirectory,
      // An account Home is `<root>/spaces/<space_id>`: a folder named for another device's directory stays out of the whole root (SSC-27).
      root_home_directory: space.kind === "local" ? realHome : path.dirname(path.dirname(realHome)),
      plugins: registry,
    });
    this.runtimeContexts = createRuntimeContextModule({
      db, ledger, projects: this.projects, validation: contextBindingValidation,
    });
    this.projectFiles = new ManagedProjectFiles(this.projects, this.projectsDirectory, contextBindingValidation, this.commit);
    this.personalProjects = new PersonalProjectProvisioner(homeDirectory, this.projectFiles, this.projects);
    this.recycle=this.projects.recycle;this.wasProjectPluginRemoved=this.projects.query.wasProjectPluginRemoved;
    this.setProjectPlugin = (projectId, actorId, input) => bumpAnd(this, () => this.projects.commands.setProjectPlugin(projectId, actorId, input));
    this.setPartitionPlugins = (partitionId, actorId, input) => bumpAnd(this, () => this.projects.commands.setPartitionPlugins(partitionId, actorId, input));
    this.ensureSyncedProject = this.personalProjects.ensureSyncedProject.bind(this.personalProjects);
    this.stageHiddenProject = this.personalProjects.stageHiddenProject.bind(this.personalProjects);
    this.prepareSyncedProjectRestore = this.personalProjects.prepareSyncedProjectRestore.bind(this.personalProjects);
    this.projectPluginRequirements=id=>{this.projects.query.getProject(id);return projectPluginRequirements(db,id,p=>BUILTIN_PLUGIN_REGISTRY.has(p));};
    this.projectDeletion = new ManagedProjectDeletion(this.projects, this.projectsDirectory, {
      removeBindings: (projectId, actorId, at) => this.runtimeContexts.removeProjectFacts(projectId, actorId, at),
      removePanels: projectId => this.terminalPanels.deleteForProject(projectId),
    }, contextBindingValidation, this.commit, projectDeletedHooksFor(homeDirectory), outputsDirectory);
    this.demoProjects = new DemoProjectLifecycle(
      this.projects,
      this.projectsDirectory,
      { projectId: DEMO_PROJECT_ID, seed: seedDemoGoals },
      this.projectDeletion,
      contextBindingValidation,
      this.commit, projectDeletedHooksFor(homeDirectory),
    );
    // A terminal record binds a runtime's work context and journals into the project.
    this.terminalPanels = new PluginTerminalPanels(db, { bind: terminalContextBinder(this.runtimeContexts, homeDirectory),
      appendProjectEvent: (projectId: string, type: string, actorId: string, payload: Record<string, unknown>) => this.projects.lifecycle.appendEvent(projectId, type, actorId, payload) });
  }

  static async open(options: MolisWorkProjectCatalogOptions): Promise<MolisWorkProjectCatalog> {
    const home = resolveConfiguredHome(options.homeDirectory), root = agentRuntimeDirectory(home);
    // Given an owner, that owner's taker has already upgraded this Home.
    const owned = options.storageOwner === undefined ? acquireUpgradedHomeOwner(home, preflightMemoryHome) : undefined;
    const owner = options.storageOwner ?? owned!;
    let retained: ReturnType<typeof retainStorageOwner> | undefined;
    let opened: MolisWorkProjectCatalog | undefined;
    try {
      retained = retainStorageOwner(root, owner);
      opened = await this.openOwned({ ...options, homeDirectory: home, storageOwner: owner });
    } catch (error) { retained?.release(); owned?.release(); throw error; }
    const holding = retained;
    opened.releaseOwner = () => {
      holding.release();
      if (owned) {
        releaseHeldHomeSqlite(home);
        owned.release();
      }
    };
    opened.checkOwner = () => { assertStorageOwner(root, owner); assertNoPendingHomeRestore(root); };
    // The personal space is part of every Home from its first open (specs/unified-partition-plugins §4.1), not made on first use.
    try {
      await opened.ensurePersonalPartition();
    } catch (error) {
      opened.close();
      throw error;
    }
    return opened;
  }

  private static async openOwned(options: MolisWorkProjectCatalogOptions): Promise<MolisWorkProjectCatalog> {
    const { homeDirectory, databasePath, existed, storage } = await prepareCatalogStorage(options);
    const db = storage.db;
    try {
      if (existed) {
        assertOwnedCatalog(storage, databasePath);
        assertCurrentCatalog(storage, databasePath);
        const ledger = createContextLedger(db, {
          initializeSchema: false,
          authorize: (access) => access.scope.kind === "personal" && access.scope.id === "private-work-context",
        });
        return new MolisWorkProjectCatalog(storage, homeDirectory, ledger);
      }
      const catalog = db.transaction(() => {
        // The async existence check can predate another connection's initialization.
        // Re-read under the write transaction, and never initialize over an unknown nonempty database.
        const initialized = existed || Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' LIMIT 1").get());
        if (initialized) {
          assertOwnedCatalog(storage, databasePath);
          assertCurrentCatalog(storage, databasePath);
        }
        const ledger = createContextLedger(db, {
          initializeSchema: !initialized,
          authorize: (access) => access.scope.kind === "personal" && access.scope.id === "private-work-context",
        });
        if (!initialized) {
          bindDatabaseSpace(db,ensureStorageSpace(homeDirectory));
          initializeCatalog(storage);
        }
        return new MolisWorkProjectCatalog(storage, homeDirectory, ledger);
      }).immediate();
      return catalog;
    } catch (error) {
      storage.close();
      throw error;
    }
  }

  private readonly instanceId = ++nextCatalogInstance;
  private readonly stampQueries: {
    readonly changes: ReturnType<SqliteDatabase["prepare"]>;
    readonly data: ReturnType<SqliteDatabase["prepare"]>;
    readonly schema: ReturnType<SqliteDatabase["prepare"]>;
  };
  private lastSchemaStamp: string | undefined;
  private releaseOwner?: () => void;
  private checkOwner?: () => void;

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
  listProjects(): MolisWorkProjectRecord[] {
    return this.projects.query.listProjects();
  }

  /** Every live partition, the personal space first: what platform loops walk. */
  listPartitions(): MolisWorkProjectRecord[] {
    return this.projects.query.listPartitions();
  }

  projectPluginMembership(projectId: string): ProjectPluginMembership {
    return this.projects.query.projectPluginMembership(projectId);
  }
  projectPluginMembershipWithRevision(projectId: string): VersionedProjectPluginMembership {
    return this.projects.query.projectPluginMembershipWithRevision(projectId);
  }
  partitionPluginMembership(partitionId: string): VersionedPartitionPluginMembership {
    return this.projects.query.partitionPluginMembership(partitionId);
  }
  /** The members the person switched off in this partition (「停用」): they come back off after a Host restart (user decision 2026-11-28). */
  disabledPartitionPlugins(partitionId: string): ProjectPluginId[] {
    return this.projects.query.disabledPartitionPlugins(partitionId);
  }
  /** Records or clears the person's 「停用」 of one member here; what the partition runs is unchanged, so its reach is not re-read. */
  setPartitionPluginDisabled(partitionId: string, pluginId: ProjectPluginId, actorId: string, disabled: boolean): boolean {
    return this.projects.commands.setPartitionPluginDisabled(partitionId, pluginId, actorId, disabled);
  }

  listProjectPlugins(projectId: string): ProjectPluginId[] {
    return this.projects.query.listProjectPlugins(projectId);
  }

  addProjectPlugin(input: AddProjectPluginInput): ProjectPluginId[] {
    return bumpAnd(this, () => this.projects.commands.addProjectPlugin(input));
  }

  removeProjectPlugin(input: RemoveProjectPluginInput): ProjectPluginMembership {
    return bumpAnd(this, () => this.projects.commands.removeProjectPlugin(input));
  }

  getProject(projectId: string): MolisWorkProjectRecord {
    return this.projects.query.getProject(projectId);
  }
  resolveRuntimeContext(context: RuntimeWorkContext, suggestionClues: readonly RuntimeProjectSuggestionClue[] = []): MolisWorkRuntimeContextResolution {
    return this.runtimeContexts.commands.resolveRuntimeContext(context, suggestionClues);
  }
  rejectRuntimeContextSuggestion(
    input: RejectRuntimeContextSuggestionInput,
  ): MolisWorkRuntimeContextSuggestionRejectionResult { return this.runtimeContexts.commands.rejectRuntimeContextSuggestion(input); }
  bindRuntimeContext(input: BindRuntimeWorkContextInput): MolisWorkRuntimeContextResolution { return notifyAfter(this.homeDirectory, this.runtimeContexts.commands.bindRuntimeContext(input)); }
  unbindRuntimeContext(input: UnbindRuntimeWorkContextInput): MolisWorkRuntimeContextUnbindResult { return notifyAfter(this.homeDirectory, this.runtimeContexts.commands.unbindRuntimeContext(input)); }
  async createProjectAndBindRuntimeContext(input: CreateAndBindRuntimeContextInput, beforeEffect: () => void = () => undefined): Promise<MolisWorkRuntimeContextResolution> {
    return notifyAfterAsync(this.homeDirectory, this.runtimeContexts.createProjectAndBindRuntimeContext(input, {
      registerProject: (record, eventType, actorId) => { beforeEffect(); this.projects.lifecycle.register(record, eventType, actorId); },
      provisionCreatedProject: (input, commit) => this.projectFiles.provisionCreatedProject(input, commit, beforeEffect),
    }));
  }
  listRuntimeContextBindingEvents(
    context?: RuntimeWorkContext, page?: RuntimeContextBindingPage,
  ): MolisWorkRuntimeContextBindingEvent[] { return this.runtimeContexts.records.listRuntimeContextBindingEvents(context, page); }
  listRuntimeContextBindings(page?: RuntimeContextBindingPage): MolisWorkRuntimeContextBinding[] { return this.runtimeContexts.records.listRuntimeContextBindings(page); }

  /** The project's inputs and output, a folder's state looked at now (`projects.directories.get@1`). */
  projectDirectories(projectId: string): ProjectDirectories {
    return this.projects.query.projectDirectories(projectId);
  }

  personInputDirectories(projectId: string) {
    return this.projects.workspaces.personInputDirectories(projectId);
  }

  /** Where a read, a write or a run that names no folder goes (SSC-17). */
  outputDirectory(projectId: string): ProjectWorkspaceRef {
    return this.projects.query.outputDirectory(projectId);
  }

  /** The id of this project's default output directory, whether or not it is the output now. */
  defaultOutputDirectoryId(projectId: string): string {
    return this.projects.query.defaultOutputDirectoryId(projectId);
  }

  /**
   * Before a folder of the project is touched on disk. Only this project's folders: an id from elsewhere is refused before anything
   * looks at the disk. `write` (a write, a terminal, a Character or an Agent run in it) uses the current directory grant and makes a default output directory that is not there yet (§3, SSC-24).
   */
  prepareWorkspaceDirectory(projectId: string, workspaceId: string, mode: "read" | "write"): { path: string; exists: boolean } {
    const folder = this.projects.query.projectDirectories(projectId).directories.find(item => item.workspace_id === workspaceId);
    if (!folder) throw projectDirectoryErrors.directory_revoked("这个文件夹已经不是当前项目的目录");
    if (mode === "write") {
      const grant = this.withDirectoryPermissions(service => service.spaceGrant(projectId, capability.dirWrite(workspaceId)));
      if (grant !== "allow") throw directoryInputOnly(workspaceId);
    }
    return this.projects.lifecycle.prepareWorkspaceDirectory(workspaceId, mode);
  }

  /** Safe Web/settings view: deliberately omits the canonical filesystem path. */
  listWorkspaceMemberships(): MolisWorkWorkspaceMembership[] {
    return this.projects.query.listWorkspaceMemberships();
  }

  /** Project-scoped management view. The canonical path never enters global settings. */
  listWorkspaceDirectory(projectId?: string): MolisWorkWorkspaceDirectoryRecord[] {
    return this.projects.query.listWorkspaceDirectory(projectId);
  }

  addWorkspaceProject(input: AddWorkspaceProjectInput): MolisWorkWorkspaceDirectoryRecord {
    return notifyAfter(this.homeDirectory, this.projects.commands.addWorkspaceProject(input));
  }

  /** One change of `projects.directories.*`, from the revision the person read. */
  changeDirectories(input: ChangeDirectoriesInput): ProjectDirectories {
    return notifyAfter(this.homeDirectory, this.projects.commands.changeDirectories(input));
  }
  async createProject(input: CreateMolisWorkProjectInput, beforeEffect?: () => void, author?: PermissionCaller): Promise<MolisWorkProjectRecord> {
    const keep = this.teamReplica && author && isDirectHuman(author) && input.actor_id === LOCAL_PERSON_ACTOR_ID
      ? (record: MolisWorkProjectRecord) => recordTeamProjectTitle(this.storage.db, record.project_id, "", record.display_name)
      : undefined;
    return notifyAfterAsync(this.homeDirectory, this.projectFiles.createProject(input, false, beforeEffect, keep));
  }

  /** Called only on the local person's creation or folder selection. Replica provisioning never enters this path. */
  async chooseOutput(caller: import("@molis-ai/molis-work-contracts/platform/permissions").PermissionCaller,
    projectId: string, next: string, previous?: string) {
    if (next === previous) return;
    if (!this.projectDirectories(projectId).directories.some(folder => folder.workspace_id === next)) {
      throw projectDirectoryErrors.directory_revoked("这个文件夹已经不是当前项目的目录");
    }
    if (previous) await this.withDirectoryPermissions(service => service.setDirectoryAccess(caller, projectId, previous, "read-only"));
    await this.withDirectoryPermissions(service => service.setDirectoryAccess(caller, projectId, next, "read-write"));
  }

  /** A standalone catalog has no running plugins. Consult the same Home ledger even without the resident Host. */
  private withDirectoryPermissions<T>(read: (service: NonNullable<ReturnType<typeof homePermissionServiceNow>>) => T): T {
    const running = homePermissionServiceNow(this.homeDirectory);
    if (running) return read(running);
    const local = createHostPermissions(this.homeDirectory, { partition: () => [], home: () => undefined });
    try { return read(local.service); } finally { local.close(); }
  }
  /** The personal space, which every Home has from the catalog's first open: the same record each time. */
  async ensurePersonalSpace(actorId = LOCAL_PERSON_ACTOR_ID): Promise<MolisWorkProjectRecord> {
    const existing = this.projects.query.listPartitions().find(row => row.project_id === PERSONAL_SPACE_PROJECT_ID);
    return existing ?? notifyAfterAsync(this.homeDirectory, this.personalProjects.ensurePersonalSpace(actorId));
  }

  /** Home initialization: makes the personal partition once, idempotently; a Home that has it changes nothing. */
  private async ensurePersonalPartition(): Promise<void> { await this.ensurePersonalSpace(LOCAL_PERSON_ACTOR_ID); }
  async ensureDemoProject(input: ManageMolisWorkDemoProjectInput): Promise<MolisWorkDemoProjectResult> { return notifyAfterAsync(this.homeDirectory, this.demoProjects.ensureDemoProject(input)); }
  async resetDemoProject(input: ManageMolisWorkDemoProjectInput): Promise<MolisWorkDemoProjectResult> { return notifyAfterAsync(this.homeDirectory, this.demoProjects.resetDemoProject(input)); }
  async removeDemoProject(input: DeleteMolisWorkProjectInput): Promise<MolisWorkProjectDeletionResult> { return notifyAfterAsync(this.homeDirectory, this.demoProjects.removeDemoProject(input)); }

  listProjectDeletions(): MolisWorkProjectDeletionRecord[] {
    return this.projects.query.listProjectDeletions();
  }
  findProjectDeletion(actorId: string, idempotencyKey: string) {
    return this.projects.lifecycle.findDeletion(actorId.trim(), idempotencyKey.trim());
  }
  async deleteProject(
    input: DeleteMolisWorkProjectInput,
    options?: { allowRecycled?: boolean; beforeCommit?: () => void },
  ): Promise<MolisWorkProjectDeletionResult> {
    if (typeof input.project_id === "string" && input.project_id.trim() === PERSONAL_SPACE_PROJECT_ID) throw catalogErrors.personal_space("个人空间不能删除；可以把里面的内容移到项目或逐个删除");
    return notifyAfterAsync(this.homeDirectory, this.projectDeletion.deleteProject(input, options));
  }

  renameProject(projectId: string, displayName: string, actorId: string, expectedDisplayName: string, author?: PermissionCaller): MolisWorkProjectRecord {
    if (typeof projectId === "string" && projectId.trim() === PERSONAL_SPACE_PROJECT_ID) throw catalogErrors.personal_space("个人空间不能改名");
    const project = this.projects.lifecycle.transaction(() => {
      const result = this.projects.commands.renameProject(projectId, displayName, actorId, expectedDisplayName);
      if (this.teamReplica && author && isDirectHuman(author) && actorId === LOCAL_PERSON_ACTOR_ID && result.display_name !== expectedDisplayName)
        recordTeamProjectTitle(this.storage.db, projectId, expectedDisplayName, result.display_name);
      return result;
    });
    return notifyAfter(this.homeDirectory, project);
  }

  /** Persisted page projection; callers must keep using listProjectPlugins for availability and command guards. */
  storedProjectPluginMembership(projectId: string) {
    return this.projects.query.storedProjectPluginMembership(projectId);
  }
}

const notifyAfter = <T>(home: string, value: T): T => (notifySessionsDirectoriesChanged(home), value);
const notifyAfterAsync = async <T>(home: string, pending: Promise<T>): Promise<T> => notifyAfter(home, await pending);

const contextBindingValidation = createRuntimeProjectBindingValidation({
  normalizeProjectWorkspace,
});
export const { normalizeRuntimeWorkContext } = contextBindingValidation;
const { normalizeRuntimeWorkspaceContext } = contextBindingValidation;

/** A terminal's runtime work context belongs to its project for this session; called inside the catalog's transaction. */
function terminalContextBinder(runtimeContexts: ReturnType<typeof createRuntimeContextModule>, homeDirectory: string) {
  return (input: { runtime_id: string; stable_work_context_id: string; project_id: string; actor_id: string; cwd?: string }): void => {
    const workspace = input.cwd ? normalizeRuntimeWorkspaceContext({ canonical_path: input.cwd, realpath_verified: false }) : undefined;
    runtimeContexts.commands.bindRuntimeContextInTransaction({
      normalized: { runtime_id: input.runtime_id, stable_work_context_id: input.stable_work_context_id, ...(workspace ? { workspace } : {}) },
      projectId: input.project_id, actorId: input.actor_id, rebindConfirmed: true, bindingScope: "session",
    });
    notifySessionsDirectoriesChanged(homeDirectory);
  };
}

/** Monotonic id per opened catalog instance so a reopened catalog never reuses a prior connection's stamp. */
let nextCatalogInstance = 0;

/** Display membership version per Home for the N44 short cache; a successful membership write bumps it for every catalog of that Home. */
const membershipEpochs = new Map<string, number>();
const membershipEpochKey = (catalog: MolisWorkProjectCatalog) => path.resolve(catalog.homeDirectory);
export function projectPluginEpoch(catalog: MolisWorkProjectCatalog): number {
  return membershipEpochs.get(membershipEpochKey(catalog)) ?? 0;
}
function bumpProjectPluginEpoch(catalog: MolisWorkProjectCatalog): void {
  const key = membershipEpochKey(catalog);
  membershipEpochs.set(key, (membershipEpochs.get(key) ?? 0) + 1);
}
function bumpAnd<T>(catalog: MolisWorkProjectCatalog, run: () => T): T {
  const result = run();
  bumpProjectPluginEpoch(catalog);
  advanceReadCheckGeneration();
  return result;
}
