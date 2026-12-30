import { randomUUID } from "node:crypto";
import { promises as fs, renameSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import type { DeleteProjectInput as DeleteMolisWorkProjectInput, ProjectDeletionRecord as MolisWorkProjectDeletionRecord, ProjectDeletionResult as MolisWorkProjectDeletionResult, ProjectRecord as MolisWorkProjectRecord } from "@molis-ai/molis-work-contracts/modules/projects";
import { ActionError, errorCode } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PermissionCaller } from "@molis-ai/molis-work-contracts/platform/permissions";
import { isPrefixedUuid } from "@molis-ai/molis-work-contracts/platform/uuid";
import {
  listProjectRoots, prepareProjectOutputDirectory, projectOutputContents, projectOutputDirectoryPath, recordedStagedProjectDirectoryPath,
  removeProjectOutputDirectory, writeProjectRoot, type ProjectsModule, type RuntimeProjectBindingValidation, type StoredProjectDeletion,
} from "@molis-ai/molis-work-module-projects";
import type { CatalogCommit } from "./catalog-lookup.js";
import { hostErrors } from "@molis-ai/molis-work-host-base";
import { savedRefusal } from "./periodic-tasks.js";
import { closePartitionLibraries } from "./plugin-home-database-client.js";
import { catalogErrors, type CreateMolisWorkProjectInput } from "./catalog-lookup.js";
import { LocalProjectDatabase } from "./project-database-schema.js";
import { removeDerivedArea } from "./plugin-vcs-files.js";
import { ProjectDeletedDeferred } from "./project-deleted-hooks.js";
import type { ProjectDeletedPort } from "./project-deleted-hooks.js";
import { planProjectStage, stageProjectDirectory } from "./catalog-lookup.js";

/**
 * A new project's library: the platform's root row and nothing of any plugin's. Goals makes its own board when the project is
 * first opened (the Host's Goals assembly today, its `start()` after S9), so a library is a project before Goals has run in it (S8, PG-021).
 */
export async function initializeProjectDatabase(databasePath: string, projectId: string): Promise<void> {
  const store = new LocalProjectDatabase(databasePath);
  try {
    writeProjectRoot(store.db, projectId, new Date().toISOString());
    store.checkpoint();
  } finally {
    store.close();
  }
}

/** The library is the project's: exactly one root row, the project it is recorded for, and a library SQLite finds sound. */
export function validateManagedProject(databasePath: string, expectedProjectId: string): void {
  const store = new LocalProjectDatabase(databasePath);
  try {
    const roots = listProjectRoots(store.db);
    if (roots.length !== 1) {
      throw catalogErrors.database_invalid("Expected exactly one project root record", { key: "common.error.invalid" });
    }
    if (roots[0]?.project_id !== expectedProjectId) {
      throw catalogErrors.database_invalid("New project database has a different project ID", { key: "common.error.invalid" });
    }
    if (!store.integrityCheck()) {
      throw catalogErrors.database_invalid("Project database failed SQLite integrity check", { key: "common.error.invalid" });
    }
  } finally {
    store.close();
  }
}

/** Own recoverable file staging; formal Project records stay with Projects. */
export class ManagedProjectFiles {
  constructor(
    private readonly projects: Pick<ProjectsModule, "query" | "lifecycle">,
    private readonly projectsDirectory: string,
    private readonly validation: Pick<RuntimeProjectBindingValidation, "requiredActorId">,
    private readonly commit: CatalogCommit,
  ) {}

  async createProject(
    input: CreateMolisWorkProjectInput,
    synced = false,
    beforeEffect = () => {},
    author?: PermissionCaller,
    beforeAcquire?: () => Promise<void>,
  ): Promise<MolisWorkProjectRecord> {
    beforeEffect();
    const actorId = this.validation.requiredActorId(input.actor_id);
    if (input.project_id) {
      if (!isPrefixedUuid(input.project_id, "project-onboarding-") && !(synced && isPrefixedUuid(input.project_id, "project-"))) {
        throw hostErrors.project_invalid("Invalid restored project ID", { key: "common.error.invalid" });
      }
      const existing = this.projects.query.listPartitions().find(p => p.project_id === input.project_id);
      if (existing) return existing;
    }
    return this.provisionCreatedProject({ displayName: input.display_name, actorId, projectId: input.project_id }, (record) => {
      // Another connection may have recovered the promoted database while this one waited for its write lock.
      const existing = this.projects.query.listPartitions().find(p => p.project_id === record.project_id);
      if (existing) return existing;
      beforeEffect();
      this.projects.lifecycle.register(record, synced ? "project.sync_prepared" : "project.created", actorId, author);
      return record;
    }, beforeEffect, beforeAcquire);
  }

  async provisionCreatedProject<T>(
    input: { displayName: string; actorId: string; projectId?: string; reserved?: true },
    commit: (record: MolisWorkProjectRecord) => T,
    beforeEffect: () => void = () => undefined,
    beforeAcquire?: () => Promise<void>,
  ): Promise<T> {
    beforeEffect();
    const record = this.projects.lifecycle.prepareRecord({
      project_id: input.projectId,
      display_name: input.displayName,
      ...(input.reserved ? { reserved_partition: true as const } : {}),
    });
    const stagingDirectory = join(this.projectsDirectory, `.staging-${record.project_id}-${randomUUID()}`);
    const projectDirectory = dirname(record.database_path);
    if (input.projectId && await fs.stat(record.database_path).then(() => true, error => {
      if (error.code === "ENOENT") return false;
      throw error;
    })) {
      beforeEffect();
      validateManagedProject(record.database_path, record.project_id);
      return this.commit(() => { beforeEffect(); return commit(record); }, beforeAcquire);
    }
    let promoted = false;
    try {
      beforeEffect();
      await fs.mkdir(stagingDirectory, { recursive: false });
      beforeEffect();
      await initializeProjectDatabase(join(stagingDirectory, "molis-work.db"), record.project_id);
      beforeEffect();
      await validateManagedProject(join(stagingDirectory, "molis-work.db"), record.project_id);
      beforeEffect();
      const requireStableCollision = (error: unknown) => {
        // A competing stable request owns this directory. Adopt only its validated database.
        if (!input.projectId || !["EEXIST", "ENOTEMPTY"].includes(errorCode(error) ?? "")) throw error;
      };
      if (!beforeAcquire) {
        // Local and synced projects publish asynchronously, retaining the cancellation and recovery point before the lock.
        try {
          await fs.rename(stagingDirectory, projectDirectory);
          promoted = true;
        } catch (error) { requireStableCollision(error); }
        validateManagedProject(record.database_path, record.project_id);
      }
      const result = await this.commit(() => {
        beforeEffect();
        if (beforeAcquire) {
          // Only a reauthorized team creation may publish inside the synchronous catalog transaction.
          try {
            renameSync(stagingDirectory, projectDirectory);
            promoted = true;
          } catch (error) { requireStableCollision(error); }
          validateManagedProject(record.database_path, record.project_id);
        }
        return commit(record);
      }, beforeAcquire);
      if (!promoted) await fs.rm(stagingDirectory, { recursive: true, force: true });
      return result;
    } catch (error) {
      await fs.rm(stagingDirectory, { recursive: true, force: true });
      // Fixed identities can be adopted by a concurrent/restarted request; retain their promoted database for recovery.
      if (promoted && !input.projectId) await fs.rm(projectDirectory, { recursive: true, force: true });
      throw error;
    }
  }
}

export interface ProjectDeletionCleanupPorts {
  removeBindings(projectId: string, actorId: string, at: string): number;
  removePanels(projectId: string): void;
  /** Suppress catalog sync journal echo when finalizing a server-purged recycled project. */
  suppressSyncEcho?<T>(run: () => T): T;
}

/**
 * The receipt's step for the files in the project's default location, there only when the person chose to delete them (§3
 * 「永久删除怎么做」). It is this class's own step, not an owner's: the demo's re-creation runs every owner (`clearAll`), and would delete
 * files nobody chose to.
 */
export const PROJECT_OUTPUT_DELETION_STEP = "project-output";
const STAGE_DIRECTORY = "project-directory";

type CleanupFailure = ReturnType<typeof savedRefusal> & { owner_id: string };

/**
 * Commit the catalog's own cleanup and the receipt (first stage the directory, then one pending step for each owner of
 * project data in the Home), then run those steps and the physical cleanup, and retry whatever is left from that receipt.
 */
export class ManagedProjectDeletion {
  private readonly finishing = new Map<string, Promise<MolisWorkProjectDeletionRecord>>();
  constructor(
    private readonly projects: Pick<ProjectsModule, "query" | "lifecycle" | "recycle">,
    private readonly projectsDirectory: string,
    private readonly cleanup: ProjectDeletionCleanupPorts,
    private readonly validation: Pick<RuntimeProjectBindingValidation, "requiredActorId" | "requiredProjectId">,
    private readonly commit: CatalogCommit,
    private readonly owners: ProjectDeletedPort,
    /** This Home's `outputs`, derived from the trusted Home when the catalog opens (S-102). */
    private readonly outputsDirectory: string,
  ) {}

  async deleteProject(
    input: DeleteMolisWorkProjectInput,
    options?: { allowRecycled?: boolean; beforeCommit?: () => void; evictReplica?: () => void },
  ): Promise<MolisWorkProjectDeletionResult> {
    const projectId = this.validation.requiredProjectId(input.project_id);
    const actorId = this.validation.requiredActorId(input.actor_id);
    requireDeletionConfirmed(input.delete_confirmed);
    const idempotencyKey = requiredDeletionIdempotencyKey(input.idempotency_key);
    const deleteOutput = requiredOutputFiles(input.output_files) === "delete";
    // Keeping the files is written as it always was; only a choice to delete them is part of the request, so the same key with the other choice
    // is another request (`deletion_idempotency_conflict`).
    const requestFingerprint = JSON.stringify({ project_id: projectId, delete_confirmed: true, ...(deleteOutput ? { output_files: "delete" } : {}) });
    const replay = this.projects.lifecycle.findDeletion(actorId, idempotencyKey);
    if (replay) {
      if (replay.request_fingerprint !== requestFingerprint) {
        throw catalogErrors.deletion_idempotency_conflict("Deletion key was reused with a different request", { key: "common.error.invalid" });
      }
      const deletion = await this.finishProjectDeletionCleanup(replay);
      return { deletion, replayed: true, ...this.keptOutput(projectId, deleteOutput) };
    }

    const deletion = await this.commit(() => this.projects.lifecycle.transaction(() => {
      options?.beforeCommit?.();
      if (this.projects.lifecycle.findDeletion(actorId, idempotencyKey)) {
        throw catalogErrors.deletion_idempotency_conflict("Another call claimed this project deletion", { key: "workbench.project-settings.error.deletion-in-progress" });
      }
      let project: { project_id: string; display_name: string };
      if (options?.allowRecycled) {
        const recycled = this.projects.recycle.inspect(projectId);
        if (!recycled.recycled) {
          throw catalogErrors.project_storage_invalid("Cannot purge a project outside the recycle bin", { key: "workbench.project-settings.error.recycle-first" });
        }
        project = recycled;
      } else {
        project = this.projects.query.getProject(projectId);
      }
      const stagedDirectory = planProjectStage(this.projectsDirectory, projectId);
      const now = new Date().toISOString();
      const deletedSessionBindingCount = this.cleanup.removeBindings(project.project_id, actorId, now);
      const deletedWorkspaceMembershipCount =
        this.projects.lifecycle.removeWorkspaceMembershipsForProject(project.project_id);
      this.cleanup.removePanels(project.project_id);
      if (options?.allowRecycled || options?.evictReplica) {
        if (options.allowRecycled) this.projects.recycle.clear(project.project_id);
        const removeFacts = () => this.projects.lifecycle.removeFacts(project.project_id);
        if (this.cleanup.suppressSyncEcho) this.cleanup.suppressSyncEcho(removeFacts);
        else removeFacts();
        options.evictReplica?.();
      } else {
        this.projects.lifecycle.removeFacts(project.project_id);
      }
      const record: StoredProjectDeletion = {
        deletion_id: `project-deletion-${randomUUID()}`,
        actor_id: actorId,
        idempotency_key: idempotencyKey,
        request_fingerprint: requestFingerprint,
        project_id: project.project_id,
        display_name: options?.evictReplica ? projectId : project.display_name,
        staged_directory: stagedDirectory,
        deleted_binding_count: deletedSessionBindingCount + deletedWorkspaceMembershipCount,
        cleanup_state: "pending",
        cleanup_error: null,
        deleted_at: now,
        cleaned_at: null,
      };
      this.projects.lifecycle.insertDeletion(record);
      this.projects.lifecycle.insertDeletionSteps(record.deletion_id,
        [STAGE_DIRECTORY, ...this.owners.owners().map(owner => owner.id), ...(deleteOutput ? [PROJECT_OUTPUT_DELETION_STEP] : [])]);
      return record;
    }));
    return { deletion: await this.finishProjectDeletionCleanup(deletion), replayed: false, ...this.keptOutput(projectId, deleteOutput) };
  }

  /**
   * Runs what is still pending of one receipt. Callers in this process that ask for the same receipt while it runs (the
   * Web server's sweep, a person's retry, the demo's re-creation) share that one run: an owner step never runs twice at once.
   */
  finishProjectDeletionCleanup(record: StoredProjectDeletion): Promise<MolisWorkProjectDeletionRecord> {
    const running = this.finishing.get(record.deletion_id);
    if (running) return running;
    const run = this.runCleanup(record).finally(() => { this.finishing.delete(record.deletion_id); });
    this.finishing.set(record.deletion_id, run);
    return run;
  }

  private async runCleanup(record: StoredProjectDeletion): Promise<MolisWorkProjectDeletionRecord> {
    if (record.cleanup_state === "complete") return this.projects.lifecycle.deletionRecord(record);
    // The receipt is not trusted (S-102): it may have been edited, or come with a Home copied from somewhere else. One that does not stand for a
    // stage of its own project runs nothing, not even an owner: its project id may name a project that is still in use.
    let stagedDirectory: string;
    try {
      stagedDirectory = recordedStagedProjectDirectoryPath(this.projectsDirectory, record.project_id, record.staged_directory);
    } catch (error) {
      const failure = savedRefusal(error, { text_key: "workbench.project-settings.error.stage-mismatch" });
      return this.recordCleanup(record.deletion_id, [{ owner_id: STAGE_DIRECTORY, ...failure }]);
    }
    const problems: CleanupFailure[] = [];
    // Each owner clears what it keeps for the project, once the catalog no longer has it. A step that fails, that its owner
    // defers (the service is another process's), or whose owner this process does not have, stays pending with the error
    // it last had: a later process that has the owner runs it.
    for (const step of this.projects.lifecycle.deletionSteps(record.deletion_id)) {
      if (step.state !== "pending") continue;
      try {
        if (step.owner_id === STAGE_DIRECTORY) {
          // Serialize competing sweepers with the catalog writer. A crash after rename leaves the recorded stage on disk.
          await this.commit(() => {
            const current = this.projects.lifecycle.deletionSteps(record.deletion_id).find(entry => entry.owner_id === STAGE_DIRECTORY);
            if (current?.state === "complete") return;
            if (this.stillRecorded(record.project_id)) throw catalogErrors.project_storage_invalid("Cannot stage a project still in the catalog", { key: "workbench.project-settings.error.still-listed" });
            closePartitionLibraries(dirname(this.projectsDirectory), join(this.projectsDirectory, record.project_id));
            stageProjectDirectory(this.projectsDirectory, record.project_id, stagedDirectory);
            this.projects.lifecycle.updateDeletionStep(record.deletion_id, STAGE_DIRECTORY, { state: "complete", error: null });
          });
          continue;
        }
        if (step.owner_id === PROJECT_OUTPUT_DELETION_STEP) await this.removeOutputFiles(record.project_id);
        else if (!await this.owners.clear(step.owner_id, record.project_id, { deletion_id: record.deletion_id, project_id: record.project_id })) {
          // The original failure remains on the pending step, even in a process without its owner.
          problems.push({ owner_id: step.owner_id, code: "actions.service_unavailable", text_key: "workbench.project-settings.removed-project-data-pending" });
          continue;
        }
        await this.commit(() => this.projects.lifecycle.updateDeletionStep(record.deletion_id, step.owner_id, { state: "complete", error: null }));
      } catch (error) {
        const fallback = error instanceof ProjectDeletedDeferred
          ? { text_key: error.elsewhere ? "workbench.project-settings.error.cleanup-elsewhere" : "workbench.project-settings.removed-project-data-pending" }
          : step.owner_id === PROJECT_OUTPUT_DELETION_STEP ? { text_key: "workbench.project-settings.error.output-folder" } : undefined;
        const failure = savedRefusal(error, fallback);
        problems.push({ owner_id: step.owner_id, ...failure });
        if (step.owner_id === STAGE_DIRECTORY) return this.recordCleanup(record.deletion_id, problems);
        await this.commit(() => this.projects.lifecycle.updateDeletionStep(record.deletion_id, step.owner_id, { state: "pending", error: JSON.stringify(failure) }));
      }
    }
    try {
      await fs.rm(stagedDirectory, { recursive: true, force: true });
    } catch (error) {
      problems.push({ owner_id: STAGE_DIRECTORY, ...savedRefusal(error) });
    }
    return this.recordCleanup(record.deletion_id, problems);
  }

  /**
   * The files the person chose to delete with the project, and the copies of them that plugins worked in (`removeDerivedArea`). The receipt is not trusted (S-102): the folder is derived from the trusted Home and
   * the id and checked like a read, and a project the catalog still has (recycled ones too) is never touched, since its receipt cannot be
   * one its deletion wrote.
   */
  private async removeOutputFiles(projectId: string): Promise<void> {
    if (this.stillRecorded(projectId)) {
      throw catalogErrors.project_storage_invalid("Cannot remove output for a project still in the catalog", { key: "workbench.project-settings.error.still-listed" });
    }
    const output = prepareProjectOutputDirectory(this.outputsDirectory, projectId, "read").path;
    // Found by the folder's real path, also once the folder itself is gone: a step that broke off in between finishes.
    const outputs = await fs.realpath(dirname(output)).catch((error: NodeJS.ErrnoException) => { if (error.code === "ENOENT") return undefined; throw error; });
    if (outputs) await removeDerivedArea(join(outputs, basename(output)));
    await removeProjectOutputDirectory(this.outputsDirectory, projectId);
  }

  private stillRecorded(projectId: string): boolean {
    if (this.projects.recycle.isRecycled(projectId)) return true;
    try { this.projects.query.getProject(projectId); return true; } catch (error) {
      if (error instanceof ActionError && error.code === "catalog.project_not_found") return false;
      throw error;
    }
  }

  /**
   * What the default location of this project id holds, for the deletion dialog: `empty`, `has_files`, or `unknown` when it does not
   * pass the check (a symbolic link, say). Asked of the id, not of the catalog: the dialog opens again for a deletion whose clean-up is pending.
   */
  outputContents(projectId: string): "empty" | "has_files" | "unknown" {
    return projectOutputContents(this.outputsDirectory, projectId);
  }

  /** Where files were left: the default location, when the person did not choose to delete them and it has some. Never stored. */
  private keptOutput(projectId: string, deleteOutput: boolean): { kept_output_directory?: string } {
    if (deleteOutput || this.outputContents(projectId) !== "has_files") return {};
    return { kept_output_directory: projectOutputDirectoryPath(this.outputsDirectory, projectId) };
  }

  private async recordCleanup(deletionId: string, problems: readonly CleanupFailure[]): Promise<MolisWorkProjectDeletionRecord> {
    const record = await this.commit(() => this.projects.lifecycle.updateDeletionCleanup(deletionId, problems.length
      ? { state: "pending", error: JSON.stringify(problems), cleaned_at: null }
      : { state: "complete", error: null, cleaned_at: new Date().toISOString() }));
    return this.projects.lifecycle.deletionRecord(record);
  }

  /**
   * Finishes the clean-up of earlier deletions of this project id that is still pending, so a project made again under
   * the same id (the fixed-id demo) never starts on what the old one left. Refuses while something is still left.
   */
  async settleProject(projectId: string): Promise<void> {
    for (const pending of this.projects.lifecycle.pendingDeletions(projectId)) {
      const settled = await this.finishProjectDeletionCleanup(pending);
      if (settled.cleanup_state !== "complete") {
        throw catalogErrors.project_storage_invalid("Previous project deletion still has pending cleanup", { key: "workbench.project-settings.removed-project-data-pending" });
      }
    }
  }

  /**
   * Finishes every deletion whose clean-up is still pending, for any project: what a Host does when it starts, since the
   * deletions that other processes (the CLI, MCP, a Host that has since closed) left pending wait for an owner only a
   * Host has. Returns how many are still pending.
   */
  async finishAll(): Promise<number> {
    let pending = 0;
    for (const record of this.projects.lifecycle.pendingDeletions()) {
      if ((await this.finishProjectDeletionCleanup(record)).cleanup_state !== "complete") pending += 1;
    }
    return pending;
  }
}

/** What every door checks before it touches anything of the project: the person's separate, explicit confirmation. */
export function requireDeletionConfirmed(confirmed: boolean): void {
  if (confirmed !== true) {
    throw catalogErrors.delete_confirmation_required("Deleting a project requires explicit confirmation", { key: "workbench.project-settings.error.confirm-deletion" });
  }
}

/** What happens to the files in the default location: `keep` when the entry gives nothing; anything else is refused. */
export function requiredOutputFiles(value: unknown): "keep" | "delete" {
  if (value === undefined || value === "keep") return "keep";
  if (value === "delete") return "delete";
  throw new ActionError("actions.input_invalid", "Invalid project output disposition", { text_key: "workbench.project-settings.error.choose-output" });
}

export function requiredDeletionIdempotencyKey(value: string): string {
  const key = value.trim();
  if (!key) {
    throw catalogErrors.deletion_idempotency_conflict("Project deletion requires an idempotency key", { key: "common.error.invalid" });
  }
  return key;
}
