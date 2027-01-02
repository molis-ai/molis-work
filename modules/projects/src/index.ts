import { randomUUID } from "node:crypto";
import { dirname as dirnameOf } from "node:path";
import {
  projectDirectoryErrors,
  type ProjectDeletionRecord,
  type ProjectDeletionStep,
  type ProjectPluginRegistry,
  type ProjectsApplicationApi,
  type ProjectsCommandApi,
  type ProjectsQueryApi,
} from "@molis-ai/molis-work-contracts/modules/projects";
import type { StorageSpace } from "@molis-ai/molis-work-contracts/platform/storage";

import { createDeletionSteps, createProjectDeletionsStore, type ProjectDeletionSteps, type StoredProjectDeletion } from "./deletions.js";
import { prepareProjectOutputDirectory, PROJECT_OUTPUT_PATH_PREFIX, projectOutputId } from "./project-output.js";
import {
  createPluginMembershipService,
  createProjectRecordsStore,
  projectPluginRemovals,
  ProjectService,
  type ProjectRecordDraftInput,
} from "./project-service.js";
import { ProjectRecycle } from "./recycle.js";
import { createProjectsSchema, createRepositoryHandle } from "./repository.js";
import type { ProjectsSqliteDatabase } from "./sqlite.js";
import { createWorkspaceStore, normalizeProjectWorkspace, ProjectWorkspaceService, type StoredDirectoryAccess } from "./workspace.js";

export interface ProjectsModuleOptions {
  db: ProjectsSqliteDatabase;
  /** Immutable store ownership, supplied by the Host rather than project input. */
  spaceId?: string;
  spaceKind?: StorageSpace["kind"];
  /** Where the Host keeps the project databases: `<projects_directory>/<project_id>/molis-work.db` (W5-17). */
  projects_directory: string;
  /** Where the Host keeps default locations: `<outputs_directory>/<project_id>/` (specs/shared-sources-and-surfaces §3). */
  outputs_directory: string;
  /** The root Home, which a folder named for another device's directory may neither be in nor hold. */
  root_home_directory?: string;
  /** The person's stored read-only / read-write switch for a folder in a project, from the unified permission service. */
  directory_access?: StoredDirectoryAccess;
  now?: () => string;
  id?: (prefix: string) => string;
  /** The Plugins a project may enable and their companions; the Host derives it from what it ships. */
  plugins: ProjectPluginRegistry;
}

/**
 * Public Projects Module entrypoint. Consumers use `query` and `commands`;
 * the local composition root uses `lifecycle`; file provisioning stays with
 * the host's catalog adapter.
 */
export class ProjectsModule implements ProjectsApplicationApi {
  readonly records: ProjectService;
  readonly workspaces: ProjectWorkspaceService;
  readonly deletionSteps: ProjectDeletionSteps;
  readonly recycle: ProjectRecycle;

  readonly query: ProjectsQueryApi;
  readonly commands: Omit<ProjectsCommandApi, "renameProject"> & { renameProject: ProjectService["rename"] };

  readonly lifecycle: {
    transaction<T>(operation: () => T): T;
    prepareRecord(input: ProjectRecordDraftInput): ReturnType<ProjectService["prepareRecord"]>;
    register: ProjectService["register"];
    rollbackRegistration(projectId: string): void;
    touch(
      projectId: string,
      eventType: string,
      actorId: string,
      payload: Record<string, unknown>,
    ): ReturnType<ProjectService["touch"]>;
    appendEvent(projectId: string, type: string, actorId: string, payload: Record<string, unknown>): void;
    removeFacts(projectId: string): number;
    syncStagedPlugins: ProjectService["syncStagedPlugins"];
    outputShared(projectId: string): boolean;
    removeWorkspaceMembershipsForProject(projectId: string): number;
    findDeletion(actorId: string, idempotencyKey: string): StoredProjectDeletion | null;
    insertDeletion(record: StoredProjectDeletion): void;
    insertDeletionSteps(deletionId: string, ownerIds: readonly string[]): void;
    updateDeletionStep(deletionId: string, ownerId: string, input: { state: ProjectDeletionStep["state"]; error: string | null }): void;
    deletionSteps(deletionId: string): ProjectDeletionStep[];
    getDeletion(deletionId: string): StoredProjectDeletion;
    pendingDeletions(projectId?: string): StoredProjectDeletion[];
    updateDeletionCleanup(
      deletionId: string,
      input: { state: "complete" | "pending"; error: string | null; cleaned_at: string | null },
    ): StoredProjectDeletion;
    deletionRecord(record: StoredProjectDeletion): ProjectDeletionRecord;
    normalizeWorkspace: typeof normalizeProjectWorkspace;
    prepareWorkspaceDirectory(workspaceId: string, mode: "read" | "write"): { path: string; exists: boolean };
    upsertWorkspaceMembership: ProjectWorkspaceService["upsertMembership"];
    unlinkWorkspaceMembership: ProjectWorkspaceService["unlink"];
  };

  constructor(options: ProjectsModuleOptions) {
    const now = options.now ?? (() => new Date().toISOString());
    const id = options.id ?? ((prefix: string) => `${prefix}-${randomUUID()}`);
    const repository = createRepositoryHandle(
      options.db,
      createProjectRecordsStore(options.db, options.projects_directory, options.spaceId, options.spaceKind),
      createWorkspaceStore(options.db, options.outputs_directory),
      createProjectDeletionsStore(options.db),
    );
    this.records = new ProjectService(repository, options.projects_directory, now, id, options.plugins, options.spaceKind === "team");
    const membership = createPluginMembershipService(options.db, this.records);
    this.recycle = new ProjectRecycle(options.db, now, options.projects_directory);
    this.workspaces = new ProjectWorkspaceService(repository, now, id, options.root_home_directory ?? dirnameOf(options.outputs_directory), options.directory_access);
    this.deletionSteps = createDeletionSteps(options.db, now);
    const withSteps = (receipt: StoredProjectDeletion): ProjectDeletionRecord => ({ ...this.records.deletionRecord(receipt), owner_steps: this.deletionSteps.list(receipt.deletion_id) });
    this.query = {
      projectPluginRemovals: (projectId) => {
        this.records.get(projectId);
        return projectPluginRemovals(options.db, projectId);
      },
      storedProjectPluginMembership: (projectId) => {
        this.records.get(projectId);
        return { plugins: repository.projects.listProjectPlugins(projectId) };
      },
      projectPluginMembership: (projectId) => this.records.pluginMembership(projectId),
      projectPluginMembershipWithRevision: (projectId) => membership.get(projectId),
      partitionPluginMembership: (partitionId) => membership.getPartition(partitionId),
      listProjectPlugins: (projectId) => this.records.listPlugins(projectId),
      disabledPartitionPlugins: (partitionId) => this.records.disabledPlugins(partitionId),
      enabledPartitionPlugins: (partitionId) => this.records.enabledPlugins(partitionId),
      listProjects: () => this.records.list(),
      listPartitions: () => this.records.partitions(),
      existingPartitionIds: (ids) => this.records.existingPartitionIds(ids),
      getProject: (projectId) => this.records.get(projectId),
      selections: () => this.records.selections(),
      listWorkspaceMemberships: () => this.workspaces.listMemberships(),
      listWorkspaceDirectory: (projectId) => this.workspaces.listDirectory(projectId),
      projectDirectories: (projectId) => this.workspaces.directories(projectId),
      defaultDirectory: (projectId) => this.workspaces.defaultDirectory(projectId),
      defaultOutputDirectoryId: (projectId) => projectOutputId(repository.db, this.records.get(projectId).project_id),
      defaultOutputDirectory: (projectId) => repository.workspaces.outputOf(this.records.get(projectId).project_id),
      workspaceIdAt: (canonicalPath) => {
        const place = repository.workspaces.placeOf(canonicalPath);
        return place.kind === "inside-outputs" ? null : place.row?.workspace_id ?? null;
      },
      workspaceProjectSelections: (workspaceId) => repository.workspaces.workspaceProjectSelections(workspaceId),
      listProjectDeletions: () => this.records.listDeletions().map(receipt => ({ ...receipt, owner_steps: this.deletionSteps.list(receipt.deletion_id) })),
    };
    this.commands = {
      addProjectPlugin: (input) => this.records.addPlugin(input),
      removeProjectPlugin: (input) => this.records.removePlugin(input),
      setPartitionPlugins: (partitionId, actorId, input) => membership.setMany(partitionId, actorId, input),
      setPartitionPluginDisabled: (partitionId, pluginId, actorId, disabled) => this.records.setPluginDisabled(partitionId, pluginId, actorId, disabled),
      renameProject: (projectId, displayName, actorId, expectedDisplayName, author) => this.records.rename(projectId, displayName, actorId, expectedDisplayName, author),
      addWorkspaceProject: (input) => this.workspaces.add(input),
      changeDirectories: (input) => this.workspaces.change(input),
    };
    this.lifecycle = {
      transaction: (operation) => repository.transaction(operation),
      prepareRecord: (input) => this.records.prepareRecord(input),
      register: (record, eventType, actorId, author) => this.records.register(record, eventType, actorId, author),
      rollbackRegistration: (projectId) => this.records.rollbackRegistration(projectId),
      touch: (projectId, eventType, actorId, payload) => this.records.touch(projectId, eventType, actorId, payload),
      appendEvent: (projectId, type, actorId, payload) => this.records.appendEvent(projectId, type, actorId, payload),
      removeFacts: (projectId) => this.records.removeFacts(projectId),
      syncStagedPlugins: this.records.syncStagedPlugins.bind(this.records),
      outputShared: repository.workspaces.outputShared,
      removeWorkspaceMembershipsForProject: repository.workspaces.removeWorkspaceMembershipsForProject,
      findDeletion: (actorId, idempotencyKey) => this.records.findDeletion(actorId, idempotencyKey),
      insertDeletion: (record) => this.records.insertDeletion(record),
      insertDeletionSteps: (deletionId, ownerIds) => this.deletionSteps.begin(deletionId, ownerIds),
      updateDeletionStep: (deletionId, ownerId, input) => this.deletionSteps.settle(deletionId, ownerId, input),
      deletionSteps: (deletionId) => this.deletionSteps.list(deletionId),
      getDeletion: (deletionId) => this.records.getDeletion(deletionId),
      pendingDeletions: (projectId) => this.records.listDeletions()
        .filter(receipt => receipt.cleanup_state === "pending" && (projectId === undefined || receipt.project_id === projectId))
        .map(receipt => this.records.getDeletion(receipt.deletion_id)),
      updateDeletionCleanup: (deletionId, input) => this.records.updateDeletionCleanup(deletionId, input),
      deletionRecord: withSteps,
      normalizeWorkspace: normalizeProjectWorkspace,
      prepareWorkspaceDirectory: (workspaceId, mode) => {
        const stored = repository.workspaces.storedPath(workspaceId);
        if (stored === null) throw projectDirectoryErrors.directory_revoked("No project has access to this directory", { key: "workbench.projects.error.directory-revoked" });
        if (!stored.startsWith(PROJECT_OUTPUT_PATH_PREFIX)) return { path: stored, exists: true };
        return prepareProjectOutputDirectory(options.outputs_directory, stored.slice(PROJECT_OUTPUT_PATH_PREFIX.length), mode);
      },
      upsertWorkspaceMembership: (workspace, projectId, actorId) => this.workspaces.upsertMembership(workspace, projectId, actorId),
      unlinkWorkspaceMembership: (workspaceId, projectId, actorId) => this.workspaces.unlink(workspaceId, projectId, actorId),
    };
  }
}

export { createProjectsSchema, normalizeProjectWorkspace, ProjectService, ProjectWorkspaceService };
export type { StoredDirectoryAccess, ProjectRecordDraftInput, ProjectsSqliteDatabase, StoredProjectDeletion };
export {
  isProjectOutputWorkspaceId, listCatalogPartitions, listCatalogProjectsForUninstall, listCatalogWorkspaceRoots,
  listProjectDatabasePaths, prepareProjectOutputDirectory, projectOutputContents, projectOutputDirectoryPath,
  projectOutputHash, projectOutputWorkspaceId, removeProjectOutputDirectory,
} from "./project-output.js";
export {
  assertPartitionEnablementReady, installPartitionEnablementJournal, installProjectReplicationJournal,
  parsePartitionEnablementKey, partitionEnablementKey, partitionEnablementOwner, projectPluginRequirements,
  projectReplicationOwner, validatePortablePartitionEnablement, validatePortableProject, validateProjectSyncKey,
  type PartitionEnablementOptions, type PortablePartitionEnablement, type PortableProject, type ProjectReplicationOptions,
} from "./replication.js";
export { ProjectRecycle, type ProjectRecycleInput, type ProjectRecycleObservation } from "./recycle.js";
export {
  listProjectRoots, matchesPartitionPattern, PARTITION_PATTERN, partitionDatabasePath, partitionOfDatabasePath,
  partitionOfRelativePath, partitionRoot, partitionRootsOnDisk, PERSONAL_SPACE_DIRECTORY, PROJECT_ROOT_SCHEMA_SQL,
  projectDatabasePath, projectDirectoryPath, PROJECTS_DIRECTORY, recordedStagedProjectDirectoryPath,
  SINGLE_PROJECT_ROOT_SQL, stagedProjectDirectoryPath, writeProjectRoot,
  type ProjectRootDatabase, type ProjectRootRow,
} from "./project-paths.js";
export { createTeamProjectTitleDraftSchema, pendingTeamProjectTitleRevisions } from "./repository.js";
export {
  createProjectGuidance, pendingTeamGuidanceRevisions, PROJECT_GUIDANCE_EVENT_PREFIX, PROJECT_GUIDANCE_JOURNAL,
  PROJECT_GUIDANCE_OBJECT_TYPE, PROJECT_GUIDANCE_RECEIPTS, PROJECT_GUIDANCE_SCHEMA_SQL,
  projectGuidanceContentHash, projectGuidanceReplica,
  type ProjectGuidance, type ProjectGuidanceJournal, type ProjectGuidancePorts,
} from "./project-guidance.js";
export { PROJECT_RUNTIME_SETTINGS_SCHEMA_SQL, ProjectRuntimeSettings } from "./runtime-settings.js";
export { defaultInitialProjectPluginIds, type DefaultProjectPluginCatalogEntry } from "./project-service.js";
export {
  createRuntimeContextBindingTables, createRuntimeContextSetupRequestTable, createRuntimeContextSuggestionRejectionTable,
} from "./runtime-bindings/context-bindings.js";
export { createRuntimeProjectBindingValidation, type RuntimeProjectBindingValidation } from "./runtime-bindings/project-binding-validation.js";
export {
  createRuntimeContextModule, type RuntimeContextModuleOptions, type RuntimeProjectSetupPorts,
} from "./runtime-bindings/runtime-context-module.js";
export type { RuntimeProjectBindingPorts } from "./runtime-bindings/project-binding-commands.js";
