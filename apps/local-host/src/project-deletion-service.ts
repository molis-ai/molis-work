import type { HostHomeParts, HostProjects } from "./project-host-ports.js";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import {readStorageSpace} from '@molis-ai/molis-work-storage';
import {admitProjectSync} from './project-sync-admission.js';
import { withPassiveProjectChange } from './passive-sync-execution.js';
import type { DeleteProjectInput, ProjectDeletionResult } from "@molis-ai/molis-work-contracts/modules/projects";
import { requireDeletionConfirmed, requiredDeletionIdempotencyKey, requiredOutputFiles } from "./managed-project-deletion.js";
import { catalogErrors } from "./project-catalog-contract.js";
import { readUnpublishedCopyProjectIds } from "./project-copy-journal.js";
import type { LocalWebCatalogRunner } from "./web-project-settings.js";
import type { ProjectRecycleInput } from '@molis-ai/molis-work-module-projects';
import { PERSONAL_SPACE_PROJECT_ID } from './personal-space.js';
import { readCatalogAccess } from './team-catalog-access.js';

/** What only the process that runs the project's terminals and runtime can answer or do. */
export interface ProjectDeletionPorts {
  /** True while the terminal of this panel is running in this process. */
  isPanelAlive(panelId: string): boolean;
  /** Lets go of the project's open runtime (its database, schedulers, cached views) so its directory can move. */
  releaseProject(databasePath: string): Promise<void>;
  /** Required for recoverable lifecycle changes; absence must not be treated as idle. */
  isProjectBusy?(databasePath: string): boolean;
}

/**
 * Deleting a project, for every door: the settings page and the MCP tool run this one service, in the process that has the
 * terminals and the runtime (production stdio forwards through the resident context handler; embedded MCP uses its explicitly
 * supplied Host). It refuses while
 * one of the project's terminals is alive, lets go of the project's runtime, and only then has the catalog delete: the
 * catalog's receipt (one step for each owner of project data) and its retry stay the catalog's. The caller says who asks;
 * the arguments of a person's or a Runtime's request never do.
 */
export class ProjectDeletionService {
  constructor(private readonly withCatalog: LocalWebCatalogRunner, private readonly ports: ProjectDeletionPorts) {}

  /** Trusted sync admission; the supplied receiver commits under this service's execution reservation. */
  admitSync<T>(home:string,projectId:string,recycled:boolean,check:()=>void,assertChildrenSettled:()=>void,commit:()=>T):Promise<T> {
    return admitProjectSync(this.withCatalog,this.ports,home,projectId,recycled,check,assertChildrenSettled,commit);
  }

  /** Keep owner facts and files in place; restoring this state never starts a runtime or reinstates permissions. */
  async changeRecycled(homeDirectory: string, input: ProjectRecycleInput, beforeEffect: () => void) {
    input = { ...input };
    beforeEffect();
    if (typeof input.project_id === "string" && input.project_id.trim() === PERSONAL_SPACE_PROJECT_ID) throw catalogErrors.personal_space("Personal space cannot be deleted", { key: "workbench.project.error.personal-delete" });
    return this.withCatalog({ homeDirectory }, async catalog => {
      beforeEffect();
      const space = readStorageSpace(catalog.homeDirectory);
      const ability = input.recycled === false ? "restoreProject" : "deleteProject";
      let access = await readCatalogAccess(catalog.homeDirectory);
      access.require(ability);
      const options = ability === "restoreProject" && space?.kind === 'team'
        ? { plugins: catalog.recycle.hasPortablePlugins(input.project_id) }
        : undefined;
      access.require(ability, options);
      beforeEffect();
      if (
        catalog.recycle.isStagedCopy(input.project_id)
        || (space?.kind === 'personal' && readUnpublishedCopyProjectIds(catalog.homeDirectory, space.spaceId, beforeEffect).has(input.project_id))
      ) {
        throw new ActionError('actions.conflict', "Project copy is still staged", { text_key: "workbench.project.error.copy-pending" });
      }
      const replay = catalog.recycle.check(input);
      if (replay) return replay;
      const observed = catalog.recycle.inspect(input.project_id);
      if (observed.recycled === input.recycled) {
        // Save a receipt without stopping the project. If it changed while waiting for the lock, take the normal path.
        const receipt = await catalog.commit(() => catalog.recycle.inspect(input.project_id).recycled === input.recycled
          ? catalog.recycle.change(input, beforeEffect) : null, async () => {
          beforeEffect();
          (await readCatalogAccess(catalog.homeDirectory)).require(ability, options);
        });
        if (receipt) return receipt;
      }
      const assertReady = () => {
        beforeEffect();
        access.require(ability, options);
        if (!this.ports.isProjectBusy) throw catalogErrors.project_storage_invalid("Project activity check is unavailable", { key: "workbench.sync-error.catalog-unavailable" });
        if (this.ports.isProjectBusy(observed.database_path)) throw catalogErrors.project_task_live("Project has running or queued tasks", { key: "workbench.project.error.live-tasks" }, {sync_waiting:true});
        if (input.recycled && catalog.terminalPanels.listIds(input.project_id).some(panelId => this.ports.isPanelAlive(panelId))) {
          throw catalogErrors.project_terminal_live("Live terminals block project deletion", { key: "workbench.project-deletion-service.close-running-terminals-project-before-deleting" });
        }
      };
      assertReady();
      return withPassiveProjectChange(homeDirectory, input.project_id, async () => {
        // Reject busy work before acquiring the reservation, and recheck without yielding after acquisition.
        assertReady();
        if (input.recycled) await this.ports.releaseProject(observed.database_path);
        assertReady();
        // The observed state is checked again under the catalog write lock, after every asynchronous wait.
        return catalog.commit(() => catalog.recycle.change(input, assertReady), async () => {
          access = await readCatalogAccess(catalog.homeDirectory);
          assertReady();
        });
      });
    });
  }

  async deleteProject(homeDirectory: string | undefined, input: DeleteProjectInput, beforeEffect?: () => void): Promise<ProjectDeletionResult> {
    beforeEffect?.();
    if (typeof input.project_id === "string" && input.project_id.trim() === PERSONAL_SPACE_PROJECT_ID) {
      throw catalogErrors.personal_space("Personal space cannot be deleted", { key: "workbench.project.error.personal-delete" });
    }
    requireDeletionConfirmed(input.delete_confirmed);
    requiredDeletionIdempotencyKey(input.idempotency_key);
    const deleteOutput = requiredOutputFiles(input.output_files) === "delete";
    return this.withCatalog({ homeDirectory }, async catalog => {
      beforeEffect?.();
      const kind = readStorageSpace(catalog.homeDirectory)?.kind;
      if (kind === 'team') (await readCatalogAccess(catalog.homeDirectory)).require("deleteProject");
      if (kind === 'personal' || kind === 'team') throw catalogErrors.personal_deletion_unavailable("Cloud projects require recycling", { key: "workbench.project.error.cloud-recycle" });
      beforeEffect?.();
      // An already deleted project is not in the list: its persisted receipt replays without asking the terminals or the runtime.
      const project = catalog.listPartitions().find(item => item.project_id === input.project_id.trim());
      if (!project) return catalog.deleteProject(input);
      const assertReady = () => {
        beforeEffect?.();
        if (catalog.terminalPanels.listIds(project.project_id).some(panelId => this.ports.isPanelAlive(panelId))) {
          throw catalogErrors.project_terminal_live("Live terminals block project deletion", { key: "workbench.project-deletion-service.close-running-terminals-project-before-deleting" });
        }
        // Deleting the files of the default location waits for every running or queued task: one still writing there would leave
        // files behind. Without a way to ask, nothing is deleted (absence is never taken for idle).
        if (deleteOutput) {
          if (!this.ports.isProjectBusy) throw catalogErrors.project_storage_invalid("Cannot check for live tasks before deletion", { key: "workbench.project.error.deletion-pending" });
          if (this.ports.isProjectBusy(project.database_path)) throw catalogErrors.project_task_live("Live tasks prevent project file deletion", { key: "workbench.project-settings-folds.project-still-has-tasks-running-queued-they-may" });
        }
      };
      assertReady();
      // The same lifecycle reservation as recycling: from here until the catalog transaction settles, no entry reopens the project's runtime
      // or starts a terminal in it (`assertPassiveProjectAvailable`), so the runtime let go below stays closed while the directory moves.
      return withPassiveProjectChange(catalog.homeDirectory, project.project_id, async () => {
        assertReady();
        await this.ports.releaseProject(project.database_path);
        // Shutdown yields: whatever another entry started before the reservation was taken is checked again, and once more, without
        // yielding, inside the catalog's write transaction.
        assertReady();
        return catalog.deleteProject(input, { beforeCommit: assertReady });
      });
    });
  }

  /**
   * Final local cleanup of a personal project only after verified server-side purge/expiry proof,
   * zero unsettled owner queues/conflicts, zero live runtime tasks, and zero live terminals.
   * Device clocks never authorize final cleanup.
   */
  async finalizeExpiredPersonalProject(
    homeDirectory: string,
    input: { project_id: string; actor_id: string; idempotency_key: string; server_purged_at: number },
    guards: { authorize(): void; assertChildrenSettled(projectId: string): void; refreshChildren?(): Promise<void> },
  ): Promise<ProjectDeletionResult> {
    guards.authorize();
    if (!Number.isSafeInteger(input.server_purged_at) || input.server_purged_at <= 0) {
      throw catalogErrors.project_storage_invalid("Missing remote expiry or purge receipt", { key: "common.error.invalid" });
    }
    const projectId = typeof input.project_id === "string" ? input.project_id.trim() : "";
    if (!projectId) {
      throw catalogErrors.project_not_found("Project id is missing", { key: "common.error.not-found" });
    }
    if (projectId === PERSONAL_SPACE_PROJECT_ID) {
      throw catalogErrors.personal_space("Personal space cannot be deleted", { key: "workbench.project.error.personal-delete" });
    }
    const idempotencyKey = requiredDeletionIdempotencyKey(input.idempotency_key);
    return this.withCatalog({ homeDirectory }, async catalog => {
      guards.authorize();
      const kind = readStorageSpace(catalog.homeDirectory)?.kind;
      if (kind !== 'personal' && kind !== 'team') {
        throw catalogErrors.project_storage_invalid("Remote expiry requires a cloud project", { key: "common.error.invalid" });
      }
      const existing = catalog.findProjectDeletion(input.actor_id, idempotencyKey);
      if (existing) {
        if (existing.project_id !== projectId) {
          throw catalogErrors.deletion_idempotency_conflict("Deletion idempotency key reused with different input", { key: "common.error.invalid" });
        }
        return catalog.deleteProject({
          project_id: projectId,
          actor_id: input.actor_id,
          idempotency_key: idempotencyKey,
          delete_confirmed: true,
          output_files: 'keep',
        }, { allowRecycled: true });
      }
      if (!catalog.recycle.isRecycled(projectId) || catalog.recycle.isStagedCopy(projectId)) {
        throw catalogErrors.project_storage_invalid("Cannot purge a project before recycling it", { key: "workbench.project.error.recycle-first" });
      }
      const observed = catalog.recycle.inspect(projectId);
      const assertReady = () => {
        guards.authorize();
        if (!this.ports.isProjectBusy) throw catalogErrors.project_storage_invalid("Project activity check is unavailable", { key: "workbench.sync-error.catalog-unavailable" });
        if (this.ports.isProjectBusy(observed.database_path)) throw catalogErrors.project_task_live("Project has running or queued tasks", { key: "workbench.project.error.live-tasks" }, { sync_waiting: true });
        if (catalog.terminalPanels.listIds(projectId).some(panelId => this.ports.isPanelAlive(panelId))) {
          throw catalogErrors.project_terminal_live("Live terminals block project deletion", { key: "workbench.project-deletion-service.close-running-terminals-project-before-deleting" });
        }
        guards.assertChildrenSettled(projectId);
      };
      await guards.refreshChildren?.();
      assertReady();
      return withPassiveProjectChange(homeDirectory, projectId, async () => {
        assertReady();
        await this.ports.releaseProject(observed.database_path);
        await guards.refreshChildren?.();
        assertReady();
        // Delete the recycled project directly in a single catalog transaction without restoring it
        // or emitting a `project.restored` event.
        return catalog.deleteProject({
          project_id: projectId,
          actor_id: input.actor_id,
          idempotency_key: idempotencyKey,
          delete_confirmed: true,
          output_files: 'keep',
        }, { allowRecycled: true, beforeCommit: assertReady });
      });
    });
  }
}

/**
 * The resident Web Host's answers: its terminals are the PTY host's, and a project's runtime is the Host's plus the
 * scheduler and the cached page view this server keeps for the project's database.
 */
export function webProjectDeletionPorts(web: {
  isPanelAlive(panelId: string): boolean;
  webViewCache: Map<string, unknown>;
  localHost: Pick<HostHomeParts & HostProjects, "closeProject" | "synchronization">;
}): ProjectDeletionPorts {
  return {
    isPanelAlive: panelId => web.isPanelAlive(panelId),
    isProjectBusy: databasePath => web.localHost.synchronization.isProjectBusy(databasePath),
    async releaseProject(databasePath) {
      web.webViewCache.delete(databasePath);
      await web.localHost.closeProject(databasePath);
    },
  };
}
