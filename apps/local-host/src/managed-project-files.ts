import { hostErrors } from "@molis-ai/molis-work-host-base";
import type { CatalogCommit } from "./catalog-commit.js";
import { promises as fs, renameSync } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import type { ProjectsModule } from "@molis-ai/molis-work-module-projects";
import type { ProjectRecord as MolisWorkProjectRecord } from "@molis-ai/molis-work-contracts/modules/projects";
import type { PermissionCaller } from "@molis-ai/molis-work-contracts/platform/permissions";
import { isPrefixedUuid } from "@molis-ai/molis-work-contracts/platform/uuid";
import type { RuntimeProjectBindingValidation } from "@molis-ai/molis-work-module-private-work-context";
import type { CreateMolisWorkProjectInput } from "./project-catalog-contract.js";
import { initializeProjectDatabase, validateManagedProject } from "./managed-project-database.js";

/** Own recoverable file staging; formal Project records stay with Projects. */
export class ManagedProjectFiles {
  constructor(private readonly projects: Pick<ProjectsModule, "query" | "lifecycle">,
    private readonly projectsDirectory: string,
    private readonly validation: Pick<RuntimeProjectBindingValidation, "requiredActorId">, private readonly commit: CatalogCommit) {}
async createProject(input: CreateMolisWorkProjectInput, synced=false, beforeEffect=()=>{}, author?: PermissionCaller, beforeAcquire?: () => Promise<void>): Promise<MolisWorkProjectRecord> {
    beforeEffect();
    const actorId = this.validation.requiredActorId(input.actor_id);
    if (input.project_id) {
      if (!isPrefixedUuid(input.project_id, "project-onboarding-") && !(synced && isPrefixedUuid(input.project_id, "project-"))) throw hostErrors.project_invalid("Invalid restored project ID", { key: "common.error.invalid" });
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
      data_class: "user",
      ...(input.reserved ? { reserved_partition: true as const } : {}),
    });
    const stagingDirectory = path.join(this.projectsDirectory, `.staging-${record.project_id}-${randomUUID()}`);
    const projectDirectory = path.dirname(record.database_path);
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
      await initializeProjectDatabase(
        path.join(stagingDirectory, "molis-work.db"),
        record.project_id,
      );
      beforeEffect();
      await validateManagedProject(path.join(stagingDirectory, "molis-work.db"), record.project_id);
      beforeEffect();
      const requireStableCollision = (error: unknown) => {
        // A competing stable request owns this directory. Adopt only its validated database.
        if (!input.projectId || !["EEXIST", "ENOTEMPTY"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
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
