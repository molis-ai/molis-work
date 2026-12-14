import { planProjectStage, stageProjectDirectory } from "./project-deletion-stage.js";
import { closePartitionLibraries } from "./plugin-home-database-client.js";
import type { CatalogCommit } from "./catalog-commit.js";
import { promises as fs } from "node:fs";
import { dirname, join } from "node:path";
import {
  projectOutputContents, projectOutputDirectoryPath, recordedStagedProjectDirectoryPath, removeProjectOutputDirectory,
  type ProjectsModule,
} from "@molis-ai/molis-work-module-projects";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { RuntimeProjectBindingValidation } from "@molis-ai/molis-work-module-private-work-context";
import { catalogErrors } from "./project-catalog-contract.js";
import { randomUUID } from "node:crypto";
import type { StoredProjectDeletion } from "@molis-ai/molis-work-module-projects";
import type { DeleteProjectInput as DeleteMolisWorkProjectInput, ProjectDeletionResult as MolisWorkProjectDeletionResult, ProjectDeletionRecord as MolisWorkProjectDeletionRecord } from "@molis-ai/molis-work-contracts/modules/projects";
import type { ProjectDeletedPort } from "./project-deleted-hooks.js";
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
/**
 * Commit the catalog's own cleanup and the receipt (first stage the directory, then one pending step for each owner of
 * project data in the Home), then run those steps and the physical cleanup, and retry whatever is left from that receipt.
 */
export class ManagedProjectDeletion {
  private readonly finishing = new Map<string, Promise<MolisWorkProjectDeletionRecord>>();
  constructor(private readonly projects: Pick<ProjectsModule, "query" | "lifecycle" | "recycle">,
    private readonly projectsDirectory: string, private readonly cleanup: ProjectDeletionCleanupPorts,
    private readonly validation: Pick<RuntimeProjectBindingValidation, "requiredActorId" | "requiredProjectId">, private readonly commit: CatalogCommit,
    private readonly owners: ProjectDeletedPort,
    /** This Home's `outputs`, derived from the trusted Home when the catalog opens (S-102). */
    private readonly outputsDirectory: string) {}

  async deleteProject(
    input: DeleteMolisWorkProjectInput,
    options?: { allowRecycled?: boolean; beforeCommit?: () => void },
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
        throw catalogErrors.deletion_idempotency_conflict("同一个项目删除请求键不能用于不同的项目、删除确认或对默认位置里文件的选择",
        );
      }
      const deletion = await this.finishProjectDeletionCleanup(replay);
      return { deletion, replayed: true, ...this.keptOutput(projectId, deleteOutput) };
    }

    const deletion = await this.commit(() => this.projects.lifecycle.transaction(() => {
      options?.beforeCommit?.();
      if (this.projects.lifecycle.findDeletion(actorId, idempotencyKey)) {
        throw catalogErrors.deletion_idempotency_conflict("同一个项目删除请求正在或已经由另一个调用处理，请重新读取项目列表");
      }
      let project: { project_id: string; display_name: string };
      if (options?.allowRecycled) {
        const recycled = this.projects.recycle.inspect(projectId);
        if (!recycled.recycled) {
          throw catalogErrors.project_storage_invalid("项目尚未进入回收状态，不能执行最终清理");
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
      if (options?.allowRecycled) {
        this.projects.recycle.clear(project.project_id);
        const removeFacts = () => this.projects.lifecycle.removeFacts(project.project_id);
        if (this.cleanup.suppressSyncEcho) this.cleanup.suppressSyncEcho(removeFacts);
        else removeFacts();
      } else {
        this.projects.lifecycle.removeFacts(project.project_id);
      }
      const record: StoredProjectDeletion = {
        deletion_id: `project-deletion-${randomUUID()}`,
        actor_id: actorId,
        idempotency_key: idempotencyKey,
        request_fingerprint: requestFingerprint,
        project_id: project.project_id,
        display_name: project.display_name,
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
      return this.recordCleanup(record.deletion_id, [error instanceof Error ? error.message : String(error)]);
    }
    const problems: string[] = [];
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
            if (this.stillRecorded(record.project_id)) throw catalogErrors.project_storage_invalid("这个项目还在目录库里，不能移动它的目录");
            closePartitionLibraries(dirname(this.projectsDirectory), join(this.projectsDirectory, record.project_id));
            stageProjectDirectory(this.projectsDirectory, record.project_id, stagedDirectory);
            this.projects.lifecycle.updateDeletionStep(record.deletion_id, STAGE_DIRECTORY, { state: "complete", error: null });
          });
          continue;
        }
        if (step.owner_id === PROJECT_OUTPUT_DELETION_STEP) await this.removeOutputFiles(record.project_id);
        else if (!await this.owners.clear(step.owner_id, record.project_id, { deletion_id: record.deletion_id, project_id: record.project_id })) {
          problems.push(`${step.owner_id}：${step.error ?? "这一步要由有这项数据的 Molis Work 入口完成"}`);
          continue;
        }
        await this.commit(() => this.projects.lifecycle.updateDeletionStep(record.deletion_id, step.owner_id, { state: "complete", error: null }));
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        problems.push(`${step.owner_id}：${message}`);
        if (step.owner_id === STAGE_DIRECTORY) return this.recordCleanup(record.deletion_id, problems);
        await this.commit(() => this.projects.lifecycle.updateDeletionStep(record.deletion_id, step.owner_id, { state: "pending", error: message }));
      }
    }
    try {
      await fs.rm(stagedDirectory, { recursive: true, force: true });
    } catch (error) {
      problems.push(error instanceof Error ? error.message : String(error));
    }
    return this.recordCleanup(record.deletion_id, problems);
  }

  /**
   * The files the person chose to delete with the project. The receipt is not trusted (S-102): the folder is derived from the trusted Home and
   * the id and checked like a read, and a project the catalog still has (recycled ones too) is never touched, since its receipt cannot be
   * one its deletion wrote.
   */
  private async removeOutputFiles(projectId: string): Promise<void> {
    if (this.stillRecorded(projectId)) {
      throw catalogErrors.project_storage_invalid("这个项目还在目录库里，不删它默认位置里的文件");
    }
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

  private async recordCleanup(deletionId: string, problems: readonly string[]): Promise<MolisWorkProjectDeletionRecord> {
    const record = await this.commit(() => this.projects.lifecycle.updateDeletionCleanup(deletionId, problems.length
      ? { state: "pending", error: problems.join("；"), cleaned_at: null }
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
        throw catalogErrors.project_storage_invalid(`这个项目上一次删除的清理还没有完成，先重试清理，或打开 Molis Work 让它接着做：${settled.cleanup_error ?? ""}`);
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
    throw catalogErrors.delete_confirmation_required("删除 Molis Work 项目及其数据库需要当前对话中的单独明确确认",
    );
  }
}

/** What happens to the files in the default location: `keep` when the entry gives nothing; anything else is refused. */
export function requiredOutputFiles(value: unknown): "keep" | "delete" {
  if (value === undefined || value === "keep") return "keep";
  if (value === "delete") return "delete";
  throw new ActionError("actions.input_invalid", "默认位置里的文件只能选择留下（keep）或删除（delete）");
}

export function requiredDeletionIdempotencyKey(value: string): string {
  const key = value.trim();
  if (!key) {
    throw catalogErrors.deletion_idempotency_conflict("删除项目需要幂等请求键",
    );
  }
  return key;
}
