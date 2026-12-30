import { randomUUID } from "node:crypto";
import { existsSync, lstatSync, readdirSync, realpathSync } from "node:fs";
import { rm, rmdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { DeleteProjectInput, ProjectDeletionResult } from "@molis-ai/molis-work-contracts/modules/projects";
import { ActionError, defineErrorCodes, LOCAL_PERSON_ACTOR_ID, errorCode } from "@molis-ai/molis-work-contracts/platform/actions";
import { isPluginUuid, PLUGIN_LIBRARIES_DIRECTORY } from "@molis-ai/molis-work-contracts/platform/plugin-identity";
import { partitionRoot, type ProjectRecycleInput } from "@molis-ai/molis-work-module-projects";
import { forgetProjectDiscussion } from "@molis-ai/molis-work-module-local-collab";
import type { SyncRegistration } from "@molis-ai/molis-work-module-sync-replication";
import { hasMemoryLedger, memoryErrors, openMemoryLedger, purgeProjectMemories } from "@molis-ai/molis-work-service-memory";
import { listArg } from "@molis-ai/molis-work-plugin-sdk/ui";
import { sessionsProjectData } from "@molis-ai/molis-work-service-sessions";
import {
  forgetHomeProject, hasStorageBusinessFiles, homeSqlitePath, isPathInsideRoot, pluginLibraryFile,
  readDatabaseSpace, readSqliteStore, readStorageSpace, resolveHomeDirectory, TEXT_SEARCH_STORE,
  type HomeBlock, type HomeProjectForgetting, type HomeTables,
} from "@molis-ai/molis-work-storage";
import { hasUnsettledReplicaJournals, type ReplicaDatabase } from "@molis-ai/molis-work-sync-journal";
import { agentRuntimeDirectory } from "./agent-runtime-paths.js";
import { purgeAssistantProject } from "./assistant/assistant-action-policy.js";
import { forgetAutomationOffers, forgetAutomationPreferences } from "./automation-recommender/index.js";
import { catalogErrors } from "./catalog-lookup.js";
import { forgetProjectConnectionBindings } from "@molis-ai/molis-work-service-connectors";
import { homeInstallationDirectory } from "./effective-plugin-manifests.js";
import { DISCUSSION_HOME_STORE } from "./home-plugin-store.js";
import { HOME_DATABASE_TABLES } from "./home-stores.js";
import { requireDeletionConfirmed, requiredDeletionIdempotencyKey, requiredOutputFiles } from "./managed-project-deletion.js";
import { forgetPartitionPlatformRecords } from "./partition-platform-services.js";
import { withPassiveProjectChange } from "./directory-access.js";
import { readUnpublishedCopyProjectIds } from "./personal-project-copy.js";
import { PERSONAL_SPACE_PROJECT_ID } from "./personal-space.js";
import {
  namedProjectDataLabel, ProjectDeletedDeferred, projectDeletedRegistry, projectDataLabel, WORK_RECORDS_PRIORITY,
  type ProjectDeletedHooks, type ProjectDeletedOwner,
} from "./project-deleted-hooks.js";
import type { HostHomeParts, HostProjects } from "./project-host-ports.js";
import { readCatalogAccess } from "./team-spaces.js";
import type { TerminalPanels } from "./terminal-launch.js";
import { declarationText } from "./ui-text-provider.js";
import type { LocalWebCatalogRunner } from "./web-project-settings.js";

const syncChildErrors = defineErrorCodes("host", { sync_project_unsettled: "unavailable" });
const LIBRARY_SIDECARS = ["", "-wal", "-shm", "-journal"] as const;

/** All registered owners participate, including disabled uploads. Unknown scope must never mean clean. */
export function assertProjectSyncChildren(children: readonly SyncRegistration[], projectId: string, check: () => void): void {
  check();
  for (const child of children) {
    check();
    if (child.available?.() === false) throw catalogErrors.project_storage_invalid("Project content check is unavailable", { key: "workbench.sync-error.catalog-unavailable" });
    const dirty = child.withReplica(replica => {
      if (!replica.hasProjectChanges) throw catalogErrors.project_storage_invalid("Missing project change check", { key: "workbench.sync-error.project-check-unsupported" });
      return replica.hasProjectChanges(projectId);
    });
    if (dirty) throw syncChildErrors.sync_project_unsettled("Unsynced changes or conflicts block project sync", { key: "workbench.project.error.sync-pending" }, { sync_waiting: true });
  }
  check();
}

/**
 * Passive read-only verification of every plugin library under `<partition>/libraries/<plugin_uuid>.db`,
 * covering recycled partitions and unselected collections without waking plugins or creating sidecars.
 */
export function assertPartitionPluginSyncSettled(home: string, projectId: string, check: () => void): void {
  check();
  const realHome = realpathSync(home);
  const root = partitionRoot(realHome, projectId);
  const rootStat = lstatSync(root, { throwIfNoEntry: false });
  if (!rootStat) return;
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory() || realpathSync(root) !== root || !isPathInsideRoot(realHome, root)) {
    throw catalogErrors.project_storage_invalid("Invalid project directory", { key: "common.error.invalid" });
  }
  const librariesDir = join(root, PLUGIN_LIBRARIES_DIRECTORY);
  const dirStat = lstatSync(librariesDir, { throwIfNoEntry: false });
  if (!dirStat) return;
  if (dirStat.isSymbolicLink() || !dirStat.isDirectory() || realpathSync(librariesDir) !== librariesDir) {
    throw catalogErrors.project_storage_invalid("Invalid project plugin database directory", { key: "common.error.invalid" });
  }
  const expectedSpace = readStorageSpace(realHome);
  for (const entry of readdirSync(librariesDir, { withFileTypes: true })) {
    check();
    if (!entry.name.endsWith(".db")) continue;
    const pluginUuid = entry.name.slice(0, -3);
    if (!isPluginUuid(pluginUuid)) continue;
    const file = join(librariesDir, entry.name);
    for (const suffix of LIBRARY_SIDECARS) {
      const stat = lstatSync(file + suffix, { throwIfNoEntry: false });
      if (stat && (stat.isSymbolicLink() || !stat.isFile())) {
        throw catalogErrors.project_storage_invalid("Invalid project plugin database file", { key: "common.error.invalid" });
      }
    }
    if (!lstatSync(file, { throwIfNoEntry: false })) continue;
    const unsettled = readSqliteStore(file, db => {
      if (expectedSpace) {
        const stored = readDatabaseSpace(db);
        if (stored && JSON.stringify(stored) !== JSON.stringify(expectedSpace)) {
          throw catalogErrors.project_storage_invalid("Project plugin database belongs to another space", { key: "common.error.invalid" });
        }
      }
      return hasUnsettledReplicaJournals(db as unknown as ReplicaDatabase);
    });
    if (unsettled) throw syncChildErrors.sync_project_unsettled("Unsynced changes or conflicts block project sync", { key: "workbench.project.error.sync-pending" }, { sync_waiting: true });
  }
  check();
}

/** No owner write precedes commit. The receiver, not admission, owns the final CAS and lifecycle transaction. */
export async function admitProjectSync<T>(withCatalog: LocalWebCatalogRunner, ports: ProjectDeletionPorts, home: string, projectId: string, recycled: boolean, check: () => void, assertChildrenSettled: () => void, commit: () => T): Promise<T> {
  check();
  if (typeof projectId === "string" && projectId.trim() === PERSONAL_SPACE_PROJECT_ID) throw catalogErrors.personal_space("Personal space cannot be recycled", { key: "workbench.project.error.personal-recycle" });
  return withCatalog({ homeDirectory: home }, async catalog => {
    const observe = () => {
      try { return catalog.recycle.inspect(projectId); }
      catch (error) { if (errorCode(error) === "catalog.recycle_missing") return null; throw error; }
    };
    check();
    const observed = observe();
    const ready = () => {
      check();
      if (!ports.isProjectBusy) throw catalogErrors.project_storage_invalid("Project activity check is unavailable", { key: "workbench.sync-error.catalog-unavailable" });
      if (observed && ports.isProjectBusy(observed.database_path)) throw catalogErrors.project_task_live("Project has running or queued tasks", { key: "workbench.project.error.live-tasks" }, { sync_waiting: true });
      if (catalog.terminalPanels.listIds(projectId).some(panelId => ports.isPanelAlive(panelId))) throw catalogErrors.project_terminal_live("Live terminals block project sync", { key: "workbench.project.error.terminals-sync" }, { sync_waiting: true });
      assertChildrenSettled();
      check();
    };
    ready();
    return withPassiveProjectChange(home, projectId, async () => {
      ready();
      if (recycled && observed) await ports.releaseProject(observed.database_path);
      ready();
      if (observe()?.state !== observed?.state) throw catalogErrors.project_storage_invalid("Project changed during sync admission", { key: "workbench.project.error.sync-changed" });
      // No catalog transaction is held across a wait or across another connection's receive transaction.
      return commit();
    });
  });
}

/** The two owners whose data sits in a running service: what each says in the deletion receipt and, if it has one, in the dialog. */
export const MEMORY_OWNER = { id: "memory", label: { key: "workbench.project-deletion.memory" } } as const;
export const SEARCH_OWNER = { id: "search", label: null } as const;
/** The project's AI conversations in the Agent runtime: kept across the demo's reset, which keeps the panels that name them. */
export const AGENT_SESSIONS_OWNER = { id: "agent-sessions", label: { key: "workbench.project-deletion.conversations" }, survivesRebuild: true } as const;
/** External sessions' per-project AI read permit and filing suggestions (sessions-rebuild §8.5); a running Host updates its open index too. */
export const EXTERNAL_SESSIONS_OWNER = { id: "external-sessions", label: sessionsProjectData.label } as const;

/**
 * Memory is kept in the Agent runtime, which one process of the Home owns: the executor, the resident Web Host. A
 * process that does not run it (the CLI, the uninstaller, a Host that only forwards to the resident Host) cannot clear
 * it and must not start one to try: where the Home has an Agent runtime the step is deferred, to stay pending in the
 * receipt until the executor runs it. Where it has none there is no store, and only the ledger can hold notes about the
 * project.
 */
export function memoryOwnerWithoutService(home: string): ProjectDeletedOwner {
  const check = () => {
    if (hasStorageBusinessFiles(agentRuntimeDirectory(home))) throw new ProjectDeletedDeferred("Memory cleanup requires the agent runtime", true);
  };
  return {
    ...MEMORY_OWNER, check,
    async clear(projectId, receipt) {
      if (receipt && (receipt.project_id !== projectId || !receipt.deletion_id.trim())) throw memoryErrors.forbidden("Project deletion receipt is outside the cleanup scope", { key: "common.error.forbidden" });
      check();
      if (!hasMemoryLedger(home)) return;
      const ledger = openMemoryLedger({ homeDirectory: home });
      try {
        const saved = ledger.task("project-delete", LOCAL_PERSON_ACTOR_ID, projectId)?.body as { operation_id?: string; complete?: boolean } | undefined;
        const operation = receipt?.deletion_id ?? (saved?.complete === false && saved.operation_id ? saved.operation_id : `memory-project-delete:${randomUUID()}`);
        const record = (complete: boolean) => { if (!receipt) ledger.saveTask("project-delete", LOCAL_PERSON_ACTOR_ID, projectId, { operation_id: operation, complete }, new Date().toISOString()); };
        record(false);
        await purgeProjectMemories({
          backend: null, ledger, caller: {
            actor_id: LOCAL_PERSON_ACTOR_ID, project_id: projectId, consumer: "ui", person: true,
            current_scene: "common", purpose: "management", operation_id: operation,
          },
        }, projectId);
        record(true);
      } finally { ledger.close(); }
    },
  };
}

/**
 * The project's conversations live in the Agent runtime, which only the process that runs it can open (see memory above):
 * where the Home has one the step waits for that process; where it has none there is nothing to clear.
 */
export function agentSessionsOwnerWithoutService(home: string): ProjectDeletedOwner {
  const check = () => {
    if (hasStorageBusinessFiles(agentRuntimeDirectory(home))) throw new ProjectDeletedDeferred("Conversation cleanup requires the agent runtime", true);
  };
  return { ...AGENT_SESSIONS_OWNER, check, clear: () => { check(); } };
}

/** The search index is kept up by the Host that runs the search service; a process without it leaves the project's entries to that Host. */
function searchOwnerWithoutService(home: string): ProjectDeletedOwner {
  const check = () => {
    if (existsSync(homeSqlitePath(home, TEXT_SEARCH_STORE))) throw new ProjectDeletedDeferred("Index cleanup requires the running host", true);
  };
  return { ...SEARCH_OWNER, check, clear: check };
}

type DeclaredOwner = ProjectDeletedOwner & { order?: number };

/** Removes a directory only when nothing is in it; false when it holds something or is not there. */
async function removeIfEmpty(directory: string): Promise<boolean> {
  try { await rmdir(directory); return true; }
  catch (error) {
    if (errorCode(error) === "ENOENT") return true;
    if (errorCode(error) === "ENOTEMPTY" || errorCode(error) === "EEXIST") return false;
    throw error;
  }
}

export function declaredProjectOwners(home: string): ProjectDeletedOwner[] {
  const declared: DeclaredOwner[] = [
    ...[...homeInstallationDirectory(home).values()].flatMap((entry): DeclaredOwner[] => {
      if (entry.record?.state === "uninstalled" && !entry.record.retain_private_data) return [];
      const manifest = entry.manifest;
      const partition = manifest?.databases?.partition;
      if (!manifest || !partition) return [];
      // A partition's own library (U2): its file and journals live inside the project directory, so deletion removes them (and lists the
      // plugin in confirmation), while a demo rebuild replaces the project directory atomically from staging (`resetDemoProject`) and must
      // not wipe the newly seeded libraries just promoted into place.
      const text = declarationText(entry, home);
      return [{
        id: manifest.plugin_uuid, order: partition.deletion?.order, survivesRebuild: true,
        ...partition.deletion ? projectDataLabel(partition.deletion.label, manifest, text) : namedProjectDataLabel("workbench.project-deletion.partition", manifest, text),
        clear: async (projectId: string) => {
          const root = partitionRoot(home, projectId), file = pluginLibraryFile(root, manifest.plugin_uuid);
          await Promise.all(["", "-journal", "-wal", "-shm"].map(suffix => rm(file + suffix, { force: true })));
          // A partition with no catalog row (a fixed-id demo made again) must not keep the folders the library was in: only empty ones go.
          for (const directory of [dirname(file), root]) if (!await removeIfEmpty(directory)) break;
        },
      }];
    }),
  ];
  return declared.map((item, position) => ({ ...item, position }))
    .sort((a, b) => (a.order ?? Number.MAX_SAFE_INTEGER) - (b.order ?? Number.MAX_SAFE_INTEGER) || a.position - b.position)
    .map(({ order: _order, position: _position, ...owner }) => owner);
}

/**
 * The owners of tables in one of the Home's blocks that forget a deleted project, read from the Host's one list (`HOME_DATABASE_TABLES`) in its
 * order: each runs in one transaction of its block, and no owner is named here.
 */
function homeBlockProjectOwners(home: string, block: HomeBlock, overridden: ReadonlySet<string> = new Set()): ProjectDeletedOwner[] {
  return HOME_DATABASE_TABLES.filter((tables): tables is HomeTables & { readonly forgetProject: HomeProjectForgetting } =>
    tables.block === block && tables.forgetProject !== undefined && !overridden.has(tables.forgetProject.id))
    .map(tables => ({
      id: tables.forgetProject.id, label: tables.forgetProject.label, ...block === "observation" ? { priority: WORK_RECORDS_PRIORITY } : {},
      clear: (projectId: string) => forgetHomeProject(home, tables, projectId),
    }));
}

/**
 * The owners whose data of a project is plain files in the Home: the personal libraries partitioned by `project_id`.
 * Any process on the Home can clear them, so every catalog starts with these; owners that need a running service
 * (runtimes, the search index, the Agent runtime) register themselves when that service exists. Each library's own
 * package says what it deletes and what the confirmation dialog calls its data; this lists only the owners that are
 * part of the Host itself.
 */
export function staticHomeProjectOwners(home: string): ProjectDeletedOwner[] {
  return [
    // The running Assistant closes original work permissions; another process leaves that step pending.
    { id: "assistant", label: { key: "workbench.project-deletion.assistant" }, clear: async projectId => { await purgeAssistantProject(home, projectId); } },
    // What the owners of tables in home.db keep of the project (mainline, permissions, onboarding, knowledge, originals, attachments, rules, characters, blueprints, external sessions).
    // Memory's step is owned by `memoryOwnerWithoutService` below so it defers when the Agent runtime is present.
    ...homeBlockProjectOwners(home, "home", new Set([MEMORY_OWNER.id])),
    // The project's discussion, in a database of its own (`server/`). What people said stays theirs when a demo is only reset.
    {
      id: "discussion", label: { key: "workbench.project-deletion.discussion" }, survivesRebuild: true,
      clear: projectId => { forgetProjectDiscussion(join(home, DISCUSSION_HOME_STORE.path), projectId); },
    },
    // Which account a plugin uses for each of its records in the project (`per_record` slots); installation slots and the accounts themselves stay.
    { id: "plugin-connections", label: null, clear: projectId => { forgetProjectConnectionBindings(home, projectId); } },
    { id: "automation-recommendations", label: null, clear: projectId => { forgetAutomationPreferences(home, projectId); forgetAutomationOffers(home, projectId); } },
    // The platform's records of the partition (batch 106): its due entries, its overview rows and its evidence holds; the bodies stay in the pool.
    { id: "partition-platform", label: null, clear: projectId => { forgetPartitionPlatformRecords(home, projectId); } },
    // Their services exist only in a Host: here they wait for it (the Host's own owners take these ids over while it runs).
    memoryOwnerWithoutService(home),
    agentSessionsOwnerWithoutService(home),
    searchOwnerWithoutService(home),
    // The project's work records and their evaluation (observation.db): last of all (`WORK_RECORDS_PRIORITY`), since any step before may still
    // record work of the project. A running Host's observation layer and evaluation service take these steps over by id, with the same priority.
    ...homeBlockProjectOwners(home, "observation"),
  ];
}

export function homeProjectOwners(home: string): ProjectDeletedOwner[] {
  return [...declaredProjectOwners(home), ...staticHomeProjectOwners(home)];
}

/**
 * The owners of one Home in this process. It has every owner whose data is plain files in the Home, so any
 * catalog opened on the Home (the Web server's, an MCP call's, the CLI's) clears them; a running Host adds the owners
 * that need its live services (runtimes, indexes, queues) for as long as it runs. Declared partition plugin owners
 * refresh on the next read after a plugin change. This is the only way to read or run them: `projectDeletedRegistrar` can only add one.
 */
export function projectDeletedHooksFor(homeDirectory: string): ProjectDeletedHooks {
  const hooks = projectDeletedRegistry(homeDirectory);
  if (!hooks.based) {
    // The owners look up live services by the Home's own path, not by the table's key.
    const home = resolveHomeDirectory(homeDirectory);
    hooks.addBase(() => declaredProjectOwners(home), staticHomeProjectOwners(home));
  }
  return hooks;
}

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
  admitSync<T>(home: string, projectId: string, recycled: boolean, check: () => void, assertChildrenSettled: () => void, commit: () => T): Promise<T> {
    return admitProjectSync(this.withCatalog, this.ports, home, projectId, recycled, check, assertChildrenSettled, commit);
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
      access.require(ability, { projectId: input.project_id });
      const options = { projectId: input.project_id,
        plugins: ability === "restoreProject" && space?.kind === "team" && catalog.recycle.hasPortablePlugins(input.project_id) };
      access.require(ability, options);
      beforeEffect();
      if (
        catalog.recycle.isStagedCopy(input.project_id)
        || (space?.kind === "personal" && readUnpublishedCopyProjectIds(catalog.homeDirectory, space.spaceId, beforeEffect).has(input.project_id))
      ) {
        throw new ActionError("actions.conflict", "Project copy is still staged", { text_key: "workbench.project.error.copy-pending" });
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
        if (this.ports.isProjectBusy(observed.database_path)) throw catalogErrors.project_task_live("Project has running or queued tasks", { key: "workbench.project.error.live-tasks" }, { sync_waiting: true });
        if (input.recycled) this.refuseLiveTerminals(catalog.terminalPanels, input.project_id);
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

  /** A terminal that still runs is ended by the person, not by the deletion: the refusal says which ones. */
  private refuseLiveTerminals(terminals: Pick<TerminalPanels, "listIds" | "get">, projectId: string): void {
    const live = terminals.listIds(projectId).filter(panelId => this.ports.isPanelAlive(panelId));
    if (live.length) throw catalogErrors.project_terminal_live("Live terminals block project deletion", {
      key: "workbench.project-deletion-service.close-running-terminals-project-before-deleting", args: { terminals: listArg(live.map(panelId => terminals.get(panelId)!.title)) } });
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
      if (kind === "team") (await readCatalogAccess(catalog.homeDirectory)).require("deleteProject");
      if (kind === "personal" || kind === "team") throw catalogErrors.personal_deletion_unavailable("Cloud projects require recycling", { key: "workbench.project.error.cloud-recycle" });
      beforeEffect?.();
      // An already deleted project is not in the list: its persisted receipt replays without asking the terminals or the runtime.
      const project = catalog.listPartitions().find(item => item.project_id === input.project_id.trim());
      if (!project) return catalog.deleteProject(input);
      const assertReady = () => {
        beforeEffect?.();
        this.refuseLiveTerminals(catalog.terminalPanels, project.project_id);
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

  /** Release one revoked replica after preserving the member's own pending contributions. */
  async evictRevokedProjects(homeDirectory: string, visible: ReadonlySet<string>, check: () => void, recover: (projectId: string, readable: boolean) => Promise<void>,
    epochs?: ReadonlyMap<string, string>) {
    return this.withCatalog({ homeDirectory }, async catalog => {
      check();
      for (const id of catalog.remoteTeamProjects()) {
        const epoch = epochs?.get(id);
        if (visible.has(id) && (!epoch || !catalog.teamGrantChanged(id, epoch))) continue;
        check();
        const project = catalog.recycle.inspect(id);
        await withPassiveProjectChange(homeDirectory, id, async () => {
          check();
          if (visible.has(id)) {
            await recover(id, true);
            check();
            catalog.retireTeamUploads(id, project.database_path, check);
            return;
          }
          this.refuseLiveTerminals(catalog.terminalPanels, id);
          await this.ports.releaseProject(project.database_path);
          check();
          await recover(id, false);
          check();
          await catalog.evictTeamProject(id, LOCAL_PERSON_ACTOR_ID, randomUUID(), check);
        });
      }
      check();
      if (epochs) for (const [id, epoch] of epochs) catalog.rememberTeamGrant(id, epoch);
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
    if (!projectId) throw catalogErrors.project_not_found("Project id is missing", { key: "common.error.not-found" });
    if (projectId === PERSONAL_SPACE_PROJECT_ID) throw catalogErrors.personal_space("Personal space cannot be deleted", { key: "workbench.project.error.personal-delete" });
    const idempotencyKey = requiredDeletionIdempotencyKey(input.idempotency_key);
    return this.withCatalog({ homeDirectory }, async catalog => {
      guards.authorize();
      const kind = readStorageSpace(catalog.homeDirectory)?.kind;
      if (kind !== "personal" && kind !== "team") throw catalogErrors.project_storage_invalid("Remote expiry requires a cloud project", { key: "common.error.invalid" });
      const existing = catalog.findProjectDeletion(input.actor_id, idempotencyKey);
      if (existing) {
        if (existing.project_id !== projectId) throw catalogErrors.deletion_idempotency_conflict("Deletion idempotency key reused with different input", { key: "common.error.invalid" });
        return catalog.deleteProject({
          project_id: projectId, actor_id: input.actor_id, idempotency_key: idempotencyKey, delete_confirmed: true, output_files: "keep",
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
        this.refuseLiveTerminals(catalog.terminalPanels, projectId);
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
          project_id: projectId, actor_id: input.actor_id, idempotency_key: idempotencyKey, delete_confirmed: true, output_files: "keep",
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
